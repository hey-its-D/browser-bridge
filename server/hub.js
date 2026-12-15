// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1";
const PORT = Number(process.env.BRAVE_BRIDGE_PORT || 19222);
const VERSION = "2.1.8";
const TOKEN_PATH = path.join(__dirname, ".bridge-token");
const RECONNECT_WAIT_MS = 5000;

function loadOrCreateToken() {
  if (process.env.BRAVE_BRIDGE_TOKEN) {
    return process.env.BRAVE_BRIDGE_TOKEN.trim();
  }
  try {
    const existing = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {}
  const fresh = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(TOKEN_PATH, `${fresh}\n`, { encoding: "utf8", mode: 0o600 });
  return fresh;
}

const AUTH_TOKEN = loadOrCreateToken();

let extensionSocket = null;
const clients = new Map(); // clientId -> WebSocket
const pendingForExtension = []; // queued { clientId, msg, timer }
let nextClientId = 1;

function isExtensionOpen() {
  return extensionSocket !== null && extensionSocket.readyState === WebSocket.OPEN;
}

function broadcastExtensionStatus() {
  const connected = isExtensionOpen();
  const msg = JSON.stringify({ type: "extension_status", connected });
  for (const ws of clients.values()) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function flushQueuedRequests() {
  if (!isExtensionOpen()) return;
  while (pendingForExtension.length > 0) {
    const item = pendingForExtension.shift();
    clearTimeout(item.timer);
    const client = clients.get(item.clientId);
    if (!client || client.readyState !== WebSocket.OPEN) continue;
    extensionSocket.send(
      JSON.stringify({
        ...item.msg,
        id: `${item.clientId}:${item.msg.id}`,
      })
    );
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/status") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        hub: "running",
        version: VERSION,
        extensionConnected: isExtensionOpen(),
        clientCount: clients.size,
      })
    );
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

const wss = new WebSocketServer({ server });

wss.on("connection", (ws, req) => {
  const parsedUrl = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const pathname = parsedUrl.pathname;
  const token = parsedUrl.searchParams.get("token") || "";
  const origin = req.headers.origin;

  if (pathname === "/extension") {
    // Reject web pages trying to connect via CSWSH; allow MV3 extension or non-browser local clients
    if (origin && !origin.startsWith("chrome-extension://")) {
      ws.close(1008, "Origin not allowed");
      return;
    }
    if (process.env.BRAVE_BRIDGE_REQUIRE_EXT_TOKEN === "1" && token !== AUTH_TOKEN) {
      ws.close(1008, "Unauthorized");
      return;
    }

    if (extensionSocket && extensionSocket !== ws) {
      try {
        extensionSocket.close(1000, "Replaced by new extension connection");
      } catch {}
    }
    extensionSocket = ws;
    broadcastExtensionStatus();
    flushQueuedRequests();

    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (typeof msg.id === "string") {
        const sep = msg.id.indexOf(":");
        if (sep > 0) {
          const clientId = msg.id.slice(0, sep);
          const origId = msg.id.slice(sep + 1);
          const client = clients.get(clientId);
          if (client && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({ ...msg, id: origId }));
          }
        }
      }
    });

    ws.on("close", () => {
      if (extensionSocket === ws) {
        extensionSocket = null;
        broadcastExtensionStatus();
      }
    });
    return;
  }

  if (pathname === "/client") {
    // Reject any browser-originated WebSocket connection + require .bridge-token
    if (origin) {
      ws.close(1008, "Browser origin not allowed");
      return;
    }
    if (token !== AUTH_TOKEN) {
      ws.close(1008, "Invalid auth token");
      return;
    }

    const clientId = String(nextClientId++);
    clients.set(clientId, ws);

    ws.send(
      JSON.stringify({
        type: "extension_status",
        connected: isExtensionOpen(),
      })
    );

    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.action === "hub_status") {
        ws.send(
          JSON.stringify({
            id: msg.id,
            ok: true,
            result: {
              hub: "running",
              version: VERSION,
              extensionConnected: isExtensionOpen(),
              clientCount: clients.size,
            },
          })
        );
        return;
      }

      if (isExtensionOpen()) {
        extensionSocket.send(
          JSON.stringify({
            ...msg,
            id: `${clientId}:${msg.id}`,
          })
        );
        return;
      }

      // Hold request up to RECONNECT_WAIT_MS in case extension service worker is waking up
      const timer = setTimeout(() => {
        const idx = pendingForExtension.findIndex(
          (entry) => entry.clientId === clientId && entry.msg.id === msg.id
        );
        if (idx >= 0) pendingForExtension.splice(idx, 1);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              id: msg.id,
              ok: false,
              error:
                "Browser Bridge extension is not connected. Please open your Chromium browser, enable 'Browser Bridge', and make sure it is toggled ON.",
            })
          );
        }
      }, RECONNECT_WAIT_MS);

      pendingForExtension.push({ clientId, msg, timer });
    });

    ws.on("close", () => {
      clients.delete(clientId);
      for (let i = pendingForExtension.length - 1; i >= 0; i--) {
        if (pendingForExtension[i].clientId === clientId) {
          clearTimeout(pendingForExtension[i].timer);
          pendingForExtension.splice(i, 1);
        }
      }
    });
    return;
  }

  ws.close(1008, "Unknown endpoint");
});

server.listen(PORT, HOST, () => {
  if (process.send) {
    process.send({ ready: true, port: PORT, version: VERSION });
  }
});
