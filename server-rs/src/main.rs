// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Uwuh (hey-its-D)
// Original Open-Source Repository: https://github.com/hey-its-D/browser-bridge
// Commercial use permitted; must retain attribution, NOTICE, and open-source link.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot, Mutex, RwLock};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::Message;

const VERSION: &str = "2.1.8";
const DEFAULT_PORT: u16 = 19222;
const UI_URI: &str = "ui://browser-bridge/browser.html";
const UI_HTML: &str = include_str!("../../server/ui/dist/browser-app.html");

fn trace_mcp(msg: &str) {
    if env::var("BROWSER_BRIDGE_TRACE").is_err() {
        return;
    }
    use std::io::Write;
    let path = env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join(".mcp-trace.log")))
        .unwrap_or_else(|| PathBuf::from(".mcp-trace.log"));
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "[{}] {}", ts, msg);
    }
}

fn get_port() -> u16 {
    env::var("BRAVE_BRIDGE_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn token_path() -> PathBuf {
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join(".bridge-token");
        }
    }
    PathBuf::from(".bridge-token")
}

fn load_or_create_token() -> String {
    if let Ok(tok) = env::var("BRAVE_BRIDGE_TOKEN") {
        let trimmed = tok.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    let path = token_path();
    if let Ok(existing) = fs::read_to_string(&path) {
        let trimmed = existing.trim().to_string();
        if trimmed.len() >= 32 {
            return trimmed;
        }
    }
    let mut bytes = [0u8; 32];
    let _ = getrandom::getrandom(&mut bytes);
    let hex: String = bytes.iter().map(|b| format!("{:02x}", b)).collect();
    let _ = fs::write(&path, format!("{}\n", hex));
    hex
}

fn read_token() -> String {
    if let Ok(tok) = env::var("BRAVE_BRIDGE_TOKEN") {
        let trimmed = tok.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    fs::read_to_string(token_path())
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

// ============================================================================
// Hub Mode (--hub)
// ============================================================================

struct PendingReq {
    client_id: String,
    msg: Value,
}

struct HubState {
    token: String,
    ext_tx: RwLock<Option<mpsc::UnboundedSender<Message>>>,
    clients: RwLock<HashMap<String, mpsc::UnboundedSender<Message>>>,
    queued: Mutex<Vec<PendingReq>>,
    next_client_id: AtomicU64,
}

impl HubState {
    async fn is_ext_open(&self) -> bool {
        self.ext_tx.read().await.is_some()
    }

    async fn broadcast_status(&self) {
        let connected = self.is_ext_open().await;
        let payload = json!({ "type": "extension_status", "connected": connected }).to_string();
        let clients = self.clients.read().await;
        for tx in clients.values() {
            let _ = tx.send(Message::Text(payload.clone()));
        }
    }

    async fn flush_queue(&self) {
        let ext = self.ext_tx.read().await.clone();
        let Some(ext_tx) = ext else { return };
        let mut q = self.queued.lock().await;
        let items: Vec<PendingReq> = q.drain(..).collect();
        drop(q);

        let clients = self.clients.read().await;
        for item in items {
            if !clients.contains_key(&item.client_id) {
                continue;
            }
            let mut forwarded = item.msg;
            if let Some(orig_id) = forwarded.get("id").and_then(|v| v.as_str()).map(str::to_string) {
                forwarded["id"] = Value::String(format!("{}:{}", item.client_id, orig_id));
            }
            let _ = ext_tx.send(Message::Text(forwarded.to_string()));
        }
    }
}

fn parse_query_token(uri: &str) -> String {
    if let Some((_, qs)) = uri.split_once('?') {
        for pair in qs.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" {
                    return v.to_string();
                }
            }
        }
    }
    String::new()
}

