import React, { createContext, useCallback, useContext, useMemo } from "react";
import type { CustomLocalePack } from "../types";

export const ZH_CN: Record<string, string> = {
  // Brand & Common
  "app.subtitle": "字体工作台",
  "common.save": "保存",
  "common.saving": "保存中...",
  "common.cancel": "取消",
  "common.close": "关闭",
  "common.confirm": "确定",
  "common.add": "添加",
  "common.copy": "复制",
  "common.copied": "已复制 {label}",
  "common.copyFailed": "复制失败",
  "common.offline": "离线",

  // TitleBar
  "title.rescan": "扫描",
  "title.rescanning": "扫描中",
  "title.rescanTooltip": "重新扫描系统与本地目录字体",
  "title.r2Sync": "R2 同步",
  "title.syncing": "同步中",
  "title.r2SyncTooltip": "同步与备份字体到 Cloudflare R2",
  "title.apiTooltip": "本地与云端同步 API 接口",
  "title.pinEnter": "置顶伴随模式：贴在 PS/AI/PPT 旁使用 (Ctrl+Shift+M)",
  "title.pinExit": "退出置顶伴随模式 (Ctrl+Shift+M)",
  "title.themeTooltip": "切换主题（暗黑 / 瓷白 / 纸感）",
  "title.settingsTooltip": "设置（语言 / 目录 / 联动 / R2 / 更新）",
  "title.minimize": "最小化",
  "title.maximize": "最大化",
  "title.restore": "还原窗口",
  "title.hideToTray": "隐藏到系统托盘",

  // Themes
  "theme.dark": "暗黑",
  "theme.light": "瓷白",
  "theme.paper": "纸感",
  "theme.darkFull": "暗黑碳曜",
  "theme.lightFull": "明净瓷白",
  "theme.paperFull": "暖调纸感",

  // Sidebar
  "sidebar.library": "字体库",
  "sidebar.allFonts": "全部字体",
  "sidebar.systemFonts": "系统已安装",
  "sidebar.activatedFonts": "已激活可用",
  "sidebar.favoriteFonts": "我的收藏",
  "sidebar.cloudFonts": "R2 云端字库",
  "sidebar.folders": "指定文件夹",
  "sidebar.addFolderTooltip": "添加本地字体目录",
  "sidebar.addFolder": "添加字体目录",
  "sidebar.rescanFolder": "重扫此目录",
  "sidebar.removeFolder": "移除目录监听",
  "sidebar.collections": "项目字体集",
  "sidebar.newCollection": "新建字体集",
  "sidebar.collectionPlaceholder": "字体集名称...",
  "sidebar.collectionEmpty": "可按项目或客户整理字体集",
  "sidebar.deleteCollection": "删除字体集",
  "sidebar.r2Backup": "R2 云端备份",
  "sidebar.r2Syncing": "正在同步 R2...",
  "sidebar.apiCard": "同步接口",

  // Toolbar
  "toolbar.searchPlaceholder": "搜索字体名 / 拼音 / 首字母 (如 syht, fzxbs)...",
  "toolbar.targetAuto": "自动感知前景软件",
  "toolbar.targetPrefix": "自动",
  "toolbar.targetUnknown": "未检测到设计/办公软件",
  "toolbar.targetLockPrefix": "锁定",
  "toolbar.targetTooltipDefault": "切换或打开 PS / AI / ID / CDR / AE / PPT 等软件后自动识别",
  "toolbar.groupDesign": "平面与排版",
  "toolbar.groupMotion": "影视与三维",
  "toolbar.groupOffice": "办公与演示",
  "toolbar.modeDirect": "直连应用",
  "toolbar.modeActivate": "激活+同步",
  "toolbar.targetTooltipWindow": "当前关联窗口：{title}",
  "toolbar.clickToApply": "点击即应用",
  "toolbar.clickToApplyTooltip": "开启后，点击字体卡片即自动应用到当前目标软件",
  "toolbar.previewPlaceholder": "输入自定义预览文案...",
  "toolbar.presetMixed": "中英混排",
  "toolbar.presetMixedText": "山川湖海，排版之美 · Design Typography 0123456789",
  "toolbar.presetPoster": "海报标题",
  "toolbar.presetPosterText": "万物生长 · SHIBAFONT STUDIO 2026",
  "toolbar.presetDigits": "数字字母",
  "toolbar.presetDigitsText": "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 AaBbCc",
  "toolbar.fontSize": "字号",
  "toolbar.sortName": "按名称排序",
  "toolbar.sortRecent": "按最近更新",
  "toolbar.sortWeight": "按字重排序",
  "toolbar.viewList": "列表视图",
  "toolbar.viewGrid": "双栏网格视图",

  // FontList & Card
  "list.emptyTitle": "暂无匹配字体",
  "list.emptyDesc": "支持输入中文名、英文名、全拼或拼音首字母（如 syht），也可以在左侧添加本地字体文件夹。",
  "card.sourceSystem": "系统",
  "card.sourceCloud": "云端",
  "card.sourcePublic": "官方免费",
  "card.sourceFolder": "本地目录",
  "card.activated": "已激活可用",
  "card.inactive": "未激活",
  "card.apply": "应用",
  "card.applyTooltip": "应用到当前目标软件 (PS/AI/PPT)",
  "card.copyNameTooltip": "复制字体名称",
  "card.activateTooltip": "临时激活（免安装）",
  "card.deactivateTooltip": "停用临时字体",
  "card.favoriteTooltip": "收藏字体",
  "card.unfavoriteTooltip": "取消收藏",
  "card.cloudDownloadTooltip": "从 R2 下载到本地",
  "card.cloudSyncedTooltip": "已同步到 R2 云端",
  "card.cloudUploadTooltip": "备份此字体到 R2",
  "card.detailTooltip": "查看详情与字形瀑布",

  // Detail Drawer
  "detail.applyBtn": "应用到目标软件",
  "detail.activated": "已激活",
  "detail.activateBtn": "临时激活",
  "detail.waterfall": "字号瀑布打样",
  "detail.waterfallText": "字形之美 ShibaFont 0123",
  "detail.tagsTitle": "标签（支持搜索命中）",
  "detail.tagsPlaceholder": "添加标签 (如: 标题 / 衬线 / 商用)...",
  "detail.collectionsTitle": "所属项目字体集",
  "detail.metaTitle": "字体技术参数",
  "detail.metaPinyin": "拼音首字母",
  "detail.metaWeightFmt": "字重 / 格式",
  "detail.metaVersion": "版本",
  "detail.localPath": "本地路径",
  "detail.revealInFolder": "在文件管理器中定位",
  "detail.licenseTitle": "商用授权管理",
  "detail.licenseNotePlaceholder": "授权备注 / 合同号 / 适用项目...",
  "detail.licenseExpiresLabel": "到期日",
  "detail.licenseSaveOne": "保存当前字体",
  "detail.licenseSaveFamily": "整家族应用",

  // Folder Picker Dialog
  "picker.title": "选择字体文件夹",
  "picker.browserTitle": "弹出系统文件夹选择框（浏览器本地授权）",
  "picker.browserDesc": "无需桌面端也可直接选择硬盘任意字体目录并在网页中实时打样预览",
  "picker.browserBtn": "弹出系统对话框",
  "picker.diskTitle": "本地磁盘目录浏览（写入桌面索引 · 支持 PS/AI/PPT 应用与 R2 备份）",
  "picker.upDir": "返回上一级",
  "picker.pathPlaceholder": "输入或粘贴本地目录路径，如 D:\\Fonts",
  "picker.openDir": "打开",
  "picker.emptySubdirs": "此目录下没有子文件夹",
  "picker.fontsCount": "{count} 字体",
  "picker.aliasPlaceholder": "可选：目录别名（留空默认取文件夹名称）",
  "picker.addAndScan": "添加并扫描此文件夹",
  "picker.scanning": "扫描中...",
  "picker.bridgeOffline": "未检测到本地桌面服务 (127.0.0.1:17890)，可使用上方「系统对话框选择文件夹」直接加载字体预览。",
  "picker.pathRequired": "请先选择或输入一个本地文件夹路径",

  // Settings Dialog
  "settings.title": "ShibaFont 设置",
  "settings.tabAppearance": "外观与语言",
  "settings.tabFolders": "字体目录",
  "settings.tabBridge": "软件联动",
  "settings.tabCloud": "R2 云备份",
  "settings.tabApi": "开放接口",
  "settings.tabUpdates": "自动更新",
  "settings.themeTitle": "界面主题（沿用 ShibaPlan Linear 质感）",
  "settings.grainTitle": "纸张纤维质感纹理",
  "settings.grainDesc": "叠加细腻微噪点纹理，提升字形打样阅读沉浸感",
  "settings.accentTitle": "点缀强调色",
  "settings.langTitle": "界面语言与自定义语言包",
  "settings.langHint": "支持导出 JSON 语言包自行翻译后再导入，实现任意语言扩展（程序不做自动翻译）。",
  "settings.exportLang": "导出语言包",
  "settings.importLang": "导入语言包",
  "settings.deleteCustomLang": "删除自定义语言",
  "settings.langImported": "已导入并切换语言：{name}",
  "settings.langInvalid": "语言包格式无效，请检查 JSON 中的 code、name 与 strings 字段",
  "settings.langExported": "已导出语言包：shibafont-lang-{code}.json",
  "settings.scanSystem": "扫描系统已安装字体",
  "settings.scanSystemDesc": "自动索引 Windows / macOS / Linux 系统字体目录",
  "settings.autoDeactivate": "退出程序时自动停用临时字体",
  "settings.autoDeactivateDesc": "保持系统字体表干净，仅在软件运行时激活自定义文件夹字体",
  "settings.customFolders": "本地自定义字体目录（实时监听变化）",
  "settings.addDir": "添加目录",
  "settings.noFolders": "尚未添加自定义文件夹",
  "settings.fontsUnit": "{count} 款",
  "settings.rescan": "重扫",
  "settings.remove": "移除",
  "settings.folderDefaultLicense": "默认授权：",
  "settings.folderAutoDetect": "自动识别",
  "settings.folderSyncCloud": "同步 R2",
  "settings.clickApply": "点击字体卡片即应用到目标软件",
  "settings.clickApplyDesc": "未安装字体会自动先执行系统级临时激活，再注入目标软件",
  "settings.detectedApp": "当前感知到的上一个前景软件",
  "settings.appType": "应用类型",
  "settings.windowTitle": "窗口标题",
  "settings.adaptersTitle": "已内置适配软件",
  "settings.adapterPpt": "PowerPoint / WPS 演示：选中文本框或文字后点击字体，自动同时设置中文字体 (NameFarEast) 与西文字体。",
  "settings.adapterPs": "Adobe Photoshop：选中文字图层后点击字体，通过 PostScript Name 精准切换字体。",
  "settings.adapterAi": "Adobe Illustrator：选中文本对象后点击字体，自动匹配 TextFont 并应用。",
  "settings.adapterId": "Adobe InDesign：通过 ExtendScript 遍历选中文本范围与文本框，直接应用 PostScript / 家族字体。",
  "settings.adapterCdr": "CorelDRAW：支持组与艺术/段落文本形状的 COM 自动化批量切换，并计入撤销历史组。",
  "settings.adapterAe": "Adobe After Effects：直接更新当前合成中选中文字图层的字体并支持一键撤销。",
  "settings.adapterWord": "Word / WPS 文字：选中文本后同时设置中文字体与西文字体。",
  "settings.adapterFigma": "Affinity / Premiere / Figma / 剪映 / C4D 等：完成系统级激活并推送 WebSocket 指令，可直接在软件字体列表选用。",
  "settings.r2Direct": "R2 S3 直连模式",
  "settings.r2DirectDesc": "个人零部署，直接填写 R2 API Key 备份与恢复",
  "settings.workersMode": "Workers Cloud API",
  "settings.workersModeDesc": "连接 Cloudflare Workers + D1 + R2 多端/插件同步服务",
  "settings.r2Bucket": "Bucket 名称",
  "settings.r2Prefix": "存储路径前缀",
  "settings.includeSystem": "全量同步时包含系统自带字体（默认仅备份自定义文件夹与收藏字体）",
  "settings.testConn": "测试连接",
  "settings.saveAndSync": "保存并立即同步",
  "settings.publicCatalogTitle": "官方免费商用字库（缺字同步与打包）",
  "settings.publicCatalogBadge": "只读 · 按需下载 · 不可上传",
  "settings.publicCatalogDesc": "仅在「缺字匹配」和「工程打包字体」时按需匹配并下载缺失的免费商用字体，不会把全量云端字库塞入您的本地列表。",
  "settings.publicCatalogEnable": "启用官方免费商用字库按需源",
  "settings.publicCatalogModeJson": "静态 JSON 索引（推荐）",
  "settings.publicCatalogModeJsonDesc": "直连 R2 公开域名 / CDN 缓存 public-index.json / manifest.json",
  "settings.publicCatalogModeApi": "只读 Resolve API",
  "settings.publicCatalogModeApiDesc": "连接公开只读 Workers /v1/fonts/resolve 接口",
  "settings.publicCatalogUrlJson": "R2 公开域名或 manifest.json 地址",
  "settings.publicCatalogUrlApi": "只读 Workers API 地址",
  "settings.publicCatalogUrlHint": "不含任何上传密钥；打包发布前也可通过源代码常量或环境变量 SHIBAFONT_PUBLIC_CATALOG_URL 预置。",
  "settings.publicCatalogPrefix": "索引目录前缀",
  "settings.publicCatalogTest": "测试只读连接",
  "settings.publicCatalogRefresh": "保存并刷新索引缓存",
  "settings.privateCloudTitle": "我的私有 R2 / Workers 存储（可选）",
  "settings.privateCloudBadge": "可选 · 私有读写",
  "settings.privateCloudDesc": "完全可选。填写您自己的 R2 密钥或自建 Workers 用于备份和同步个人字库；与上方官方只读源完全隔离。",
  "settings.publishSlimIndex": "发布精简公开索引",
  "settings.publishSlimIndexTooltip": "基于当前 R2 字库生成极小的 public-index.json（去掉底层 SFNT 表详情，保留全部别名匹配，体积缩减约 85%~90%）",
  "settings.onlyFreeCommercial": "仅上传开源 / 免费商用字体（公开桶防误传安全锁）",
  "settings.cacheTitle": "云端本地缓存管理",
  "settings.cacheSummary": "已缓存 {count} 个云端字体文件（共 {size}）",
  "settings.cacheClearBtn": "一键清理缓存",
  "settings.cacheCleared": "已清理 {count} 个缓存文件（释放 {size}）",
  "resolve.publicSourceReady": "已启用官方免费商用字库（缺字同步与打包按需下载）",
  "resolve.publicSourceBadge": "官方免商源已就绪",
  "settings.apiPort": "本地 HTTP/WS 端口",
  "settings.apiAllowLan": "允许局域网访问 (重启生效)",
  "settings.apiToken": "接口认证 Bearer Token",
  "settings.resetToken": "重置",
  "settings.runtimeStatus": "当前运行状态",
  "settings.notStarted": "未启动",
  "settings.saveSettings": "保存设置",

  // Updates Settings & Dialog
  "update.tabAutoCheck": "启动时自动检查新版本",
  "update.tabAutoCheckDesc": "启动桌面端时检查 GitHub Releases 最新版本（跳过版本不会重复弹窗）",
  "update.currentVersion": "当前版本",
  "update.skippedVersion": "当前已跳过版本：v{ver}",
  "update.clearSkipped": "取消跳过",
  "update.checkNow": "立即检查更新",
  "update.checking": "检查中...",
  "update.upToDate": "已是最新版本 v{ver}",
  "update.dialogTitle": "发现新版本",
  "update.versionChange": "当前 v{cur} → 最新 v{latest}",
  "update.publishedAt": "发布于 {date}",
  "update.notesEmpty": "暂无详细更新说明。",
  "update.downloading": "正在下载更新...",
  "update.installing": "正在安装更新...",
  "update.restarting": "安装完成，正在重启...",
  "update.confirmInstall": "下载并安装",
  "update.openRelease": "前往发布页下载",
  "update.skipVersion": "跳过此版本",
  "update.later": "暂不更新",
  "update.failed": "检查或更新失败：{err}",
  "update.skippedNotice": "已跳过版本 v{ver}",

  // API Docs Dialog
  "api.title": "开放同步接口（客户端 & 插件接入）",
  "api.wsPush": "WebSocket 推送",
  "api.openapiSpec": "OpenAPI 规范",
  "api.coreEndpoints": "核心本地端点",
  "api.curlTitle": "cURL 快速测试",
  "api.sdkTitle": "@shibafont/sdk 插件接入示例",

  // Status Bar & Notifications
  "status.summary": "显示 {shown} / 总计 {total} 款字体",
  "status.activatedSynced": "已激活 {activated} · 已同步 R2 {synced}",
  "status.shortcuts": "Ctrl+K 搜索 · Ctrl+Shift+M 伴随置顶",
  "status.switchLang": "切换界面语言",
  "status.switchTheme": "切换主题",
  "status.checkUpdate": "点击检查更新",
  "status.updateAvailable": "发现新版本 v{ver}，点击查看更新",
  "notice.settingsSaved": "设置已保存",
  "notice.tokenReset": "已重置本地接口 Token",
  "notice.scanDone": "扫描完成：共 {total} 款字体 ({ms}ms)",
  "notice.folderAdded": "已添加「{name}」，索引 {count} 款字体",
  "notice.browserFolderLoaded": "已通过网页目录授权加载「{name}」({count} 款字体)",
  "notice.folderRescanned": "目录重扫完成：{count} 款字体",
  "notice.folderRemoved": "已移除自定义字体目录",
  "notice.browserFolderRemoved": "已移除网页临时目录",
  "notice.browserRescanHint": "网页临时授权目录请通过重新选择文件夹刷新",
  "notice.collectionCreated": "已创建字体集「{name}」",
  "notice.collectionDeleted": "已删除字体集",
  "notice.fontActivated": "已临时激活「{name}」",
  "notice.fontDeactivated": "已停用「{name}」",
  "notice.downloadingCloud": "正在从云端下载「{name}」...",
  "notice.downloadedCloud": "已下载「{name}」到本地缓存",
  "notice.uploadingCloud": "正在上传「{name}」到 R2...",
  "notice.uploadedCloud": "已备份「{name}」到 R2",
  "notice.importedPaths": "已导入 {count} 个字体（总计 {total} 款）",
  "notice.importedWebFiles": "已导入 {count} 个字体文件到本地字体库",
  "notice.noFontFilesDropped": "拖入的文件中未包含支持的字体（.ttf / .otf / .ttc / .woff2）",
  "notice.licenseUpdated": "已更新 {count} 款字体的授权信息",
  "notice.folderOptionsUpdated": "已更新目录授权与同步设置",

  // Toolbar Magnifier & Right Panel
  "toolbar.magnifier": "放大镜",
  "toolbar.magnifierTooltip": "开启后悬停字体卡片即可放大查看字形细节",
  "toolbar.toggleRightPanel": "折叠/展开右侧详情栏 (Ctrl+\\)",
  "loupe.btn": "放大镜",
  "loupe.toggleTooltip": "开启/关闭卡片悬停放大镜",
  "loupe.detailTitle": "单字细节放大镜",
  "loupe.guidesTooltip": "显示字形网格与基线参考线",
  "loupe.guides": "参考线",
  "loupe.zoom": "缩放",

  // Auto-Categorization Filter Bar
  "filter.title": "自动分类",
  "filter.all": "全部",
  "filter.autoLabel": "智能分类",
  "filter.scriptLabel": "文种",
  "filter.styleLabel": "风格",
  "filter.weightLabel": "字重",
  "filter.formatLabel": "格式",
  "filter.scriptCjk": "中文 / CJK",
  "filter.scriptLatin": "西文 / Latin",
  "filter.scriptSymbol": "符号 / 图标",
  "filter.styleSans": "黑体·无衬线",
  "filter.styleSerif": "宋体·衬线",
  "filter.styleScript": "楷书·手写",
  "filter.styleMono": "等宽·代码",
  "filter.styleDisplay": "艺术·展示",
  "filter.weightLight": "细体",
  "filter.weightRegular": "常规",
  "filter.weightMedium": "中等",
  "filter.weightBold": "粗体",
  "filter.italic": "斜体",
  "filter.variable": "可变体 VF",
  "filter.reset": "重置筛选",
  "filter.licenseLabel": "授权",
  "filter.licenseSafeCommercial": "安全商用（开源+免商+已购）",

  // Toolbar Group & TitleBar Resolve
  "toolbar.groupFamily": "家族分组",
  "toolbar.groupFamilyTooltip": "按字体家族自动分组折叠变体（Light / Regular / Bold 等）",
  "family.expand": "展开该家族所有变体",
  "family.collapse": "折叠该家族",
  "family.countBadge": "{count} 款",
  "family.variableTooltip": "支持可变字体轴 (Variable Font)",
  "family.summaryBar": "已按家族折叠：{families} 个多变体家族（共 {total} 款字体）",
  "family.expandAll": "全部展开",
  "family.collapseAll": "全部折叠",
  "inspector.variableAxesTitle": "可变字体轴调试 (Variable Axes)",
  "title.resolve": "缺字匹配",
  "title.resolveTooltip": "根据英文名 / PostScript 名称智能匹配并自动从云端下载安装字体",

  // Resolve & Auto-Install Dialog
  "resolve.title": "智能字体匹配与自动下载安装",
  "resolve.desc": "输入或粘贴设计软件报错的缺失字体名（支持英文家族名、PostScript 名、中文名，如 SourceHanSansCN-Bold），ShibaFont 会自动比对本地与云端内部元数据索引并下载激活或安装。",
  "resolve.inputLabel": "字体名称列表（换行或逗号分隔）",
  "resolve.fillSample": "填入示例",
  "resolve.placeholder": "例如：\nSourceHanSansCN-Bold\nAlibaba PuHuiTi 2.0\nInter",
  "resolve.modeLabel": "匹配后处理：",
  "resolve.modeInstall": "永久安装到系统",
  "resolve.modeActivate": "仅临时会话激活",
  "resolve.syncFirst": "匹配前刷新云端索引",
  "resolve.runBtn": "匹配并自动安装",
  "resolve.runBtnCount": "匹配并安装 ({count})",
  "resolve.running": "正在匹配与下载...",
  "resolve.tabApp": "直连应用",
  "resolve.tabDoc": "文档提取",
  "resolve.tabManual": "手动输入",
  "resolve.parsedCount": "已识别 {count} 个字体",
  "resolve.editManually": "手动编辑名单",
  "resolve.emptyFiltered": "当前筛选下没有字体",
  "resolve.filterRestricted": "高风险 ({count})",
  "resolve.emptyInput": "请先输入至少一个字体名称",
  "resolve.doneSummary": "匹配完成：{matched}/{total} 款命中，已安装或激活 {installed} 款",
  "resolve.statusDownloadedInstalled": "已下载并安装",
  "resolve.statusDownloadedActivated": "已下载并激活",
  "resolve.statusInstalled": "已安装",
  "resolve.statusAlreadyInstalled": "系统已安装",
  "resolve.statusActivated": "已临时激活",
  "resolve.statusMatchedCloud": "命中云端待下载",
  "resolve.statusNotFound": "未匹配",

  // Context Menu
  "ctx.apply": "应用到目标软件",
  "ctx.openFolder": "打开字体所在目录",
  "ctx.openLoupe": "放大镜查看细节",
  "ctx.inspectInternals": "查看内部完整信息",
  "ctx.copyFamily": "复制字体名称",
  "ctx.copyPostScript": "复制 PostScript 名称",
  "ctx.copyPath": "复制完整文件路径",
  "ctx.syncR2": "备份到 R2 云端",
  "ctx.quickLicense": "快速标记授权",

  // Center Status Bar
  "centerBar.hoverHint": "悬停任意字体卡片可查看目录路径与格式参数",

  // Right Inspector & Loupe & Internal Info
  "inspector.title": "右侧检查器",
  "inspector.collapse": "折叠右侧栏",
  "inspector.expand": "展开右侧栏",
  "inspector.selectHint": "点击任意字体卡片查看详情、单字放大与完整内部元数据",
  "inspector.viewFullInternals": "查看完整内部文件信息 (SFNT / OpenType / Name 表)",
  "inspector.tabOverview": "概览与放大",
  "inspector.tabInternals": "内部完整信息",
  "inspector.loupeTitle": "字形细节放大镜",
  "inspector.guides": "参考线",
  "inspector.internalsLoading": "正在解析 OpenType / SFNT 内部表...",
  "inspector.internalsUnsupported": "当前字体仅在浏览器或云端占位中，无法读取本地 SFNT 二进制表",
  "inspector.metricsTitle": "度量与属性",
  "inspector.axesTitle": "可变字体轴 (Axes)",
  "inspector.scriptsTitle": "字符集支持",
  "inspector.featuresTitle": "OpenType 排版特性",
  "inspector.tablesTitle": "SFNT 内部表结构 ({count})",
  "inspector.namesTitle": "完整 Name 表记录 ({count})",
  "inspector.copyJson": "复制完整 JSON",
  "internals.localOnly": "当前字体仅在浏览器或云端占位中，无法读取本地 SFNT 二进制表",
  "internals.loading": "正在解析 OpenType / SFNT 内部表...",
  "internals.metricsTitle": "度量与属性",
  "internals.copyJson": "复制完整 JSON",
  "internals.flags": "字形标志",
  "internals.embed": "嵌入权限",
  "internals.axesTitle": "可变字体轴 (Axes)",
  "internals.scriptsTitle": "字符集支持",
  "internals.featuresTitle": "OpenType 排版特性",
  "internals.tablesTitle": "SFNT 内部表结构",
  "internals.namesTitle": "完整 Name 表记录",

  // Drag & Drop Overlay
  "drop.title": "松开以导入字体文件、压缩包或设计文档",
  "drop.desc": "支持 .ttf / .otf / .ttc / .woff2 / .zip、字体目录，以及 .pptx / .docx / .svg / .psd / .idml / .ai",

  // License & Commercial Filter
  "license.openSource": "开源商用",
  "license.freeCommercial": "免费商用",
  "license.purchased": "已购商业授权",
  "license.check": "需核查授权",
  "license.commercialCheck": "需核查授权",
  "license.restricted": "禁商用/高风险",
  "license.manualBadge": "手动标定",
  "filter.freeCommercial": "免费商用",

  // Sidebar & Toolbar Additions
  "sidebar.recent": "最近使用",
  "sidebar.audit": "库健康体检",
  "sidebar.exportZip": "打包导出 ZIP",
  "sidebar.shortcutHint": "快捷键 Alt+Shift+F 呼出迷你置顶窗",
  "toolbar.sortPopular": "常用频率",
  "toolbar.sortSize": "文件大小",
  "toolbar.compareBtn": "对比 ({count})",
  "toolbar.compareEmpty": "同屏对比",

  // Context Menu & Compare Dialog
  "menu.addCompare": "加入同屏对比",
  "menu.removeCompare": "移出同屏对比",
  "compare.title": "多字体同屏对比",
  "compare.subtitle": "支持同时对比最多 5 款字体的字重、间距与视觉表现",
  "compare.empty": "尚未添加对比字体",
  "compare.addHint": "在字体卡片或右键菜单中点击「加入对比」（最多 5 款）",
  "compare.remove": "移出",
  "compare.clear": "清空",
  "compare.sample": "对比文本",
  "compare.size": "字号",
  "compare.tracking": "字距",
  "compare.lineHeight": "行高",
  "compare.bg": "背景",
  "compare.apply": "应用字体",
  "toast.compareLimit": "最多同时对比 5 款字体",

  // Inspector Coverage & Glyph Grid
  "inspector.tabGlyphs": "字形总览",
  "inspector.missingGlyphs": "缺字提醒：当前字体缺少 \"{chars}\" 等 {count} 个字符，预览将回退系统字体",
  "inspector.allGlyphsSupported": "完整覆盖当前预览文本（{count}/{total} 字符）",
  "inspector.glyphSearch": "按字符或编码搜索（如 永 或 4E00）...",
  "inspector.glyphTotal": "已加载 {loaded} / {total} 个映射字形",
  "inspector.glyphLoadMore": "加载更多字形",
  "inspector.glyphClickLoupe": "点击任意字形可在放大镜中查看笔画细节",
  "inspector.glyphEmpty": "未找到匹配的字形（仅支持本地字体文件读取）",

  // Document Extraction
  "resolve.dropDocTitle": "拖拽或选择设计文档自动提取引用字体",
  "resolve.dropDocHint": "支持 .pptx / .docx / .svg / .psd / .idml / .ai（本地解析，无需上传文档）",
  "resolve.pickDocBtn": "选择设计文档",
  "resolve.docExtracted": "已从《{name}》提取 {count} 个字体引用",
  "resolve.docEmpty": "文档《{name}》中未检测到明确的字体声明",

  // Library Health Audit
  "audit.title": "字体库健康体检与去重",
  "audit.subtitle": "检测完全相同文件 (SHA-256)、PostScript 同名冲突与已失效索引",
  "audit.tabDuplicates": "重复文件 ({count})",
  "audit.tabConflicts": "同名冲突 ({count})",
  "audit.tabMissing": "失效记录 ({count})",
  "audit.reclaimable": "可释放空间",
  "audit.removeEntry": "移出索引",
  "audit.deleteFile": "删除磁盘文件",
  "audit.deleteConfirm": "确定永久删除磁盘文件 {name} 吗？",
  "audit.systemProtected": "系统受保护",
  "audit.cleanMissing": "一键清理全部失效记录",
  "audit.empty": "恭喜，当前分组未发现异常！",
  "audit.refresh": "重新检测",

  // Progress & Toasts
  "progress.scanning": "正在扫描本地字体",
  "progress.syncing": "正在同步云端字体库",
  "progress.cancel": "取消",
  "progress.cancelling": "正在取消...",
  "toast.exportZipSuccess": "已导出《{name}》字体包（{count} 个文件）",
  "toast.exportZipError": "导出字体合集包失败: {error}",
  "toast.globalPinActive": "已通过全局快捷键 Alt+Shift+F 呼出迷你置顶窗",

  // Edge Dock Auto-Hide
  "edgeDock.previewHint": "松开即可贴边自动隐藏",
  "edgeDock.dockedBadge": "贴边隐藏中 · 取消",
  "edgeDock.dockedTooltip": "鼠标移出窗口后自动折叠至屏幕边缘，点击取消贴边",
  "settings.edgeDockHide": "拖拽到屏幕边缘自动隐藏折叠",
  "settings.edgeDockHideDesc": "将窗口拖至左/右/上屏幕边缘时显示高亮线并自动贴边折叠，鼠标移至边缘自动滑出",

  // Active App Extraction & Project Font Packaging
  "resolve.activeAppTitle": "直连当前打开的应用",
  "resolve.activeAppAuto": "自动跟随前景软件",
  "resolve.activeAppDetecting": "等待识别设计/办公软件...",
  "resolve.activeAppUnsupported": "{app} 暂不支持直连读取文档，可拖入导出文件或粘贴字体名",
  "resolve.readActiveBtn": "读取当前应用字体",
  "resolve.readingActive": "正在读取文档...",
  "resolve.activeSummary": "{app} · 《{doc}》 · 共 {total} 款字体（缺失 {missing} 款）",
  "resolve.activeUnsaved": "未保存文档",
  "resolve.activeProjectDir": "项目路径：{dir}",
  "resolve.filterMissingOnly": "仅缺失字体 ({count})",
  "resolve.filterAllFonts": "全部文档字体 ({count})",
  "resolve.allInstalledHint": "文档所用字体均已在当前系统/会话中就绪，可直接点击下方打包字体。",
  "resolve.chipInstalled": "已就绪",
  "resolve.chipLocalMatch": "本地未激活",
  "resolve.chipCloudMatch": "云端可下载",
  "resolve.chipMissing": "未找到",
  "resolve.riskAuditTitle": "文档版权风险体检",
  "resolve.riskSafe": "可安全商用 {count}",
  "resolve.riskCheck": "待核查 {count}",
  "resolve.riskRestricted": "禁商用/高风险 {count}",
  "package.title": "打包项目字体到文件夹",
  "package.folderNameLabel": "字体文件夹名",
  "package.destPreview": "将创建于：{path}",
  "package.destPickHint": "未获取到保存路径，点击打包将弹出文件夹选择框",
  "package.skipRestricted": "打包时跳过禁商用 / 高风险字体（并在说明文件中提示风险）",
  "package.shortDir": "打包目录",
  "package.skipRestrictedShort": "跳过禁商用",
  "package.btnRun": "打包 {count} 款字体",
  "package.btnPickAndRun": "选择目录并打包 ({count})",
  "package.running": "正在打包字体...",
  "package.doneSummary": "已打包 {count} 款字体（{size}）至 {dir}",
  "package.missingNote": "{count} 款未能打包：{names}",
  "package.openFolder": "打开字体文件夹",
  "package.emptyFonts": "请先读取文档字体或输入要打包的字体名称",
};

