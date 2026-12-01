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

### 2. 一键应用到 PS / AI / InDesign / CorelDRAW / AE / PPT 等设计与办公软件
- **前景窗口自动感知**：后台自动追踪上一次激活的设计、影视三维或办公应用窗口，顶部工具栏支持分组下拉与能力标识（`直连应用` / `激活+同步`）。
- **分软件适配器**：
  - **Adobe Photoshop / Illustrator**：通过 ExtendScript 精确使用 **PostScript Name** 更新当前文字图层、选区与 `TextFrame`。
  - **Adobe InDesign**：通过 ExtendScript 解析 `app.fonts` 并直接更新选中文本框与文字范围的字体。
  - **CorelDRAW**：通过 COM 自动化遍历选中艺术/段落文本及编组并包入单一撤销历史组。
  - **Adobe After Effects**：直接更新当前合成中选中文字图层的 `TextDocument.font` 并支持撤销。
  - **PowerPoint / WPS / Microsoft Word**：同时写入 `NameFarEast`（中文字体）与 `NameAscii`，确保中英文选区可靠生效。
  - **Affinity / Premiere Pro / Figma / Sketch / 剪映 / Cinema 4D / Blender**：即时完成系统级临时激活并推送 WebSocket 指令，可直接在软件字体列表中选用。
- **置顶伴随模式 (`Ctrl + Shift + M`)**：一键收起为窄条置顶窗口，贴在 PS / AI / PPT 侧边点选即用。
- **拖拽贴边自动隐藏折叠 & 边缘高亮线**：将窗口拖拽至屏幕左、右或上边缘时自动显示高亮提示线，松手后自动吸附贴边；鼠标离开窗口后平滑折叠收起，鼠标触碰边缘时自动滑出展示（支持多显示器拼接缝防误触及一键取消贴边）。

### 3. 拼音 & 拼音首字母极速搜索
- 基于 SQLite 索引中文名（含多音字组合展开）的全拼与拼音首字母，支持中英混输（例如输入 `syht` 秒出“思源黑体 / Source Han Sans”，`fzxbs` 秒出“方正小标宋”）。

### 4. Cloudflare R2 云备份、内部名称 JSON 索引与自动下载安装
- **双模式架构**：
  - **R2 S3 直连**：填写 R2 Endpoint、Bucket、Access Key ID 与 Secret Access Key，内置纯 Rust AWS SigV4 签名，按 `SHA-256` 自动去重秒传（`fonts/{sha[0..2]}/{sha}.{ext}`），同步写入单字体轻量元数据 JSON（`meta/{sha[0..2]}/{sha}.json`）并合并 `manifest.json`。
  - **Workers Cloud API (`cloud-api/`)**：部署配套 Cloudflare Workers + D1 + R2 服务，提供多端增量同步、远程内部名解析（`/v1/fonts/resolve`）与项目字体集共享。
- **轻量内部完整信息 JSON 索引 &amp; 缺字自动下载安装**：上传云端时自动附带精简 JSON 索引（包含所有英文名、PostScript 名、中文名、Typographic 名等 `name` 表记录与 SFNT 核心参数，不包含逐字符映射以免体积膨胀）。当 PS / AI / PPT 等软件仅识别到英文名或 PostScript 名时，通过顶栏「**缺字匹配**」（`/api/v1/fonts/resolve`）即可精准命中云端字体并自动下载安装到系统或临时激活。