async fn handle_hub_connection(stream: TcpStream, state: Arc<HubState>) {
    let mut peek_buf = [0u8; 512];
    let n = match stream.peek(&mut peek_buf).await {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let head = String::from_utf8_lossy(&peek_buf[..n]);
    let is_ws = head.to_ascii_lowercase().contains("upgrade: websocket");

    if !is_ws {
        let mut s = stream;
        let mut buf = [0u8; 1024];
        let _ = s.read(&mut buf).await;
        let first_line = head.lines().next().unwrap_or("");
        if first_line.starts_with("GET /status") {
            let ext_ok = state.is_ext_open().await;
            let count = state.clients.read().await.len();
            let body = json!({
                "hub": "running",
                "version": VERSION,
                "extensionConnected": ext_ok,
                "clientCount": count
            })
            .to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = s.write_all(resp.as_bytes()).await;
        } else {
            let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot found";
            let _ = s.write_all(resp.as_bytes()).await;
        }
        return;
    }

    let mut path_out = String::new();
    let expected_token = state.token.clone();
    let require_ext_token = env::var("BRAVE_BRIDGE_REQUIRE_EXT_TOKEN").ok().as_deref() == Some("1");

    let ws_stream = match tokio_tungstenite::accept_hdr_async(stream, |req: &Request, res: Response| {
        let uri = req.uri().to_string();
        let path = uri.split('?').next().unwrap_or("/");
        let tok = parse_query_token(&uri);
        let origin = req.headers().get("origin").and_then(|v| v.to_str().ok());

        if path == "/extension" {
            if let Some(orig) = origin {
                if !orig.starts_with("chrome-extension://") {
                    return Err(ErrorResponse::new(Some("Origin not allowed".to_string())));
                }
            }
            if require_ext_token && tok != expected_token {
                return Err(ErrorResponse::new(Some("Unauthorized".to_string())));
            }
            path_out = "/extension".to_string();
            Ok(res)
        } else if path == "/client" {
            if origin.is_some() {
                return Err(ErrorResponse::new(Some("Browser origin not allowed".to_string())));
            }
            if tok != expected_token {
                return Err(ErrorResponse::new(Some("Invalid auth token".to_string())));
            }
            path_out = "/client".to_string();
            Ok(res)
        } else {
            Err(ErrorResponse::new(Some("Unknown endpoint".to_string())))
        }
    })
    .await
    {
        Ok(ws) => ws,
        Err(_) => return,
    };

    let (mut ws_write, mut ws_read) = ws_stream.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    let write_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_write.send(msg).await.is_err() {
                break;
            }
        }
    });

    if path_out == "/extension" {
        {
            let mut ext = state.ext_tx.write().await;
            *ext = Some(tx.clone());
        }
        state.broadcast_status().await;
        state.flush_queue().await;

        while let Some(Ok(msg)) = ws_read.next().await {
            if let Message::Text(text) = msg {
                let Ok(val) = serde_json::from_str::<Value>(&text) else { continue };
                if val.get("type").and_then(|v| v.as_str()) == Some("ping") {
                    let _ = tx.send(Message::Text(json!({ "type": "pong" }).to_string()));
                    continue;
                }
                if let Some(full_id) = val.get("id").and_then(|v| v.as_str()) {
                    if let Some((client_id, orig_id)) = full_id.split_once(':') {
                        let clients = state.clients.read().await;
                        if let Some(ctx) = clients.get(client_id) {
                            let mut out = val.clone();
                            out["id"] = Value::String(orig_id.to_string());
                            let _ = ctx.send(Message::Text(out.to_string()));
                        }
                    }
                }
            }
        }

        {
            let mut ext = state.ext_tx.write().await;
            *ext = None;
        }
        state.broadcast_status().await;
    } else if path_out == "/client" {
        let client_id = state.next_client_id.fetch_add(1, Ordering::Relaxed).to_string();
        state.clients.write().await.insert(client_id.clone(), tx.clone());
        let connected = state.is_ext_open().await;
        let _ = tx.send(Message::Text(
            json!({ "type": "extension_status", "connected": connected }).to_string(),
        ));

        while let Some(Ok(msg)) = ws_read.next().await {
            if let Message::Text(text) = msg {
                let Ok(val) = serde_json::from_str::<Value>(&text) else { continue };
                if val.get("action").and_then(|v| v.as_str()) == Some("hub_status") {
                    let ext_ok = state.is_ext_open().await;
                    let count = state.clients.read().await.len();
                    let _ = tx.send(Message::Text(
                        json!({
                            "id": val.get("id").cloned().unwrap_or(Value::Null),
                            "ok": true,
                            "result": {
                                "hub": "running",
                                "version": VERSION,
                                "extensionConnected": ext_ok,
                                "clientCount": count
                            }
                        })
                        .to_string(),
                    ));
                    continue;
                }

                if let Some(ext_tx) = state.ext_tx.read().await.clone() {
                    let mut out = val;
                    if let Some(orig_id) = out.get("id").and_then(|v| v.as_str()).map(str::to_string) {
                        out["id"] = Value::String(format!("{}:{}", client_id, orig_id));
                    }
                    let _ = ext_tx.send(Message::Text(out.to_string()));
                } else {
                    let req_id = val.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    state.queued.lock().await.push(PendingReq {
                        client_id: client_id.clone(),
                        msg: val,
                    });
                    let st_clone = state.clone();
                    let cid_clone = client_id.clone();
                    let tx_clone = tx.clone();
                    tokio::spawn(async move {
                        tokio::time::sleep(Duration::from_secs(5)).await;
                        let mut q = st_clone.queued.lock().await;
                        if let Some(pos) = q.iter().position(|r| {
                            r.client_id == cid_clone
                                && r.msg.get("id").and_then(|v| v.as_str()) == Some(&req_id)
                        }) {
                            q.remove(pos);
                            let _ = tx_clone.send(Message::Text(
                                json!({
                                    "id": req_id,
                                    "ok": false,
                                    "error": "Browser Bridge extension is not connected. Please open your Chromium browser, enable 'Browser Bridge', and make sure it is toggled ON."
                                })
                                .to_string(),
                            ));
                        }
                    });
                }
            }
        }

        state.clients.write().await.remove(&client_id);
        let mut q = state.queued.lock().await;
        q.retain(|r| r.client_id != client_id);
    }

    drop(tx);
    let _ = write_task.await;
}

