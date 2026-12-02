<div align="center">
  <img src="./docs/logo.png" alt="ShibaFont Logo" width="84" height="84" />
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

### 2. One-Click Apply to Design &amp; Office Applications
- **Background Foreground Tracker**: Continuously tracks the last active creative or office window across Design, Motion/3D, and Office apps and displays a grouped target indicator (`Auto` or locked target).
- **Host-Specific Adapters**:
  - **Adobe Photoshop / Illustrator**: Targets the active text layer or selected `TextFrame` / `TextRange` via ExtendScript (`PostScript Name`).
  - **Adobe InDesign**: Resolves `app.fonts` and updates selected `TextFrame` / text ranges via ExtendScript.
  - **CorelDRAW**: Updates selected CorelDRAW text shapes &amp; groups inside a single undoable command group.
  - **Adobe After Effects**: Updates `TextDocument.font` on selected `TextLayer`s in the active composition.
  - **PowerPoint, WPS &amp; Microsoft Word**: Applies both `NameFarEast` (CJK) and `NameAscii` on selected text or shapes.
  - **Affinity, Premiere Pro, Figma, Sketch, CapCut / 剪映, Cinema 4D &amp; Blender**: Activates fonts at the OS session level immediately and broadcasts `font_applied` events over WebSocket.
- **Mini Pin Mode (`Ctrl + Shift + M`)**: Collapses into a compact always-on-top floating bar you can dock beside PS, AI, or PPT.
- **Screen-Edge Auto-Hide &amp; Highlight Line**: Dragging the window to the left, right, or top outer screen edge illuminates a glowing edge highlight line; releasing docks the window and smoothly slides it into a narrow peek handle when the cursor leaves, popping back out cleanly on edge hover.

### 3. Pinyin &amp; Pinyin Initials Search
- Expands Chinese font names (including polyphones) into full Pinyin and initial abbreviations inside SQLite (e.g., `syht` → *思源黑体 / Source Han Sans*, `fzxbs` → *方正小标宋*), ranked by exact, prefix, and initial hits.

### 4. Cloudflare R2 Cloud Backup, Internal Name Index &amp; Auto-Install
- **Two Sync Modes**:
  - **R2 S3 Direct**: Enter your R2 Endpoint, Bucket, Access Key ID, and Secret Access Key directly using pure-Rust AWS SigV4 signing with `SHA-256` deduplication (`fonts/{sha[0..2]}/{sha}.{ext}`), per-font lightweight metadata JSON (`meta/{sha[0..2]}/{sha}.json`), and `manifest.json` merge.
  - **Workers Cloud API (`cloud-api/`)**: Deploy the included Cloudflare Workers + D1 + R2 service for multi-device incremental sync, remote internal-name resolution (`/v1/fonts/resolve`), and collection sharing.
- **Full Internal-Name Cloud JSON Index &amp; Auto-Install**: Every synced font stores a lightweight JSON metadata payload containing all English/Chinese/PostScript/Typographic `name` records (`nameAliases`) and SFNT summary metrics — without bloating the index with per-glyph tables. When external apps report missing fonts by English or PostScript names, **Match &amp; Install** (`/api/v1/fonts/resolve`) resolves them against local + cloud indexes, downloads the binary automatically, and installs or activates it for the OS user.

### 5. Open Local Bridge API &amp; TypeScript SDK
- Built-in Axum HTTP + WebSocket server (`http://127.0.0.1:17890`) with OpenAPI spec at `/api/v1/openapi.json` and WebSocket event stream at `ws://127.0.0.1:17890/api/v1/ws`.
- Includes `@shibafont/sdk` (`packages/sdk/src/index.ts`) for Figma plugins, Adobe UXP panels, browser extensions, and automation scripts.

### 6. Multi-Language, Custom Language Packs &amp; Auto-Updater
- **Built-in English &amp; Simplified Chinese**: Instant language switching in Settings or from the status bar.
- **Custom Language Pack Export / Import**: Export the current JSON dictionary (`shibafont-lang-{code}.json`), translate it manually, and import it back to add any custom language (no automatic machine translation).
- **Auto-Updater &amp; Branded Installer**: Checks GitHub Releases on startup or on demand, displays version &amp; release notes, downloads and installs only after user confirmation, and supports **Skip This Version**. Windows NSIS &amp; WiX installers feature Shiba branding and automatically match the OS display language.

