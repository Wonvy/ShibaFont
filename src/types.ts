export type ThemeMode = "dark" | "light" | "paper";

export type LicenseTier =
  | "open_source"
  | "free_commercial"
  | "purchased"
  | "system"
  | "commercial_check"
  | "restricted";

export type LicenseSource = "auto" | "folder" | "registry" | "ai" | "manual";

export interface FontRecord {
  id: string;
  filePath: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  fileSha256: string;
  sourceType: "system" | "folder" | "cloud" | "public" | string;
  folderId?: string | null;
  displayName: string;
  familyZh?: string | null;
  familyEn: string;
  subfamily: string;
  postscriptName: string;
  fullName: string;
  weightClass: number;
  widthRatio?: number;
  isItalic: boolean;
  isVariable?: boolean;
  variableAxes?: FontAxisInfo[];
  detectedScripts?: string[];
  version?: string | null;
  copyright?: string | null;
  pinyinFull: string;
  pinyinInitials: string;
  isInstalled: boolean;
  isActivated: boolean;
  isFavorite: boolean;
  tags: string[];
  collectionIds: string[];
  nameAliases?: string[];
  licenseTier: LicenseTier | string;
  licenseManual?: boolean;
  licenseSource?: LicenseSource | string;
  licenseNote?: string | null;
  licenseExpiresAt?: string | null;
  styleOverride?: string | null;
  brandOverride?: string | null;
  scriptOverride?: string | null;
  useCount: number;
  lastUsedAt?: number | null;
  cloudSynced: boolean;
  cloudKey?: string | null;
  previewKey?: string | null;
  updatedAt: number;
  /** Built-in license reference match (maoken.com table); absent when no entry matches. */
  licenseRef?: LicenseRefSummary;
  /** Built-in Windows / macOS default system font match; absent when not an OS default font. */
  systemFont?: SystemFontInfo;
}

export type SystemPlatform = "windows" | "macos";
export type SystemCommercialPolicy = "open_source" | "os_licensed" | "restricted";

/** Built-in Windows / macOS default system font metadata (computed on read). */
export interface SystemFontInfo {
  id: string;
  /** Platforms where this font ships as a built-in default font. */
  platforms: SystemPlatform[];
  commercialPolicy: SystemCommercialPolicy;
  /** True when commercially usable on the current host OS under its built-in OS policy. */
  commercialOnCurrentOs: boolean;
  /** True when OS-licensed on another OS only (e.g., macOS-only PingFang installed on Windows). */
  crossPlatformMismatch: boolean;
  /** Host OS identifier: "windows" | "macos" | "linux". */
  currentOs: string;
  vendor: string;
  noteZh: string;
  noteEn: string;
}

/** Compact match against the built-in maoken.com license table. */
export interface LicenseRefSummary {
  refId: string;
  name: string;
  license: string;
  /** 可以 / 不可 / 未知 */
  embed: string;
  redistribute: string;
  modify: string;
  /** The author forbids embedding or redistribution: public-catalog users get no file. */
  downloadBlocked: boolean;
  /** "embed" and/or "redistribute" */
  blockedBy?: string[];
  pageUrl: string;
  /** Where to get the font instead (author page, else the maoken page). */
  getUrl: string;
}

/** Full maoken.com reference entry, for the details view. */
export interface LicenseReferenceDetail {
  id: string;
  name: string;
  ps: string;
  dev: string;
  license: string;
  licenseName: string;
  kind: string;
  tier: string;
  note: string;
  embed: string;
  modify: string;
  redistribute: string;
  sell: string;
  attribution: string;
  copyleft: string;
  conditions: string;
  /** One char per `useOrder` key: Y / N / ? / - */
  uses: string;
  sources: string[];
  blockedBy: string[];
  pageUrl: string;
  getUrl: string;
  downloadBlocked: boolean;
  useOrder: string[];
  source: string;
  crawledAt: string;
  disclaimer: string;
}

export interface WatchedSubfolder {
  path: string;
  name: string;
  fontCount: number;
}