async fn run_hub() {
    let port = get_port();
    let token = load_or_create_token();
    let state = Arc::new(HubState {
        token,
        ext_tx: RwLock::new(None),
        clients: RwLock::new(HashMap::new()),
        queued: Mutex::new(Vec::new()),
        next_client_id: AtomicU64::new(1),
    });

    let listener = TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("Failed to bind Browser Bridge hub");

    loop {
        if let Ok((stream, _)) = listener.accept().await {
            let st = state.clone();
            tokio::spawn(handle_hub_connection(stream, st));
        }
    }
}

// ============================================================================
// MCP Stdio Mode (Default)
// ============================================================================

struct HubClient {
    port: u16,
    tx: Mutex<Option<mpsc::UnboundedSender<Message>>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>>,
    next_id: AtomicU64,
}

impl HubClient {
    fn new(port: u16) -> Self {
        Self {
            port,
            tx: Mutex::new(None),
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU64::new(1),
        }
    }

    async fn ensure_hub_running(&self) -> Result<(), String> {
        if TcpStream::connect(("127.0.0.1", self.port)).await.is_ok() {
            return Ok(());
        }
        let exe = env::current_exe().map_err(|e| e.to_string())?;
        let mut cmd = tokio::process::Command::new(exe);
        cmd.arg("--hub")
            .env("BRAVE_BRIDGE_PORT", self.port.to_string())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            const DETACHED_PROCESS: u32 = 0x00000008;
            cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
        }
        cmd.spawn().map_err(|e| format!("Failed to spawn hub: {}", e))?;