### 7. Resizable 3-Column Studio, Auto-Grouped Families, Variable Axes &amp; Stroke Loupe
- **Resizable 3-Column Workspace (`Ctrl + \`)**: Drag dividers to resize Left Sidebar, Center Canvas (with **hover breadcrumb path status bar**), and Collapsible Right Inspector (double-click any divider to reset; widths persist locally).
- **Auto-Grouped Collapsible Font Families**: Multi-weight/italic font variants automatically collapse into a single family header with inline weight switcher pills and one-click Expand/Collapse All controls.
- **Variable Font (`VF`) Support**: Detects variable fonts automatically, adds a dedicated `VF` filter chip, and renders live **Variable Axis sliders** (`wght`, `wdth`, `opsz`, etc.) inside the Inspector Loupe and Waterfall.
- **Smart Auto-Categorization Filter Bar**: Classifies fonts into script (`CJK` / `Latin` / `Symbol`), style (`Sans` / `Serif` / `Script` / `Mono` / `Display`), weight, italic, variable (`VF`), and format (`.ttf`, `.otf`, `.ttc`, `.woff2`) with live counts.
- **Circular Optical Stroke Magnifier**: Hover with the circular glass lens (`2x` / `3x` / `4x`) to magnify exact glyph strokes directly under your cursor, or inspect individual glyphs with metric guides in the right panel.
- **Full Internal Font File Info**: Inspects `unitsPerEm`, glyph count, ascender/descender/cap/x-height, bbox, variable axes, scripts, `GSUB`/`GPOS` features, SFNT tables, complete `name` records, and `SHA-256` (including cached internals for cloud-only fonts), with one-click JSON copy.
- **Right-Click Context Menu &amp; Drag-and-Drop Import**: Right-click cards to **Open Containing Folder**, add to Compare, inspect internals, copy metadata, or back up to R2; drop `.ttf` / `.otf` / `.ttc` / `.woff2` / `.zip` archives, folders, or design files into Desktop or Web instantly.

### 8. Design Document Font Extraction, Multi-Font Compare &amp; Library Diagnostics
- **Design Document Auto-Extraction**: Drop or pick `.pptx`, `.docx`, `.svg`, `.psd`, `.idml`, or `.ai` files to parse referenced font names locally and batch-resolve &amp; install missing fonts from your local/R2 library.
- **Commercial License Tagging &amp; Filter**: Automatically parses SFNT license metadata into `Open Source` (`OFL` / Apache / MIT) and `Free Commercial` tiers with card badges and a one-click filter chip.
- **Collection ZIP Export &amp; Import**: Export any font collection as a portable `.zip` pack (`fonts/` + `shibafont-pack.json`) or drag a `.zip` font archive straight into the app to import.
- **Multi-Font Side-by-Side Compare**: Compare up to 5 fonts simultaneously across synchronized preview text, font size, tracking, line height, and surface background tones, with one-click Apply.
- **Missing-Glyph Coverage Alert &amp; Searchable Glyph Grid**: Automatically warns when your preview specimen contains characters missing from the selected font, and browse thousands of Unicode glyphs in the Inspector **Glyphs** tab (`U+XXXX`) with click-to-Loupe inspection.
- **Library Health Check &amp; Deduplication**: Detects exact `SHA-256` duplicates, `PostScript` name conflicts, and missing local paths (protecting OS system fonts from deletion).
- **Recently Used &amp; Frequency Sorting + Cancellable Progress**: Tracks usage counts (`Recent` view, `Most Used` / `File Size` sorting) and displays real-time, cancellable progress bars for local scans and R2 cloud syncs.

---

## Keyboard Shortcuts &amp; Interactions

| Shortcut / Gesture | Action |
| :--- | :--- |
| `Alt + Shift + F` | Global OS shortcut — wake &amp; toggle Mini Pin Mode above PS / AI / PPT |
| `↑` / `↓` / `Enter` | Navigate visible font list and apply the selected font immediately |
| `Ctrl + K` | Focus font / Pinyin search bar |
| `Ctrl + \` | Collapse or expand the right-hand Inspector column |
| `Ctrl + Shift + M` | Toggle always-on-top Mini Pin Mode |
| `Right-Click Font Card` | Open containing folder, add to Compare, inspect internals, open loupe, copy names/paths |
| `Drag & Drop Files / Docs` | Import `.ttf`/`.otf`/`.ttc`/`.woff2`/`.zip`/folders or extract fonts from `.pptx`/`.docx`/`.svg`/`.psd` |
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

### Automated GitHub Actions Release &amp; In-App Auto-Update
- **CI Checks (`.github/workflows/ci.yml`)**: Automatically verifies TypeScript compilation, Vite build, Cloud Workers / SDK type-checking, and Rust unit tests on every push to `main`.
- **Automated Multi-Platform Release (`.github/workflows/release.yml`)**: Pushing a version tag (`v*`) or triggering `workflow_dispatch` builds Windows (`.exe` / `.msi`), macOS (`aarch64` + `x86_64` `.dmg`), and Linux (`.AppImage` / `.deb`), generates `latest.json` signed with Tauri v2 Minisign keys, and publishes them directly to GitHub Releases.
  - Add repository secret `TAURI_SIGNING_PRIVATE_KEY` (matching `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`) in **GitHub Settings → Secrets and variables → Actions** to enable signed in-app auto-updates.
- **Bump Version &amp; Release**:
  ```bash
  npm run version:bump -- 0.2.0
  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml
  git commit -m "chore: release v0.2.0"
  git tag v0.2.0
  git push origin main --tags
  ```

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
| `/api/v1/fonts/{id}/inspect` | `GET` | Parse full internal OpenType / SFNT metadata, tables &amp; `name` records (cached for cloud fonts) |
| `/api/v1/fonts/resolve` | `POST` | Match English/PostScript/internal font names and auto-download &amp; install from cloud |
| `/api/v1/fonts/import-file` | `POST` | Import a dropped `.ttf` / `.otf` / `.ttc` / `.woff2` binary upload |
| `/api/v1/folders/import-paths` | `POST` | Import dropped local font file or directory paths |
| `/api/v1/fonts/{id}/activate` | `POST` | Temporarily activate font in the OS session |
| `/api/v1/fonts/{id}/apply` | `POST` | Apply font to active or specified host app |
| `/api/v1/fs/list?path=...` | `GET` | Browse local directories for Web folder picker |
| `/api/v1/ws` | `WS` | Subscribe to real-time library &amp; apply events |

---

## License

MIT License.
