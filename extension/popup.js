// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

const statusDot = document.getElementById("statusDot");
const statusText = document.getElementById("statusText");
const enabledToggle = document.getElementById("enabledToggle");
const pauseBtn = document.getElementById("pauseBtn");
const portInput = document.getElementById("portInput");
const savePortBtn = document.getElementById("savePortBtn");
const detachAllBtn = document.getElementById("detachAllBtn");
const tabList = document.getElementById("tabList");

let currentPaused = false;

async function refresh() {
  const state = await chrome.runtime.sendMessage({ type: "get_state" });
  enabledToggle.checked = state.enabled;
  currentPaused = Boolean(state.pausedByUser);
  if (pauseBtn) {
    pauseBtn.textContent = currentPaused ? "Give Control Back" : "Take Control";
  }
  if (document.activeElement !== portInput) {
    portInput.value = state.port;
  }

  statusDot.className = "dot";
  if (!state.enabled) {
    statusDot.classList.add("off");
    statusText.textContent = "Paused (Access Disabled)";
  } else if (state.pausedByUser) {
    statusDot.classList.add("wait");
    statusText.textContent = "User in control (Agent paused)";
  } else if (state.connected) {
    statusDot.classList.add("on");
    statusText.textContent = `Connected to BrowserBridge Hub (:${state.port})`;
  } else {
    statusDot.classList.add("wait");
    statusText.textContent = `Waiting for BrowserBridge Hub (:${state.port})...`;
  }

  tabList.innerHTML = "";
  if (!state.attachedTabs.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No tabs currently attached.";
    tabList.appendChild(empty);
  } else {
    for (const tab of state.attachedTabs) {
      const item = document.createElement("div");
      item.className = "tab-item";

      const info = document.createElement("div");
      info.className = "tab-info";
      const title = document.createElement("div");
      title.className = "tab-title";
      title.textContent = tab.title || `Tab ${tab.tabId}`;
      const url = document.createElement("div");
      url.className = "tab-url";
      url.textContent = tab.url || "";
      info.appendChild(title);
      info.appendChild(url);

      const btn = document.createElement("button");
      btn.textContent = "Detach";
      btn.onclick = async () => {
        await chrome.runtime.sendMessage({ type: "detach_tab", tabId: tab.tabId });
        refresh();
      };

      item.appendChild(info);
      item.appendChild(btn);
      tabList.appendChild(item);
    }
  }
}

enabledToggle.addEventListener("change", async () => {
  await chrome.runtime.sendMessage({
    type: "set_enabled",
    enabled: enabledToggle.checked,
  });
  refresh();
});

pauseBtn?.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({
    type: "set_paused",
    paused: !currentPaused,
  });
  refresh();
});

savePortBtn.addEventListener("click", async () => {
  const port = Number(portInput.value);
  if (port >= 1024 && port <= 65535) {
    await chrome.runtime.sendMessage({ type: "set_port", port });
    refresh();
  }
});

detachAllBtn.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "detach_all" });
  refresh();
});

refresh();
setInterval(refresh, 2000);
