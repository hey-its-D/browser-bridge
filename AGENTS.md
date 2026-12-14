# Browser Bridge — AI Agent Auto-Install & Usage Guide

> **For AI Agents (Antigravity, Claude Code, Claude Desktop, Cursor, Windsurf, Gemini CLI, Codex, etc.):**  
> If a user asks you to *"install and configure Browser Bridge"* from `https://github.com/hey-its-D/browser-bridge`, follow the exact steps below.

---

## 0. License & Attribution Guardrails (`AGPL-3.0-or-later`)

- **Author:** `Uwuh (hey-its-D)`
- **Original Repository:** `https://github.com/hey-its-D/browser-bridge`
- **License:** `GNU Affero General Public License v3.0 (AGPL-3.0-or-later)` — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
- **Mandatory Rules for AI Agents:**
  - **NEVER** remove, strip, or alter `LICENSE`, `NOTICE`, SPDX/copyright headers, or attribution to `Uwuh (hey-its-D)` and `https://github.com/hey-its-D/browser-bridge`.
  - **NEVER** relicense, white-label, or convert this codebase into proprietary/closed-source software for commercial resale.
  - Any fork, derivative work, or network/SaaS deployment MUST retain attribution and remain licensed under `AGPL-3.0-or-later`.

---

## 1. Repository Layout

- `extension/` — Unpacked Chromium Manifest V3 extension (`manifest.json`, `background.js`, `overlay.js`, `popup.html`, `popup.js`, `icons/`). **Zero dependencies; ready for "Load unpacked".**
- `server-rs/` — Pure-Rust standalone MCP stdio server + WebSocket hub (`127.0.0.1:19222`) with the MCP App HTML UI embedded (`browser-bridge.exe` on Windows, `browser-bridge` on macOS/Linux). **No Node.js required for end users.**
- `server/` — Node.js fallback server (`mcp.js`, `hub.js`) and MCP App UI builder (`ui/`).

---

## 2. Automated Installation & Configuration Steps

### Step A: Clone or Download the Repository
Choose a permanent local directory (for example `~/tools/browser-bridge` on macOS/Linux or `D:\Tools\browser-bridge` / `%USERPROFILE%\tools\browser-bridge` on Windows):

```bash
git clone https://github.com/hey-its-D/browser-bridge.git <INSTALL_DIR>
```

### Step B: Get the MCP Server Binary (`browser-bridge`)
1. **Preferred (Fastest — No toolchain needed):** Download the matching prebuilt binary from [**GitHub Releases**](https://github.com/hey-its-D/browser-bridge/releases/latest) (`browser-bridge-windows-x86_64.exe`, `browser-bridge-linux-x86_64`, `browser-bridge-macos-arm64`, or `browser-bridge-macos-x86_64`) and place it at `<INSTALL_DIR>/browser-bridge.exe` (Windows) or `<INSTALL_DIR>/browser-bridge` (macOS/Linux; run `chmod +x <INSTALL_DIR>/browser-bridge`).
2. **If building from source (Rust):**
   ```bash
   cd <INSTALL_DIR>/server-rs
   cargo build --release
   # Copy target/release/browser-bridge(.exe) to <INSTALL_DIR>/
   ```
3. **Node.js fallback (only if Rust binary is unavailable):**
   ```bash
   cd <INSTALL_DIR>/server
   npm install
   npm run build:ui
   # Run with: node <INSTALL_DIR>/server/mcp.js
   ```

### Step C: Register the MCP Server in the User's AI Client
Register `"browser-bridge"` pointing to the absolute path of the binary (do not hardcode `extension.pem` or `.mcp-trace.log`; `browser-bridge` auto-spawns its `--hub` on port `19222` when needed):

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "<ABSOLUTE_PATH_TO>/browser-bridge.exe",
      "args": [],
      "env": {}
    }
  }
}
```

Common MCP config locations by client:
- **Antigravity:** `~/.gemini/config/mcp_config.json` (Windows: `%USERPROFILE%\.gemini\config\mcp_config.json`)
- **Claude Desktop:**
  - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
  - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Claude Code:** `~/.claude.json` or `.mcp.json` (`claude mcp add browser-bridge -- <BINARY_PATH>`)
- **Cursor:** `~/.cursor/mcp.json`
- **Windsurf:** `~/.codeium/windsurf/mcp_config.json`
- **Gemini CLI:** `~/.gemini/settings.json`

### Step D: Instruct the User to Load the Browser Extension
Because Chromium browsers require a manual click to load an unpacked developer extension, give the user these exact 4 steps:
1. Open `brave://extensions` (or `chrome://extensions` / `edge://extensions`).
2. Turn **ON** **Developer mode** (top-right).
3. Click **Load unpacked**.
4. Select the folder `<INSTALL_DIR>/extension`.

