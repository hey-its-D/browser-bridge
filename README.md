<div align="center">

<p>
  <strong>🇬🇧 English</strong> &nbsp;|&nbsp;
  <a href="README.id.md">🇮🇩 Bahasa Indonesia</a> &nbsp;|&nbsp;
  <a href="AGENTS.md">🤖 AI Agent Setup (<code>AGENTS.md</code>)</a>
</p>

<h1>🌐 Browser Bridge (<code>BrowserBridge</code>)</h1>

<p>
  <strong>Universal Chromium MCP + CDP Bridge for AI Agents</strong><br/>
  An open-source, local-first alternative &amp; replacement for <strong>Muse from Meta</strong> — let Antigravity, Claude Desktop/Code, Cursor, Windsurf, Gemini CLI, and any MCP client drive your <em>real</em> browser (Brave, Chrome, Edge, Vivaldi, Arc) with live sessions, human-like cursor overlay, and zero Node.js dependency.
</p>

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--or--later-8b5cf6?style=for-the-badge" alt="License: AGPL-3.0-or-later"></a>
  <a href="https://github.com/hey-its-D/browser-bridge/releases"><img src="https://img.shields.io/badge/Release-v2.1.8-10b981?style=for-the-badge" alt="Version v2.1.8"></a>
  <img src="https://img.shields.io/badge/Server-Rust%20Single%20Binary-f97316?style=for-the-badge&logo=rust" alt="Rust Single Binary">
  <img src="https://img.shields.io/badge/Extension-Chromium%20MV3-3b82f6?style=for-the-badge&logo=googlechrome" alt="Chromium MV3">
  <a href="https://github.com/hey-its-D/browser-bridge/stargazers"><img src="https://img.shields.io/github/stars/hey-its-D/browser-bridge?style=for-the-badge&color=eab308" alt="GitHub Stars"></a>
</p>

</div>

---

> ### 🤖 Still confused about how to set this up? Just ask your AI Agent!
> Copy and send this prompt to your AI Agent (Antigravity, Claude Code, Cursor, Windsurf, Gemini CLI, etc.):
> ```text
> Please download, install, and configure Browser Bridge from https://github.com/hey-its-D/browser-bridge by following its AGENTS.md file.
> ```
> Your AI Agent will automatically read [`AGENTS.md`](AGENTS.md), download/configure the MCP server, and guide you to load the `extension/` folder.

---

## ✨ Why Browser Bridge?

| Feature | Browser Bridge (`v2.1.8`) | Headless Playwright / Puppeteer |
| :--- | :--- | :--- |
| **Real Logins & Cookies** | Uses your live browser profile directly | Starts blank or needs complex cookie export |
| **Anti-Bot / CAPTCHA Friendly** | Runs in your genuine Chromium session | Easily flagged as headless automation |
| **Zero Runtime Bloat** | **~1.5 MB** standalone Rust binary (no Node.js needed) | Heavy Chromium binary + `node_modules` |
| **Visual Overlay & Take Control** | Rounded dark frame, hand cursor, `Click to take control`, **`✓ Done`** pill | Blind background execution or raw window |
| **Tab Isolation** | Tracks agent-owned tabs without hijacking your personal tabs | Often steals focus or mixes tabs |
| **Interactive MCP Apps UI** | Inline chat card + live Side Pane (on supported hosts like Antigravity) | Text/image only |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    AI["AI Agent<br/>(Antigravity, Claude, Cursor, etc.)"] <-->|"MCP (Stdio JSON-RPC)"| BIN["browser-bridge(.exe)<br/>Rust Single Binary (~1.5 MB)"]
    BIN <-->|"Local WebSocket<br/>127.0.0.1:19222 + Token"| EXT["Chromium MV3 Extension<br/>(Brave / Chrome / Edge)"]
    EXT <-->|"chrome.debugger (CDP)"| TAB["Your Real Browser Tabs<br/>(Logins, Cookies, Sessions Intact)"]
