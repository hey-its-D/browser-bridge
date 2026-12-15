// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Browser Bridge", version: "2.1.8" }, {});
const root = document.getElementById("root");

const state = {
  mode: window.innerWidth > 460 ? "pane" : "card",
  expanded: false,
  status: "Completed",
  tabId: null,
  url: "",
  title: "",
  summary: "",
  preview: null, // { data, mimeType, width, height, viewportWidth, viewportHeight }
  tabs: [],
  pausedByUser: false,
  live: true,
  refreshTimer: null,
  busy: false,
  inputInFlight: false,
  lastStructureKey: "",
};

function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getHostname(url) {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url || "Brave";
  }
}

function globeSvg() {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18"/>
  </svg>`;
}

async function callServer(name, args = {}) {
  const caps = app.getHostCapabilities();
  if (!caps?.serverTools) return null;
  const res = await app.callServerTool({ name, arguments: args });
  return res?.structuredContent || null;
}

async function refreshView(force = false) {
  if (!force && document.hidden) return;
  if (state.busy || (state.inputInFlight && !force)) return;
  state.busy = true;
  try {
    const view = await callServer("app_get_view", {
      ...(typeof state.tabId === "number" ? { tabId: state.tabId } : {}),
    });
    if (!view) return;
    state.pausedByUser = Boolean(view.pausedByUser);
    state.tabs = Array.isArray(view.tabs) ? view.tabs : [];
    if (view.frame) {
      state.tabId = view.frame.tabId;
      state.url = view.frame.url || state.url;
      state.title = view.frame.title || state.title;
      state.preview = {
        data: view.frame.data,
        mimeType: view.frame.mimeType || "image/jpeg",
        width: view.frame.width || 960,
        height: view.frame.height || 540,
        viewportWidth: view.frame.viewportWidth || view.frame.width || 960,
        viewportHeight: view.frame.viewportHeight || view.frame.height || 540,
        cached: Boolean(view.frame.cached),
      };
    } else {
      state.preview = null;
      state.tabId = view.activeTabId ?? null;
      state.summary =
        view.message || "Belum ada tab yang dikendalikan AI Agent.";
    }
    state.status = state.pausedByUser ? "User in control" : "Completed";
    render();
  } catch {
    // Ignore transient poll errors
  } finally {
    state.busy = false;
  }
}

function syncLivePolling() {
  if (state.refreshTimer) {
    clearInterval(state.refreshTimer);
    state.refreshTimer = null;
  }
  if (state.live) {
    const interval = state.pausedByUser
      ? 650
      : state.mode === "card" && !state.expanded
        ? 1400
        : 1200;
    state.refreshTimer = setInterval(() => refreshView(false), interval);
  }
}

async function toggleControl() {
  const nextPaused = !state.pausedByUser;
  const res = await callServer("app_set_control", {
    paused: nextPaused,
    ...(typeof state.tabId === "number" ? { tabId: state.tabId } : {}),
  });
  if (res) {
    state.pausedByUser = Boolean(res.pausedByUser);
    state.status = state.pausedByUser ? "User in control" : "Completed";
    state.lastStructureKey = "";
    syncLivePolling();
    render();
  }
}

async function focusBrave() {
  if (typeof state.tabId !== "number") return;
  await callServer("app_focus_tab", { tabId: state.tabId });
}

function mapViewportCoords(imgEl, clientX, clientY) {
  const rect = imgEl.getBoundingClientRect();
  const vpW = state.preview?.viewportWidth || state.preview?.width || rect.width;
  const vpH = state.preview?.viewportHeight || state.preview?.height || rect.height;
  const relX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const relY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return {
    x: Math.round(relX * vpW),
    y: Math.round(relY * vpH),
  };
}

function bindInteractiveViewport(imgEl) {
  if (!imgEl || imgEl.dataset.agyBound === "1") return;
  imgEl.dataset.agyBound = "1";
  imgEl.tabIndex = 0;

  let wheelTimer = null;
  let wheelAccX = 0;
  let wheelAccY = 0;
  let wheelLastPos = { x: 200, y: 200 };

  imgEl.addEventListener("click", async (e) => {
    if (!state.pausedByUser || typeof state.tabId !== "number") return;
    imgEl.focus();
    const { x, y } = mapViewportCoords(imgEl, e.clientX, e.clientY);
    state.inputInFlight = true;
    try {
      await callServer("app_user_input", {
        tabId: state.tabId,
        type: "click",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    } finally {
      state.inputInFlight = false;
    }
    setTimeout(() => refreshView(true), 140);
  });

  imgEl.addEventListener(
    "wheel",
    (e) => {
      if (!state.pausedByUser || typeof state.tabId !== "number") return;
      e.preventDefault();
      wheelLastPos = mapViewportCoords(imgEl, e.clientX, e.clientY);
      wheelAccX += e.deltaX;
      wheelAccY += e.deltaY;
      if (wheelTimer) return;
      wheelTimer = setTimeout(async () => {
        wheelTimer = null;
        const dx = Math.round(wheelAccX);
        const dy = Math.round(wheelAccY);
        wheelAccX = 0;
        wheelAccY = 0;
        if (!dx && !dy) return;
        state.inputInFlight = true;
        try {
          await callServer("app_user_input", {
            tabId: state.tabId,
            type: "wheel",
            x: wheelLastPos.x,
            y: wheelLastPos.y,
            deltaX: dx,
            deltaY: dy,
          });
        } finally {
          state.inputInFlight = false;
        }
        setTimeout(() => refreshView(true), 140);
      }, 60);
    },
    { passive: false }
  );

  imgEl.addEventListener("keydown", async (e) => {
    if (!state.pausedByUser || typeof state.tabId !== "number") return;
    e.preventDefault();
    state.inputInFlight = true;
    try {
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        await callServer("app_user_input", {
          tabId: state.tabId,
          type: "text",
          text: e.key,
        });
      } else {
        const prefix = [
          e.ctrlKey ? "Ctrl" : "",
          e.altKey ? "Alt" : "",
          e.shiftKey ? "Shift" : "",
          e.metaKey ? "Meta" : "",
        ]
          .filter(Boolean)
          .join("+");
        const combo = prefix ? `${prefix}+${e.key}` : e.key;
        await callServer("app_user_input", {
          tabId: state.tabId,
          type: "key",
          key: combo,
        });
      }
    } finally {
      state.inputInFlight = false;
    }
    setTimeout(() => refreshView(true), 140);
  });
}

function getCardStructureKey() {
  return `card:${state.expanded}:${state.pausedByUser}:${state.status}:${state.live}:${Boolean(state.preview?.data)}`;
}

function updateCardFrameOnly() {
  const imgEl = document.getElementById("previewImg");
  if (imgEl && state.preview?.data) {
    imgEl.src = `data:${state.preview.mimeType || "image/jpeg"};base64,${state.preview.data}`;
  }
  const subEl = document.getElementById("cardSub");
  if (subEl) {
    const subtitle = state.pausedByUser ? "User in control" : state.status || "Completed";
    subEl.textContent = `${subtitle}${state.url ? ` · ${getHostname(state.url)}` : ""}`;
  }
}

function openCardPreview() {
  if (!state.expanded) {
    callServer(
      "open_preview",
      typeof state.tabId === "number" ? { tabId: state.tabId } : {}
    ).catch(() => {});
    state.expanded = true;
    state.lastStructureKey = "";
    refreshView(true);
    syncLivePolling();
    render();
  } else {
    state.expanded = false;
    state.lastStructureKey = "";
    syncLivePolling();
    render();
  }
}

function renderCard() {
  const nextKey = getCardStructureKey();
  if (state.lastStructureKey === nextKey && document.getElementById("cardRoot")) {
    updateCardFrameOnly();
    return;
  }
  state.lastStructureKey = nextKey;

  const imgSrc = state.preview?.data
    ? `data:${state.preview.mimeType || "image/jpeg"};base64,${state.preview.data}`
    : "";
  const badgeClass =
    state.status === "Error"
      ? "error"
      : state.pausedByUser
        ? "paused"
        : "";
  const subtitle = state.pausedByUser
    ? "User in control"
    : state.status || "Completed";

  root.innerHTML = `
    <div class="card ${state.expanded ? "expanded" : ""}" id="cardRoot">
      <div class="card-header">
        <div class="globe-badge ${badgeClass}">${globeSvg()}</div>
        <div class="card-meta">
          <div class="card-title">Browser</div>
          <div class="card-status" id="cardSub">${esc(subtitle)}${state.url ? ` · ${esc(getHostname(state.url))}` : ""}</div>
        </div>
        <span class="btn btn-live ${state.live ? "on" : ""}" style="pointer-events:none;font-size:11px;padding:3px 8px;">${state.live ? "● Live" : "Paused"}</span>
      </div>
      ${
        imgSrc
          ? `<div class="thumb-wrap" id="thumbWrap">
               <img id="previewImg" class="${state.pausedByUser ? "interactive" : ""}" src="${imgSrc}" alt="Browser preview" />
             </div>`
          : `<div class="empty-state">${esc(state.summary || "Waiting for browser frame...")}</div>`
      }
      <div class="card-actions ${state.expanded ? "" : "hidden"}">
        <button class="btn ${state.pausedByUser ? "btn-success" : "btn-primary"}" id="btnControl">
          ${state.pausedByUser ? "Give control back" : "Take control of the browser"}
        </button>
        <button class="btn" id="btnFocus">Focus Browser</button>
        <button class="btn" id="btnRefresh">Refresh</button>
      </div>
      <button class="btn-pill" id="btnTogglePreview">
        ${state.expanded ? "Close preview" : "Open preview"}
      </button>
    </div>
  `;

  document.getElementById("btnTogglePreview")?.addEventListener("click", openCardPreview);
  document.getElementById("thumbWrap")?.addEventListener("click", () => {
    if (!state.expanded) openCardPreview();
  });
  document.getElementById("btnControl")?.addEventListener("click", toggleControl);
  document.getElementById("btnFocus")?.addEventListener("click", focusBrave);
  document.getElementById("btnRefresh")?.addEventListener("click", () => refreshView(true));
  if (state.expanded) {
    bindInteractiveViewport(document.getElementById("previewImg"));
  }
}

function getPaneStructureKey() {
  const tabKey = state.tabs.map((t) => `${t.tabId}:${t.title}`).join("|");
  return `${state.pausedByUser}:${state.live}:${state.tabId}:${Boolean(state.preview?.data)}:${tabKey}`;
}

function updatePaneFrameOnly() {
  const imgEl = document.getElementById("previewImg");
  if (imgEl && state.preview?.data) {
    imgEl.src = `data:${state.preview.mimeType || "image/jpeg"};base64,${state.preview.data}`;
  }
  const subEl = document.getElementById("paneSub");
  if (subEl) {
    const label = state.preview?.cached ? "Background tab (cached)" : state.status;
    subEl.textContent = `${label} · ${getHostname(state.url)}`;
  }
}

function renderPane() {
  const nextKey = getPaneStructureKey();
  if (
    state.lastStructureKey === nextKey &&
    document.getElementById("paneRoot")
  ) {
    updatePaneFrameOnly();
    return;
  }
  state.lastStructureKey = nextKey;

  const imgSrc = state.preview?.data
    ? `data:${state.preview.mimeType || "image/jpeg"};base64,${state.preview.data}`
    : "";
  const heading = state.pausedByUser
    ? "You are in control"
    : state.status === "Working..."
      ? "Agent working"
      : "Task completed";

  const paneSubText = state.preview?.cached
    ? `Background tab (cached) · ${getHostname(state.url)}`
    : `${state.status} · ${getHostname(state.url)}`;

  root.innerHTML = `
    <div class="pane" id="paneRoot">
      <div class="pane-topbar">
        <div>
          <div class="pane-status-title">${esc(heading)}</div>
          <div class="pane-status-sub" id="paneSub">${esc(paneSubText)}</div>
        </div>
        <div class="pane-controls">
          <button class="btn btn-live ${state.live ? "on" : ""}" id="btnLive">
            ${state.live ? "● Live" : "Paused"}
          </button>
          <button class="btn" id="btnRefresh">Refresh</button>
          <button class="btn" id="btnFocus">Focus Browser</button>
          <button class="btn ${state.pausedByUser ? "btn-success" : "btn-primary"}" id="btnControl">
            ${state.pausedByUser ? "Give control back" : "Take control of the browser"}
          </button>
        </div>
      </div>
      <div class="tab-strip" id="tabStrip">
        ${state.tabs
          .map(
            (t) =>
              `<button class="tab-chip ${t.tabId === state.tabId ? "active" : ""}" data-tab="${t.tabId}" title="${esc(t.url)}">${esc(t.title || t.url || "Tab")}</button>`
          )
          .join("")}
      </div>
      <div class="viewport-stage">
        ${
          imgSrc
            ? `<img id="previewImg" class="viewport-frame ${state.pausedByUser ? "interactive" : ""}" src="${imgSrc}" alt="Live browser viewport" />`
            : `<div class="empty-state">${esc(state.summary || "Belum ada tab yang dikendalikan AI Agent.")}</div>`
        }
      </div>
      ${
        state.pausedByUser
          ? `<div class="control-hint">Interactive mode: click, scroll, or type directly here</div>`
          : ""
      }
    </div>
  `;

  document.getElementById("btnControl")?.addEventListener("click", toggleControl);
  document.getElementById("btnFocus")?.addEventListener("click", focusBrave);
  document.getElementById("btnRefresh")?.addEventListener("click", () => refreshView(true));
  document.getElementById("btnLive")?.addEventListener("click", () => {
    state.live = !state.live;
    state.lastStructureKey = "";
    syncLivePolling();
    render();
  });
  document.querySelectorAll(".tab-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const id = Number(chip.getAttribute("data-tab"));
      if (!Number.isNaN(id)) {
        state.tabId = id;
        state.lastStructureKey = "";
        refreshView(true);
      }
    });
  });
  bindInteractiveViewport(document.getElementById("previewImg"));
}

function render() {
  if (state.mode === "pane") renderPane();
  else renderCard();
}

function applyStructuredPayload(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.mode) state.mode = payload.mode;
  if (payload.status) state.status = payload.status;
  if (typeof payload.tabId === "number") state.tabId = payload.tabId;
  if (payload.url) state.url = payload.url;
  if (payload.title) state.title = payload.title;
  if (payload.summary) state.summary = payload.summary;
  if (typeof payload.pausedByUser === "boolean") {
    state.pausedByUser = payload.pausedByUser;
  }
  if (Array.isArray(payload.tabs)) state.tabs = payload.tabs;
  if (payload.preview?.data) state.preview = payload.preview;
  if (payload.frame?.data) {
    state.preview = payload.frame;
    if (typeof payload.frame.tabId === "number") state.tabId = payload.frame.tabId;
    if (payload.frame.url) state.url = payload.frame.url;
    if (payload.frame.title) state.title = payload.frame.title;
  }
  syncLivePolling();
  render();
}

app.ontoolinput = ({ arguments: args }) => {
  state.status = "Working...";
  if (args?.url) state.url = args.url;
  render();
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyStructuredPayload(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

(async () => {
  render();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (state.mode === "pane" && !state.preview) {
      await refreshView(true);
    } else {
      render();
    }
    syncLivePolling();
  } catch (err) {
    state.status = "Error";
    state.summary = err instanceof Error ? err.message : String(err);
    render();
  }
})();