        for _ in 0..25 {
            tokio::time::sleep(Duration::from_millis(120)).await;
            if TcpStream::connect(("127.0.0.1", self.port)).await.is_ok() {
                return Ok(());
            }
        }
        Err(format!("Failed to start Browser Bridge hub on port {}", self.port))
    }

    async fn connect(&self) -> Result<mpsc::UnboundedSender<Message>, String> {
        if let Some(existing) = self.tx.lock().await.clone() {
            if !existing.is_closed() {
                return Ok(existing);
            }
        }
        self.ensure_hub_running().await?;
        let token = read_token();
        let url = format!("ws://127.0.0.1:{}/client?token={}", self.port, token);
        let (ws_stream, _) = tokio_tungstenite::connect_async(&url)
            .await
            .map_err(|e| format!("WebSocket connect error: {}", e))?;
        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        *self.tx.lock().await = Some(tx.clone());

        let pending = self.pending.clone();
        tokio::spawn(async move {
            while let Some(msg) = rx.recv().await {
                if write.send(msg).await.is_err() {
                    break;
                }
            }
            let mut map = pending.lock().await;
            for (_, sender) in map.drain() {
                let _ = sender.send(Err("Disconnected from Browser Bridge hub".to_string()));
            }
        });

        let pending_read = self.pending.clone();
        let tx_slot = Arc::new(Mutex::new(()));
        let _ = tx_slot;
        tokio::spawn(async move {
            while let Some(Ok(msg)) = read.next().await {
                if let Message::Text(text) = msg {
                    if let Ok(val) = serde_json::from_str::<Value>(&text) {
                        if let Some(id) = val.get("id").and_then(|v| v.as_str()) {
                            if let Some(sender) = pending_read.lock().await.remove(id) {
                                if val.get("ok").and_then(|v| v.as_bool()) == Some(true) {
                                    let _ = sender.send(Ok(val.get("result").cloned().unwrap_or(Value::Null)));
                                } else {
                                    let err = val
                                        .get("error")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("Unknown extension error")
                                        .to_string();
                                    let _ = sender.send(Err(err));
                                }
                            }
                        }
                    }
                }
            }
            let mut map = pending_read.lock().await;
            for (_, sender) in map.drain() {
                let _ = sender.send(Err("Disconnected from Browser Bridge hub".to_string()));
            }
        });

        Ok(tx)
    }

    async fn request(&self, action: &str, params: Value, timeout_ms: u64) -> Result<Value, String> {
        let tx = self.connect().await?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let (otx, orx) = oneshot::channel();
        self.pending.lock().await.insert(id.clone(), otx);

        let payload = json!({ "id": id, "action": action, "params": params }).to_string();
        if tx.send(Message::Text(payload)).is_err() {
            self.pending.lock().await.remove(&id);
            return Err("Failed to send to hub".to_string());
        }

        match tokio::time::timeout(Duration::from_millis(timeout_ms), orx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("Hub channel closed".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!("Action '{}' timed out after {}ms", action, timeout_ms))
            }
        }
    }
}

