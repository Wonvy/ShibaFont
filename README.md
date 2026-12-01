<div align="center">
  <img src="./docs/logo.svg" alt="ShibaFont Logo" width="84" height="84" />
  <h1>ShibaFont</h1>
  <p><strong>A calm, cross-platform local font manager with one-click app apply, Pinyin search &amp; Cloudflare R2 sync.</strong></p>
  <p>
    Built with Tauri 2.0, Rust, React 18, TypeScript &amp; Tailwind CSS.<br />
    Zero-install session activation · Pinyin &amp; initial search · Open HTTP / WebSocket sync API.
  </p>

  <p>
    <strong>English</strong> &nbsp;|&nbsp; <a href="./README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-2.0-141417?style=flat-square" alt="Tauri 2.0" />
    <img src="https://img.shields.io/badge/React-18-141417?style=flat-square" alt="React 18" />
    <img src="https://img.shields.io/badge/TypeScript-5-141417?style=flat-square" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-141417?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/Cloud-Cloudflare%20R2-141417?style=flat-square" alt="Cloudflare R2" />
  </p>
</div>

---

## Interface Showcase

### Main 3-Column Font Studio, Glyph Loupe &amp; Auto-Filter Bar (Dark Theme)
<img src="./docs/screenshots/en/main-dark.png" alt="ShibaFont Main 3-Column Studio in Dark Theme" width="100%" />

### Internal SFNT Inspector, Light Grid, Folder Picker &amp; R2 Cloud Sync
<table>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/en/detail-paper.png" alt="Full Internal SFNT Info Inspector in Warm Paper Theme" width="100%" />
      <p align="center"><sub><strong>Full Internal Info Inspector (Paper Theme)</strong> — Metrics, variable axes, scripts, OpenType features, SFNT tables &amp; <code>name</code> records</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/en/grid-light.png" alt="Two-Column Grid View in Light Theme" width="100%" />
      <p align="center"><sub><strong>2-Column Grid &amp; Collapsible Inspector (Light Theme)</strong> — Auto-categorization bar, hover path bar &amp; collapsible right column</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/en/folder-picker.png" alt="Interactive Folder Picker Dialog" width="100%" />
      <p align="center"><sub><strong>Folder Picker Dialog</strong> — Native browser permission dialog &amp; local disk directory browser</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/en/settings-cloud.png" alt="Settings &amp; Cloudflare R2 Sync" width="100%" />
      <p align="center"><sub><strong>Cloudflare R2 &amp; Tabbed Settings</strong> — R2 S3 Direct / Workers Cloud API, i18n packs &amp; auto-updater</sub></p>
    </td>
  </tr>
</table>

---

## Key Features

### 1. Dual-Source Font Discovery &amp; Session-Level Activation
- **System + Watched Folders**: Indexes installed system fonts on Windows, macOS, and Linux alongside any number of custom local folders (`.ttf`, `.otf`, `.ttc`, `.woff2`) using `ttf-parser` and a live file watcher (`notify`).
- **Zero-Install Temporary Activation**: Fonts in custom folders never pollute your OS font directory. ShibaFont activates them at the session level (`AddFontResourceW` + `WM_FONTCHANGE` on Windows, CoreText `kCTFontManagerScopeSession` on macOS, user font cache on Linux) and cleanly deactivates them on exit.

### 2. One-Click Apply to PowerPoint, WPS, Photoshop &amp; Illustrator
- **Background Foreground Tracker**: Continuously tracks the last active creative or office window and displays a live target indicator pill (`Auto` or locked target).
- **Host-Specific Adapters**:
  - **PowerPoint &amp; WPS Presentation**: Applies both `NameFarEast` (CJK) and `NameAscii` on selected text or shapes so Chinese and Latin glyphs update reliably.
  - **Adobe Photoshop**: Targets the active text layer via ExtendScript using the font's exact **PostScript Name**.
  - **Adobe Illustrator**: Resolves `app.textFonts` and updates selected `TextFrame` / `TextRange` objects.
  - **Figma &amp; External Tools**: Broadcasts `font_applied` events over WebSocket while ensuring OS activation.
- **Mini Pin Mode (`Ctrl + Shift + M`)**: Collapses into a compact always-on-top floating bar you can dock beside PS, AI, or PPT.

### 3. Pinyin &amp; Pinyin Initials Search
- Expands Chinese font names (including polyphones) into full Pinyin and initial abbreviations inside SQLite (e.g., `syht` → *思源黑体 / Source Han Sans*, `fzxbs` → *方正小标宋*), ranked by exact, prefix, and initial hits.

### 4. Cloudflare R2 Cloud Backup &amp; Workers Sync
- **Two Sync Modes**:
  - **R2 S3 Direct**: Enter your R2 Endpoint, Bucket, Access Key ID, and Secret Access Key directly using pure-Rust AWS SigV4 signing with `SHA-256` deduplication (`fonts/{sha[0..2]}/{sha}.{ext}`) and `manifest.json` merge.
  - **Workers Cloud API (`cloud-api/`)**: Deploy the included Cloudflare Workers + D1 + R2 service for multi-device incremental sync and collection sharing.