### 5. 开放接口与 TypeScript SDK
- 桌面端内置 Axum HTTP + WebSocket 服务（默认 `http://127.0.0.1:17890`，OpenAPI 规范位于 `/api/v1/openapi.json`，实时事件通道 `ws://127.0.0.1:17890/api/v1/ws`）。
- 提供 `@shibafont/sdk`（[index.ts](file:///d:/Code/ShibaFont/packages/sdk/src/index.ts)），方便 Figma 插件、Adobe UXP 面板、浏览器扩展与外部客户端直接同步和调用。

### 6. 多语言扩展、自动更新与品牌化安装向导
- **中英文切换 & 语言包导出/导入**：支持一键切换简体中文 / 英文，并支持导出当前 JSON 语言包（`shibafont-lang-{code}.json`），由用户自行翻译后重新导入扩展任意语言（程序不做自动机翻）。
- **应用内自动更新**：支持启动检查或手动检查 GitHub Releases 新版本，展示版本号与更新说明，经用户确认后下载安装，并支持**跳过此版本**。
- **品牌化多语言安装程序**：NSIS 与 WiX 安装向导采用 Shiba 暗黑琥珀品牌视觉，安装时自动识别操作系统语言并显示对应的本地化向导界面。

### 7. 可拖拽三栏工作台、家族折叠分组、可变字体轴与圆形笔画放大镜
- **三栏可拖拽调宽 + 底部路径状态栏 (`Ctrl + \`)**：左、中、右三栏均支持拖拽分隔条自由调整宽度（双击恢复默认宽度并自动记忆），中栏底部悬停即时显示目录路径面包屑与格式参数，右侧检查器一键折叠/展开。
- **字体家族集自动分组折叠**：支持启用「家族分组」，同家族多字重/斜体变体自动折叠为单张家族卡片（附带变体切换胶囊、变体数徽章及一键全部展开/折叠）。
- **可变字体（`VF`）支持**：自动识别可变字体并在筛选栏展示 `VF` 筛选标签；在右侧检查器内提供实时**可变字体轴滑块**（`wght` / `wdth` / `opsz` 等），同步联动放大镜与瀑布打样预览。
- **智能分类筛选栏**：按文种、字形风格、字重、斜体、可变体（`VF`）与文件格式自动归类并实时统计数量。
- **圆形光学笔画放大镜 &amp; 单字细节放大**：开启工具栏放大镜后呈现居中跟随指针的**圆形玻璃透镜**（`2x` / `3x` / `4x`），直接放大指针所在位置的字形笔画与像素结构；右侧面板内嵌带基线/网格参考线的单字细节放大镜。
- **查看字体内部完整信息**：解析本地及云端缓存字体的 UPEM、字形数、度量属性、可变轴、字符集、`GSUB`/`GPOS` 特性、SFNT 表结构与完整 `name` 记录，支持一键复制 JSON。
- **右键菜单与拖放导入**：右键卡片支持**打开字体所在目录**、加入同屏对比、查看内部信息、复制名称路径及备份到 R2；支持拖入字体文件、`.zip` 字体包或整目录直接导入。

### 8. 设计文档缺字提取、多字体对比与字体库健康体检
- **设计文档一键提取缺失字体**：支持直接拖入或选择 `.pptx` / `.docx` / `.svg` / `.psd` / `.idml` / `.ai` 设计文档（纯本地解析，不上传文档），自动提取引用字体列表并在「缺字匹配」中一键下载激活。
- **商业授权识别与筛选**：解析字体内置 License 记录自动标注 `开源商用`（OFL / Apache / MIT）与 `免费商用`，并在筛选栏提供一键筛选过滤。
- **项目字体合集打包导出 ZIP**：支持在侧栏项目分组上一键打包导出含 `fonts/` 与 `shibafont-pack.json` 的 `.zip` 便携工程包，也支持直接拖入 `.zip` 解压入库。
- **多字体同屏对比模式**：支持最多 5 款字体同屏对比，自定义对比文本、字号、字距、行高与暗色/白底/纸感背景卡片切换并直接应用。
- **缺字回退提醒与全字形总览面板**：实时检测预览文本在当前字体中是否缺字并给出提醒；检查器新增「字形总览」Tab，支持按字符或 Unicode 编码搜索全字形并点击直达细节放大镜。
- **字体库健康体检与去重**：检测 `SHA-256` 完全重复文件、PostScript 同名冲突及已失效索引记录，支持一键清理无效条目与安全删除非系统重复文件。
- **最近使用、常用频率排序与可取消实时进度条**：自动统计应用次数与最近使用时间，支持全库扫描 / R2 同步细粒度实时进度条及随时取消。

---

## 常用快捷键与交互

| 快捷键 / 手势 | 功能 |
| :--- | :--- |
| `Alt + Shift + F` | 全局呼出快捷键 — 切换迷你置顶伴随窗到 PS / AI / PPT 前方 |
| `↑` / `↓` / `Enter` | 键盘上下键浏览高亮字体列表，`Enter` 直接应用到目标软件 |
| `Ctrl + K` | 聚焦字体 / 拼音首字母搜索框 |
| `Ctrl + \` | 折叠或展开右侧检查器栏 |
| `Ctrl + Shift + M` | 切换置顶伴随模式 |
| `右键点击字体卡片` | 打开字体所在目录、加入同屏对比、放大镜、查看内部信息、复制名称或路径 |
| `拖入文件 / 压缩包 / 文档` | 直接导入 `.ttf`/`.otf`/`.ttc`/`.woff2`/`.zip`/目录，或解析 `.pptx`/`.docx`/`.svg`/`.psd` 引用字体 |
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

### GitHub Actions 自动构建安装包与软件内自动更新
- **持续集成检查（`.github/workflows/ci.yml`）**：每次推送到 `main` 自动检查前端 TypeScript / Vite 构建、Cloudflare Workers &amp; SDK 类型以及 Windows / Ubuntu Rust 单元测试。
- **自动多平台发版（`.github/workflows/release.yml`）**：推送 `v*` 版本标签或在 Actions 中手动触发 `workflow_dispatch`，即可自动打包 Windows（`.exe` / `.msi`）、macOS（`aarch64` / `x86_64` `.dmg`）和 Linux（`.AppImage` / `.deb`）安装包并上传至 GitHub Releases，同时生成带 Tauri v2 Minisign 签名的 `latest.json` 更新清单。
  - 在 GitHub 仓库 **Settings → Secrets and variables → Actions** 中配置 `TAURI_SIGNING_PRIVATE_KEY`（与 `src-tauri/tauri.conf.json` 中的 `plugins.updater.pubkey` 配对），软件内「检查更新 → 确认下载并安装」即可自动完成静默升级与重启。
- **一键同步版本号并触发发版**：
  ```bash
  npm run version:bump -- 0.2.0
  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml
  git commit -m "chore: release v0.2.0"
  git tag v0.2.0
  git push origin main --tags
  ```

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
| `/api/v1/fonts/{id}/inspect` | `GET` | 解析字体完整内部元数据（支持本地与已索引的云端字体） |
| `/api/v1/fonts/resolve` | `POST` | 根据英文名 / PostScript 名等内部名称匹配并自动从云端下载安装 |
| `/api/v1/fonts/import-file` | `POST` | 接收浏览器拖放上传的字体二进制文件并入库 |
| `/api/v1/folders/import-paths` | `POST` | 导入拖放的本地字体路径或文件夹 |
| `/api/v1/fonts/{id}/activate` | `POST` | 在系统会话中临时激活字体 |
| `/api/v1/fonts/{id}/apply` | `POST` | 应用字体到当前或指定目标软件 |
| `/api/v1/fs/list?path=...` | `GET` | 浏览本地磁盘目录（供 Web 目录选择器使用） |
| `/api/v1/ws` | `WS` | 订阅字库变动、应用事件与目标窗口切换推送 |

---

## 开源协议

MIT License.