fn tools_list_json() -> Value {
    let inline_meta = json!({
        "ui": { "resourceUri": UI_URI }
    });
    let pane_meta = json!({
        "ui": { "resourceUri": UI_URI },
        "com.google.antigravity/ui": {
            "entrypoints": [{ "type": "aux_pane", "title": "Browser Bridge", "hideFloatingComposer": true }]
        }
    });
    let app_only_meta = json!({ "ui": { "visibility": ["app"] } });

    json!([
        { "name": "status", "description": "Check connection status of the Browser Bridge hub and extension.", "inputSchema": { "type": "object", "properties": {} } },
        { "name": "list_tabs", "description": "List all open tabs (tabId, title, url, active, windowId, attached, groupTitle, ownedByAgent).", "inputSchema": { "type": "object", "properties": {} } },
        { "name": "open_tab", "description": "Open a new tab with the given URL and optionally focus it.", "inputSchema": { "type": "object", "properties": { "url": { "type": "string" }, "active": { "type": "boolean" } }, "required": ["url"] }, "_meta": inline_meta },
        { "name": "navigate", "description": "Navigate a tab to a URL and wait for load + settle.", "inputSchema": { "type": "object", "properties": { "url": { "type": "string" }, "tabId": { "type": "number" }, "returnSnapshot": { "type": "boolean" } }, "required": ["url"] }, "_meta": inline_meta },
        { "name": "close_tab", "description": "Close a tab by its tabId.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" } }, "required": ["tabId"] } },
        { "name": "snapshot", "description": "Fast compact page snapshot via CDP with short refs (e1, e2...) and optional diff mode.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "query": { "type": "string" }, "maxElements": { "type": "number" }, "diff": { "type": "boolean" }, "includeText": { "type": "boolean" }, "includeAccessibilityTree": { "type": "boolean" } } } },
        { "name": "batch", "description": "Execute multiple browser actions locally in one turn and return snapshot/diff + preview card.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "steps": { "type": "array", "items": { "type": "object" } }, "returnSnapshot": { "type": "boolean" }, "diff": { "type": "boolean" }, "snapshotQuery": { "type": "string" } }, "required": ["steps"] }, "_meta": inline_meta },
        { "name": "wait_for", "description": "Wait using MutationObserver and CDP Network/Lifecycle events.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "text": { "type": "string" }, "selector": { "type": "string" }, "urlContains": { "type": "string" }, "networkIdle": { "type": "boolean" }, "idleMs": { "type": "number" }, "timeoutMs": { "type": "number" } } } },
        { "name": "screenshot", "description": "Capture a compressed JPEG screenshot (default) or PNG and render preview card.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "fullPage": { "type": "boolean" }, "format": { "type": "string", "enum": ["jpeg", "png"] }, "quality": { "type": "number" }, "maxWidth": { "type": "number" } } }, "_meta": inline_meta },
        { "name": "click", "description": "Click (or hover/right/double-click) by ref, CSS selector, or (x, y) via CDP.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "ref": { "type": "string" }, "selector": { "type": "string" }, "x": { "type": "number" }, "y": { "type": "number" }, "button": { "type": "string" }, "clickCount": { "type": "number" }, "hoverOnly": { "type": "boolean" }, "modifiers": { "type": "object" }, "returnSnapshot": { "type": "boolean" } } } },
        { "name": "type", "description": "Type text into an element or focused element via CDP Input.insertText.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "ref": { "type": "string" }, "selector": { "type": "string" }, "text": { "type": "string" }, "clear": { "type": "boolean" }, "pressEnter": { "type": "boolean" }, "returnSnapshot": { "type": "boolean" } }, "required": ["text"] } },
        { "name": "press_key", "description": "Press a keyboard key or combo via CDP (e.g. 'Enter', 'Tab', 'Ctrl+A').", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "key": { "type": "string" } }, "required": ["key"] } },
        { "name": "scroll", "description": "Scroll via CDP mouseWheel or jump to top/bottom.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "ref": { "type": "string" }, "selector": { "type": "string" }, "dx": { "type": "number" }, "dy": { "type": "number" }, "to": { "type": "string", "enum": ["top", "bottom"] } } } },
        { "name": "evaluate", "description": "Execute JavaScript in page context via CDP Runtime.evaluate.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "expression": { "type": "string" } }, "required": ["expression"] } },
        { "name": "download", "description": "Download a URL via browser download manager and return local path.", "inputSchema": { "type": "object", "properties": { "url": { "type": "string" }, "filename": { "type": "string" }, "wait": { "type": "boolean" } }, "required": ["url"] } },
        { "name": "cdp", "description": "Send a raw CDP command to a tab.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "method": { "type": "string" }, "params": { "type": "object" } }, "required": ["method"] } },
        { "name": "open_preview", "description": "Open or refresh interactive Browser Bridge live preview in the AI Agent Side Pane.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" } } }, "_meta": pane_meta },
        { "name": "app_get_view", "description": "App-only: fetch live viewport frame and controlled tabs.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" } } }, "_meta": app_only_meta },
        { "name": "app_user_input", "description": "App-only: dispatch user input from preview.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" }, "type": { "type": "string" }, "x": { "type": "number" }, "y": { "type": "number" }, "button": { "type": "string" }, "clickCount": { "type": "number" }, "deltaX": { "type": "number" }, "deltaY": { "type": "number" }, "text": { "type": "string" }, "key": { "type": "string" } }, "required": ["type"] }, "_meta": app_only_meta },
        { "name": "app_focus_tab", "description": "App-only: activate tab and focus browser window.", "inputSchema": { "type": "object", "properties": { "tabId": { "type": "number" } } }, "_meta": app_only_meta },
        { "name": "app_set_control", "description": "App-only: toggle Take Control / Give Control Back pause state.", "inputSchema": { "type": "object", "properties": { "paused": { "type": "boolean" }, "tabId": { "type": "number" } }, "required": ["paused"] }, "_meta": app_only_meta }
    ])
}

