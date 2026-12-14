<div align="center">

<p>
  <a href="README.md">🇬🇧 English</a> &nbsp;|&nbsp;
  <strong>🇮🇩 Bahasa Indonesia</strong> &nbsp;|&nbsp;
  <a href="AGENTS.md">🤖 Panduan Setup AI Agent (<code>AGENTS.md</code>)</a>
</p>

<h1>🌐 Browser Bridge (<code>BrowserBridge</code>)</h1>

<p>
  <strong>Jembatan Universal Chromium MCP + CDP untuk AI Agent</strong><br/>
  Alternatif &amp; pengganti open-source lokal untuk <strong>Muse from Meta</strong> — hubungkan Antigravity, Claude Desktop/Code, Cursor, Windsurf, Gemini CLI, dan klien MCP lainnya ke browser Chromium <em>asli</em> Anda (Brave, Chrome, Edge, Vivaldi, Arc) dengan sesi login terjaga, overlay kursor mirip manusia, dan tanpa perlu install Node.js.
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

> ### 🤖 Masih bingung cara pasang dan konfigurasinya? Suruh saja AI Agent Anda langsung!
> Cukup salin dan kirim prompt ini ke AI Agent masing-masing (Antigravity, Claude Code, Cursor, Windsurf, Gemini CLI, dll.):
> ```text
> Tolong download, install, dan konfigurasikan Browser Bridge dari https://github.com/hey-its-D/browser-bridge sesuai panduan di file AGENTS.md.
> ```
> AI Agent Anda akan otomatis membaca [`AGENTS.md`](AGENTS.md), mengunduh/mengatur MCP server-nya, lalu memandu Anda memuat folder `extension/`.

---

## ✨ Kenapa Browser Bridge?

| Fitur | Browser Bridge (`v2.1.8`) | Headless Playwright / Puppeteer |
| :--- | :--- | :--- |
| **Login & Cookie Asli** | Langsung memakai profil browser Anda | Mulai kosong atau harus ekspor cookie manual |
| **Lebih Aman dari Anti-Bot** | Berjalan di sesi Chromium asli Anda | Mudah terdeteksi sebagai bot headless |
| **Ringan Tanpa Dependensi** | **~1.5 MB** binary Rust mandiri (tanpa Node.js) | Butuh binary Chromium berat + `node_modules` |
| **Overlay & Take Control** | Bingkai hitam melengkung, kursor tangan, `Click to take control`, pill **`✓ Done`** | Eksekusi buta atau jendela mentah |
| **Isolasi Tab** | Mengingat tab milik AI tanpa menyerobot tab pribadi Anda | Sering mencuri fokus tab user |
| **UI Preview Interaktif** | Kartu inline di chat + Side Pane live (di host MCP Apps seperti Antigravity) | Hanya teks/gambar biasa |

---

## 🏗️ Arsitektur

```mermaid
flowchart LR
    AI["AI Agent<br/>(Antigravity, Claude, Cursor, dll.)"] <-->|"MCP (Stdio JSON-RPC)"| BIN["browser-bridge(.exe)<br/>Binary Rust Mandiri (~1.5 MB)"]
    BIN <-->|"WebSocket Lokal<br/>127.0.0.1:19222 + Token"| EXT["Ekstensi Chromium MV3<br/>(Brave / Chrome / Edge)"]
    EXT <-->|"chrome.debugger (CDP)"| TAB["Tab Browser Asli Anda<br/>(Login, Cookie, Sesi Tetap Aman)"]
```

---

## 🚀 Cara Pakai Cepat (Plug & Play — Tanpa Node.js)