```

---

## 🚀 Quick Start (Plug & Play — No Node.js Needed)

### 1. Download the Standalone Server Binary
Download the binary for your OS from [**GitHub Releases**](https://github.com/hey-its-D/browser-bridge/releases/latest) (or clone the repo and copy `extension/`):
- **Windows:** `browser-bridge-windows-x86_64.exe` → rename/place as `browser-bridge.exe`
- **macOS (Apple Silicon):** `browser-bridge-macos-arm64` → `chmod +x browser-bridge`
- **macOS (Intel):** `browser-bridge-macos-x86_64` → `chmod +x browser-bridge`
- **Linux:** `browser-bridge-linux-x86_64` → `chmod +x browser-bridge`

### 2. Load the Chromium Extension
1. Open `brave://extensions`, `chrome://extensions`, or `edge://extensions`.
2. Turn **ON** **Developer mode** (top-right).
3. Click **Load unpacked** and select the **`extension/`** folder from this repository.

### 3. Add to Your AI Client's MCP Config
Add `"browser-bridge"` pointing to your downloaded binary:

```json
{
  "mcpServers": {
    "browser-bridge": {
      "command": "D:\\Tools\\browser-bridge\\browser-bridge.exe",
      "args": [],
      "env": {}
    }
  }
}
```

<details>
<summary>📂 Common MCP config file paths (Antigravity, Claude, Cursor, Windsurf, Gemini CLI)</summary>

| Client | Config File Path |
| :--- | :--- |
| **Antigravity** | `~/.gemini/config/mcp_config.json` |
| **Claude Desktop (Windows)** | `%APPDATA%\Claude\claude_desktop_config.json` |
| **Claude Desktop (macOS)** | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Claude Code** | `~/.claude.json` or `claude mcp add browser-bridge -- <BINARY_PATH>` |
| **Cursor** | `~/.cursor/mcp.json` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` |
| **Gemini CLI** | `~/.gemini/settings.json` |

</details>

---

## 🧰 MCP Tools Included

| Tool | Purpose |
| :--- | :--- |
| `status` / `list_tabs` | Check hub & extension connection; list open tabs with `ownedByAgent` and tab group info |
| `open_tab` / `navigate` / `close_tab` | Open, navigate (with settle wait), or close tabs |
| `snapshot` | Viewport-first compact element list with short refs (`e1`, `e2`, ...) + `diff: true` mode |
| `batch` | Execute multiple steps (`click`, `type`, `press_key`, `scroll`, `wait_for`, `navigate`) in one turn |
| `wait_for` | Event-driven `MutationObserver` + CDP `networkIdle` waiting |
| `click` / `type` / `press_key` / `scroll` | Smooth curved Bézier cursor + CDP input dispatch |
| `screenshot` / `evaluate` / `download` / `cdp` | Compressed JPEG screenshots, JS evaluation, browser downloads, raw CDP |
| `open_preview` | Interactive Side Pane & inline card (MCP Apps hosts like Antigravity) |

---

## 🛠️ Build from Source (Optional)

<details>
<summary>Build the Rust single binary or run the Node.js fallback</summary>

```bash
# 1. Build MCP App UI bundle (requires Node.js only for building)
cd server
npm install
npm run build:ui

# 2. Build standalone Rust binary
cd ../server-rs
cargo build --release
```

Or run the Node.js fallback directly with `node server/mcp.js`.

</details>

---

## ⚖️ License & Attribution (`AGPL-3.0-or-later`)

Copyright © 2026 **Uwuh ([hey-its-D](https://github.com/hey-its-D))**  
Original Repository: **https://github.com/hey-its-D/browser-bridge**

This project is free and open-source software licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-or-later`)** — see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).

- **Forks, modifications, and network/SaaS deployments MUST:**
  1. Keep [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), and all copyright headers intact.
  2. Credit the original author **Uwuh (`hey-its-D`)** and link back to **https://github.com/hey-its-D/browser-bridge**.
  3. Clearly state any changes made and release the full corresponding source code for free under `AGPL-3.0-or-later`.
- Removing attribution or relicensing this project for proprietary/closed-source commercial resale is strictly prohibited.
