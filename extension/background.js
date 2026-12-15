// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

const DEFAULT_PORT = 19222;
const KEEPALIVE_ALARM = "browser-bridge-keepalive";
const VERSION = "2.1.8";

let ws = null;
let pingTimer = null;
let reconnectTimer = null;
let reconnectDelayMs = 1000;
let enabled = true;
let pausedByUser = false;
let port = DEFAULT_PORT;

const attachedTabs = new Set();
const controlledTabs = new Set();
const tabQueues = new Map();
const doneTimers = new Map();
const tabGroupState = new Map();
const lastPreviewCache = new Map();
const tabNetState = new Map();
const lastSnapshotByTab = new Map();
let overlayScriptCache = null;

const ACTION_LABELS = {
  open_tab: "AI Agent membuka tab...",
  navigate: "AI Agent membuka halaman...",
  snapshot: "AI Agent membaca halaman...",
  screenshot: "AI Agent mengambil preview...",
  click: "AI Agent mengklik elemen...",
  type: "AI Agent mengetik teks...",
  press_key: "AI Agent menekan tombol...",
  scroll: "AI Agent menggulir halaman...",
  wait_for: "AI Agent menunggu halaman...",
  batch: "AI Agent menjalankan aksi...",
  evaluate: "AI Agent menjalankan skrip...",
  download: "AI Agent mengunduh file...",
  cdp: "AI Agent menjalankan CDP...",
};

const PAUSE_BLOCKED_ACTIONS = new Set([
  "click",
  "type",
  "press_key",
  "scroll",
  "navigate",
  "open_tab",
  "batch",
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function withTabLock(tabId, fn, timeoutMs = 45000) {
  const prev = tabQueues.get(tabId) || Promise.resolve();
  const runWithTimeout = () =>
    Promise.race([
      Promise.resolve().then(fn),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Tab ${tabId} operation timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
  const next = prev.then(runWithTimeout, runWithTimeout);
  tabQueues.set(
    tabId,
    next.finally(() => {
      if (tabQueues.get(tabId) === next) {
        tabQueues.delete(tabId);
      }
    })
  );
  return next;
}

async function getOverlayScript() {
  if (overlayScriptCache) return overlayScriptCache;
  const res = await fetch(chrome.runtime.getURL("overlay.js"));
  overlayScriptCache = await res.text();
  return overlayScriptCache;
}

async function ensureTabInAntigravityGroup(tabId, status = "working") {
  if (tabGroupState.get(tabId) === status) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab || tab.windowId == null) return;
    let groupId = tab.groupId;
    if (groupId == null || groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
      const existing = await chrome.tabGroups.query({ windowId: tab.windowId });
      const match = existing.find(
        (g) =>
          g.title === "BrowserBridge" ||
          g.title === "✓ BrowserBridge" ||
          g.title === "❚❚ BrowserBridge" ||
          g.title === "Antigravity" ||
          g.title === "✓ Antigravity" ||
          g.title === "❚❚ Antigravity"
      );
      if (match) {
        groupId = match.id;
        await chrome.tabs.group({ tabIds: [tabId], groupId });
      } else {
        groupId = await chrome.tabs.group({ tabIds: [tabId] });
      }
    }
    const title =
      status === "done"
        ? "✓ BrowserBridge"
        : status === "paused"
          ? "❚❚ BrowserBridge"
          : "BrowserBridge";
    const color =
      status === "done" ? "green" : status === "paused" ? "blue" : "purple";
    await chrome.tabGroups.update(groupId, { title, color });
    tabGroupState.set(tabId, status);
  } catch {
    // Ignore on unsupported windows/tabs
  }
}

async function ensureOverlay(tabId) {
  await ensureAttached(tabId);
  const check = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    expression: "Boolean(window.__browserBridgeOverlay)",
    returnByValue: true,
  });
  if (!check?.result?.value) {
    const script = await getOverlayScript();
    await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: script,
      returnByValue: false,
    });
  }
}

async function updateOverlay(tabId, state, text) {
  try {
    await ensureOverlay(tabId);
    await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: `window.__browserBridgeOverlay?.update(${JSON.stringify({
        state,
        text,
      })});`,
      returnByValue: false,
    });
  } catch {
    // Ignore on restricted pages (chrome://, etc.)
  }
}

async function moveOverlayCursor(tabId, x, y, box = null) {
  try {
    await ensureOverlay(tabId);
    await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: `window.__browserBridgeOverlay?.moveCursor(${Number(x)}, ${Number(y)}, ${JSON.stringify(box)});`,
      returnByValue: false,
    });
  } catch {}
}

async function clickOverlayEffect(tabId, x, y) {
  try {
    await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
      expression: `window.__browserBridgeOverlay?.clickEffect(${Number(x)}, ${Number(y)});`,
      returnByValue: false,
    });
  } catch {}
}

function scheduleDoneOverlay(tabId) {
  if (doneTimers.has(tabId)) {
    clearTimeout(doneTimers.get(tabId));
  }
  const timer = setTimeout(async () => {
    doneTimers.delete(tabId);
    if (pausedByUser) return;
    await ensureTabInAntigravityGroup(tabId, "done");
    await updateOverlay(tabId, "done", "AI Agent selesai");
  }, 3500);
  doneTimers.set(tabId, timer);
}

async function saveControlledTabs() {
  try {
    await chrome.storage.local.set({ controlledTabIds: [...controlledTabs] });
  } catch {}
}

function isAntigravityGroup(group) {
  return (
    typeof group?.title === "string" &&
    (group.title.includes("BrowserBridge") ||
      group.title.includes("AI Agent") ||
      group.title.includes("Antigravity"))
  );
}

async function restoreControlledTabs() {
  try {
    const data = await chrome.storage.local.get({ controlledTabIds: [] });
    const saved = Array.isArray(data.controlledTabIds) ? data.controlledTabIds : [];
    const [allTabs, allGroups] = await Promise.all([
      chrome.tabs.query({}),
      chrome.tabGroups.query({}).catch(() => []),
    ]);
    const existingIds = new Set(allTabs.map((t) => t.id));
    const agyGroupIds = new Set(
      allGroups.filter(isAntigravityGroup).map((g) => g.id)
    );
    controlledTabs.clear();
    for (const id of saved) {
      if (existingIds.has(id)) controlledTabs.add(id);
    }
    for (const t of allTabs) {
      if (t.groupId != null && agyGroupIds.has(t.groupId)) {
        controlledTabs.add(t.id);
      }
    }
    await saveControlledTabs();
  } catch {}
}