export interface WatchedFolder {
  id: string;
  path: string;
  name: string;
  fontCount: number;
  lastScannedAt?: number | null;
  defaultLicenseTier?: LicenseTier | string | null;
  syncToCloud?: boolean;
  metadataOnly?: boolean;
  defaultStyle?: string | null;
  defaultBrand?: string | null;
  defaultTags?: string[];
  subfolders?: WatchedSubfolder[];
}

export interface FontCollection {
  id: string;
  name: string;
  color?: string | null;
  fontCount: number;
  createdAt: number;
  pinned?: boolean;
  sortOrder?: number;
}

export interface TargetAppInfo {
  appKind: string;
  processName: string;
  windowTitle: string;
  displayLabel: string;
  detectedAt: number;
}

export interface R2Config {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  publicBaseUrl?: string | null;
  onlyFreeCommercial?: boolean;
}

export interface PublicCatalogConfig {
  enabled: boolean;
  mode: "json" | "api";
  baseUrl: string;
  prefix: string;
}

export interface CloudApiConfig {
  workerUrl: string;
  token: string;
}

export interface CustomLocalePack {
  code: string;
  name: string;
  strings: Record<string, string>;
}

export type FontViewMode = "list" | "grid" | "paged" | "glyph";

export interface AiProviderProfile {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface AiConfig {
  providerId?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  profiles?: Record<string, AiProviderProfile>;
}

export interface AiHttpResult {
  ok: boolean;
  status: number;
  body: string;
  error?: string | null;
}

export type OcrHttpPreset = "wxocr" | "umi_ocr" | "custom";

export interface OcrConfig {
  autoRecognize: boolean;
  httpEnabled: boolean;
  httpPreset: OcrHttpPreset | string;
  httpUrl: string;
  httpToken: string;
  preferredLang: string;
  visionModel: string;
  wechatOcrDir?: string;
}

export interface OcrBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OcrCharBox extends OcrBox {
  ch: string;
  confidence: number;
}

export interface OcrLine {
  text: string;
  box: OcrBox;
  confidence: number;
  angleDeg?: number;
  chars: OcrCharBox[];
}

export interface OcrRequest {
  imageBase64: string;
  imageWidth?: number;
  imageHeight?: number;
  langHint?: string;
  engineOverride?: "auto" | "native" | "http";
}

export interface OcrResult {
  engineUsed: string;
  fullText: string;
  lines: OcrLine[];
  durationMs: number;
  avgConfidence: number;
  warnings: string[];
}

export interface OcrStatus {
  nativeAvailable: boolean;
  nativeEngine: string;
  nativeLanguages: string[];
  wechatOcrAvailable?: boolean;
  wechatOcrLabel?: string;
  httpConfigured: boolean;
  activeEngine: string;
}

export interface AppSettings {
  theme: ThemeMode;
  grain: boolean;
  accentColor: string;
  previewText: string;
  previewSize: number;
  viewMode: FontViewMode;
  scanSystemFonts: boolean;
  skipWoff2?: boolean;
  autoDeactivateOnExit: boolean;
  clickToApply: boolean;
  targetMode: string;
  apiPort: number;
  apiAllowLan: boolean;
  apiToken: string;
  syncMode: "r2_s3" | "cloud_api";
  publicCatalog: PublicCatalogConfig;
  r2: R2Config;
  cloudApi: CloudApiConfig;
  ai: AiConfig;
  ocr?: OcrConfig;
  locale: string;
  customLocales: CustomLocalePack[];
  autoCheckUpdates: boolean;
  skippedUpdateVersion?: string | null;
  edgeDockHide: boolean;
  curatorMode?: boolean;
  /** Curator-defined `custom:<name>` styles (this machine). */
  customStyles?: string[];
  /** Custom styles announced by the imported license registry (read-only). */
  registryCustomStyles?: string[];
  /** Web search for the font context menu: bing (default) | baidu | google | duckduckgo | custom. */
  searchEngine?: string;
  /** For `custom`: an http(s) URL with `{q}` where the query goes. */
  searchUrlTemplate?: string;
  /** Experimental: hovering a search icon fetches the search page's AI overview in a hidden webview. */
  searchHoverOverview?: boolean;
  /** Launch ShibaFont automatically when signing in to the OS. */
  launchAtStartup?: boolean;
  /** Default true: closing the main window hides to system tray (keeping local API alive); false exits directly. */
  closeToTray?: boolean;
  /** Windows only: install permanent fonts via registry shortcut instead of copying into C: drive. */
  windowsShortcutInstall?: boolean;
  /** Windows only: remembered target directory for C-drive font migration (e.g. D:\Fonts). */
  windowsMigrationTargetDir?: string;
}

export interface SearchOverviewSource {
  title: string;
  url: string;
}

export interface SearchOverviewResult {
  status: "ok" | "blocked" | "empty" | "timeout" | "cancelled" | string;
  kind: "ai" | "snippet" | "" | string;
  text: string;
  sources: SearchOverviewSource[];
}

export type FontSortMode =
  | "name"
  | "recent"
  | "popular"
  | "size"
  | "weight"
  | "width_narrow"
  | "width_wide";

export interface FontQuery {
  q?: string;
  source?: string;
  folderId?: string;
  folderPathPrefix?: string;
  collectionId?: string;
  activatedOnly?: boolean;
  favoriteOnly?: boolean;
  sort?: FontSortMode;
  limit?: number;
  offset?: number;
}

export interface FontStats {
  total: number;
  systemCount: number;
  folderCount: number;
  cloudOnlyCount: number;
  activatedCount: number;
  favoriteCount: number;
  syncedCount: number;
  recentCount: number;
  freeCommercialCount: number;
  /** Fonts the public catalog keeps private (not free for commercial use). */
  publicRestrictedCount?: number;
}

export interface ScanReport {
  totalFonts: number;
  addedOrUpdated: number;
  removed: number;
  durationMs: number;
}

export interface ImportToFolderReport {
  folderId: string;
  folderName: string;
  targetDir: string;
  copiedCount: number;
  skippedDuplicateCount: number;
  renamedFiles: string[];
  totalFonts: number;
}

export interface AppLogEntry {
  id: number;
  timestamp: string;
  level: "INFO" | "WARN" | "ERROR" | "DEBUG" | string;
  scope: string;
  message: string;
}

export interface AppLogsResponse {
  logFilePath: string;
  entries: AppLogEntry[];
}

export interface ApplyFontResult {
  ok: boolean;
  targetApp: string;
  appliedFontName: string;
  message: string;
  activatedTemporarily: boolean;
}

export interface ApiServerInfo {
  running: boolean;
  port: number;
  baseUrl: string;
  wsUrl: string;
  lanUrl?: string | null;
  token: string;
}

export interface SyncSummary {
  ok: boolean;
  mode: string;
  uploaded: number;
  downloadedMeta: number;
  skipped: number;
  errors: string[];
  message: string;
}

export interface UnsyncSummary {
  ok: boolean;
  removedFromIndex: number;
  deletedObjects: number;
  localUpdated: number;
  errors: string[];
  message: string;
}

export interface CurationHistoryEntry {
  id: number;
  createdAt: number;
  actor: string;
  action: string;
  fontCount: number;
  sampleNames: string[];
  undone: boolean;
}

export interface UndoCurationResult {
  undone: boolean;
  action: string;
  restored: number;
}

export type SidebarFilter =
  | { kind: "all" }
  | { kind: "recent" }
  | { kind: "system" }
  | { kind: "activated" }
  | { kind: "favorite" }
  | { kind: "cloud" }
  | { kind: "folder"; folderId: string; label: string; subfolderPath?: string }
  | { kind: "collection"; collectionId: string; label: string };

export interface FsDirectoryEntry {
  name: string;
  path: string;
  isDrive: boolean;
  fontCount: number;
}

export interface FsListResponse {
  ok: boolean;
  currentPath: string;
  parentPath?: string | null;
  entries: FsDirectoryEntry[];
  shortcuts: FsDirectoryEntry[];
}

export interface FontNameEntry {
  nameId: number;
  label: string;
  platform: string;
  languageId: number;
  language: string;
  value: string;
}

export interface FontAxisInfo {
  tag: string;
  minValue: number;
  defaultValue: number;
  maxValue: number;
}

export interface FontTableEntry {
  tag: string;
  size: number;
}

export interface FontInternalInfo {
  fontId: string;
  filePath: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  fileSha256: string;
  faceCount: number;
  unitsPerEm: number;
  numberOfGlyphs: number;
  ascender: number;
  descender: number;
  lineGap: number;
  capHeight?: number | null;
  xHeight?: number | null;
  bbox: [number, number, number, number];
  underlinePosition?: number | null;
  underlineThickness?: number | null;
  strikeoutPosition?: number | null;
  strikeoutThickness?: number | null;
  weightClass: number;
  widthClass: number;
  isRegular: boolean;
  isBold: boolean;
  isItalic: boolean;
  isMonospaced: boolean;
  isVariable: boolean;
  permissions?: string | null;
  axes: FontAxisInfo[];
  scripts: string[];
  opentypeFeatures: string[];
  tables: FontTableEntry[];
  names: FontNameEntry[];
}

export interface FontResolveItem {
  requestedName: string;
  status:
    | "already_installed"
    | "installed"
    | "activated"
    | "downloaded_and_installed"
    | "downloaded_and_activated"
    | "matched_cloud"
    | "not_found"
    | string;
  matchedBy?: string | null;
  font?: FontRecord | null;
  message: string;
}

export interface ResolveFontsReport {
  total: number;
  matched: number;
  downloaded: number;
  installedOrActivated: number;
  notFound: number;
  items: FontResolveItem[];
}

export interface FontUsageRef {
  location: string;
  snippet: string;
  hidden?: boolean;
}

export interface DocumentFontsResult {
  fileName: string;
  docType: string;
  fontNames: string[];
  fontUsages?: Record<string, FontUsageRef[]>;
  fontUsageCounts?: Record<string, number>;
}

export interface ActiveAppFontEntry {
  name: string;
  status:
    | "installed"
    | "missing_matched_local"
    | "missing_matched_cloud"
    | "missing"
    | string;
  appReportedMissing?: boolean | null;
  matchedFontId?: string | null;
  matchedDisplayName?: string | null;
  matchedFilePath?: string | null;
  isInstalled: boolean;
  isActivated: boolean;
  licenseTier?: LicenseTier | string | null;
  licenseNote?: string | null;
  usages?: FontUsageRef[];
  usageCount?: number;
}

export interface ActiveAppFontsResult {
  appKind: string;
  appLabel: string;
  documentName: string;
  documentPath?: string | null;
  projectDir?: string | null;
  fonts: ActiveAppFontEntry[];
  allFontNames: string[];
  missingFontNames: string[];
  note?: string | null;
}

export interface PackagedFontFile {
  requestedName: string;
  displayName: string;
  postscriptName: string;
  fileName: string;
  destPath: string;
  fileSize: number;
  licenseTier: string;
  licenseNote?: string | null;
}

export interface CloudCacheStats {
  fileCount: number;
  totalBytes: number;
  cacheDir: string;
}

export interface PackageFontsReport {
  targetDir: string;
  projectDir: string;
  documentName: string;
  totalRequested: number;
  packagedCount: number;
  downloadedCount: number;
  missingNames: string[];
  totalBytes: number;
  files: PackagedFontFile[];
}

export interface ExportPackReport {
  collectionName: string;
  exportedCount: number;
  skippedCloudCount: number;
  zipPath: string;
  totalBytes: number;
}

export interface TextCoverageResult {
  totalChars: number;
  supportedCount: number;
  missingChars: string[];
}

export interface GlyphEntry {
  codepoint: number;
  hex: string;
  ch: string;
  glyphId: number;
}

export interface GlyphListResponse {
  totalCodepoints: number;
  offset: number;
  limit: number;
  items: GlyphEntry[];
}

export interface AuditGroup {
  key: string;
  label: string;
  totalBytes: number;
  fonts: FontRecord[];
}

export interface LibraryAuditReport {
  totalFonts: number;
  exactDuplicates: AuditGroup[];
  nameConflicts: AuditGroup[];
  missingFiles: FontRecord[];
  reclaimableBytes: number;
}

export interface TaskProgressEvent {
  kind: string;
  phase: string;
  current: number;
  total: number;
  currentItem: string;
  done: boolean;
  cancelled: boolean;
}

export type DockEdge = "left" | "right" | "top";

export interface EdgeDockState {
  enabled: boolean;
  previewEdge: DockEdge | null;
  dockedEdge: DockEdge | null;
  collapsed: boolean;
}

export interface PublishPreviewSummary {
  freeDownloadableCount: number;
  freeSyncedCount: number;
  registryTotalFamilies: number;
  registryVerifiedFamilies: number;
  registryNonCommercialFamilies: number;
  metadataOnlyFontsCount: number;
  aiPendingFamilies: number;
  unverifiedFamilies: number;
  unpublishedChanges?: number;
  lastRegistryPublishAt?: number | null;
}

/** Per-family license evidence (proof stays on this machine). */
export interface LicenseEvidence {
  familyKey: string;
  licenseUrl: string;
  licenseKind: string;
  proof: string;
  /** Subset of "print" | "web" | "video" | "app" | "logo". */
  scopes: string[];
  /** 0 = seeded from the cloud registry. */
  updatedAt: number;
}

export interface BatchCurateRequest {
  fontIds: string[];
  applyToFamily?: boolean;
  licenseTier?: LicenseTier | string | null;
  licenseSource?: LicenseSource | string | null;
  licenseNote?: string | null;
  clearLicenseNote?: boolean;
  licenseExpiresAt?: string | null;
  clearLicenseExpiresAt?: boolean;
  styleOverride?: string | null;
  clearStyleOverride?: boolean;
  brandOverride?: string | null;
  clearBrandOverride?: boolean;
  scriptOverride?: string | null;
  clearScriptOverride?: boolean;
  tags?: string[] | null;
  mergeTags?: boolean;
  resetLicenseToAuto?: boolean;
}

export interface FontMigrationRegistryRef {
  hive: "HKLM" | "HKCU" | string;
  valueName: string;
  rawValue: string;
}

export type MigrationRiskLevel = "recommended" | "caution" | "protected";

export interface MigratableFontItem {
  filePath: string;
  fileName: string;
  displayName: string;
  familyEn: string;
  subfamily: string;
  fileExt: string;
  fileSize: number;
  fileSha256: string;
  sourceScope: "user_fonts" | "system_fonts" | string;
  riskLevel: MigrationRiskLevel | string;
  riskReason: string;
  owner: string;
  hardlinkCount: number;
  createdAt?: number | null;
  createdDate: string;
  registryEntries: FontMigrationRegistryRef[];
  isOrphan: boolean;
  requiresUac: boolean;
  defaultSelected: boolean;
}

export interface MigrationDriveOption {
  driveLetter: string;
  suggestedPath: string;
  freeBytes: number;
  totalBytes: number;
  isSystemDrive: boolean;
}

export interface FontMigrationScanReport {
  supported: boolean;
  systemDrive: string;
  defaultTargetDir: string;
  availableDrives: MigrationDriveOption[];
  recommendedCount: number;
  recommendedBytes: number;
  cautionCount: number;
  cautionBytes: number;
  protectedCount: number;
  protectedBytes: number;
  existingShortcutCount: number;
  pendingCleanupCount: number;
  items: MigratableFontItem[];
}

export interface MigrationTargetValidation {
  ok: boolean;
  normalizedPath: string;
  driveType: "fixed" | "removable" | "remote" | "cdrom" | "ramdisk" | "unknown" | string;
  isSystemDrive: boolean;
  isCloudSyncDir: boolean;
  freeBytes: number;
  requiredBytes: number;
  warnings: string[];
  errors: string[];
}

export interface FontMigrationRequest {
  sourcePaths: string[];
  targetDir: string;
  mode: "shortcut" | "library_only";
  folderLayout: "flat" | "by_source";
  addWatchedFolder: boolean;
  allowSystemDrive: boolean;
  verifyHash?: boolean;
}

export interface FontMigrationItemResult {
  oldPath: string;
  newPath: string;
  fileName: string;
  displayName: string;
  fileSize: number;
  fileSha256: string;
  sourceScope: string;
  status:
    | "migrated"
    | "migrated_pending_reboot"
    | "migrated_pending_cleanup"
    | "skipped"
    | "failed"
    | string;
  message: string;
  registryEntries: FontMigrationRegistryRef[];
}

export interface FontMigrationReport {
  batchId: string;
  ok: boolean;
  cancelled: boolean;
  mode: string;
  targetDir: string;
  totalRequested: number;
  migratedCount: number;
  immediateFreedBytes: number;
  pendingRebootCount: number;
  pendingRebootBytes: number;
  pendingCleanupCount: number;
  pendingCleanupBytes: number;
  skippedCount: number;
  failedCount: number;
  aclConfigured: boolean;
  watchedFolderAdded: boolean;
  uacUsed: boolean;
  items: FontMigrationItemResult[];
  errors: string[];
}

export interface FontMigrationBatchSummary {
  id: string;
  createdAt: number;
  mode: string;
  targetDir: string;
  totalCount: number;
  migratedCount: number;
  totalBytes: number;
  rolledBack: boolean;
  rolledBackAt?: number | null;
}

export interface FontMigrationRollbackReport {
  batchId: string;
  ok: boolean;
  restoredCount: number;
  failedCount: number;
  skippedCount: number;
  uacUsed: boolean;
  errors: string[];
}

export interface PendingCleanupReport {
  attempted: number;
  cleaned: number;
  remaining: number;
  freedBytes: number;
}

export interface BatchActivationReport {
  total: number;
  changed: number;
  skippedInstalled: number;
  skippedCloud: number;
  failed: number;
  activated: boolean;
}

export interface BatchRemoveFontsReport {
  removed: number;
  skipped: number;
  failed: number;
  freedBytes: number;
  movedToTrash: boolean;
}

export interface ImageMatchProgressEvent {
  phase: "preparing" | "local" | "cloud" | "done" | string;
  current: number;
  total: number;
  matched: number;
  currentItem: string;
  elapsedMs: number;
  partialResults?: FontImageMatchCandidate[];
}

export interface GlyphQuerySample {
  ch: string;
  size: number;
  pixels: number[];
  aspectRatio: number;
  inkDensity: number;
}

export type FontImageMatchScope = "all" | "local" | "cloud" | "free_commercial";

export interface FontImageMatchRequest {
  samples: GlyphQuerySample[];
  scope: FontImageMatchScope;
  limit?: number;
  maxLocalCandidates?: number;
  maxCloudPreviewFetches?: number;
  deepCloudFontIds?: string[];
}

export interface GlyphOverlaySvg {
  ch: string;
  pathD: string;
  viewWidth: number;
  viewHeight: number;
  aspectRatio: number;
}

export interface FontImageMatchCandidate {
  font: FontRecord;
  score: number;
  matchKind: "exact_glyph" | "feature_estimate" | string;
  sourceScope:
    | "installed"
    | "local"
    | "cloud_cached"
    | "cloud_preview"
    | "cloud_meta"
    | string;
  glyphScore: number;
  metricScore: number;
  aspectDiff: number;
  canDeepVerify: boolean;
  matchedChars: string[];
  overlaySvgs: GlyphOverlaySvg[];
}

export interface FontImageMatchReport {
  totalScanned: number;
  localTotal: number;
  localEvaluated: number;
  cloudPreviewEvaluated: number;
  durationMs: number;
  chars: string[];
  previewSubsetAllCovered: boolean;
  results: FontImageMatchCandidate[];
}