export const EN_US: Record<string, string> = {
  // Brand & Common
  "app.subtitle": "Font Studio",
  "common.save": "Save",
  "common.saving": "Saving...",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.confirm": "Confirm",
  "common.add": "Add",
  "common.copy": "Copy",
  "common.copied": "Copied {label}",
  "common.copyFailed": "Copy failed",
  "common.offline": "Offline",

  // TitleBar
  "title.rescan": "Rescan",
  "title.rescanning": "Scanning",
  "title.rescanTooltip": "Rescan system and watched local font folders",
  "title.r2Sync": "R2 Sync",
  "title.syncing": "Syncing",
  "title.r2SyncTooltip": "Backup and sync fonts with Cloudflare R2",
  "title.apiTooltip": "Local & Cloud Sync API reference",
  "title.pinEnter": "Mini Pin Mode: stay on top beside PS/AI/PPT (Ctrl+Shift+M)",
  "title.pinExit": "Exit Mini Pin Mode (Ctrl+Shift+M)",
  "title.themeTooltip": "Cycle theme (Dark / Light / Paper)",
  "title.settingsTooltip": "Settings (Language / Folders / App Bridge / R2 / Updates)",
  "title.minimize": "Minimize",
  "title.maximize": "Maximize",
  "title.restore": "Restore",
  "title.hideToTray": "Hide to System Tray",

  // Themes
  "theme.dark": "Dark",
  "theme.light": "Light",
  "theme.paper": "Paper",
  "theme.darkFull": "Obsidian Dark",
  "theme.lightFull": "Porcelain Light",
  "theme.paperFull": "Warm Paper",

  // Sidebar
  "sidebar.library": "Library",
  "sidebar.allFonts": "All Fonts",
  "sidebar.systemFonts": "System Installed",
  "sidebar.activatedFonts": "Active in Session",
  "sidebar.favoriteFonts": "Favorites",
  "sidebar.cloudFonts": "R2 Cloud Library",
  "sidebar.folders": "Watched Folders",
  "sidebar.addFolderTooltip": "Add local font folder",
  "sidebar.addFolder": "Add Font Folder",
  "sidebar.rescanFolder": "Rescan folder",
  "sidebar.removeFolder": "Remove folder watch",
  "sidebar.collections": "Collections",
  "sidebar.newCollection": "New collection",
  "sidebar.collectionPlaceholder": "Collection name...",
  "sidebar.collectionEmpty": "Group fonts by project or client",
  "sidebar.deleteCollection": "Delete collection",
  "sidebar.r2Backup": "R2 Cloud Backup",
  "sidebar.r2Syncing": "Syncing to R2...",
  "sidebar.apiCard": "Sync API",

  // Toolbar
  "toolbar.searchPlaceholder": "Search font name / Pinyin / initials (e.g. syht, roboto)...",
  "toolbar.targetAuto": "Auto-detect active app",
  "toolbar.targetPrefix": "Auto",
  "toolbar.targetUnknown": "No design app detected",
  "toolbar.targetLockPrefix": "Lock",
  "toolbar.targetTooltipDefault": "Switch to PS / AI / ID / CDR / AE / PPT to auto-detect",
  "toolbar.groupDesign": "Design & Layout",
  "toolbar.groupMotion": "Video & 3D",
  "toolbar.groupOffice": "Office & Slides",
  "toolbar.modeDirect": "Direct",
  "toolbar.modeActivate": "Activate",
  "toolbar.targetTooltipWindow": "Target window: {title}",
  "toolbar.clickToApply": "Click to Apply",
  "toolbar.clickToApplyTooltip": "When enabled, clicking a font card applies it directly to the target app",
  "toolbar.previewPlaceholder": "Type custom specimen text...",
  "toolbar.presetMixed": "Mixed CJK",
  "toolbar.presetMixedText": "山川湖海，排版之美 · Design Typography 0123456789",
  "toolbar.presetPoster": "Headline",
  "toolbar.presetPosterText": "CRAFTED TYPE · SHIBAFONT STUDIO 2026",
  "toolbar.presetDigits": "Alphanumeric",
  "toolbar.presetDigitsText": "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 AaBbCc",
  "toolbar.fontSize": "Size",
  "toolbar.sortName": "Sort by Name",
  "toolbar.sortRecent": "Recently Updated",
  "toolbar.sortWeight": "Sort by Weight",
  "toolbar.viewList": "List view",
  "toolbar.viewGrid": "2-column grid view",

  // FontList & Card
  "list.emptyTitle": "No matching fonts",
  "list.emptyDesc": "Search by font name, Pinyin, or initials (e.g. syht), or add a local font folder on the left.",
  "card.sourceSystem": "System",
  "card.sourceCloud": "Cloud",
  "card.sourcePublic": "Official Free",
  "card.sourceFolder": "Folder",
  "card.activated": "Active in OS session",
  "card.inactive": "Inactive",
  "card.apply": "Apply",
  "card.applyTooltip": "Apply to active target app (PS/AI/PPT)",
  "card.copyNameTooltip": "Copy font name",
  "card.activateTooltip": "Temporarily activate (no install)",
  "card.deactivateTooltip": "Deactivate temporary font",
  "card.favoriteTooltip": "Add to favorites",
  "card.unfavoriteTooltip": "Remove from favorites",
  "card.cloudDownloadTooltip": "Download from R2 to local cache",
  "card.cloudSyncedTooltip": "Synced to Cloudflare R2",
  "card.cloudUploadTooltip": "Back up font to R2",
  "card.detailTooltip": "Inspect details & waterfall",

  // Detail Drawer
  "detail.applyBtn": "Apply to Target App",
  "detail.activated": "Active",
  "detail.activateBtn": "Activate",
  "detail.waterfall": "Size Waterfall",
  "detail.waterfallText": "Typography Specimen ShibaFont 0123",
  "detail.tagsTitle": "Tags (Indexed in Search)",
  "detail.tagsPlaceholder": "Add tag (e.g. Display / Serif / Commercial)...",
  "detail.collectionsTitle": "Collections",
  "detail.metaTitle": "Technical Metadata",
  "detail.metaPinyin": "Pinyin Initials",
  "detail.metaWeightFmt": "Weight / Format",
  "detail.metaVersion": "Version",
  "detail.localPath": "Local Path",
  "detail.revealInFolder": "Reveal in File Explorer",
  "detail.licenseTitle": "Commercial License",
  "detail.licenseNotePlaceholder": "License note / invoice / project...",
  "detail.licenseExpiresLabel": "Expires",
  "detail.licenseSaveOne": "Save Current",
  "detail.licenseSaveFamily": "Apply to Family",

  // Folder Picker Dialog
  "picker.title": "Choose Font Folder",
  "picker.browserTitle": "Open System Folder Dialog (Browser Permission)",
  "picker.browserDesc": "Pick any folder directly from your browser to preview fonts live even without the desktop bridge",
  "picker.browserBtn": "Open System Dialog",
  "picker.diskTitle": "Local Disk Browser (Desktop Index · PS/AI/PPT & R2 Sync)",
  "picker.upDir": "Up one level",
  "picker.pathPlaceholder": "Enter or paste a local folder path, e.g. D:\\Fonts",
  "picker.openDir": "Open",
  "picker.emptySubdirs": "No subfolders in this directory",
  "picker.fontsCount": "{count} fonts",
  "picker.aliasPlaceholder": "Optional: folder alias (defaults to folder name)",
  "picker.addAndScan": "Add & Scan Folder",
  "picker.scanning": "Scanning...",
  "picker.bridgeOffline": "Local desktop bridge (127.0.0.1:17890) is not running. Use 'Open System Dialog' above to preview fonts directly.",
  "picker.pathRequired": "Please select or enter a local folder path",

  // Settings Dialog
  "settings.title": "ShibaFont Settings",
  "settings.tabAppearance": "Look & Language",
  "settings.tabFolders": "Font Folders",
  "settings.tabBridge": "App Bridge",
  "settings.tabCloud": "R2 Cloud Sync",
  "settings.tabApi": "Open API",
  "settings.tabUpdates": "Updates",
  "settings.themeTitle": "Theme (Linear Design Tokens)",
  "settings.grainTitle": "Tactile Paper Fiber Grain",
  "settings.grainDesc": "Subtle analog paper grain overlay for specimen proofreading",
  "settings.accentTitle": "Accent Color",
  "settings.langTitle": "Interface Language & Custom Packs",
  "settings.langHint": "Export the JSON language pack, translate it manually, and import it back to add any custom language (no auto-translation).",
  "settings.exportLang": "Export Language Pack",
  "settings.importLang": "Import Language Pack",
  "settings.deleteCustomLang": "Delete custom pack",
  "settings.langImported": "Imported and switched to: {name}",
  "settings.langInvalid": "Invalid language pack JSON. Expected code, name, and strings fields.",
  "settings.langExported": "Exported language pack: shibafont-lang-{code}.json",
  "settings.scanSystem": "Scan system-installed fonts",
  "settings.scanSystemDesc": "Automatically index Windows / macOS / Linux system font directories",
  "settings.autoDeactivate": "Deactivate temporary fonts on exit",
  "settings.autoDeactivateDesc": "Keeps your OS font registry clean when ShibaFont exits",
  "settings.customFolders": "Watched Local Font Folders (Live File Watcher)",
  "settings.addDir": "Add Folder",
  "settings.noFolders": "No custom font folders added yet",
  "settings.fontsUnit": "{count} fonts",
  "settings.rescan": "Rescan",
  "settings.remove": "Remove",
  "settings.folderDefaultLicense": "Default license:",
  "settings.folderAutoDetect": "Auto-detect",
  "settings.folderSyncCloud": "Sync R2",
  "settings.clickApply": "Apply font to target app on card click",
  "settings.clickApplyDesc": "Automatically activates inactive local fonts in the OS session before applying",
  "settings.detectedApp": "Last Detected Foreground App",
  "settings.appType": "Application",
  "settings.windowTitle": "Window Title",
  "settings.adaptersTitle": "Built-in Application Adapters",
  "settings.adapterPpt": "PowerPoint / WPS Presentation: sets both NameFarEast (CJK) and NameAscii on selected text or shapes.",
  "settings.adapterPs": "Adobe Photoshop: applies exact PostScript Name to the active text layer via ExtendScript.",
  "settings.adapterAi": "Adobe Illustrator: resolves TextFont and updates selected TextFrame or TextRange items.",
  "settings.adapterId": "Adobe InDesign: resolves app.fonts and applies font to selected TextFrames or text ranges via ExtendScript.",
  "settings.adapterCdr": "CorelDRAW: applies font across selected CorelDRAW text shapes & groups inside a single undoable command group.",
  "settings.adapterAe": "Adobe After Effects: updates TextDocument.font on selected TextLayers inside the active composition.",
  "settings.adapterWord": "Word / WPS Writer: updates both CJK (NameFarEast) and Latin fonts on the current selection.",
  "settings.adapterFigma": "Affinity / Premiere / Figma / CapCut / C4D: activates the font at OS session level and broadcasts WebSocket sync events.",
  "settings.r2Direct": "R2 S3 Direct",
  "settings.r2DirectDesc": "Zero server setup — enter R2 API keys for direct backup & restore",
  "settings.workersMode": "Workers Cloud API",
  "settings.workersModeDesc": "Connect to Cloudflare Workers + D1 + R2 for multi-device & plugin sync",
  "settings.r2Bucket": "Bucket Name",
  "settings.r2Prefix": "Object Key Prefix",
  "settings.includeSystem": "Include system fonts during full sync (defaults to custom folders & favorites)",
  "settings.testConn": "Test Connection",
  "settings.saveAndSync": "Save & Sync Now",
  "settings.publicCatalogTitle": "Official Free Commercial Catalog (Resolve & Package)",
  "settings.publicCatalogBadge": "Read-Only · On-Demand · No Upload",
  "settings.publicCatalogDesc": "Used strictly on-demand during Missing Font Resolve and Project Font Packaging. Does not clutter your local font library.",
  "settings.publicCatalogEnable": "Enable official free commercial on-demand source",
  "settings.publicCatalogModeJson": "Static JSON Manifest (Recommended)",
  "settings.publicCatalogModeJsonDesc": "Read-only R2 public domain / CDN cached public-index.json / manifest.json",
  "settings.publicCatalogModeApi": "Read-Only Resolve API",
  "settings.publicCatalogModeApiDesc": "Connect to public read-only Workers /v1/fonts/resolve",
  "settings.publicCatalogUrlJson": "Public R2 Domain or manifest.json URL",
  "settings.publicCatalogUrlApi": "Read-Only Workers API URL",
  "settings.publicCatalogUrlHint": "Ships zero upload credentials; can also be pre-filled at build time via SHIBAFONT_PUBLIC_CATALOG_URL.",
  "settings.publicCatalogPrefix": "Manifest Prefix",
  "settings.publicCatalogTest": "Test Read-Only Connection",
  "settings.publicCatalogRefresh": "Save & Refresh Index Cache",
  "settings.privateCloudTitle": "My Private R2 / Workers Storage (Optional)",
  "settings.privateCloudBadge": "Optional · Private R/W",
  "settings.privateCloudDesc": "Optional. Configure your own R2 keys or Workers API to back up and sync personal fonts, isolated from the official read-only source.",
  "settings.publishSlimIndex": "Publish Slim Public Index",
  "settings.publishSlimIndexTooltip": "Build compact public-index.json from your R2 library (~85-90% smaller while preserving full alias matching)",
  "settings.onlyFreeCommercial": "Only upload Open Source / Free Commercial fonts (public bucket safety lock)",
  "settings.cacheTitle": "Local Cloud Cache",
  "settings.cacheSummary": "{count} cached cloud fonts ({size})",
  "settings.cacheClearBtn": "Clear Cache",
  "settings.cacheCleared": "Cleared {count} cached files ({size} freed)",
  "resolve.publicSourceReady": "Official free commercial source active (on-demand for Resolve & Package)",
  "resolve.publicSourceBadge": "Official Free Source",
  "settings.apiPort": "Local HTTP/WS Port",
  "settings.apiAllowLan": "Allow LAN access (restart required)",
  "settings.apiToken": "Bearer Auth Token",
  "settings.resetToken": "Regenerate",
  "settings.runtimeStatus": "Runtime Status",
  "settings.notStarted": "Not running",
  "settings.saveSettings": "Save Settings",

  // Updates Settings & Dialog
  "update.tabAutoCheck": "Automatically check for updates on startup",
  "update.tabAutoCheckDesc": "Checks GitHub Releases on desktop startup (skipped versions will not prompt again)",
  "update.currentVersion": "Current Version",
  "update.skippedVersion": "Skipped version: v{ver}",
  "update.clearSkipped": "Clear Skip",
  "update.checkNow": "Check for Updates",
  "update.checking": "Checking...",
  "update.upToDate": "You are on the latest version v{ver}",
  "update.dialogTitle": "Update Available",
  "update.versionChange": "Current v{cur} → Latest v{latest}",
  "update.publishedAt": "Published {date}",
  "update.notesEmpty": "No release notes provided.",
  "update.downloading": "Downloading update...",
  "update.installing": "Installing update...",
  "update.restarting": "Restarting ShibaFont...",
  "update.confirmInstall": "Download & Install",
  "update.openRelease": "Download from Releases",
  "update.skipVersion": "Skip This Version",
  "update.later": "Later",
  "update.failed": "Update check failed: {err}",
  "update.skippedNotice": "Skipped version v{ver}",

  // API Docs Dialog
  "api.title": "Open Sync API (Clients & Plugins)",
  "api.wsPush": "WebSocket Stream",
  "api.openapiSpec": "OpenAPI Spec",
  "api.coreEndpoints": "Core Local Endpoints",
  "api.curlTitle": "cURL Quick Test",
  "api.sdkTitle": "@shibafont/sdk Client Example",

  // Status Bar & Notifications
  "status.summary": "Showing {shown} / {total} fonts",
  "status.activatedSynced": "Active {activated} · R2 Synced {synced}",
  "status.shortcuts": "Ctrl+K Search · Ctrl+Shift+M Pin Mode",
  "status.switchLang": "Switch language",
  "status.switchTheme": "Cycle theme",
  "status.checkUpdate": "Click to check for updates",
  "status.updateAvailable": "New version v{ver} available — click to review",
  "notice.settingsSaved": "Settings saved",
  "notice.tokenReset": "API token regenerated",
  "notice.scanDone": "Scan complete: {total} fonts ({ms}ms)",
  "notice.folderAdded": "Added '{name}' ({count} fonts indexed)",
  "notice.browserFolderLoaded": "Loaded '{name}' via browser permission ({count} fonts)",
  "notice.folderRescanned": "Folder rescanned: {count} fonts",
  "notice.folderRemoved": "Removed watched folder",
  "notice.browserFolderRemoved": "Removed browser folder",
  "notice.browserRescanHint": "Re-select the folder via dialog to refresh browser-loaded fonts",
  "notice.collectionCreated": "Created collection '{name}'",
  "notice.collectionDeleted": "Deleted collection",
  "notice.fontActivated": "Activated '{name}' in OS session",
  "notice.fontDeactivated": "Deactivated '{name}'",
  "notice.downloadingCloud": "Downloading '{name}' from cloud...",
  "notice.downloadedCloud": "Downloaded '{name}' to local cache",
  "notice.uploadingCloud": "Uploading '{name}' to R2...",
  "notice.uploadedCloud": "Backed up '{name}' to R2",
  "notice.importedPaths": "Imported {count} fonts ({total} total)",
  "notice.importedWebFiles": "Imported {count} font files into library",
  "notice.noFontFilesDropped": "No supported font files (.ttf / .otf / .ttc / .woff2) found",
  "notice.licenseUpdated": "Updated license info for {count} font(s)",
  "notice.folderOptionsUpdated": "Updated folder license and sync options",

  // Toolbar Magnifier & Right Panel
  "toolbar.magnifier": "Loupe",
  "toolbar.magnifierTooltip": "Toggle cursor magnifier lens over font cards",
  "toolbar.toggleRightPanel": "Collapse/Expand Right Inspector (Ctrl+\\)",
  "loupe.btn": "Loupe",
  "loupe.toggleTooltip": "Toggle cursor magnifier lens over font cards",
  "loupe.detailTitle": "Glyph Detail Magnifier",
  "loupe.guidesTooltip": "Show glyph grid and baseline guides",
  "loupe.guides": "Guides",
  "loupe.zoom": "Zoom",

  // Auto-Categorization Filter Bar
  "filter.title": "Auto Filter",
  "filter.all": "All",
  "filter.autoLabel": "Auto Filter",
  "filter.scriptLabel": "Script",
  "filter.styleLabel": "Style",
  "filter.weightLabel": "Weight",
  "filter.formatLabel": "Format",
  "filter.scriptCjk": "CJK",
  "filter.scriptLatin": "Latin",
  "filter.scriptSymbol": "Symbol",
  "filter.styleSans": "Sans",
  "filter.styleSerif": "Serif",
  "filter.styleScript": "Script",
  "filter.styleMono": "Mono",
  "filter.styleDisplay": "Display",
  "filter.weightLight": "Light",
  "filter.weightRegular": "Regular",
  "filter.weightMedium": "Medium",
  "filter.weightBold": "Bold",
  "filter.italic": "Italic",
  "filter.variable": "Variable VF",
  "filter.reset": "Reset",
  "filter.licenseLabel": "License",
  "filter.licenseSafeCommercial": "Safe Commercial (OSS + Free + Purchased)",

  // Toolbar Group & TitleBar Resolve
  "toolbar.groupFamily": "Group Families",
  "toolbar.groupFamilyTooltip": "Auto-group font families and collapse weight/italic variants",
  "family.expand": "Expand all family variants",
  "family.collapse": "Collapse family",
  "family.countBadge": "{count} styles",
  "family.variableTooltip": "Variable Font (supports live axes)",
  "family.summaryBar": "Grouped into {families} multi-variant families ({total} fonts total)",
  "family.expandAll": "Expand All",
  "family.collapseAll": "Collapse All",
  "inspector.variableAxesTitle": "Variable Font Axes",
  "title.resolve": "Match & Install",
  "title.resolveTooltip": "Match English / PostScript / internal font names from cloud index and auto-install",

  // Resolve & Auto-Install Dialog
  "resolve.title": "Smart Font Resolver & Auto-Installer",
  "resolve.desc": "Paste missing font names reported by Photoshop, Illustrator, PPT, or Figma (English family, PostScript, or CJK names). ShibaFont searches local + cloud internal metadata indexes and downloads & installs them automatically.",
  "resolve.inputLabel": "Font names (newline or comma separated)",
  "resolve.fillSample": "Fill sample",
  "resolve.placeholder": "e.g.\nSourceHanSansCN-Bold\nAlibaba PuHuiTi 2.0\nInter",
  "resolve.modeLabel": "Action on match:",
  "resolve.modeInstall": "Install for User OS",
  "resolve.modeActivate": "Activate in Session",
  "resolve.syncFirst": "Refresh cloud index first",
  "resolve.runBtn": "Match & Auto-Install",
  "resolve.runBtnCount": "Resolve & Install ({count})",
  "resolve.running": "Resolving & downloading...",
  "resolve.tabApp": "Active App",
  "resolve.tabDoc": "Document",
  "resolve.tabManual": "Manual",
  "resolve.parsedCount": "{count} font(s)",
  "resolve.editManually": "Edit list",
  "resolve.emptyFiltered": "No fonts in this filter",
  "resolve.filterRestricted": "Restricted ({count})",
  "resolve.emptyInput": "Please enter at least one font name",
  "resolve.doneSummary": "Resolved {matched}/{total} fonts ({installed} installed or activated)",
  "resolve.statusDownloadedInstalled": "Downloaded & Installed",
  "resolve.statusDownloadedActivated": "Downloaded & Activated",
  "resolve.statusInstalled": "Installed",
  "resolve.statusAlreadyInstalled": "Already Installed",
  "resolve.statusActivated": "Activated",
  "resolve.statusMatchedCloud": "Matched in Cloud",
  "resolve.statusNotFound": "Not Found",

  // Context Menu
  "ctx.apply": "Apply to Target App",
  "ctx.openFolder": "Open Containing Folder",
  "ctx.openLoupe": "Inspect with Magnifier",
  "ctx.inspectInternals": "View Internal Font Info",
  "ctx.copyFamily": "Copy Font Name",
  "ctx.copyPostScript": "Copy PostScript Name",
  "ctx.copyPath": "Copy Full File Path",
  "ctx.syncR2": "Back up to R2 Cloud",
  "ctx.quickLicense": "Quick Set License",

  // Center Status Bar
  "centerBar.hoverHint": "Hover any font card to inspect its file path and metrics",

  // Right Inspector & Loupe & Internal Info
  "inspector.title": "Inspector",
  "inspector.collapse": "Collapse inspector",
  "inspector.expand": "Expand inspector",
  "inspector.selectHint": "Click any font card to view details, glyph loupe, and internal SFNT metadata",
  "inspector.viewFullInternals": "Inspect Full Internal Info (SFNT / OpenType / Name Table)",
  "inspector.tabOverview": "Overview & Loupe",
  "inspector.tabInternals": "Internal Info",
  "inspector.loupeTitle": "Glyph Detail Magnifier",
  "inspector.guides": "Guides",
  "inspector.internalsLoading": "Parsing OpenType / SFNT internal tables...",
  "inspector.internalsUnsupported": "Font binary is not stored locally (cloud/browser placeholder)",
  "inspector.metricsTitle": "Metrics & Flags",
  "inspector.axesTitle": "Variable Axes",
  "inspector.scriptsTitle": "Supported Scripts",
  "inspector.featuresTitle": "OpenType Features",
  "inspector.tablesTitle": "SFNT Tables ({count})",
  "inspector.namesTitle": "Complete Name Table ({count})",
  "inspector.copyJson": "Copy JSON",
  "internals.localOnly": "Font binary is not stored locally (cloud or browser placeholder)",
  "internals.loading": "Parsing OpenType / SFNT internal tables...",
  "internals.metricsTitle": "Metrics & Flags",
  "internals.copyJson": "Copy JSON",
  "internals.flags": "Flags",
  "internals.embed": "Embedding",
  "internals.axesTitle": "Variable Axes",
  "internals.scriptsTitle": "Supported Scripts",
  "internals.featuresTitle": "OpenType Features",
  "internals.tablesTitle": "SFNT Tables",
  "internals.namesTitle": "Complete Name Table",

  // Drag & Drop Overlay
  "drop.title": "Drop Fonts, ZIP Packs, or Design Documents",
  "drop.desc": "Supports .ttf / .otf / .ttc / .woff2 / .zip, folders, and .pptx / .docx / .svg / .psd / .idml / .ai",

  // License & Commercial Filter
  "license.openSource": "Open Source",
  "license.freeCommercial": "Free Commercial",
  "license.purchased": "Purchased",
  "license.check": "Check License",
  "license.commercialCheck": "Check License",
  "license.restricted": "Restricted",
  "license.manualBadge": "Manual",
  "filter.freeCommercial": "Free Commercial",

  // Sidebar & Toolbar Additions
  "sidebar.recent": "Recent",
  "sidebar.audit": "Library Health Check",
  "sidebar.exportZip": "Export ZIP Pack",
  "sidebar.shortcutHint": "Press Alt+Shift+F to toggle Pin mode",
  "toolbar.sortPopular": "Most Used",
  "toolbar.sortSize": "File Size",
  "toolbar.compareBtn": "Compare ({count})",
  "toolbar.compareEmpty": "Compare",

  // Context Menu & Compare Dialog
  "menu.addCompare": "Add to Compare",
  "menu.removeCompare": "Remove from Compare",
  "compare.title": "Multi-Font Comparison",
  "compare.subtitle": "Compare up to 5 fonts side by side across weight, tracking, and surface tones",
  "compare.empty": "No fonts in comparison yet",
  "compare.addHint": "Click the Compare icon on any font card or context menu (max 5)",
  "compare.remove": "Remove",
  "compare.clear": "Clear All",
  "compare.sample": "Specimen",
  "compare.size": "Size",
  "compare.tracking": "Tracking",
  "compare.lineHeight": "Leading",
  "compare.bg": "Surface",
  "compare.apply": "Apply Font",
  "toast.compareLimit": "You can compare up to 5 fonts at once",

  // Inspector Coverage & Glyph Grid
  "inspector.tabGlyphs": "Glyphs",
  "inspector.missingGlyphs": "Missing glyphs: {count} chars (e.g. \"{chars}\") are not in this font and fall back to system font",
  "inspector.allGlyphsSupported": "Full coverage for preview text ({count}/{total} glyphs)",
  "inspector.glyphSearch": "Search character or hex (e.g. A or 4E00)...",
  "inspector.glyphTotal": "{loaded} / {total} mapped glyphs",
  "inspector.glyphLoadMore": "Load More Glyphs",
  "inspector.glyphClickLoupe": "Click any glyph tile to inspect strokes in the Loupe",
  "inspector.glyphEmpty": "No matching glyphs (requires local font file)",

  // Document Extraction
  "resolve.dropDocTitle": "Drop or pick a design file to extract fonts",
  "resolve.dropDocHint": "Supports .pptx / .docx / .svg / .psd / .idml / .ai (parsed locally)",
  "resolve.pickDocBtn": "Pick Design File",
  "resolve.docExtracted": "Extracted {count} font references from {name}",
  "resolve.docEmpty": "No explicit font references detected in {name}",

  // Library Health Audit
  "audit.title": "Library Health Check & Deduplication",
  "audit.subtitle": "Detect identical files (SHA-256), PostScript name conflicts, and broken links",
  "audit.tabDuplicates": "Exact Duplicates ({count})",
  "audit.tabConflicts": "Name Conflicts ({count})",
  "audit.tabMissing": "Missing Files ({count})",
  "audit.reclaimable": "Reclaimable Space",
  "audit.removeEntry": "Remove Index",
  "audit.deleteFile": "Delete File",
  "audit.deleteConfirm": "Permanently delete {name} from disk?",
  "audit.systemProtected": "System Protected",
  "audit.cleanMissing": "Clean All Missing",
  "audit.empty": "All clear! No issues found in this category.",
  "audit.refresh": "Re-scan Audit",

  // Progress & Toasts
  "progress.scanning": "Scanning local fonts",
  "progress.syncing": "Syncing cloud library",
  "progress.cancel": "Cancel",
  "progress.cancelling": "Cancelling...",
  "toast.exportZipSuccess": "Exported \"{name}\" font pack ({count} files)",
  "toast.exportZipError": "Failed to export collection ZIP: {error}",
  "toast.globalPinActive": "Toggled Mini Pin Mode via Alt+Shift+F",

  // Edge Dock Auto-Hide
  "edgeDock.previewHint": "Release to dock & auto-hide",
  "edgeDock.dockedBadge": "Edge Docked · Undock",
  "edgeDock.dockedTooltip": "Auto-hides to screen edge on mouse leave. Click to undock.",
  "settings.edgeDockHide": "Auto-Hide When Dragged to Screen Edge",
  "settings.edgeDockHideDesc": "Highlights screen edge while dragging and folds window on mouse leave; hover edge to reveal",

  // Active App Extraction & Project Font Packaging
  "resolve.activeAppTitle": "Read From Active Open App",
  "resolve.activeAppAuto": "Follow active foreground app",
  "resolve.activeAppDetecting": "Waiting to detect design/office app...",
  "resolve.activeAppUnsupported": "{app} does not expose open-document fonts directly. Drop an exported file or paste font names below.",
  "resolve.readActiveBtn": "Read Active App Fonts",
  "resolve.readingActive": "Reading document...",
  "resolve.activeSummary": "{app} · \"{doc}\" · {total} fonts ({missing} missing)",
  "resolve.activeUnsaved": "Unsaved document",
  "resolve.activeProjectDir": "Project dir: {dir}",
  "resolve.filterMissingOnly": "Missing Only ({count})",
  "resolve.filterAllFonts": "All Document Fonts ({count})",
  "resolve.allInstalledHint": "All fonts in this document are already active/installed. You can package them below.",
  "resolve.chipInstalled": "Ready",
  "resolve.chipLocalMatch": "Local Inactive",
  "resolve.chipCloudMatch": "Cloud Match",
  "resolve.chipMissing": "Not Found",
  "resolve.riskAuditTitle": "Document Copyright Risk Audit",
  "resolve.riskSafe": "Safe {count}",
  "resolve.riskCheck": "Check {count}",
  "resolve.riskRestricted": "Restricted {count}",
  "package.title": "Package Project Fonts to Folder",
  "package.folderNameLabel": "Folder name",
  "package.destPreview": "Target: {path}",
  "package.destPickHint": "No saved project path detected — clicking will prompt for destination folder",
  "package.skipRestricted": "Skip restricted / high-risk fonts when packaging (warn in README-Fonts.txt)",
  "package.shortDir": "Pack dir",
  "package.skipRestrictedShort": "Skip restricted",
  "package.btnRun": "Package {count} Fonts",
  "package.btnPickAndRun": "Pick Folder & Package ({count})",
  "package.running": "Packaging fonts...",
  "package.doneSummary": "Packaged {count} fonts ({size}) to {dir}",
  "package.missingNote": "{count} fonts not packaged: {names}",
  "package.openFolder": "Open Fonts Folder",
  "package.emptyFonts": "Read fonts from an app/document or enter font names first",
};