async function getAntigravityOwnedTabIds(allTabs) {
  const groups = await chrome.tabGroups.query({}).catch(() => []);
  const agyGroupIds = new Set(
    groups.filter(isAntigravityGroup).map((g) => g.id)
  );
  const owned = new Set([...controlledTabs, ...attachedTabs]);
  for (const t of allTabs) {
    if (t.groupId != null && agyGroupIds.has(t.groupId)) {
      owned.add(t.id);
    }
  }
  return { owned, groups };
}

async function loadSettings() {
  const data = await chrome.storage.local.get({
    enabled: true,
    port: DEFAULT_PORT,
  });
  enabled = data.enabled !== false;
  port = Number(data.port) || DEFAULT_PORT;
  await restoreControlledTabs();
}

function updateBadge() {
  if (!enabled) {
    chrome.action.setBadgeText({ text: "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
    return;
  }
  if (pausedByUser) {
    chrome.action.setBadgeText({ text: "USR" });
    chrome.action.setBadgeBackgroundColor({ color: "#3b82f6" });
    return;
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    chrome.action.setBadgeText({ text: "ON" });
    chrome.action.setBadgeBackgroundColor({ color: "#10b981" });
  } else {
    chrome.action.setBadgeText({ text: "..." });
    chrome.action.setBadgeBackgroundColor({ color: "#f59e0b" });
  }
}

function scheduleReconnect() {
  if (!enabled || reconnectTimer) return;
  const jitter = Math.floor(Math.random() * 250);
  const wait = reconnectDelayMs + jitter;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 10000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, wait);
}

function cleanupSocket() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (ws) {
    try {
      ws.close();
    } catch {}
    ws = null;
  }
  updateBadge();
}

async function detachAllTabs() {
  for (const tabId of [...attachedTabs]) {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {}
    attachedTabs.delete(tabId);
  }
  tabGroupState.clear();
}