### 1. Unduh Binary Server Mandiri
Unduh file executable sesuai OS Anda di [**GitHub Releases**](https://github.com/hey-its-D/browser-bridge/releases/latest):
- **Windows:** `browser-bridge-windows-x86_64.exe` → ubah nama menjadi `browser-bridge.exe`
- **macOS (Apple Silicon):** `browser-bridge-macos-arm64` → `chmod +x browser-bridge`
- **macOS (Intel):** `browser-bridge-macos-x86_64` → `chmod +x browser-bridge`
- **Linux:** `browser-bridge-linux-x86_64` → `chmod +x browser-bridge`

### 2. Muat Ekstensi di Browser Chromium
1. Buka `brave://extensions`, `chrome://extensions`, atau `edge://extensions`.
2. Aktifkan **Developer mode** (pojok kanan atas).
3. Klik **Load unpacked** lalu pilih folder **`extension/`** dari repo ini.

### 3. Daftarkan ke Konfigurasi MCP AI Agent Anda
Tambahkan `"browser-bridge"` yang mengarah ke lokasi file binary tersebut:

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
<summary>📂 Lokasi file konfigurasi MCP (Antigravity, Claude, Cursor, Windsurf, Gemini CLI)</summary>

| Aplikasi | Lokasi File Konfigurasi |
| :--- | :--- |
| **Antigravity** | `~/.gemini/config/mcp_config.json` |
| **Claude Desktop (Windows)** | `%APPDATA%\Claude\claude_desktop_config.json` |
| **Claude Desktop (macOS)** | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Claude Code** | `~/.claude.json` atau `claude mcp add browser-bridge -- <PATH_BINARY>` |
| **Cursor** | `~/.cursor/mcp.json` |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json` |
| **Gemini CLI** | `~/.gemini/settings.json` |

</details>

---

## 🧰 Daftar Tool MCP

| Tool | Fungsi |
| :--- | :--- |
| `status` / `list_tabs` | Cek koneksi hub & ekstensi; lihat tab terbuka beserta status `ownedByAgent` & grup tab |
| `open_tab` / `navigate` / `close_tab` | Buka tab baru, navigasi (tunggu selesai), atau tutup tab |
| `snapshot` | Daftar elemen ringkas (prioritas viewport) dengan ref pendek (`e1`, `e2`, ...) + mode `diff: true` |
| `batch` | Jalankan banyak aksi (`click`, `type`, `press_key`, `scroll`, `wait_for`, `navigate`) dalam 1 putaran |
| `wait_for` | Tunggu berbasis event `MutationObserver` + CDP `networkIdle` |
| `click` / `type` / `press_key` / `scroll` | Kursor Bézier halus + input CDP asli |
| `screenshot` / `evaluate` / `download` / `cdp` | Screenshot JPEG terkompresi, eksekusi JS, download manager browser, raw CDP |
| `open_preview` | Membuka Side Pane interaktif & kartu inline (khusus host MCP Apps seperti Antigravity) |

---

## 🛠️ Build dari Source (Opsional)

<details>
<summary>Build binary Rust mandiri atau jalankan versi Node.js</summary>

```bash
# 1. Build bundle UI MCP App (Node.js hanya dibutuhkan saat build)
cd server
npm install
npm run build:ui

# 2. Build binary Rust mandiri
cd ../server-rs
cargo build --release
```

Atau jalankan fallback Node.js dengan `node server/mcp.js`.

</details>

---

## ⚖️ Lisensi & Atribusi (`AGPL-3.0-or-later`)

Hak Cipta © 2026 **Uwuh ([hey-its-D](https://github.com/hey-its-D))**  
Repositori Asli: **https://github.com/hey-its-D/browser-bridge**

Proyek ini adalah perangkat lunak *open-source* gratis di bawah lisensi **GNU Affero General Public License v3.0 (`AGPL-3.0-or-later`)** — lihat [`LICENSE`](LICENSE) dan [`NOTICE`](NOTICE).

- **Setiap fork, modifikasi, redistribusi, atau layanan jaringan/SaaS WAJIB:**
  1. Mempertahankan file [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), dan seluruh header hak cipta.
  2. Mencantumkan kredit pemilik asli **Uwuh (`hey-its-D`)** dan tautan kembali ke **https://github.com/hey-its-D/browser-bridge**.
  3. Menyatakan perubahan yang dilakukan dan mempublikasikan seluruh source code turunannya secara gratis di bawah lisensi `AGPL-3.0-or-later`.
- Menghapus atribusi pemilik asli atau mengubah lisensi untuk dijual ulang secara tertutup (*closed-source*) dilarang keras dan melanggar lisensi AGPLv3.
