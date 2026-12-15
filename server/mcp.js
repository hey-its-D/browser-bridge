// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import WebSocket from "ws";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.BRAVE_BRIDGE_PORT || 19222);
const STATUS_URL = `http://127.0.0.1:${PORT}/status`;
const TOKEN_PATH = path.join(__dirname, ".bridge-token");
const UI_HTML_PATH = path.join(__dirname, "ui", "dist", "browser-app.html");
const UI_URI = "ui://browser-bridge/browser.html";

const INLINE_CARD_META = { ui: { resourceUri: UI_URI } };
const PANE_META = {
  ui: { resourceUri: UI_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      {
        type: "aux_pane",
        title: "Browser Bridge",
        hideFloatingComposer: true,
      },
    ],
  },
};
const APP_ONLY_META = { ui: { visibility: ["app"] } };

function readToken() {
  if (process.env.BRAVE_BRIDGE_TOKEN) {
    return process.env.BRAVE_BRIDGE_TOKEN.trim();
  }
  try {
    return fs.readFileSync(TOKEN_PATH, "utf8").trim();
  } catch {
    return "";
  }
}

function checkHubAlive() {
  return new Promise((resolve) => {
    const req = http.get(STATUS_URL, { timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function ensureHubRunning() {
  if (await checkHubAlive()) return;
  const hubPath = path.join(__dirname, "hub.js");
  const child = spawn(process.execPath, [hubPath], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, BRAVE_BRIDGE_PORT: String(PORT) },
  });
  child.unref();

  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 120));
    if (await checkHubAlive()) return;
  }
  throw new Error(`Failed to start Brave Bridge hub on port ${PORT}`);
}

class HubClient {
  constructor() {
    this.ws = null;
    this.pending = new Map();
    this.nextId = 1;
    this.connecting = null;
  }

  async connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      await ensureHubRunning();
      const token = readToken();
      const wsUrl = `ws://127.0.0.1:${PORT}/client?token=${encodeURIComponent(token)}`;
      await new Promise((resolve, reject) => {
        const ws = new WebSocket(wsUrl);
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error("Timed out connecting to Brave Bridge hub"));
        }, 5000);

        ws.on("open", () => {
          clearTimeout(timer);
          this.ws = ws;
          resolve();
        });
        ws.on("error", (err) => {
          clearTimeout(timer);
          reject(err);
        });
        ws.on("message", (data) => {
          let msg;
          try {
            msg = JSON.parse(data.toString());
          } catch {
            return;
          }
          if (msg.id && this.pending.has(String(msg.id))) {
            const { resolve: res, reject: rej, timer: t } = this.pending.get(
              String(msg.id)
            );
            clearTimeout(t);
            this.pending.delete(String(msg.id));
            if (msg.ok) res(msg.result);
            else rej(new Error(msg.error || "Unknown extension error"));
          }
        });
        ws.on("close", () => {
          if (this.ws === ws) this.ws = null;
          for (const [id, entry] of this.pending.entries()) {
            clearTimeout(entry.timer);
            entry.reject(new Error("Disconnected from Brave Bridge hub"));
            this.pending.delete(id);
          }
        });
      });
    })();

    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  async request(action, params = {}, timeoutMs = 35000) {
    await this.connect();
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Action '${action}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, action, params }));
    });
  }
}

const hub = new HubClient();