function connectWebSocket() {
  if (!enabled) return;
  if (
    ws &&
    (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  try {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/extension`);
    ws = socket;

    socket.onopen = () => {
      reconnectDelayMs = 1000;
      updateBadge();
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 15000);
    };

    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "pong") return;
      if (!msg.id || !msg.action) return;

      try {
        const result = await handleAction(msg.action, msg.params || {});
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ id: msg.id, ok: true, result }));
        }
      } catch (err) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              id: msg.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      }
    };

    socket.onclose = () => {
      if (ws === socket) {
        cleanupSocket();
        scheduleReconnect();
      }
    };

    socket.onerror = () => {};
  } catch {
    updateBadge();
    scheduleReconnect();
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source?.tabId;
  if (tabId == null) return;
  let st = tabNetState.get(tabId);
  if (!st) {
    st = { inflight: new Set(), lastActivity: Date.now(), lastLifecycle: "" };
    tabNetState.set(tabId, st);
  }
  if (method === "Network.requestWillBeSent" && params?.requestId) {
    st.inflight.add(params.requestId);
    st.lastActivity = Date.now();
  } else if (
    (method === "Network.loadingFinished" || method === "Network.loadingFailed") &&
    params?.requestId
  ) {
    st.inflight.delete(params.requestId);
    st.lastActivity = Date.now();
  } else if (method === "Page.lifecycleEvent" && params?.name) {
    st.lastLifecycle = params.name;
    st.lastActivity = Date.now();
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId != null) {
    attachedTabs.delete(source.tabId);
    tabNetState.delete(source.tabId);
    lastSnapshotByTab.delete(source.tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
  if (controlledTabs.delete(tabId)) {
    saveControlledTabs();
  }
  tabGroupState.delete(tabId);
  lastPreviewCache.delete(tabId);
  tabNetState.delete(tabId);
  lastSnapshotByTab.delete(tabId);
  if (doneTimers.has(tabId)) {
    clearTimeout(doneTimers.get(tabId));
    doneTimers.delete(tabId);
  }
});

function isInspectableUrl(url) {
  if (!url || typeof url !== "string") return false;
  return !(
    url.startsWith("chrome://") ||
    url.startsWith("brave://") ||
    url.startsWith("edge://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("about:")
  );
}

async function resolveTabId(tabId) {
  if (typeof tabId === "number") return tabId;
  const all = await chrome.tabs.query({});
  const { owned, groups } = await getAntigravityOwnedTabIds(all);
  const groupMap = new Map(groups.map((g) => [g.id, g.title || ""]));
  const isMuseTab = (t) => (groupMap.get(t.groupId) || "").includes("Muse");

  const activeOwned = all.find(
    (t) => t.active && owned.has(t.id) && isInspectableUrl(t.url)
  );
  if (activeOwned) return activeOwned.id;

  const recentOwned = [...controlledTabs]
    .reverse()
    .map((id) => all.find((t) => t.id === id))
    .find((t) => t && isInspectableUrl(t.url) && !isMuseTab(t));
  if (recentOwned) return recentOwned.id;

  const activeSafe = all.find(
    (t) => t.active && isInspectableUrl(t.url) && !isMuseTab(t)
  );
  if (activeSafe) return activeSafe.id;

  const fallback = all.find((t) => isInspectableUrl(t.url) && !isMuseTab(t));
  if (fallback) return fallback.id;

  throw new Error("No suitable tab found in Brave.");
}

async function ensureAttached(tabId) {
  if (!controlledTabs.has(tabId)) {
    controlledTabs.add(tabId);
    saveControlledTabs();
  }
  if (attachedTabs.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, "1.3");
  attachedTabs.add(tabId);
  await chrome.debugger.sendCommand({ tabId }, "Page.enable");
  await chrome.debugger.sendCommand({ tabId }, "Runtime.enable");
  await chrome.debugger
    .sendCommand({ tabId }, "Page.setLifecycleEventsEnabled", { enabled: true })
    .catch(() => {});
  await chrome.debugger
    .sendCommand({ tabId }, "Network.enable", {})
    .catch(() => {});
}

async function evalInTab(tabId, expression) {
  await ensureAttached(tabId);
  const res = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    const desc =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      "Evaluation failed";
    throw new Error(desc);
  }
  return res.result ? res.result.value : undefined;
}

async function navigateAndWait(tabId, url, timeoutMs = 20000) {
  let committed = false;
  let completed = false;

  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.webNavigation.onCommitted.removeListener(onCommitted);
      chrome.webNavigation.onCompleted.removeListener(onCompleted);
      chrome.webNavigation.onErrorOccurred.removeListener(onError);
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    function onCommitted(details) {
      if (details.tabId === tabId && details.frameId === 0) {
        committed = true;
      }
    }
    function onCompleted(details) {
      if (details.tabId === tabId && details.frameId === 0) {
        completed = true;
        finish();
      }
    }
    function onError(details) {
      if (details.tabId === tabId && details.frameId === 0) {
        finish();
      }
    }
    function onTabUpdated(updatedId, info) {
      if (updatedId === tabId && committed && info.status === "complete") {
        completed = true;
        finish();
      }
    }

    chrome.webNavigation.onCommitted.addListener(onCommitted);
    chrome.webNavigation.onCompleted.addListener(onCompleted);
    chrome.webNavigation.onErrorOccurred.addListener(onError);
    chrome.tabs.onUpdated.addListener(onTabUpdated);

    chrome.tabs.update(tabId, { url }).catch(finish);
  });

  if (completed) {
    await waitForNetworkIdle(tabId, 300, 2500).catch(() => {});
    await waitForPageCondition(tabId, { idleMs: 250, timeoutMs: 2000 }).catch(
      () => {}
    );
  }
}

async function waitForNetworkIdle(tabId, idleMs = 350, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = tabNetState.get(tabId);
    if (!st) return { networkIdle: true, reason: "no-state" };
    if (st.inflight.size === 0 && Date.now() - st.lastActivity >= idleMs) {
      return { networkIdle: true, reason: "idle", lifecycle: st.lastLifecycle };
    }
    await sleep(80);
  }
  return { networkIdle: false, reason: "timeout" };
}

async function waitForTabReady(tabId, timeoutMs = 20000) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === "complete") {
    await waitForPageCondition(tabId, { idleMs: 200, timeoutMs: 1500 }).catch(
      () => {}
    );
    return;
  }
  await new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    function onUpdated(updatedId, info) {
      if (updatedId === tabId && info.status === "complete") {
        finish();
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function waitForPageCondition(
  tabId,
  { text, selector, urlContains, networkIdle = false, idleMs = 350, timeoutMs = 15000 } = {}
) {
  if (networkIdle && !text && !selector && !urlContains) {
    return waitForNetworkIdle(tabId, idleMs, timeoutMs);
  }
  const result = await evalInTab(
    tabId,
    `new Promise((resolve) => {
      const targetText = ${JSON.stringify(text || null)};
      const targetSelector = ${JSON.stringify(selector || null)};
      const targetUrl = ${JSON.stringify(urlContains || null)};
      const idleMs = ${Math.max(100, Number(idleMs) || 350)};
      const timeoutMs = ${Math.max(200, Number(timeoutMs) || 15000)};
      const hasCondition = Boolean(targetText || targetSelector || targetUrl);

      let lastMut = performance.now();
      let done = false;

      function matches() {
        if (targetUrl && !location.href.includes(targetUrl)) return false;
        if (targetSelector && !document.querySelector(targetSelector)) return false;
        if (targetText) {
          const bodyText = document.body?.innerText || '';
          if (!bodyText.includes(targetText)) return false;
        }
        return true;
      }

      function finish(matched, reason) {
        if (done) return;
        done = true;
        obs.disconnect();
        clearInterval(iv);
        clearTimeout(tm);
        resolve({ matched, reason, url: location.href, title: document.title });
      }

      const obs = new MutationObserver(() => {
        lastMut = performance.now();
        if (hasCondition && matches()) finish(true, 'condition');
      });
      if (document.documentElement) {
        obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      }

      if (hasCondition && matches()) {
        finish(true, 'immediate');
        return;
      }

      const iv = setInterval(() => {
        if (hasCondition) {
          if (matches()) finish(true, 'poll');
        } else if (performance.now() - lastMut >= idleMs) {
          finish(true, 'idle');
        }
      }, 100);

      const tm = setTimeout(() => {
        finish(hasCondition ? matches() : true, 'timeout');
      }, timeoutMs);
    })`
  );
  if (networkIdle) {
    await waitForNetworkIdle(tabId, Math.min(350, idleMs), Math.min(4000, timeoutMs)).catch(() => {});
  }
  return result;
}

async function autoWaitAfterAction(tabId, prevUrl) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "loading" || (prevUrl && tab.url !== prevUrl)) {
      await waitForTabReady(tabId, 10000);
    }
    await waitForNetworkIdle(tabId, 280, 1200);
    await waitForPageCondition(tabId, { idleMs: 280, timeoutMs: 1200 });
  } catch {}
}

async function resizeBase64Image(base64, mimeType, maxWidth, quality) {
  const byteStr = atob(base64);
  const bytes = new Uint8Array(byteStr.length);
  for (let i = 0; i < byteStr.length; i++) {
    bytes[i] = byteStr.charCodeAt(i);
  }
  const srcBlob = new Blob([bytes], { type: mimeType });
  const bitmap = await createImageBitmap(srcBlob);
  try {
    let targetW = bitmap.width;
    let targetH = bitmap.height;
    if (maxWidth && targetW > maxWidth) {
      const scale = maxWidth / targetW;
      targetW = Math.round(targetW * scale);
      targetH = Math.round(targetH * scale);
    }
    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    const outBlob = await canvas.convertToBlob({
      type: "image/jpeg",
      quality: Math.max(0.1, Math.min(1, quality / 100)),
    });
    const buf = await outBlob.arrayBuffer();
    const outBytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < outBytes.length; i += chunk) {
      binary += String.fromCharCode(...outBytes.subarray(i, i + chunk));
    }
    return {
      data: btoa(binary),
      mimeType: "image/jpeg",
      width: targetW,
      height: targetH,
    };
  } finally {
    bitmap.close();
  }
}

async function capturePreviewFrame(tabId, maxWidth = 960, quality = 62) {
  await ensureAttached(tabId);
  const tab = await chrome.tabs.get(tabId);
  const isBg = !tab.active;
  const timeoutMs = isBg ? 1800 : 6000;
  try {
    const metrics = await chrome.debugger
      .sendCommand({ tabId }, "Page.getLayoutMetrics")
      .catch(() => null);
    const vp = metrics?.cssLayoutViewport || metrics?.layoutViewport || null;
    const shot = await Promise.race([
      chrome.debugger.sendCommand({ tabId }, "Page.captureScreenshot", {
        format: "jpeg",
        quality,
        fromSurface: true,
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Page.captureScreenshot timed out")), timeoutMs)
      ),
    ]);
    const resized = await resizeBase64Image(
      shot.data,
      "image/jpeg",
      maxWidth,
      quality
    );
    const frame = {
      tabId,
      url: tab.url || "",
      title: tab.title || "",
      mimeType: resized.mimeType,
      width: resized.width,
      height: resized.height,
      viewportWidth: Math.round(vp?.clientWidth || resized.width),
      viewportHeight: Math.round(vp?.clientHeight || resized.height),
      data: resized.data,
      backgroundTab: isBg,
      cached: false,
    };
    lastPreviewCache.set(tabId, frame);
    return frame;
  } catch (err) {
    if (isBg && lastPreviewCache.has(tabId)) {
      return {
        ...lastPreviewCache.get(tabId),
        url: tab.url || "",
        title: tab.title || "",
        backgroundTab: true,
        cached: true,
      };
    }
    throw err;
  }
}

async function takeCompactSnapshot(
  tabId,
  {
    maxElements = 80,
    query = "",
    includeText = false,
    includeAccessibilityTree = false,
    diff = false,
  } = {}
) {
  const pageData = await evalInTab(
    tabId,
    `(() => {
      const maxEl = ${Math.max(10, Math.min(200, Number(maxElements) || 80))};
      const queryStr = ${JSON.stringify((query || "").trim().toLowerCase())};
      const wantText = ${Boolean(includeText)};

      const SEL = 'a, button, input, textarea, select, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="radio"], [role="combobox"], [role="switch"], [role="textbox"], [contenteditable="true"], [onclick], [tabindex]:not([tabindex="-1"]), img[alt]';

      const collected = [];
      const seen = new Set();

      function walkRoot(root) {
        const els = root.querySelectorAll(SEL);
        for (const el of els) {
          if (!seen.has(el)) {
            seen.add(el);
            collected.push(el);
          }
        }
        const all = root.querySelectorAll('*');
        for (const el of all) {
          if (el.shadowRoot) walkRoot(el.shadowRoot);
          if (!seen.has(el) && el.children.length <= 2) {
            const st = getComputedStyle(el);
            if (st.cursor === 'pointer' && (el.innerText || el.getAttribute('aria-label'))) {
              seen.add(el);
              collected.push(el);
            }
          }
        }
      }
      walkRoot(document);

      const vh = window.innerHeight;
      const vw = window.innerWidth;
      const candidates = [];

      for (const el of collected) {
        if (el.closest('#__browser_bridge_overlay_host__')) continue;
        if (el.getAttribute('aria-hidden') === 'true') continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;

        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag);
        const type = el.getAttribute('type') || '';
        const label = (
          el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.innerText ||
          el.getAttribute('title') ||
          el.getAttribute('alt') ||
          ''
        ).replace(/\\s+/g, ' ').trim().slice(0, 90);
        const val = ('value' in el && typeof el.value === 'string' && tag !== 'button')
          ? el.value.replace(/\\s+/g, ' ').trim().slice(0, 60)
          : (el.isContentEditable ? (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60) : '');

        if (!label && !val && tag !== 'input' && tag !== 'textarea' && tag !== 'select') continue;

        if (queryStr) {
          const hay = (tag + ' ' + role + ' ' + label + ' ' + val + ' ' + (el.href || '')).toLowerCase();
          if (!hay.includes(queryStr)) continue;
        }

        const inViewport = rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
        const flags = [];
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') flags.push('disabled');
        if (el.checked || el.getAttribute('aria-checked') === 'true') flags.push('checked');
        if (el.getAttribute('aria-expanded') === 'true') flags.push('expanded');
        if (el.getAttribute('aria-selected') === 'true') flags.push('selected');
        if (el.required) flags.push('required');

        candidates.push({
          el,
          inViewport,
          top: rect.top,
          left: rect.left,
          role: type ? role + '[' + type + ']' : role,
          label,
          val,
          flags,
          href: tag === 'a' && el.getAttribute('href') ? el.getAttribute('href').slice(0, 60) : '',
        });
      }

      candidates.sort((a, b) => {
        if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
        const dy = a.top - b.top;
        if (Math.abs(dy) > 12) return dy;
        return a.left - b.left;
      });

      const sliced = candidates.slice(0, maxEl);
      window.__agyRefs = Object.create(null);
      const lines = [];

      sliced.forEach((c, idx) => {
        const ref = 'e' + (idx + 1);
        window.__agyRefs[ref] = c.el;
        let line = ref + ' ' + c.role;
        if (c.label) line += ' "' + c.label.replace(/"/g, "'") + '"';
        if (c.val && c.val !== c.label) line += ' val="' + c.val.replace(/"/g, "'") + '"';
        if (c.flags.length) line += ' [' + c.flags.join(',') + ']';
        if (c.href && c.href.startsWith('http')) line += ' -> ' + c.href;
        if (!c.inViewport) line += ' (offscreen)';
        lines.push(line);
      });

      const out = {
        title: document.title,
        url: location.href,
        viewport: { width: vw, height: vh, scrollY: Math.round(window.scrollY) },
        totalMatched: candidates.length,
        elements: lines,
      };
      if (wantText) {
        out.textExcerpt = (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 2000);
      }
      return out;
    })()`
  );

  if (includeAccessibilityTree) {
    await ensureAttached(tabId);
    const ax = await chrome.debugger.sendCommand(
      { tabId },
      "Accessibility.getFullAXTree",
      { depth: 5 }
    );
    pageData.accessibilityNodes = (ax.nodes || [])
      .filter((n) => !n.ignored && (n.name?.value || n.role?.value))
      .slice(0, 100)
      .map((n) => `${n.role?.value || ""}:${n.name?.value || ""}`.trim());
  }

  const prev = lastSnapshotByTab.get(tabId);
  const currentLines = Array.isArray(pageData.elements) ? pageData.elements : [];
  lastSnapshotByTab.set(tabId, {
    url: pageData.url,
    title: pageData.title,
    lines: currentLines,
  });

  if (diff && prev && prev.url === pageData.url && Array.isArray(prev.lines) && !includeAccessibilityTree && !includeText) {
    const prevSet = new Set(prev.lines);
    const currSet = new Set(currentLines);
    const added = currentLines.filter((l) => !prevSet.has(l));
    const removed = prev.lines.filter((l) => !currSet.has(l));
    if (added.length + removed.length < currentLines.length * 0.65) {
      return {
        tabId,
        title: pageData.title,
        url: pageData.url,
        viewport: pageData.viewport,
        diff: true,
        added,
        removed,
        unchangedCount: currentLines.length - added.length,
      };
    }
  }

  return { tabId, ...pageData };
}

function getModifierMask(modifiers = {}) {
  let mask = 0;
  if (modifiers.alt) mask |= 1;
  if (modifiers.ctrl) mask |= 2;
  if (modifiers.meta) mask |= 4;
  if (modifiers.shift) mask |= 8;
  return mask;
}

async function resolveElementTarget(tabId, { ref, selector } = {}) {
  if (!ref && !selector) return null;
  const info = await evalInTab(
    tabId,
    `(() => {
      const el = ${
        ref
          ? `(window.__agyRefs && window.__agyRefs[${JSON.stringify(ref)}])`
          : `document.querySelector(${JSON.stringify(selector)})`
      };
      if (!el || !el.isConnected) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      return new Promise((resolve) => {
        requestAnimationFrame(() => {
          const r = el.getBoundingClientRect();
          let cx = r.left + r.width / 2;
          let cy = r.top + r.height / 2;
          const hit = document.elementFromPoint(cx, cy);
          if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
            const probes = [
              [r.left + Math.min(8, r.width * 0.25), r.top + r.height / 2],
              [r.right - Math.min(8, r.width * 0.25), r.top + r.height / 2],
              [cx, r.top + Math.min(8, r.height * 0.25)],
            ];
            for (const [px, py] of probes) {
              const pHit = document.elementFromPoint(px, py);
              if (pHit && (pHit === el || el.contains(pHit) || pHit.contains(el))) {
                cx = px;
                cy = py;
                break;
              }
            }
          }
          resolve({
            x: cx,
            y: cy,
            box: { left: r.left, top: r.top, width: r.width, height: r.height },
          });
        });
      });
    })()`
  );
  if (!info) {
    throw new Error(
      ref
        ? `Element ref '${ref}' not found or detached. Take a fresh snapshot.`
        : `Element not found for selector: ${selector}`
    );
  }
  return info;
}

const KEY_MAP = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Esc: { key: "Escape", code: "Escape", vk: 27 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
};

async function dispatchKeyCombo(tabId, keySpec) {
  await ensureAttached(tabId);
  const parts = String(keySpec)
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  let modifiers = 0;
  let mainPart = parts[parts.length - 1] || "Enter";

  for (let i = 0; i < parts.length - 1; i++) {
    const mod = parts[i].toLowerCase();
    if (mod === "ctrl" || mod === "control") modifiers |= 2;
    else if (mod === "alt") modifiers |= 1;
    else if (mod === "shift") modifiers |= 8;
    else if (mod === "meta" || mod === "cmd" || mod === "win") modifiers |= 4;
  }

  const mapped = KEY_MAP[mainPart];
  let key = mapped?.key || mainPart;
  let code = mapped?.code || (mainPart.length === 1 ? `Key${mainPart.toUpperCase()}` : mainPart);
  let vk = mapped?.vk || (mainPart.length === 1 ? mainPart.toUpperCase().charCodeAt(0) : 0);

  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
  if (mapped?.text && modifiers === 0) {
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
      type: "char",
      text: mapped.text,
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
    });
  }
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    modifiers,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
}

async function performClick(tabId, params) {
  await ensureAttached(tabId);
  const prevTab = await chrome.tabs.get(tabId);
  let x = params.x;
  let y = params.y;
  let box = null;

  if (params.ref || params.selector) {
    const target = await resolveElementTarget(tabId, params);
    x = target.x;
    y = target.y;
    box = target.box;
  }

  if (typeof x !== "number" || typeof y !== "number") {
    throw new Error("Provide 'ref', 'selector', or numeric 'x' and 'y'");
  }

  await moveOverlayCursor(tabId, x, y, box);
  await sleep(480);

  const modifiers = getModifierMask(params.modifiers);
  const button = params.button || "left";
  const clickCount = params.clickCount || 1;

  await evalInTab(tabId, "window.__agyDispatching = true;").catch(() => {});
  try {
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      modifiers,
    });

    if (!params.hoverOnly) {
      await clickOverlayEffect(tabId, x, y);
      for (let c = 1; c <= clickCount; c++) {
        await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button,
          clickCount: c,
          modifiers,
        });
        await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button,
          clickCount: c,
          modifiers,
        });
      }
    }
  } finally {
    await evalInTab(tabId, "window.__agyDispatching = false;").catch(() => {});
  }

  await autoWaitAfterAction(tabId, prevTab.url);
  const result = {
    tabId,
    clicked: {
      x: Math.round(x),
      y: Math.round(y),
      ref: params.ref,
      selector: params.selector,
      hoverOnly: Boolean(params.hoverOnly),
    },
  };
  if (params.returnSnapshot) {
    result.snapshot = await takeCompactSnapshot(tabId);
  }
  return result;
}

async function performType(tabId, params) {
  await ensureAttached(tabId);
  const prevTab = await chrome.tabs.get(tabId);

  if (params.ref || params.selector) {
    const target = await resolveElementTarget(tabId, params);
    await moveOverlayCursor(tabId, target.x, target.y, target.box);
    await sleep(140);
    await evalInTab(tabId, "window.__agyDispatching = true;").catch(() => {});
    try {
      await clickOverlayEffect(tabId, target.x, target.y);
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: target.x,
        y: target.y,
        button: "left",
        clickCount: 1,
      });
      await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: target.x,
        y: target.y,
        button: "left",
        clickCount: 1,
      });
    } finally {
      await evalInTab(tabId, "window.__agyDispatching = false;").catch(() => {});
    }
  }

  if (params.clear) {
    await dispatchKeyCombo(tabId, "Ctrl+A");
    await dispatchKeyCombo(tabId, "Backspace");
  }

  if (params.text) {
    await chrome.debugger.sendCommand({ tabId }, "Input.insertText", {
      text: params.text,
    });
  }

  if (params.pressEnter) {
    await dispatchKeyCombo(tabId, "Enter");
  }

  await autoWaitAfterAction(tabId, prevTab.url);
  const result = {
    tabId,
    typed: (params.text || "").length,
    pressEnter: Boolean(params.pressEnter),
  };
  if (params.returnSnapshot) {
    result.snapshot = await takeCompactSnapshot(tabId);
  }
  return result;
}

async function performScroll(tabId, params) {
  await ensureAttached(tabId);
  if (params.to === "top" || params.to === "bottom") {
    const pos = await evalInTab(
      tabId,
      `(() => {
        if (${JSON.stringify(params.to)} === 'top') window.scrollTo(0, 0);
        else window.scrollTo(0, document.documentElement.scrollHeight || document.body.scrollHeight);
        return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };
      })()`
    );
    await sleep(250);
    return { tabId, ...pos };
  }

  let x = params.x;
  let y = params.y;
  if (params.ref || params.selector) {
    const target = await resolveElementTarget(tabId, params);
    x = target.x;
    y = target.y;
  } else if (typeof x !== "number" || typeof y !== "number") {
    const vp = await evalInTab(
      tabId,
      `({ x: Math.round(window.innerWidth / 2), y: Math.round(window.innerHeight / 2) })`
    );
    x = vp.x;
    y = vp.y;
  }

  const deltaX = Number(params.dx || 0);
  const deltaY = Number(params.dy ?? 500);
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
    type: "mouseWheel",
    x,
    y,
    deltaX,
    deltaY,
  });
  await waitForPageCondition(tabId, { idleMs: 250, timeoutMs: 1000 }).catch(
    () => {}
  );
  const pos = await evalInTab(
    tabId,
    `({ scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) })`
  );
  return { tabId, ...pos };
}

async function handleAction(action, params) {
  if (PAUSE_BLOCKED_ACTIONS.has(action) && pausedByUser) {
    const checkTabId =
      typeof params.tabId === "number"
        ? params.tabId
        : await resolveTabId().catch(() => null);
    let userResumed = false;
    if (typeof checkTabId === "number") {
      userResumed = await evalInTab(
        checkTabId,
        "Boolean(window.__agyUserResumed && !window.__agyUserTakeControl)"
      ).catch(() => false);
      if (userResumed) {
        await evalInTab(checkTabId, "window.__agyUserResumed = false;").catch(() => {});
        pausedByUser = false;
        updateBadge();
        await ensureTabInAntigravityGroup(checkTabId, "done");
      }
    }
    if (!userResumed) {
      throw new Error(
        "User has taken control of the browser. Wait until the user gives control back."
      );
    }
  }

  if (action.startsWith("app_")) {
    return executeAppAction(action, params);
  }

  if (
    action === "list_tabs" ||
    action === "close_tab" ||
    action === "open_tab" ||
    action === "download"
  ) {
    const res = await executeGlobalAction(action, params);
    if (action === "open_tab" && typeof res?.tabId === "number") {
      await ensureTabInAntigravityGroup(res.tabId, "working");
      await updateOverlay(res.tabId, "working", ACTION_LABELS.open_tab);
      scheduleDoneOverlay(res.tabId);
    }
    return res;
  }

  const tabId = await resolveTabId(params.tabId);
  return withTabLock(tabId, async () => {
    if (PAUSE_BLOCKED_ACTIONS.has(action)) {
      const userTook = await evalInTab(
        tabId,
        "Boolean(window.__agyUserTakeControl)"
      ).catch(() => false);
      if (userTook) {
        pausedByUser = true;
        updateBadge();
        await ensureTabInAntigravityGroup(tabId, "paused");
        throw new Error(
          "User has taken control of the browser. Wait until the user gives control back."
        );
      }
    }
    if (doneTimers.has(tabId)) {
      clearTimeout(doneTimers.get(tabId));
      doneTimers.delete(tabId);
    }
    if (!pausedByUser) {
      await ensureTabInAntigravityGroup(tabId, "working");
      await updateOverlay(
        tabId,
        "working",
        ACTION_LABELS[action] || "AI Agent bekerja..."
      );
    }

    try {
      const result = await executeTabAction(tabId, action, params);
      if (!pausedByUser) {
        scheduleDoneOverlay(tabId);
      }
      return result;
    } catch (err) {
      await updateOverlay(tabId, "error", "AI Agent gagal");
      throw err;
    }
  });
}

async function executeGlobalAction(action, params) {
  switch (action) {
    case "list_tabs": {
      const tabs = await chrome.tabs.query({});
      const { owned, groups } = await getAntigravityOwnedTabIds(tabs);
      const groupMap = new Map(groups.map((g) => [g.id, g.title || null]));
      return tabs.map((t) => ({
        tabId: t.id,
        windowId: t.windowId,
        active: t.active,
        title: t.title,
        url: t.url,
        status: t.status,
        attached: attachedTabs.has(t.id),
        groupTitle: groupMap.get(t.groupId) || null,
        ownedByAgent: owned.has(t.id),
      }));
    }

    case "open_tab": {
      const tab = await chrome.tabs.create({
        url: params.url,
        active: params.active !== false,
      });
      controlledTabs.add(tab.id);
      saveControlledTabs();
      await waitForTabReady(tab.id);
      const updated = await chrome.tabs.get(tab.id);
      const out = {
        tabId: updated.id,
        title: updated.title,
        url: updated.url,
        status: updated.status,
      };
      if (params.includePreview !== false) {
        try {
          out.preview = await capturePreviewFrame(updated.id, 900, 60);
        } catch {}
      }
      return out;
    }

    case "close_tab": {
      if (typeof params.tabId !== "number") {
        throw new Error("tabId is required");
      }
      if (attachedTabs.has(params.tabId)) {
        try {
          await chrome.debugger.detach({ tabId: params.tabId });
        } catch {}
        attachedTabs.delete(params.tabId);
      }
      if (controlledTabs.delete(params.tabId)) {
        saveControlledTabs();
      }
      await chrome.tabs.remove(params.tabId);
      return { closed: params.tabId };
    }

    case "download": {
      const downloadOpts = { url: params.url };
      if (params.filename) downloadOpts.filename = params.filename;
      const downloadId = await chrome.downloads.download(downloadOpts);
      if (params.wait === false) {
        return { id: downloadId, state: "in_progress" };
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          chrome.downloads.onChanged.removeListener(onChanged);
          reject(new Error("Download timed out"));
        }, 55000);
        function onChanged(delta) {
          if (delta.id !== downloadId || !delta.state) return;
          if (delta.state.current === "complete") {
            clearTimeout(timer);
            chrome.downloads.onChanged.removeListener(onChanged);
            resolve();
          } else if (delta.state.current === "interrupted") {
            clearTimeout(timer);
            chrome.downloads.onChanged.removeListener(onChanged);
            reject(
              new Error(
                `Download interrupted: ${delta.error?.current || "unknown"}`
              )
            );
          }
        }
        chrome.downloads.onChanged.addListener(onChanged);
      });
      const [item] = await chrome.downloads.search({ id: downloadId });
      return {
        id: downloadId,
        filename: item?.filename,
        fileSize: item?.fileSize,
        mime: item?.mime,
        url: item?.url,
        state: item?.state,
      };
    }

    default:
      throw new Error(`Unknown global action: ${action}`);
  }
}

async function executeTabAction(tabId, action, params) {
  switch (action) {
    case "navigate": {
      await navigateAndWait(tabId, params.url, params.timeoutMs || 20000);
      const updated = await chrome.tabs.get(tabId);
      const out = {
        tabId: updated.id,
        title: updated.title,
        url: updated.url,
        status: updated.status,
      };
      if (params.returnSnapshot) {
        out.snapshot = await takeCompactSnapshot(tabId);
      }
      if (params.includePreview !== false) {
        try {
          out.preview = await capturePreviewFrame(tabId, 900, 60);
        } catch {}
      }
      return out;
    }

    case "snapshot":
      return takeCompactSnapshot(tabId, params);

    case "screenshot": {
      await ensureAttached(tabId);
      const tab = await chrome.tabs.get(tabId);
      const format = params.format === "png" ? "png" : "jpeg";
      const quality = Number(params.quality ?? 70);
      const maxWidth = Number(params.maxWidth ?? 1280);
      const captureParams =
        format === "png"
          ? { format: "png", fromSurface: true }
          : { format: "jpeg", quality, fromSurface: true };

      if (params.fullPage) {
        const metrics = await chrome.debugger.sendCommand(
          { tabId },
          "Page.getLayoutMetrics"
        );
        const contentSize = metrics.cssContentSize || metrics.contentSize;
        if (contentSize) {
          captureParams.clip = {
            x: 0,
            y: 0,
            width: contentSize.width,
            height: Math.min(contentSize.height, 8000),
            scale: 1,
          };
          captureParams.captureBeyondViewport = true;
        }
      }

      const shot = await chrome.debugger.sendCommand(
        { tabId },
        "Page.captureScreenshot",
        captureParams
      );

      if (format === "png") {
        return {
          tabId,
          title: tab.title,
          url: tab.url,
          mimeType: "image/png",
          data: shot.data,
        };
      }

      const resized = await resizeBase64Image(
        shot.data,
        "image/jpeg",
        maxWidth,
        quality
      );
      return {
        tabId,
        title: tab.title,
        url: tab.url,
        mimeType: resized.mimeType,
        width: resized.width,
        height: resized.height,
        data: resized.data,
      };
    }

    case "click":
      return performClick(tabId, params);

    case "type":
      return performType(tabId, params);

    case "press_key": {
      await dispatchKeyCombo(tabId, params.key);
      await waitForPageCondition(tabId, { idleMs: 250, timeoutMs: 1000 }).catch(
        () => {}
      );
      return { tabId, key: params.key };
    }

    case "scroll":
      return performScroll(tabId, params);

    case "wait_for":
      return { tabId, ...(await waitForPageCondition(tabId, params)) };

    case "batch": {
      const steps = Array.isArray(params.steps) ? params.steps : [];
      if (!steps.length) throw new Error("batch requires a non-empty steps array");
      const results = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i] || {};
        const stepAction = step.action;
        try {
          if (stepAction === "click") {
            results.push(await performClick(tabId, step));
          } else if (stepAction === "type") {
            results.push(await performType(tabId, step));
          } else if (stepAction === "press_key") {
            await dispatchKeyCombo(tabId, step.key);
            results.push({ key: step.key });
          } else if (stepAction === "scroll") {
            results.push(await performScroll(tabId, step));
          } else if (stepAction === "wait_for") {
            results.push(await waitForPageCondition(tabId, step));
          } else if (stepAction === "navigate") {
            await navigateAndWait(tabId, step.url, step.timeoutMs || 20000);
            results.push({ navigated: step.url });
          } else {
            throw new Error(`Unsupported batch step action: ${stepAction}`);
          }
        } catch (err) {
          throw new Error(
            `Batch failed at step ${i} (${stepAction}): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
      const tab = await chrome.tabs.get(tabId);
      const out = {
        tabId,
        title: tab.title,
        url: tab.url,
        stepsCompleted: results.length,
      };
      if (params.returnSnapshot !== false) {
        out.snapshot = await takeCompactSnapshot(tabId, {
          query: params.snapshotQuery || "",
          diff: params.diff !== false,
        });
      }
      if (params.includePreview !== false) {
        try {
          out.preview = await capturePreviewFrame(tabId, 900, 60);
        } catch {}
      }
      return out;
    }

    case "evaluate": {
      const value = await evalInTab(tabId, params.expression);
      return { tabId, value };
    }

    case "cdp": {
      await ensureAttached(tabId);
      const res = await chrome.debugger.sendCommand(
        { tabId },
        params.method,
        params.params || {}
      );
      return { tabId, method: params.method, result: res };
    }

    default:
      throw new Error(`Unknown action: ${action}`);
  }
}