async fn handle_tool_call(hub: &HubClient, name: &str, args: Value) -> Value {
    let res: Result<Value, String> = match name {
        "status" => hub.request("hub_status", json!({}), 15000).await,
        "open_preview" => match hub.request("app_get_view", args, 35000).await {
            Ok(view) => {
                let mut sc = view.clone();
                if let Some(obj) = sc.as_object_mut() {
                    obj.insert("mode".to_string(), json!("pane"));
                    let paused = view.get("pausedByUser").and_then(|v| v.as_bool()).unwrap_or(false);
                    obj.insert("status".to_string(), json!(if paused { "User in control" } else { "Completed" }));
                }
                let text = json!({
                    "activeTabId": view.get("activeTabId"),
                    "pausedByUser": view.get("pausedByUser"),
                    "url": view.pointer("/frame/url"),
                    "title": view.pointer("/frame/title")
                })
                .to_string();
                return json!({
                    "content": [{ "type": "text", "text": text }],
                    "structuredContent": sc
                });
            }
            Err(e) => Err(e),
        },
        n if n.starts_with("app_") => match hub.request(n, args, 25000).await {
            Ok(r) => {
                return json!({
                    "content": [{ "type": "text", "text": "ok" }],
                    "structuredContent": r
                });
            }
            Err(e) => Err(e),
        },
        n => {
            let timeout = if matches!(n, "download" | "navigate" | "batch") { 60000 } else { 35000 };
            hub.request(n, args, timeout).await
        }
    };

    match res {
        Err(msg) => json!({
            "isError": true,
            "content": [{ "type": "text", "text": msg }]
        }),
        Ok(val) => {
            if name == "screenshot" && val.get("data").is_some() {
                let mime = val.get("mimeType").and_then(|v| v.as_str()).unwrap_or("image/jpeg");
                let tab_id = val.get("tabId").cloned().unwrap_or(Value::Null);
                let url = val.get("url").and_then(|v| v.as_str()).unwrap_or("");
                let title = val.get("title").cloned().unwrap_or(Value::Null);
                return json!({
                    "content": [
                        { "type": "image", "data": val["data"], "mimeType": mime },
                        { "type": "text", "text": format!("Screenshot tab {} ({})", tab_id, url) }
                    ],
                    "structuredContent": {
                        "mode": "card",
                        "status": "Completed",
                        "tabId": tab_id,
                        "url": url,
                        "title": title,
                        "preview": {
                            "data": val["data"],
                            "mimeType": mime,
                            "width": val.get("width").cloned().unwrap_or(Value::Null),
                            "height": val.get("height").cloned().unwrap_or(Value::Null)
                        }
                    }
                });
            }

            if matches!(name, "batch" | "navigate" | "open_tab") && val.is_object() {
                let mut model_val = val.clone();
                let preview = model_val.as_object_mut().and_then(|o| o.remove("preview"));
                let mut out = json!({
                    "content": [{ "type": "text", "text": model_val.to_string() }]
                });
                if let Some(prev) = preview {
                    if prev.get("data").is_some() {
                        out["structuredContent"] = json!({
                            "mode": "card",
                            "status": "Completed",
                            "tabId": val.get("tabId"),
                            "url": val.get("url"),
                            "title": val.get("title"),
                            "preview": prev
                        });
                    }
                }
                return out;
            }

            let txt = val.as_str().map(str::to_string).unwrap_or_else(|| val.to_string());
            json!({ "content": [{ "type": "text", "text": txt }] })
        }
    }
}