const TOOLS = [
  {
    name: "status",
    description:
      "Check connection status of the Brave Bridge hub and whether the Brave browser extension is connected.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_tabs",
    description:
      "List all open tabs in Brave (tabId, title, url, active, windowId, attached).",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "open_tab",
    description: "Open a new tab in Brave with the given URL and optionally focus it.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to open" },
        active: { type: "boolean", description: "Focus the new tab (default: true)" },
      },
      required: ["url"],
    },
    _meta: INLINE_CARD_META,
  },
  {
    name: "navigate",
    description:
      "Navigate a Brave tab to a URL and wait for load + settle. Optionally return a compact snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Destination URL" },
        tabId: { type: "number", description: "Optional target tab ID" },
        returnSnapshot: { type: "boolean", description: "Include compact snapshot after load" },
      },
      required: ["url"],
    },
    _meta: INLINE_CARD_META,
  },
  {
    name: "close_tab",
    description: "Close a Brave tab by its tabId.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number", description: "Tab ID to close" } },
      required: ["tabId"],
    },
  },
  {
    name: "snapshot",
    description:
      "Fast compact page snapshot via CDP: returns viewport-first interactive elements with short refs (e1, e2...) for click/type/batch. Supports diff mode.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        query: { type: "string", description: "Optional filter substring on element label/role/href" },
        maxElements: { type: "number", description: "Max elements returned (default: 80)" },
        diff: { type: "boolean", description: "Return only added/removed element lines vs previous snapshot on same URL (default: false)" },
        includeText: { type: "boolean", description: "Include visible page text excerpt (default: false)" },
        includeAccessibilityTree: { type: "boolean", description: "Include condensed AX nodes (default: false)" },
      },
    },
  },
  {
    name: "batch",
    description:
      "Execute multiple browser actions locally in one turn (click, type, press_key, scroll, wait_for, navigate) and return the resulting compact snapshot/diff + preview card.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        steps: {
          type: "array",
          description: "Ordered list of step objects, each with { action: 'click'|'type'|'press_key'|'scroll'|'wait_for'|'navigate', ... }",
          items: { type: "object" },
        },
        returnSnapshot: { type: "boolean", description: "Return final snapshot (default: true)" },
        diff: { type: "boolean", description: "Return diff vs previous snapshot on same URL (default: true)" },
        snapshotQuery: { type: "string", description: "Optional filter for final snapshot" },
      },
      required: ["steps"],
    },
    _meta: INLINE_CARD_META,
  },
  {
    name: "wait_for",
    description:
      "Wait using MutationObserver and CDP Network/Lifecycle events for text, CSS selector, URL substring, networkIdle, or DOM idle settle.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        text: { type: "string", description: "Wait until visible body text includes this string" },
        selector: { type: "string", description: "Wait until CSS selector exists" },
        urlContains: { type: "string", description: "Wait until URL contains this string" },
        networkIdle: { type: "boolean", description: "Wait until CDP Network inflight requests settle (default: false)" },
        idleMs: { type: "number", description: "DOM/network quiet duration in ms (default: 350)" },
        timeoutMs: { type: "number", description: "Max wait in ms (default: 15000)" },
      },
    },
  },
  {
    name: "screenshot",
    description:
      "Capture a compressed JPEG screenshot (default) or PNG of a Brave tab and render preview card.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        fullPage: { type: "boolean", description: "Capture full scrollable page (default: false)" },
        format: { type: "string", enum: ["jpeg", "png"], description: "Image format (default: jpeg)" },
        quality: { type: "number", description: "JPEG quality 1-100 (default: 70)" },
        maxWidth: { type: "number", description: "Max width in px (default: 1280)" },
      },
    },
    _meta: INLINE_CARD_META,
  },
  {
    name: "click",
    description:
      "Click (or hover/right-click/double-click) an element by snapshot ref (e.g. 'e12'), CSS selector, or (x, y) using CDP with smooth cursor overlay.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        ref: { type: "string", description: "Snapshot element ref (e.g. 'e12')" },
        selector: { type: "string", description: "CSS selector" },
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default: left)" },
        clickCount: { type: "number", description: "1 for single, 2 for double click" },
        hoverOnly: { type: "boolean", description: "Move cursor without clicking" },
        modifiers: { type: "object", description: "{ alt, ctrl, meta, shift }" },
        returnSnapshot: { type: "boolean", description: "Include compact snapshot after action" },
      },
    },
  },
  {
    name: "type",
    description:
      "Type text into an element (by ref or selector) or focused element using CDP Input.insertText, with React-safe Ctrl+A + Backspace clearing.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        ref: { type: "string", description: "Snapshot element ref" },
        selector: { type: "string", description: "Optional CSS selector" },
        text: { type: "string", description: "Text to type" },
        clear: { type: "boolean", description: "Clear existing text first (default: false)" },
        pressEnter: { type: "boolean", description: "Press Enter after typing (default: false)" },
        returnSnapshot: { type: "boolean", description: "Include compact snapshot after typing" },
      },
      required: ["text"],
    },
  },
  {
    name: "press_key",
    description:
      "Press a keyboard key or combo via CDP (e.g. 'Enter', 'Tab', 'Escape', 'Ctrl+A', 'ArrowDown').",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        key: { type: "string", description: "Key or combo name" },
      },
      required: ["key"],
    },
  },
  {
    name: "scroll",
    description:
      "Scroll the page or a scrollable container via CDP mouseWheel (or jump to top/bottom).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        ref: { type: "string", description: "Optional element ref to scroll over" },
        selector: { type: "string", description: "Optional CSS selector to scroll over" },
        dx: { type: "number", description: "Horizontal delta (default: 0)" },
        dy: { type: "number", description: "Vertical delta (default: 500)" },
        to: { type: "string", enum: ["top", "bottom"], description: "Jump directly to top or bottom" },
      },
    },
  },
  {
    name: "evaluate",
    description:
      "Execute JavaScript in the page context via CDP Runtime.evaluate.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        expression: { type: "string", description: "JavaScript expression or IIFE" },
      },
      required: ["expression"],
    },
  },
  {
    name: "download",
    description:
      "Download a file/image URL via Brave's download manager and return the saved local path.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Download URL" },
        filename: { type: "string", description: "Optional subpath inside Downloads" },
        wait: { type: "boolean", description: "Wait for completion (default: true)" },
      },
      required: ["url"],
    },
  },
  {
    name: "cdp",
    description: "Send a raw CDP command to a Brave tab.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
        method: { type: "string", description: "CDP method name" },
        params: { type: "object", description: "CDP parameters" },
      },
      required: ["method"],
    },
  },
  {
    name: "open_preview",
    description:
      "Open or refresh the interactive Browser Bridge live preview in the AI Agent Side Pane with tab switcher and Take Control.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number", description: "Optional target tab ID" },
      },
    },
    _meta: PANE_META,
  },
  // App-only tools (hidden from model, callable only by the MCP App iframe)
  {
    name: "app_get_view",
    description: "App-only: fetch current live viewport frame and open Brave tabs.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "app_user_input",
    description: "App-only: dispatch user click/wheel/text/key from preview to Brave.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "number" },
        type: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        button: { type: "string" },
        clickCount: { type: "number" },
        deltaX: { type: "number" },
        deltaY: { type: "number" },
        text: { type: "string" },
        key: { type: "string" },
      },
      required: ["type"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "app_focus_tab",
    description: "App-only: activate tab and focus Brave window.",
    inputSchema: {
      type: "object",
      properties: { tabId: { type: "number" } },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: "app_set_control",
    description: "App-only: toggle user Take Control / Give Control Back pause state.",
    inputSchema: {
      type: "object",
      properties: {
        paused: { type: "boolean" },
        tabId: { type: "number" },
      },
      required: ["paused"],
    },
    _meta: APP_ONLY_META,
  },
];