async function executeAppAction(action, params) {
  switch (action) {
    case "app_get_view": {
      const allTabs = await chrome.tabs.query({});
      const { owned } = await getAntigravityOwnedTabIds(allTabs);
      const ownedTabs = allTabs.filter(
        (t) => owned.has(t.id) && isInspectableUrl(t.url)
      );

      let targetTabId = params.tabId;
      if (typeof targetTabId === "number") {
        const chosen = allTabs.find((t) => t.id === targetTabId);
        if (!chosen || !isInspectableUrl(chosen.url)) {
          targetTabId = undefined;
        }
      }

      if (typeof targetTabId !== "number") {
        const recentOwned = [...controlledTabs]
          .reverse()
          .map((id) => ownedTabs.find((t) => t.id === id))
          .find(Boolean);
        const picked =
          recentOwned ||
          ownedTabs.find((t) => t.active) ||
          ownedTabs[0];
        if (!picked) {
          return {
            pausedByUser,
            activeTabId: null,
            tabs: [],
            frame: null,
            message: "Belum ada tab yang dikendalikan AI Agent.",
          };
        }
        targetTabId = picked.id;
      }

      if (typeof targetTabId === "number") {
        const st = await evalInTab(
          targetTabId,
          "({ took: Boolean(window.__agyUserTakeControl), resumed: Boolean(window.__agyUserResumed) })"
        ).catch(() => null);
        if (st?.resumed && !st?.took && pausedByUser) {
          await evalInTab(targetTabId, "window.__agyUserResumed = false;").catch(() => {});
          pausedByUser = false;
          updateBadge();
          await ensureTabInAntigravityGroup(targetTabId, "done");
        } else if (st?.took && !pausedByUser) {
          pausedByUser = true;
          updateBadge();
          await ensureTabInAntigravityGroup(targetTabId, "paused");
        }
      }

      let frame = null;
      try {
        frame = await withTabLock(targetTabId, () =>
          capturePreviewFrame(targetTabId, 960, 65)
        );
      } catch {}

      const visibleTabs = allTabs
        .filter((t) => owned.has(t.id) || t.id === targetTabId)
        .filter((t) => isInspectableUrl(t.url) || t.id === targetTabId)
        .slice(0, 20)
        .map((t) => ({
          tabId: t.id,
          title: t.title || "Tab",
          url: t.url || "",
          active: t.id === targetTabId,
        }));

      return {
        pausedByUser,
        activeTabId: targetTabId,
        tabs: visibleTabs,
        frame,
      };
    }

    case "app_user_input": {
      const tabId = await resolveTabId(params.tabId);
      return withTabLock(tabId, async () => {
        await ensureAttached(tabId);
        const type = params.type;
        if (type === "click") {
          const x = Number(params.x);
          const y = Number(params.y);
          const button = params.button || "left";
          const clickCount = params.clickCount || 1;
          await chrome.debugger.sendCommand(
            { tabId },
            "Input.dispatchMouseEvent",
            { type: "mouseMoved", x, y }
          );
          await chrome.debugger.sendCommand(
            { tabId },
            "Input.dispatchMouseEvent",
            { type: "mousePressed", x, y, button, clickCount }
          );
          await chrome.debugger.sendCommand(
            { tabId },
            "Input.dispatchMouseEvent",
            { type: "mouseReleased", x, y, button, clickCount }
          );
        } else if (type === "wheel") {
          await chrome.debugger.sendCommand(
            { tabId },
            "Input.dispatchMouseEvent",
            {
              type: "mouseWheel",
              x: Number(params.x || 200),
              y: Number(params.y || 200),
              deltaX: Number(params.deltaX || 0),
              deltaY: Number(params.deltaY || 0),
            }
          );
        } else if (type === "text" && params.text) {
          await chrome.debugger.sendCommand({ tabId }, "Input.insertText", {
            text: params.text,
          });
        } else if (type === "key" && params.key) {
          await dispatchKeyCombo(tabId, params.key);
        } else {
          throw new Error(`Unsupported app_user_input type: ${type}`);
        }
        return { ok: true, tabId };
      });
    }

    case "app_focus_tab": {
      const tabId = await resolveTabId(params.tabId);
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (tab?.windowId != null) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return { ok: true, tabId };
    }

    case "app_set_control": {
      pausedByUser = Boolean(params.paused);
      updateBadge();
      const tabId =
        typeof params.tabId === "number"
          ? params.tabId
          : await resolveTabId().catch(() => null);
      if (typeof tabId === "number") {
        if (!pausedByUser) {
          await evalInTab(
            tabId,
            "window.__agyUserTakeControl = false; window.__agyUserResumed = false;"
          ).catch(() => {});
        } else {
          await evalInTab(
            tabId,
            "window.__agyUserTakeControl = true; window.__agyUserResumed = false;"
          ).catch(() => {});
        }
        await ensureTabInAntigravityGroup(
          tabId,
          pausedByUser ? "paused" : "done"
        );
        await updateOverlay(
          tabId,
          pausedByUser ? "paused" : "done",
          pausedByUser ? "You're in control" : "Kendali dikembalikan ke AI Agent"
        );
      }
      return { pausedByUser };
    }

    default:
      throw new Error(`Unknown app action: ${action}`);
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    if (msg.type === "get_state") {
      const tabs = await Promise.all(
        [...attachedTabs].map(async (id) => {
          try {
            const t = await chrome.tabs.get(id);
            return { tabId: id, title: t.title, url: t.url };
          } catch {
            return { tabId: id, title: "Closed", url: "" };
          }
        })
      );
      sendResponse({
        version: VERSION,
        enabled,
        pausedByUser,
        port,
        connected: !!(ws && ws.readyState === WebSocket.OPEN),
        attachedTabs: tabs,
      });
    } else if (msg.type === "set_enabled") {
      enabled = !!msg.enabled;
      await chrome.storage.local.set({ enabled });
      if (!enabled) {
        cleanupSocket();
        await detachAllTabs();
      } else {
        connectWebSocket();
      }
      updateBadge();
      sendResponse({ ok: true });
    } else if (msg.type === "set_paused") {
      pausedByUser = !!msg.paused;
      updateBadge();
      sendResponse({ ok: true, pausedByUser });
    } else if (msg.type === "set_port") {
      port = Number(msg.port) || DEFAULT_PORT;
      await chrome.storage.local.set({ port });
      cleanupSocket();
      if (enabled) connectWebSocket();
      sendResponse({ ok: true });
    } else if (msg.type === "detach_tab") {
      try {
        await chrome.debugger.detach({ tabId: msg.tabId });
      } catch {}
      attachedTabs.delete(msg.tabId);
      sendResponse({ ok: true });
    } else if (msg.type === "detach_all") {
      await detachAllTabs();
      sendResponse({ ok: true });
    }
  })();
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM && enabled) {
    connectWebSocket();
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 });
  await loadSettings();
  updateBadge();
  if (enabled) connectWebSocket();
});

chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 });
  await loadSettings();
  updateBadge();
  if (enabled) connectWebSocket();
});

(async () => {
  await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.4 });
  await loadSettings();
  updateBadge();
  if (enabled) connectWebSocket();
})();
