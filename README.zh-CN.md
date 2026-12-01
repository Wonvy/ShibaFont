<div align="center">
  <img src="./docs/logo.svg" alt="ShibaFont Logo" width="84" height="84" />
  <h1>ShibaFont</h1>
  <p><strong>克制、跨平台的本地字体管理工具 — 支持一键应用到 PS/AI/PPT、拼音首字母搜索与 Cloudflare R2 云同步。</strong></p>
  <p>
    基于 Tauri 2.0、Rust、React 18、TypeScript 与 Tailwind CSS 构建。<br />
    免安装临时激活 · 拼音及首字母秒搜 · 开放 HTTP / WebSocket 同步接口。
  </p>

  <p>
    <a href="./README.md">English</a> &nbsp;|&nbsp; <strong>简体中文</strong>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-2.0-141417?style=flat-square" alt="Tauri 2.0" />
    <img src="https://img.shields.io/badge/React-18-141417?style=flat-square" alt="React 18" />
    <img src="https://img.shields.io/badge/TypeScript-5-141417?style=flat-square" alt="TypeScript" />
    <img src="https://img.shields.io/badge/平台-Windows%20%7C%20macOS%20%7C%20Linux-141417?style=flat-square" alt="Platform" />
    <img src="https://img.shields.io/badge/云同步-Cloudflare%20R2-141417?style=flat-square" alt="Cloudflare R2" />
  </p>
</div>

---

## 界面预览

### 左中右三栏工作台、单字放大镜与智能分类筛选（暗黑主题）
<img src="./docs/screenshots/zh/main-dark.png" alt="ShibaFont 暗黑主题三栏主界面" width="100%" />

### 字体内部完整信息、瓷白双栏网格、目录选择器与 R2 云备份设置
<table>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/zh/detail-paper.png" alt="纸感主题下的字体内部完整信息面板" width="100%" />
      <p align="center"><sub><strong>完整内部文件信息（纸感主题）</strong> — 度量属性、可变轴、OpenType 特性、SFNT 表目录与完整 Name 表</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/zh/grid-light.png" alt="瓷白主题双栏网格视图与路径状态栏" width="100%" />
      <p align="center"><sub><strong>双栏网格与可折叠检查器（瓷白主题）</strong> — 智能分类筛选条、悬停路径状态栏与折叠右栏</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/zh/folder-picker.png" alt="Web 端与本地磁盘文件夹选择弹窗" width="100%" />
      <p align="center"><sub><strong>文件夹选择对话框</strong> — 支持浏览器原生弹窗授权及本地磁盘目录浏览入库</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/zh/settings-cloud.png" alt="选项卡设置与 Cloudflare R2 同步" width="100%" />
      <p align="center"><sub><strong>Cloudflare R2 与选项卡设置</strong> — R2 直连 / Workers API、多语言包导入导出与自动更新</sub></p>
    </td>
  </tr>
</table>

---

## 核心特性

### 1. 双源字体扫描与免安装临时激活
- **系统字体 + 自定义本地目录**：自动扫描 Windows / macOS / Linux 系统已安装字体，并支持挂载多个自定义本地字体目录（`.ttf` / `.otf` / `.ttc` / `.woff2`），使用 `ttf-parser` 解析元数据并结合 `notify` 实时监听文件变动。
- **会话级临时激活**：自定义文件夹字体无需安装到系统盘；Windows 通过 `AddFontResourceW` + `WM_FONTCHANGE` 广播，macOS 通过 CoreText `kCTFontManagerScopeSession`，Linux 通过用户字体缓存动态生效，退出可自动停用清理。

### 2. 一键应用到当前打开的 PPT / WPS / PS / AI
- **前景窗口自动感知**：后台追踪上一个激活的非 ShibaFont 应用窗口，工具栏胶囊实时显示目标软件状态（支持自动感知或手动锁定）。
- **分软件适配器**：
  - **PowerPoint / WPS 演示**：同时写入 `NameFarEast`（中文字体）与 `NameAscii`，确保中英文选区与文本框可靠生效。
  - **Adobe Photoshop**：自动使用精确的 **PostScript Name** 通过 ExtendScript 切换当前选中文字图层。
  - **Adobe Illustrator**：匹配 `app.textFonts` 并更新选中的 `TextFrame` / `TextRange`。
  - **Figma 等设计工具**：通过本地 WebSocket 广播应用事件并同步完成系统级激活。
- **置顶伴随模式 (`Ctrl + Shift + M`)**：一键收起为窄条置顶窗口，贴在 PS / AI / PPT 侧边点选即用。

### 3. 拼音 & 拼音首字母极速搜索
- 基于 SQLite 索引中文名（含多音字组合展开）的全拼与拼音首字母，支持中英混输（例如输入 `syht` 秒出“思源黑体 / Source Han Sans”，`fzxbs` 秒出“方正小标宋”）。

### 4. Cloudflare R2 云备份与多端同步
- **双模式架构**：
  - **R2 S3 直连**：只需填写 R2 Endpoint、Bucket、Access Key ID 与 Secret Access Key，内置纯 Rust AWS SigV4 签名，按 `SHA-256` 自动去重秒传（`fonts/{sha[0..2]}/{sha}.{ext}`）并合并 `manifest.json`。
  - **Workers Cloud API (`cloud-api/`)**：一键部署配套的 Cloudflare Workers + D1 + R2 服务，实现多端增量同步与项目字体集共享。