const server = new Server(
  {
    name: "browser-bridge",
    version: "2.1.8",
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
    instructions:
      "Fast Chromium browser loop: 1) Call snapshot (supports diff:true) to get compact refs (e1, e2...). 2) Use batch to run deterministic sequences (click/type/press_key/wait_for) in a single turn. 3) Use wait_for (supports networkIdle:true) instead of polling snapshot. 4) Avoid screenshot unless visual layout verification is needed.",
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: UI_URI,
      name: "Browser Bridge Preview",
      mimeType: "text/html;profile=mcp-app",
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== UI_URI) {
    throw new Error(`Unknown resource: ${request.params.uri}`);
  }
  const html = fs.readFileSync(UI_HTML_PATH, "utf8");
  return {
    contents: [
      {
        uri: UI_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;
  try {
    if (name === "status") {
      const result = await hub.request("hub_status", {});
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    }

    if (name === "open_preview") {
      const view = await hub.request("app_get_view", args, 35000);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              activeTabId: view.activeTabId,
              pausedByUser: view.pausedByUser,
              url: view.frame?.url,
              title: view.frame?.title,
            }),
          },
        ],
        structuredContent: {
          mode: "pane",
          status: view.pausedByUser ? "User in control" : "Completed",
          ...view,
        },
      };
    }

    if (name.startsWith("app_")) {
      const result = await hub.request(name, args, 25000);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: result,
      };
    }

    const timeout =
      name === "download" || name === "navigate" || name === "batch"
        ? 60000
        : 35000;
    const result = await hub.request(name, args, timeout);

    if (name === "screenshot" && result?.data) {
      return {
        content: [
          {
            type: "image",
            data: result.data,
            mimeType: result.mimeType || "image/jpeg",
          },
          {
            type: "text",
            text: `Screenshot tab ${result.tabId} (${result.url})`,
          },
        ],
        structuredContent: {
          mode: "card",
          status: "Completed",
          tabId: result.tabId,
          url: result.url,
          title: result.title,
          preview: {
            data: result.data,
            mimeType: result.mimeType || "image/jpeg",
            width: result.width,
            height: result.height,
          },
        },
      };
    }

    if (
      (name === "batch" || name === "navigate" || name === "open_tab") &&
      result &&
      typeof result === "object"
    ) {
      const { preview, ...modelPayload } = result;
      const out = {
        content: [{ type: "text", text: JSON.stringify(modelPayload) }],
      };
      if (preview?.data) {
        out.structuredContent = {
          mode: "card",
          status: "Completed",
          tabId: result.tabId,
          url: result.url,
          title: result.title,
          preview,
        };
      }
      return out;
    }

    return {
      content: [
        {
          type: "text",
          text: typeof result === "string" ? result : JSON.stringify(result),
        },
      ],
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      isError: true,
      content: [{ type: "text", text: msg }],
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