interface LocaleMeta {
  code: string;
  name: string;
  builtin: boolean;
}

interface I18nContextValue {
  locale: string;
  availableLocales: LocaleMeta[];
  t: (key: string, params?: Record<string, string | number>) => string;
  setLocale: (code: string) => void;
  exportCurrentLocale: () => string;
  importLocaleFile: (file: File) => Promise<{ ok: boolean; message: string }>;
  removeCustomLocale: (code: string) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

interface I18nProviderProps {
  locale: string;
  customLocales: CustomLocalePack[];
  onChangeLocale: (code: string) => void;
  onChangeCustomLocales: (packs: CustomLocalePack[], switchToCode?: string) => void;
  children: React.ReactNode;
}

export const I18nProvider: React.FC<I18nProviderProps> = ({
  locale,
  customLocales,
  onChangeLocale,
  onChangeCustomLocales,
  children,
}) => {
  const customKey = JSON.stringify(customLocales || []);
  const allPacks = useMemo(() => {
    const parsedCustom = (JSON.parse(customKey) as CustomLocalePack[]) || [];
    const map = new Map<
      string,
      { code: string; name: string; builtin: boolean; strings: Record<string, string> }
    >();
    map.set("zh-CN", {
      code: "zh-CN",
      name: "简体中文",
      builtin: true,
      strings: ZH_CN,
    });
    map.set("en-US", {
      code: "en-US",
      name: "English",
      builtin: true,
      strings: EN_US,
    });
    for (const pack of parsedCustom) {
      if (pack.code && pack.name && pack.strings) {
        map.set(pack.code, {
          code: pack.code,
          name: pack.name,
          builtin: false,
          strings: pack.strings,
        });
      }
    }
    return map;
  }, [customKey]);

  const activePack = allPacks.get(locale) || allPacks.get("zh-CN")!;

  const t = useCallback(
    (key: string, params?: Record<string, string | number>): string => {
      const fallbackDict = locale === "en-US" ? EN_US : ZH_CN;
      let template =
        activePack.strings[key] ??
        fallbackDict[key] ??
        EN_US[key] ??
        ZH_CN[key] ??
        key;

      if (params) {
        for (const [k, v] of Object.entries(params)) {
          template = template.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
        }
      }
      return template;
    },
    [activePack, locale]
  );

  const exportCurrentLocale = (): string => {
    const baseDict =
      activePack.code === "en-US"
        ? EN_US
        : activePack.code === "zh-CN"
          ? ZH_CN
          : { ...EN_US, ...activePack.strings };

    const payload: CustomLocalePack = {
      code: activePack.code,
      name: activePack.name,
      strings: baseDict,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `shibafont-lang-${payload.code}.json`;
    a.click();
    URL.revokeObjectURL(url);
    return payload.code;
  };

  const importLocaleFile = async (
    file: File
  ): Promise<{ ok: boolean; message: string }> => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<CustomLocalePack>;
      if (
        !parsed ||
        typeof parsed.code !== "string" ||
        !parsed.code.trim() ||
        typeof parsed.name !== "string" ||
        !parsed.name.trim() ||
        !parsed.strings ||
        typeof parsed.strings !== "object"
      ) {
        return { ok: false, message: t("settings.langInvalid") };
      }

      const cleanPack: CustomLocalePack = {
        code: parsed.code.trim(),
        name: parsed.name.trim(),
        strings: parsed.strings as Record<string, string>,
      };
      const filtered = (customLocales || []).filter(
        (c) => c.code !== cleanPack.code
      );
      onChangeCustomLocales([...filtered, cleanPack], cleanPack.code);
      return {
        ok: true,
        message: t("settings.langImported", { name: cleanPack.name }),
      };
    } catch {
      return { ok: false, message: t("settings.langInvalid") };
    }
  };

  const removeCustomLocale = (code: string) => {
    const next = (customLocales || []).filter((c) => c.code !== code);
    onChangeCustomLocales(next, locale === code ? "zh-CN" : undefined);
  };

  const availableLocales = useMemo(
    () =>
      Array.from(allPacks.values()).map(({ code, name, builtin }) => ({
        code,
        name,
        builtin,
      })),
    [allPacks]
  );

  const contextValue = useMemo<I18nContextValue>(
    () => ({
      locale: activePack.code,
      availableLocales,
      t,
      setLocale: onChangeLocale,
      exportCurrentLocale,
      importLocaleFile,
      removeCustomLocale,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activePack.code, availableLocales, t, onChangeLocale]
  );

  return (
    <I18nContext.Provider value={contextValue}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within I18nProvider");
  }
  return ctx;
}