### 5. Open Local Bridge API &amp; TypeScript SDK
- Built-in Axum HTTP + WebSocket server (`http://127.0.0.1:17890`) with OpenAPI spec at `/api/v1/openapi.json` and WebSocket event stream at `ws://127.0.0.1:17890/api/v1/ws`.
- Includes `@shibafont/sdk` (`packages/sdk/src/index.ts`) for Figma plugins, Adobe UXP panels, browser extensions, and automation scripts.

### 6. Multi-Language, Custom Language Packs &amp; Auto-Updater
- **Built-in English &amp; Simplified Chinese**: Instant language switching in Settings or from the status bar.
- **Custom Language Pack Export / Import**: Export the current JSON dictionary (`shibafont-lang-{code}.json`), translate it manually, and import it back to add any custom language (no automatic machine translation).
- **Auto-Updater &amp; Branded Installer**: Checks GitHub Releases on startup or on demand, displays version &amp; release notes, downloads and installs only after user confirmation, and supports **Skip This Version**. Windows NSIS &amp; WiX installers feature Shiba branding and automatically match the OS display language.

### 7. Collapsible 3-Column Studio, Auto-Categorization &amp; Drag-and-Drop
- **3-Column Workspace (`Ctrl + \`)**: Sidebar filters (left), live specimen list with **center-column bottom breadcrumb path status bar** (center), and collapsible Inspector drawer (right).
- **Smart Auto-Categorization Filter Bar**: Automatically classifies loaded fonts by script (`CJK` / `Latin` / `Symbol`), style (`Sans` / `Serif` / `Script` / `Mono` / `Display`), weight (`Light` / `Regular` / `Medium` / `Bold`), italic, and file format (`.ttf`, `.otf`, `.ttc`, `.woff2`) with live counts.
- **Hover Magnifier Loupe &amp; Glyph Detail Magnifier**: Toggle the floating cursor loupe (`2x` / `3x` / `4x`) over any font card, or inspect single glyphs in the right panel with baseline/grid metric guides and interactive zoom.
- **Full Internal Font File Info**: Parses raw OpenType/SFNT binaries via Rust `ttf-parser` to inspect `unitsPerEm`, glyph count, TTC face count, ascender/descender/cap/x-height, bbox, variable axes, scripts, `GSUB`/`GPOS` features, table sizes, complete `name` records, and `SHA-256`, with one-click JSON export.
- **Right-Click Context Menu &amp; Drag-and-Drop Import**: Right-click any font card to **Open Containing Folder**, open the glyph loupe, inspect internals, copy family/PostScript/path strings, or back up to R2. Drag and drop `.ttf` / `.otf` / `.ttc` / `.woff2` files or entire folders directly into the desktop or web window to import and index them instantly.

---

## Keyboard Shortcuts &amp; Interactions

| Shortcut / Gesture | Action |
| :--- | :--- |
| `Ctrl + K` | Focus font / Pinyin search bar |
| `Ctrl + \` | Collapse or expand the right-hand Inspector column |
| `Ctrl + Shift + M` | Toggle always-on-top Mini Pin Mode |
| `Right-Click Font Card` | Open containing folder, inspect internals, open loupe, copy names/paths |
| `Drag & Drop Files / Folders` | Import fonts or directories directly into the local library |
| `Click Font Card` | Apply font to active target app (when *Click to Apply* is enabled) |

---

## Development &amp; Build

### Prerequisites
- Node.js 20+
- Rust 1.90+ (with MSVC Build Tools on Windows or Xcode CLT on macOS)

### Run Desktop App Locally
```bash
npm install
npm run tauri dev
```
> On Windows, you can also double-click `启动_ShibaFont.bat` to launch the desktop app directly.

### Build Desktop Installers
```bash
npm run tauri build
```
Installers are emitted in `src-tauri/target/release/bundle/` (NSIS `.exe` / WiX `.msi` / `.dmg`).

### Deploy Cloudflare Workers + D1 + R2 Backend (Optional)
```bash
cd cloud-api
npm install
npx wrangler d1 create shibafont-db
npx wrangler r2 bucket create shibafont-fonts
# Update database_id in cloud-api/wrangler.jsonc
npx wrangler d1 execute shibafont-db --remote --file=./schema.sql
npx wrangler secret put API_TOKEN
npx wrangler deploy
```

---

## Open API Reference

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/v1/health` | `GET` | Service status, library counts &amp; active target app |
| `/api/v1/fonts?q=syht` | `GET` | Search fonts (name, Pinyin, initials, source, favorite) |
| `/api/v1/fonts/{id}/file` | `GET` | Stream font binary for live preview or plugin download |
| `/api/v1/fonts/{id}/inspect` | `GET` | Parse full internal OpenType / SFNT metadata, tables &amp; `name` records |
| `/api/v1/fonts/import-file` | `POST` | Import a dropped `.ttf` / `.otf` / `.ttc` / `.woff2` binary upload |
| `/api/v1/folders/import-paths` | `POST` | Import dropped local font file or directory paths |
| `/api/v1/fonts/{id}/activate` | `POST` | Temporarily activate font in the OS session |
| `/api/v1/fonts/{id}/apply` | `POST` | Apply font to active or specified host app |
| `/api/v1/fs/list?path=...` | `GET` | Browse local directories for Web folder picker |
| `/api/v1/ws` | `WS` | Subscribe to real-time library &amp; apply events |

---

## License

MIT License.