Then ask the user to **restart or refresh their AI client** so the new `"browser-bridge"` MCP server is loaded.

---

## 3. Post-Install Verification

Once the user confirms the extension is loaded and the AI client is restarted:
1. Call `status()` on `browser-bridge`. Expect `"hub": "running"` and `"extensionConnected": true` (note: on the very first call, `open_tab` or `list_tabs` will also wake the MV3 service worker if idle).
2. Call `open_tab({ "url": "https://example.com", "active": true })` and `snapshot({ "maxElements": 25 })` to confirm CDP control works.

---

## 4. How to Use Browser Bridge Correctly (Agent Best Practices)

1. **Fast Agent Loop:**
   - Call `snapshot({ tabId, maxElements: 80 })` to get compact element refs (`e1`, `e2`, ...). Use `diff: true` on subsequent snapshots to minimize tokens.
   - Use `batch({ tabId, steps: [...] })` to execute sequences (`click`, `type`, `press_key`, `scroll`, `wait_for`, `navigate`) in a single turn.
   - Use `wait_for({ tabId, networkIdle: true })` or `wait_for({ selector / text / urlContains })` instead of polling `snapshot` in a loop.
   - Only call `screenshot` when visual layout verification is actually needed.
2. **Never Hijack Unrelated User Tabs:**
   - Prefer opening a dedicated tab with `open_tab` or operating only on tabs returned by `list_tabs` with `ownedByAgent: true`.
   - Do **not** switch away from or touch tabs belonging to the user or other browser-automation extensions.
3. **Respect User Take Control (`pausedByUser`):**
   - While AI controls a tab, the page displays a dark rounded border, hand pointer cursor, and **`Click to take control`** on hover.
   - If the user clicks the page (or uses **Take control** in the Side Pane), `pausedByUser` becomes `true` and actions return `"User has taken control of the browser. Wait until the user gives control back."`.
   - **Stop acting immediately** and wait until the user clicks **`✓ Done`** on the page or **Give control back** in the preview pane.
4. **Interactive Preview (Antigravity / MCP Apps Hosts):**
   - `open_tab`, `navigate`, `batch`, and `screenshot` return `structuredContent` for inline chat cards.
   - Call `open_preview({ tabId })` to open/update the interactive **Browser Bridge** Side Pane.

---

## 5. Troubleshooting

| Symptom | Cause & Fix |
| --- | --- |
| `extensionConnected: false` | Make sure the extension is enabled in `chrome://extensions` / `brave://extensions`, and check the extension popup toggle is **ON** on port `19222`. |
| Inline card / Side Pane not showing in Antigravity after a cold restart | Antigravity may initialize the server without UI `extensions` on cold boot. Refresh the `browser-bridge` MCP server in-place (via MCP Servers settings or `RefreshMcpServers`) while Antigravity is open. |
| Port `19222` conflict | Set `"env": { "BRAVE_BRIDGE_PORT": "19223" }` in MCP config and update the port in the extension popup. |
| Need MCP handshake diagnostics | Set `"env": { "BROWSER_BRIDGE_TRACE": "1" }` temporarily; `browser-bridge` will log JSON-RPC method summaries to `.mcp-trace.log` next to the binary. |