### 5. 开放接口与 TypeScript SDK
- 桌面端内置 Axum HTTP + WebSocket 服务（默认 `http://127.0.0.1:17890`，OpenAPI 规范位于 `/api/v1/openapi.json`，实时事件通道 `ws://127.0.0.1:17890/api/v1/ws`）。
- 提供 `@shibafont/sdk`（[index.ts](file:///d:/Code/ShibaFont/packages/sdk/src/index.ts)），方便 Figma 插件、Adobe UXP 面板、浏览器扩展与外部客户端直接同步和调用。

### 6. 多语言扩展、自动更新与品牌化安装向导
- **中英文切换 & 语言包导出/导入**：支持一键切换简体中文 / 英文，并支持导出当前 JSON 语言包（`shibafont-lang-{code}.json`），由用户自行翻译后重新导入扩展任意语言（程序不做自动机翻）。
- **应用内自动更新**：支持启动检查或手动检查 GitHub Releases 新版本，展示版本号与更新说明，经用户确认后下载安装，并支持**跳过此版本**。
- **品牌化多语言安装程序**：NSIS 与 WiX 安装向导采用 Shiba 暗黑琥珀品牌视觉，安装时自动识别操作系统语言并显示对应的本地化向导界面。

### 7. 可折叠三栏工作台、放大镜、内部元数据与拖放导入
- **左中右三栏 + 可折叠检查器 (`Ctrl + \`)**：左侧字库导航、中栏打样画布与**底部路径状态栏**（悬停卡片即时显示分栏式目录路径与参数），右侧详情与检查栏支持一键折叠/展开。
- **智能分类筛选栏**：根据当前字体数据自动归纳文种（`中文/CJK` / `西文/Latin` / `符号`）、字形风格（`黑体` / `宋体` / `楷书·手写` / `等宽` / `艺术`）、字重（`细体` / `常规` / `中等` / `粗体` / `斜体`）与格式（`TTF` / `OTF` / `TTC` / `WOFF2`），并实时统计数量。
- **悬停放大镜 &amp; 单字细节放大**：工具栏开启悬浮放大镜（`2x` / `3x` / `4x`）跟随指针放大任意卡片；右侧检查器内嵌单字细节画布，带网格与基线参考线、常用字标贴及无级缩放。
- **查看字体内部完整信息**：通过 Rust `ttf-parser` 深度解析本地字体文件头与表结构，完整呈现 UPEM、字形数、TTC 子字体数、Ascender/Descender/Cap/x-Height、BBox、可变字体轴（Axes）、字符集、`GSUB`/`GPOS` 排版特性、全部 SFNT 表大小、`name` 表多语言记录与 `SHA-256`，支持一键复制完整 JSON。
- **右键菜单与拖放导入**：右键任意字体卡片支持**打开字体所在目录**、放大镜查看、查看内部信息、复制 Family / PostScript / 路径或备份到 R2；支持直接拖入 `.ttf` / `.otf` / `.ttc` / `.woff2` 字体文件或整目录到桌面端 / Web 端窗口，自动入库并建立拼音索引。

---

## 常用快捷键与交互

| 快捷键 / 手势 | 功能 |
| :--- | :--- |
| `Ctrl + K` | 聚焦字体 / 拼音首字母搜索框 |
| `Ctrl + \` | 折叠或展开右侧检查器栏 |
| `Ctrl + Shift + M` | 切换置顶伴随模式 |
| `右键点击字体卡片` | 打开字体所在目录、放大镜、查看内部信息、复制名称或路径 |
| `拖入文件或文件夹` | 直接导入字体或目录到本地库并解析索引 |
| `点击字体卡片` | 当开启「点击即应用」时直接应用到目标软件 |

---

## 开发与构建

### 环境要求
- Node.js 20+
- Rust 1.90+（Windows 需 MSVC Build Tools，macOS 需 Xcode CLT）

### 本地启动桌面端
```bash
npm install
npm run tauri dev
```
> Windows 用户也可直接双击根目录下的 `启动_ShibaFont.bat` 启动桌面应用。

### 打包构建安装包
```bash
npm run tauri build
```
构建产物位于 `src-tauri/target/release/bundle/`（包含 NSIS `.exe` / WiX `.msi` / `.dmg`）。

### 部署 Cloudflare Workers + D1 + R2 同步服务（可选）
```bash
cd cloud-api
npm install
npx wrangler d1 create shibafont-db
npx wrangler r2 bucket create shibafont-fonts
# 将返回的 database_id 填入 cloud-api/wrangler.jsonc
npx wrangler d1 execute shibafont-db --remote --file=./schema.sql
npx wrangler secret put API_TOKEN
npx wrangler deploy
```

---

## 本地开放接口速览

| 接口路径 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/v1/health` | `GET` | 服务状态、字库统计与当前感知到的目标软件 |
| `/api/v1/fonts?q=syht` | `GET` | 检索字体（支持中文、英文、全拼及首字母） |
| `/api/v1/fonts/{id}/file` | `GET` | 读取字体二进制文件流（供预览或插件下载） |
| `/api/v1/fonts/{id}/inspect` | `GET` | 解析字体完整内部元数据（度量、可变轴、OpenType 特性、SFNT 表及 Name 表） |
| `/api/v1/fonts/import-file` | `POST` | 接收浏览器拖放上传的字体二进制文件并入库 |
| `/api/v1/folders/import-paths` | `POST` | 导入拖放的本地字体路径或文件夹 |
| `/api/v1/fonts/{id}/activate` | `POST` | 在系统会话中临时激活字体 |
| `/api/v1/fonts/{id}/apply` | `POST` | 应用字体到当前或指定目标软件 |
| `/api/v1/fs/list?path=...` | `GET` | 浏览本地磁盘目录（供 Web 目录选择器使用） |
| `/api/v1/ws` | `WS` | 订阅字库变动、应用事件与目标窗口切换推送 |

---

## 开源协议

MIT License.