async fn run_mcp() {
    let hub = Arc::new(HubClient::new(get_port()));
    let stdin = BufReader::new(tokio::io::stdin());
    let stdout = Arc::new(Mutex::new(tokio::io::stdout()));
    let mut lines = stdin.lines();

    while let Ok(Some(line)) = lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(req) = serde_json::from_str::<Value>(trimmed) else { continue };
        let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
        let Some(id) = req.get("id").cloned() else {
            trace_mcp(&format!("<- notif method={}", method));
            continue;
        };
        match method.as_str() {
            "initialize" => {
                let pv = params.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
                let caps = params.get("capabilities").map(|v| v.to_string()).unwrap_or_default();
                trace_mcp(&format!("<- req id={} method=initialize protocolVersion={} caps={}", id, pv, caps));
            }
            "tools/call" => {
                let tname = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                trace_mcp(&format!("<- req id={} method=tools/call name={}", id, tname));
            }
            "resources/read" => {
                let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                trace_mcp(&format!("<- req id={} method=resources/read uri={}", id, uri));
            }
            _ => {
                trace_mcp(&format!("<- req id={} method={}", id, method));
            }
        }

        let hub_clone = hub.clone();
        let out_clone = stdout.clone();
        tokio::spawn(async move {
            let reply = match method.as_str() {
                "initialize" => {
                    let negotiated_ver = params
                        .get("protocolVersion")
                        .and_then(|v| v.as_str())
                        .unwrap_or("2025-06-18");
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "protocolVersion": negotiated_ver,
                            "capabilities": { "tools": {}, "resources": {} },
                            "serverInfo": { "name": "browser-bridge", "version": VERSION },
                            "instructions": "Fast Chromium browser loop: 1) Call snapshot (supports diff:true) for compact refs (e1, e2...). 2) Use batch to run sequences in one turn. 3) Use wait_for (supports networkIdle:true) instead of polling snapshot. 4) Call open_preview to open/focus the live Side Pane when visually driving a browser."
                        }
                    })
                }
                "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                "tools/list" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "tools": tools_list_json() }
                }),
                "resources/list" => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "resources": [{
                            "uri": UI_URI,
                            "name": "Browser Bridge Preview",
                            "mimeType": "text/html;profile=mcp-app",
                            "_meta": { "ui": { "prefersBorder": false } }
                        }]
                    }
                }),
                "resources/read" => {
                    let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
                    if uri == UI_URI {
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "contents": [{
                                    "uri": UI_URI,
                                    "mimeType": "text/html;profile=mcp-app",
                                    "text": UI_HTML,
                                    "_meta": { "ui": { "prefersBorder": false } }
                                }]
                            }
                        })
                    } else {
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32602, "message": format!("Unknown resource: {}", uri) }
                        })
                    }
                }
                "tools/call" => {
                    let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                    let result = handle_tool_call(&hub_clone, name, args).await;
                    json!({ "jsonrpc": "2.0", "id": id, "result": result })
                }
                _ => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("Method not found: {}", method) }
                }),
            };

            let serialized = format!("{}\n", reply);
            let has_sc = reply.pointer("/result/structuredContent").is_some();
            trace_mcp(&format!("-> res id={} method={} bytes={} structuredContent={}", id, method, serialized.len(), has_sc));
            let mut out = out_clone.lock().await;
            let _ = out.write_all(serialized.as_bytes()).await;
            let _ = out.flush().await;
        });
    }
}

#[tokio::main]
async fn main() {
    if env::args().any(|a| a == "--hub") {
        run_hub().await;
    } else {
        run_mcp().await;
    }
}
