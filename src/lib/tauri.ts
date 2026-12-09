import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  currentMonitor,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
  Window,
} from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  ActiveAppFontsResult,
  AiHttpResult,
  ApiServerInfo,
  AppLogsResponse,
  AppSettings,
  ApplyFontResult,
  BatchActivationReport,
  BatchCurateRequest,
  BatchRemoveFontsReport,
  CloudCacheStats,
  DocumentFontsResult,
  EdgeDockState,
  ExportPackReport,
  FontCollection,
  FontImageMatchReport,
  FontImageMatchRequest,
  FontInternalInfo,
  FontMigrationBatchSummary,
  FontMigrationReport,
  FontMigrationRequest,
  FontMigrationRollbackReport,
  FontMigrationScanReport,
  FontQuery,
  FontRecord,
  FontStats,
  FsListResponse,
  GlyphListResponse,
  ImportToFolderReport,
  LibraryAuditReport,
  LicenseTier,
  MigrationTargetValidation,
  OcrConfig,
  OcrRequest,
  OcrResult,
  OcrStatus,
  PackageFontsReport,
  PendingCleanupReport,
  PublishPreviewSummary,
  ResolveFontsReport,
  ScanReport,
  SyncSummary,
  UnsyncSummary,
  CurationHistoryEntry,
  UndoCurationResult,
  TargetAppInfo,
  TextCoverageResult,
  WatchedFolder,
  LicenseEvidence,
  LicenseReferenceDetail,
} from "../types";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

const DEFAULT_BRIDGE_URL = "http://127.0.0.1:17890";

export function getBridgeBaseUrl(): string {
  if (typeof window === "undefined") return DEFAULT_BRIDGE_URL;
  return (
    window.localStorage.getItem("shibafont_bridge_url")?.replace(/\/+$/, "") ||
    DEFAULT_BRIDGE_URL
  );
}

function getBridgeHeaders(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (typeof window !== "undefined") {
    const tok = window.localStorage.getItem("shibafont_bridge_token");
    if (tok) h["Authorization"] = `Bearer ${tok}`;
  }
  return h;
}

async function bridgeJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getBridgeBaseUrl()}${path}`, {
    ...init,
    headers: {
      ...getBridgeHeaders(),
      ...(init?.headers || {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
  } & T;
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export const defaultSettingsFallback: AppSettings = {
  theme: "dark",
  grain: false,
  accentColor: "",
  previewText: "山川湖海，排版之美 · Design Typography 0123456789",
  previewSize: 30,
  viewMode: "list",
  scanSystemFonts: true,
  autoDeactivateOnExit: true,
  clickToApply: true,
  targetMode: "auto",
  apiPort: 17890,
  apiAllowLan: false,
  apiToken: "sf_preview_token",
  syncMode: "r2_s3",
  publicCatalog: {
    enabled: true,
    mode: "json",
    baseUrl: "https://fonts.shibappt.com",
    prefix: "shibafont/",
  },
  r2: {
    endpoint: "",
    bucket: "",
    accessKeyId: "",
    secretAccessKey: "",
    prefix: "shibafont/",
    publicBaseUrl: "",
    onlyFreeCommercial: false,
  },
  cloudApi: {
    workerUrl: "",
    token: "",
  },
  ai: {
    providerId: "zhipu",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    apiKey: "",
    model: "glm-4-flash",
    profiles: {},
  },
  ocr: {
    autoRecognize: true,
    httpEnabled: false,
    httpPreset: "wxocr",
    httpUrl: "",
    httpToken: "",
    preferredLang: "auto",
    visionModel: "",
    wechatOcrDir: "",
  },
  locale: "zh-CN",
  customLocales: [],
  autoCheckUpdates: true,
  skippedUpdateVersion: null,
  edgeDockHide: true,
  curatorMode: false,
  searchEngine: "bing",
  searchUrlTemplate: "",
  searchHoverOverview: false,
  launchAtStartup: false,
  closeToTray: true,
  windowsShortcutInstall: true,
  windowsMigrationTargetDir: "",
};

export async function queryFonts(query: FontQuery): Promise<FontRecord[]> {
  if (isTauriRuntime()) {
    return invoke<FontRecord[]>("query_fonts", { query });
  }
  try {
    const qs = new URLSearchParams();
    if (query.q) qs.set("q", query.q);
    if (query.source) qs.set("source", query.source);
    if (query.folderId) qs.set("folderId", query.folderId);
    if (query.folderPathPrefix) qs.set("folderPathPrefix", query.folderPathPrefix);
    if (query.collectionId) qs.set("collectionId", query.collectionId);
    if (query.activatedOnly) qs.set("activated", "true");
    if (query.favoriteOnly) qs.set("favorite", "true");
    if (query.sort) qs.set("sort", query.sort);
    if (query.limit !== undefined) qs.set("limit", String(query.limit));
    if (query.offset !== undefined) qs.set("offset", String(query.offset));
    const data = await bridgeJson<{ fonts: FontRecord[] }>(
      `/api/v1/fonts?${qs.toString()}`
    );
    return data.fonts || [];
  } catch {
    return [];
  }
}

export async function getFontStats(): Promise<FontStats> {
  if (isTauriRuntime()) {
    return invoke<FontStats>("get_font_stats");
  }
  try {
    const data = await bridgeJson<{ stats: FontStats }>("/api/v1/stats");
    return data.stats;
  } catch {
    return {
      total: 0,
      systemCount: 0,
      folderCount: 0,
      cloudOnlyCount: 0,
      activatedCount: 0,
      favoriteCount: 0,
      syncedCount: 0,
      recentCount: 0,
      freeCommercialCount: 0,
    };
  }
}

export async function rescanAllFonts(): Promise<ScanReport> {
  if (isTauriRuntime()) {
    return invoke<ScanReport>("rescan_all_fonts");
  }
  const data = await bridgeJson<{ report: ScanReport }>("/api/v1/rescan", {
    method: "POST",
  });
  return data.report;
}

export async function listWatchedFolders(): Promise<WatchedFolder[]> {
  if (isTauriRuntime()) {
    return invoke<WatchedFolder[]>("list_watched_folders");
  }
  try {
    const data = await bridgeJson<{ folders: WatchedFolder[] }>("/api/v1/folders");
    return data.folders || [];
  } catch {
    return [];
  }
}

export async function pickAndAddFolder(): Promise<[WatchedFolder, ScanReport] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "选择本地字体文件夹",
  });
  if (!selected || Array.isArray(selected)) return null;
  return invoke<[WatchedFolder, ScanReport]>("add_watched_folder", {
    path: selected,
    name: null,
  });
}

export async function addWatchedFolderByPath(
  path: string,
  name?: string
): Promise<[WatchedFolder, ScanReport]> {
  if (isTauriRuntime()) {
    return invoke<[WatchedFolder, ScanReport]>("add_watched_folder", {
      path,
      name: name || null,
    });
  }
  const data = await bridgeJson<{ folder: WatchedFolder; report: ScanReport }>(
    "/api/v1/folders",
    {
      method: "POST",
      body: JSON.stringify({ path, name: name || null }),
    }
  );
  return [data.folder, data.report];
}

export async function listFsDirectory(path = ""): Promise<FsListResponse> {
  const qs = path ? `?path=${encodeURIComponent(path)}` : "";
  return bridgeJson<FsListResponse>(`/api/v1/fs/list${qs}`);
}

export async function removeWatchedFolder(folderId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("remove_watched_folder", { folderId });
  }
  await bridgeJson(`/api/v1/folders/${encodeURIComponent(folderId)}`, {
    method: "DELETE",
  });
}

export async function rescanFolder(
  folderId: string,
  subfolderPath?: string
): Promise<ScanReport> {
  if (isTauriRuntime()) {
    return invoke<ScanReport>("rescan_folder", {
      folderId,
      subfolderPath: subfolderPath ?? null,
    });
  }
  const qs = subfolderPath
    ? `?subfolderPath=${encodeURIComponent(subfolderPath)}`
    : "";
  const data = await bridgeJson<{ report: ScanReport }>(
    `/api/v1/folders/${encodeURIComponent(folderId)}/rescan${qs}`,
    { method: "POST" }
  );
  return data.report;
}

export async function inspectFontInternals(fontId: string): Promise<FontInternalInfo> {
  if (isTauriRuntime()) {
    return invoke<FontInternalInfo>("inspect_font_internals", { fontId });
  }
  const data = await bridgeJson<{ info: FontInternalInfo }>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/inspect`
  );
  return data.info;
}

export async function importDroppedPaths(paths: string[]): Promise<ScanReport> {
  if (isTauriRuntime()) {
    return invoke<ScanReport>("import_dropped_paths", { paths });
  }
  const data = await bridgeJson<{ report: ScanReport }>(
    "/api/v1/folders/import-paths",
    {
      method: "POST",
      body: JSON.stringify({ paths }),
    }
  );
  return data.report;
}

export async function importFontsToFolder(
  folderId: string,
  paths: string[],
  targetDir?: string
): Promise<ImportToFolderReport> {
  if (isTauriRuntime()) {
    return invoke<ImportToFolderReport>("import_fonts_to_folder", {
      folderId,
      paths,
      targetDir: targetDir || null,
    });
  }
  const data = await bridgeJson<{ report: ImportToFolderReport }>(
    `/api/v1/folders/${encodeURIComponent(folderId)}/import-fonts`,
    {
      method: "POST",
      body: JSON.stringify({ paths, targetDir: targetDir || undefined }),
    }
  );
  return data.report;
}

export async function importFontFileToBridge(
  file: File,
  opts?: { folderId?: string; targetDir?: string }
): Promise<{
  folder: WatchedFolder;
  font: FontRecord;
}> {
  const buf = await file.arrayBuffer();
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
  };
  if (typeof window !== "undefined") {
    const tok = window.localStorage.getItem("shibafont_bridge_token");
    if (tok) headers["Authorization"] = `Bearer ${tok}`;
  }
  const qs = new URLSearchParams({ fileName: file.name });
  if (opts?.folderId) qs.set("folderId", opts.folderId);
  if (opts?.targetDir) qs.set("targetDir", opts.targetDir);
  const res = await fetch(
    `${getBridgeBaseUrl()}/api/v1/fonts/import-file?${qs.toString()}`,
    {
      method: "POST",
      headers,
      body: buf,
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    error?: string;
    folder: WatchedFolder;
    font: FontRecord;
  };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return { folder: data.folder, font: data.font };
}

export async function setFontActivated(
  fontId: string,
  activated: boolean
): Promise<FontRecord> {
  if (isTauriRuntime()) {
    return invoke<FontRecord>("set_font_activated", { fontId, activated });
  }
  const action = activated ? "activate" : "deactivate";
  const data = await bridgeJson<{ font: FontRecord }>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/${action}`,
    { method: "POST" }
  );
  return data.font;
}

export async function setFontFavorite(fontId: string, favorite: boolean): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("set_font_favorite", { fontId, favorite });
  }
  await bridgeJson(`/api/v1/fonts/${encodeURIComponent(fontId)}/favorite`, {
    method: "POST",
    body: JSON.stringify({ favorite }),
  });
}

export async function setFontTags(fontId: string, tags: string[]): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("set_font_tags", { fontId, tags });
  }
  await bridgeJson(`/api/v1/fonts/${encodeURIComponent(fontId)}/tags`, {
    method: "POST",
    body: JSON.stringify({ tags }),
  });
}

export async function listCollections(): Promise<FontCollection[]> {
  if (isTauriRuntime()) {
    return invoke<FontCollection[]>("list_collections");
  }
  try {
    const data = await bridgeJson<{ collections: FontCollection[] }>(
      "/api/v1/collections"
    );
    return data.collections || [];
  } catch {
    return [];
  }
}

export async function createCollection(
  name: string,
  color?: string | null
): Promise<FontCollection> {
  if (isTauriRuntime()) {
    return invoke<FontCollection>("create_collection", { name, color: color || null });
  }
  const data = await bridgeJson<{ collection: FontCollection }>(
    "/api/v1/collections",
    {
      method: "POST",
      body: JSON.stringify({ name, color: color || null }),
    }
  );
  return data.collection;
}

export async function updateCollection(
  collectionId: string,
  name: string,
  color?: string | null
): Promise<FontCollection> {
  if (isTauriRuntime()) {
    return invoke<FontCollection>("update_collection", {
      collectionId,
      name,
      color: color || null,
    });
  }
  const data = await bridgeJson<{ collection: FontCollection }>(
    `/api/v1/collections/${encodeURIComponent(collectionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ name, color: color || null }),
    }
  );
  return data.collection;
}

export async function setCollectionPinned(
  collectionId: string,
  pinned: boolean
): Promise<FontCollection> {
  if (isTauriRuntime()) {
    return invoke<FontCollection>("set_collection_pinned", {
      collectionId,
      pinned,
    });
  }
  const data = await bridgeJson<{ collection: FontCollection }>(
    `/api/v1/collections/${encodeURIComponent(collectionId)}/pin`,
    {
      method: "POST",
      body: JSON.stringify({ pinned }),
    }
  );
  return data.collection;
}

export async function reorderCollections(orderedIds: string[]): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("reorder_collections", { orderedIds });
  }
  await bridgeJson("/api/v1/collections/reorder", {
    method: "POST",
    body: JSON.stringify({ orderedIds }),
  });
}

export async function deleteCollection(collectionId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("delete_collection", { collectionId });
  }
  await bridgeJson(`/api/v1/collections/${encodeURIComponent(collectionId)}`, {
    method: "DELETE",
  });
}

export async function setFontsLicense(options: {
  fontIds: string[];
  licenseTier: LicenseTier;
  licenseNote?: string | null;
  licenseExpiresAt?: string | null;
  applyToFamily?: boolean;
}): Promise<number> {
  const payload = {
    fontIds: options.fontIds,
    licenseTier: options.licenseTier,
    licenseNote: options.licenseNote?.trim() || null,
    licenseExpiresAt: options.licenseExpiresAt?.trim() || null,
    applyToFamily: options.applyToFamily ?? false,
  };
  if (isTauriRuntime()) {
    return invoke<number>("set_fonts_license", payload);
  }
  const data = await bridgeJson<{ updated: number }>("/api/v1/fonts/license", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.updated ?? 0;
}

export async function batchCurateFonts(
  request: BatchCurateRequest
): Promise<number> {
  const payload = {
    fontIds: request.fontIds,
    applyToFamily: request.applyToFamily ?? false,
    licenseTier: request.licenseTier ?? null,
    licenseSource: request.licenseSource ?? null,
    licenseNote: request.licenseNote ?? null,
    clearLicenseNote: request.clearLicenseNote ?? false,
    licenseExpiresAt: request.licenseExpiresAt ?? null,
    clearLicenseExpiresAt: request.clearLicenseExpiresAt ?? false,
    styleOverride: request.styleOverride ?? null,
    clearStyleOverride: request.clearStyleOverride ?? false,
    brandOverride: request.brandOverride ?? null,
    clearBrandOverride: request.clearBrandOverride ?? false,
    scriptOverride: request.scriptOverride ?? null,
    clearScriptOverride: request.clearScriptOverride ?? false,
    tags: request.tags ?? null,
    mergeTags: request.mergeTags ?? false,
    resetLicenseToAuto: request.resetLicenseToAuto ?? false,
  };
  if (isTauriRuntime()) {
    return invoke<number>("batch_curate_fonts", { request: payload });
  }
  const data = await bridgeJson<{ updated: number }>("/api/v1/fonts/curate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.updated ?? 0;
}

export async function setFolderOptions(options: {
  folderId: string;
  name?: string | null;
  defaultLicenseTier?: LicenseTier | string | null;
  clearDefaultLicense?: boolean;
  syncToCloud?: boolean;
  metadataOnly?: boolean;
  defaultStyle?: string | null;
  clearDefaultStyle?: boolean;
  defaultBrand?: string | null;
  clearDefaultBrand?: boolean;
  defaultTags?: string[];
  applyToExisting?: boolean;
}): Promise<WatchedFolder> {
  const payload = {
    folderId: options.folderId,
    name: options.name !== undefined ? options.name : null,
    defaultLicenseTier: options.defaultLicenseTier ?? null,
    clearDefaultLicense: options.clearDefaultLicense ?? false,
    syncToCloud: options.syncToCloud ?? null,
    metadataOnly: options.metadataOnly ?? null,
    defaultStyle: options.defaultStyle ?? null,
    clearDefaultStyle: options.clearDefaultStyle ?? false,
    defaultBrand: options.defaultBrand ?? null,
    clearDefaultBrand: options.clearDefaultBrand ?? false,
    defaultTags: options.defaultTags ?? null,
    applyToExisting: options.applyToExisting ?? false,
  };
  if (isTauriRuntime()) {
    return invoke<WatchedFolder>("set_folder_options", payload);
  }
  const data = await bridgeJson<{ folder: WatchedFolder }>(
    `/api/v1/folders/${encodeURIComponent(options.folderId)}/options`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  return data.folder;
}

export async function getCloudCacheStats(): Promise<CloudCacheStats> {
  if (isTauriRuntime()) {
    return invoke<CloudCacheStats>("get_cloud_cache_stats");
  }
  return bridgeJson<CloudCacheStats>("/api/v1/cloud/cache");
}

export async function clearCloudCache(): Promise<CloudCacheStats> {
  if (isTauriRuntime()) {
    return invoke<CloudCacheStats>("clear_cloud_cache");
  }
  return bridgeJson<CloudCacheStats>("/api/v1/cloud/cache/clear", {
    method: "POST",
  });
}

export async function renameFontFile(
  fontId: string,
  newName: string
): Promise<FontRecord> {
  if (isTauriRuntime()) {
    return invoke<FontRecord>("rename_font_file", { fontId, newName });
  }
  const data = await bridgeJson<{ font: FontRecord }>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/rename`,
    {
      method: "POST",
      body: JSON.stringify({ newName }),
    }
  );
  return data.font;
}

export async function aiHttpRequest(
  url: string,
  options: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
  }
): Promise<AiHttpResult> {
  if (isTauriRuntime()) {
    const res = await invoke<AiHttpResult>("ai_http_request", {
      url,
      method: options.method,
      headers: options.headers,
      body: options.body ?? null,
    });
    if (res && res.status === 0 && res.error) {
      throw new Error(res.error);
    }
    return res;
  }
  try {
    const data = await bridgeJson<AiHttpResult>("/api/v1/ai/proxy", {
      method: "POST",
      body: JSON.stringify({
        url,
        method: options.method,
        headers: options.headers,
        body: options.body ?? null,
      }),
    });
    if (data && data.status === 0 && data.error) {
      throw new Error(data.error);
    }
    return data;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg && !msg.includes("Failed to fetch")) {
      throw err;
    }
  }
  const res = await fetch(url, {
    method: options.method,
    headers: options.headers,
    body: options.method === "POST" ? options.body : undefined,
  });
  const text = await res.text().catch(() => "");
  return { ok: res.ok, status: res.status, body: text };
}

export async function toggleFontCollection(
  fontId: string,
  collectionId: string,
  member: boolean
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("toggle_font_collection", { fontId, collectionId, member });
  }
  await bridgeJson(
    `/api/v1/collections/${encodeURIComponent(collectionId)}/fonts`,
    {
      method: "POST",
      body: JSON.stringify({ fontId, member }),
    }
  );
}

export async function getTargetApp(): Promise<TargetAppInfo> {
  if (isTauriRuntime()) {
    return invoke<TargetAppInfo>("get_target_app");
  }
  try {
    const data = await bridgeJson<{ target: TargetAppInfo }>("/api/v1/target");
    return data.target;
  } catch {
    return {
      appKind: "unknown",
      processName: "",
      windowTitle: "",
      displayLabel: "浏览器模式（未连桌面端）",
      detectedAt: 0,
    };
  }
}

export async function applyFont(
  fontId: string,
  targetOverride?: string
): Promise<ApplyFontResult> {
  if (isTauriRuntime()) {
    return invoke<ApplyFontResult>("apply_font", {
      fontId,
      targetOverride: targetOverride && targetOverride !== "auto" ? targetOverride : null,
    });
  }
  return bridgeJson<ApplyFontResult>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/apply`,
    {
      method: "POST",
      body: JSON.stringify({
        target: targetOverride && targetOverride !== "auto" ? targetOverride : null,
      }),
    }
  );
}

export async function getSettings(): Promise<AppSettings> {
  if (isTauriRuntime()) {
    return invoke<AppSettings>("get_settings");
  }
  try {
    const data = await bridgeJson<{ settings: AppSettings }>("/api/v1/settings");
    return data.settings;
  } catch {
    return defaultSettingsFallback;
  }
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  if (isTauriRuntime()) {
    return invoke<AppSettings>("save_settings", { settings });
  }
  try {
    const data = await bridgeJson<{ settings: AppSettings }>("/api/v1/settings", {
      method: "POST",
      body: JSON.stringify(settings),
    });
    return data.settings;
  } catch {
    return settings;
  }
}

export async function regenerateApiToken(): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("regenerate_api_token");
  }
  const data = await bridgeJson<{ token: string }>(
    "/api/v1/settings/regenerate-token",
    { method: "POST" }
  );
  return data.token;
}

export async function getApiServerInfo(): Promise<ApiServerInfo | null> {
  if (isTauriRuntime()) {
    return invoke<ApiServerInfo | null>("get_api_server_info");
  }
  try {
    const base = getBridgeBaseUrl();
    const res = await fetch(`${base}/api/v1/health`);
    if (!res.ok) return null;
    const port = Number(new URL(base).port) || 17890;
    return {
      running: true,
      port,
      baseUrl: base,
      wsUrl: `${base.replace(/^http/, "ws")}/api/v1/ws`,
      lanUrl: null,
      token: window.localStorage.getItem("shibafont_bridge_token") || "",
    };
  } catch {
    return null;
  }
}

export function isPrivateCloudConfigured(settings: AppSettings): boolean {
  if (settings.syncMode === "cloud_api") {
    return Boolean(settings.cloudApi?.workerUrl?.trim());
  }
  return Boolean(
    settings.r2?.endpoint?.trim() &&
      settings.r2?.bucket?.trim() &&
      settings.r2?.accessKeyId?.trim() &&
      settings.r2?.secretAccessKey?.trim()
  );
}

export function isPublicCatalogConfigured(settings: AppSettings): boolean {
  const url = settings.publicCatalog?.baseUrl?.trim() || "";
  return Boolean(
    settings.publicCatalog?.enabled &&
      (url.startsWith("https://") || url.startsWith("http://"))
  );
}

export async function testCloudConnection(
  settingsOverride?: AppSettings
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("test_cloud_connection", {
      settingsOverride: settingsOverride || null,
    });
  }
  const data = await bridgeJson<{ message: string }>("/api/v1/cloud/test", {
    method: "POST",
    body: JSON.stringify({ settings: settingsOverride || null }),
  });
  return data.message;
}

export async function testPublicCatalog(
  settingsOverride?: AppSettings
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("test_public_catalog", {
      settingsOverride: settingsOverride || null,
    });
  }
  const data = await bridgeJson<{ message: string }>("/api/v1/cloud/public/test", {
    method: "POST",
    body: JSON.stringify({ settings: settingsOverride || null }),
  });
  return data.message;
}

export async function refreshPublicCatalogCache(
  settingsOverride?: AppSettings
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("refresh_public_catalog_cache", {
      settingsOverride: settingsOverride || null,
    });
  }
  const data = await bridgeJson<{ message: string }>(
    "/api/v1/cloud/public/refresh",
    {
      method: "POST",
      body: JSON.stringify({ settings: settingsOverride || null }),
    }
  );
  return data.message;
}

export async function publishPublicSlimIndex(
  settingsOverride?: AppSettings
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("publish_public_slim_index", {
      settingsOverride: settingsOverride || null,
    });
  }
  const data = await bridgeJson<{ message: string }>(
    "/api/v1/cloud/public/publish-index",
    {
      method: "POST",
      body: JSON.stringify({ settings: settingsOverride || null }),
    }
  );
  return data.message;
}

export async function getPublishPreview(
  settingsOverride?: AppSettings
): Promise<PublishPreviewSummary> {
  if (isTauriRuntime()) {
    return invoke<PublishPreviewSummary>("get_publish_preview", {
      settingsOverride: settingsOverride || null,
    });
  }
  return bridgeJson<PublishPreviewSummary>("/api/v1/cloud/public/publish-preview", {
    method: "POST",
    body: JSON.stringify({ settingsOverride: settingsOverride || null }),
  });
}

export async function publishLicenseRegistry(
  settingsOverride?: AppSettings,
  onlyVerified = false
): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("publish_license_registry", {
      settingsOverride: settingsOverride || null,
      onlyVerified,
    });
  }
  const data = await bridgeJson<{ message: string }>(
    "/api/v1/cloud/public/publish-registry",
    {
      method: "POST",
      body: JSON.stringify({
        settingsOverride: settingsOverride || null,
        onlyVerified,
      }),
    }
  );
  return data.message;
}

export async function applyCachedLicenseRegistry(): Promise<number> {
  if (isTauriRuntime()) {
    return invoke<number>("apply_cached_license_registry");
  }
  const data = await bridgeJson<{ updated: number }>(
    "/api/v1/cloud/public/apply-registry",
    { method: "POST" }
  );
  return data.updated ?? 0;
}

export async function uploadFontToCloud(fontId: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("upload_font_to_cloud", { fontId });
  }
  const data = await bridgeJson<{ cloudKey: string }>(
    `/api/v1/cloud/fonts/${encodeURIComponent(fontId)}/upload`,
    { method: "POST" }
  );
  return data.cloudKey;
}

export async function downloadCloudFont(fontId: string): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("download_cloud_font", { fontId });
  }
  const data = await bridgeJson<{ localPath: string }>(
    `/api/v1/cloud/fonts/${encodeURIComponent(fontId)}/download`,
    { method: "POST" }
  );
  return data.localPath;
}

export async function syncCloudLibrary(includeSystem = false): Promise<SyncSummary> {
  if (isTauriRuntime()) {
    return invoke<SyncSummary>("sync_cloud_library", { includeSystem });
  }
  return bridgeJson<SyncSummary>("/api/v1/cloud/sync", {
    method: "POST",
    body: JSON.stringify({ includeSystem }),
  });
}

export async function syncFontsToCloud(fontIds: string[]): Promise<SyncSummary> {
  if (isTauriRuntime()) {
    return invoke<SyncSummary>("sync_fonts_to_cloud", { fontIds });
  }
  return bridgeJson<SyncSummary>("/api/v1/cloud/sync-fonts", {
    method: "POST",
    body: JSON.stringify({ fontIds }),
  });
}

export async function unsyncFontsFromCloud(
  fontIds: string[],
  deleteRemote = true
): Promise<UnsyncSummary> {
  if (isTauriRuntime()) {
    return invoke<UnsyncSummary>("unsync_fonts_from_cloud", { fontIds, deleteRemote });
  }
  return bridgeJson<UnsyncSummary>("/api/v1/cloud/unsync-fonts", {
    method: "POST",
    body: JSON.stringify({ fontIds, deleteRemote }),
  });
}

export async function listLicenseEvidence(): Promise<LicenseEvidence[]> {
  if (isTauriRuntime()) {
    return invoke<LicenseEvidence[]>("list_license_evidence");
  }
  try {
    const data = await bridgeJson<{ entries: LicenseEvidence[] }>(
      "/api/v1/fonts/license-evidence"
    );
    return data.entries || [];
  } catch {
    return [];
  }
}

export async function getLicenseReference(refId: string): Promise<LicenseReferenceDetail | null> {
  if (isTauriRuntime()) {
    return invoke<LicenseReferenceDetail | null>("get_license_reference", { refId });
  }
  try {
    return await bridgeJson<LicenseReferenceDetail>(
      `/api/v1/license-reference/${encodeURIComponent(refId)}`
    );
  } catch {
    return null;
  }
}

export async function saveLicenseEvidence(evidence: LicenseEvidence): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("save_license_evidence", { evidence });
    return;
  }
  await bridgeJson<{ ok: boolean }>("/api/v1/fonts/license-evidence", {
    method: "POST",
    body: JSON.stringify(evidence),
  });
}

export async function listCurationHistory(limit = 50): Promise<CurationHistoryEntry[]> {
  if (isTauriRuntime()) {
    return invoke<CurationHistoryEntry[]>("list_curation_history", { limit });
  }
  try {
    const data = await bridgeJson<{ entries: CurationHistoryEntry[] }>(
      "/api/v1/fonts/curate/history"
    );
    return data.entries || [];
  } catch {
    return [];
  }
}

export async function undoLastCuration(): Promise<UndoCurationResult> {
  if (isTauriRuntime()) {
    return invoke<UndoCurationResult>("undo_last_curation");
  }
  return bridgeJson<UndoCurationResult>("/api/v1/fonts/curate/undo", { method: "POST" });
}

export async function listCloudExcludedShas(): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("list_cloud_excluded_shas");
  }
  try {
    const data = await bridgeJson<{ shas: string[] }>("/api/v1/cloud/excluded");
    return data.shas || [];
  } catch {
    return [];
  }
}

export async function syncFolderToCloud(folderId: string): Promise<SyncSummary> {
  if (isTauriRuntime()) {
    return invoke<SyncSummary>("sync_folder_to_cloud", { folderId });
  }
  return bridgeJson<SyncSummary>("/api/v1/cloud/sync-folder", {
    method: "POST",
    body: JSON.stringify({ folderId }),
  });
}

export async function resolveAndInstallFonts(
  names: string[],
  options: {
    autoDownload?: boolean;
    installMode?: "install" | "activate";
    syncCloudFirst?: boolean;
  } = {}
): Promise<ResolveFontsReport> {
  const payload = {
    names,
    autoDownload: options.autoDownload ?? true,
    installMode: options.installMode ?? "install",
    syncCloudFirst: options.syncCloudFirst ?? true,
  };
  if (isTauriRuntime()) {
    return invoke<ResolveFontsReport>("resolve_and_install_fonts", payload);
  }
  return bridgeJson<ResolveFontsReport>("/api/v1/fonts/resolve", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function extractActiveAppFonts(
  targetOverride?: string
): Promise<ActiveAppFontsResult> {
  const cleanTarget =
    targetOverride && targetOverride !== "auto" ? targetOverride : null;
  if (isTauriRuntime()) {
    return invoke<ActiveAppFontsResult>("extract_active_app_fonts", {
      targetOverride: cleanTarget,
    });
  }
  return bridgeJson<ActiveAppFontsResult>("/api/v1/target/extract-fonts", {
    method: "POST",
    body: JSON.stringify({ target: cleanTarget }),
  });
}

export async function packageProjectFonts(options: {
  names: string[];
  projectDir?: string | null;
  folderName?: string;
  documentName?: string;
  appLabel?: string;
  autoDownload?: boolean;
  syncCloudFirst?: boolean;
  skipRestricted?: boolean;
}): Promise<PackageFontsReport | null> {
  const payload = {
    names: options.names,
    projectDir: options.projectDir?.trim() || null,
    folderName: options.folderName?.trim() || null,
    documentName: options.documentName?.trim() || null,
    appLabel: options.appLabel?.trim() || null,
    autoDownload: options.autoDownload ?? true,
    syncCloudFirst: options.syncCloudFirst ?? true,
    skipRestricted: options.skipRestricted ?? false,
  };
  if (isTauriRuntime()) {
    return invoke<PackageFontsReport | null>("package_project_fonts", payload);
  }
  if (!payload.projectDir) {
    throw new Error("网页模式下请提供项目所在目录路径，或在桌面端选择保存位置");
  }
  return bridgeJson<PackageFontsReport>("/api/v1/fonts/package", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * Desktop only: shows a native "Save as" dialog and writes `contents` there.
 * Resolves to the saved path, or null when the user cancels.
 */
export async function saveTextFile(defaultName: string, contents: string): Promise<string | null> {
  return invoke<string | null>("save_text_file", { defaultName, contents });
}

export async function revealInExplorer(path: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("reveal_in_explorer", { path });
  }
  await bridgeJson("/api/v1/fs/reveal", {
    method: "POST",
    body: JSON.stringify({ path }),
  });
}

export async function copyFontFilesToClipboard(paths: string[]): Promise<number> {
  if (isTauriRuntime()) {
    return invoke<number>("copy_font_files_to_clipboard", { paths });
  }
  const data = await bridgeJson<{ ok: boolean; copied: number }>("/api/v1/fs/copy-files", {
    method: "POST",
    body: JSON.stringify({ paths }),
  });
  return data.copied ?? 0;
}

export async function getAppLogs(
  limit = 300,
  level?: string
): Promise<AppLogsResponse> {
  if (isTauriRuntime()) {
    return invoke<AppLogsResponse>("get_app_logs", {
      limit,
      level: level && level !== "all" ? level : null,
    });
  }
  const qs = new URLSearchParams({ limit: String(limit) });
  if (level && level !== "all") qs.set("level", level);
  return bridgeJson<AppLogsResponse>(`/api/v1/logs?${qs.toString()}`);
}

export async function clearAppLogs(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("clear_app_logs");
    return;
  }
  await bridgeJson<{ ok: boolean }>("/api/v1/logs", { method: "DELETE" });
}

export async function appendAppLog(
  level: "INFO" | "WARN" | "ERROR" | "DEBUG",
  scope: string,
  message: string
): Promise<void> {
  try {
    if (isTauriRuntime()) {
      await invoke<void>("append_app_log", { level, scope, message });
      return;
    }
    await bridgeJson<{ ok: boolean }>("/api/v1/logs", {
      method: "POST",
      body: JSON.stringify({ level, scope, message }),
    });
  } catch {
    // never throw from logging
  }
}

export async function openLogsFolder(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("open_logs_folder");
    return;
  }
  await bridgeJson<{ ok: boolean }>("/api/v1/logs/open-folder", {
    method: "POST",
  });
}

const SUPPORTED_DOC_EXTENSIONS = [
  "pptx",
  "potx",
  "ppsx",
  "docx",
  "dotx",
  "svg",
  "html",
  "htm",
  "css",
  "psd",
  "psb",
  "idml",
  "indd",
  "ai",
  "pdf",
  "eps",
  "sketch",
  "xd",
  "cdr",
];

/** Desktop only: pick one or more design/office documents while preserving real disk paths. */
export async function pickDocumentPaths(): Promise<string[] | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    multiple: true,
    directory: false,
    filters: [
      {
        name: "Design & Office Documents",
        extensions: SUPPORTED_DOC_EXTENSIONS,
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function extractDocumentFontsFromPath(path: string): Promise<DocumentFontsResult> {
  if (isTauriRuntime()) {
    return invoke<DocumentFontsResult>("extract_document_fonts", { path });
  }
  throw new Error("Path-based document extraction is only available in desktop mode.");
}

export async function extractDocumentFontsFromFile(file: File): Promise<DocumentFontsResult> {
  const buf = await file.arrayBuffer();
  if (isTauriRuntime()) {
    const bytes = Array.from(new Uint8Array(buf));
    return invoke<DocumentFontsResult>("extract_document_fonts_bytes", {
      fileName: file.name,
      bytes,
    });
  }
  const url = `${getBridgeBaseUrl()}/api/v1/documents/extract-fonts?fileName=${encodeURIComponent(
    file.name
  )}`;
  const headers = getBridgeHeaders();
  delete headers["Content-Type"];
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: buf,
  });
  const data = (await res.json().catch(() => ({}))) as DocumentFontsResult & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export async function exportCollectionZip(
  collectionId: string,
  collectionName?: string
): Promise<ExportPackReport | null> {
  if (isTauriRuntime()) {
    return invoke<ExportPackReport | null>("export_collection_zip", {
      collectionId,
      destPath: null,
    });
  }
  const url = `${getBridgeBaseUrl()}/api/v1/collections/${encodeURIComponent(
    collectionId
  )}/export`;
  const headers = getBridgeHeaders();
  delete headers["Content-Type"];
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(errBody.error || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objUrl;
  a.download = `${(collectionName || "shibafont-pack").replace(/[\\/:*?"<>|]/g, "_")}-fonts.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
  return {
    collectionName: collectionName || collectionId,
    exportedCount: 0,
    skippedCloudCount: 0,
    zipPath: a.download,
    totalBytes: blob.size,
  };
}

export async function checkFontCoverage(
  fontId: string,
  text: string
): Promise<TextCoverageResult> {
  if (isTauriRuntime()) {
    return invoke<TextCoverageResult>("check_font_coverage", { fontId, text });
  }
  return bridgeJson<TextCoverageResult>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/coverage`,
    {
      method: "POST",
      body: JSON.stringify({ text }),
    }
  );
}

export async function listFontGlyphs(
  fontId: string,
  offset = 0,
  limit = 180,
  query?: string
): Promise<GlyphListResponse> {
  if (isTauriRuntime()) {
    return invoke<GlyphListResponse>("list_font_glyphs", {
      fontId,
      offset,
      limit,
      query: query?.trim() || null,
    });
  }
  const params = new URLSearchParams();
  params.set("offset", String(offset));
  params.set("limit", String(limit));
  if (query && query.trim()) params.set("q", query.trim());
  return bridgeJson<GlyphListResponse>(
    `/api/v1/fonts/${encodeURIComponent(fontId)}/glyphs?${params.toString()}`
  );
}

export async function auditFontLibrary(): Promise<LibraryAuditReport> {
  if (isTauriRuntime()) {
    return invoke<LibraryAuditReport>("audit_font_library");
  }
  return bridgeJson<LibraryAuditReport>("/api/v1/audit");
}

export async function removeFontEntry(
  fontId: string,
  deleteFile = false
): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("remove_font_entry", { fontId, deleteFile });
  }
  await bridgeJson(`/api/v1/fonts/${encodeURIComponent(fontId)}/remove`, {
    method: "POST",
    body: JSON.stringify({ deleteFile }),
  });
}

export async function cancelBackgroundTask(): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("cancel_background_task");
  }
  await bridgeJson("/api/v1/tasks/cancel", { method: "POST" });
}

export async function getEdgeDockState(): Promise<EdgeDockState> {
  if (isTauriRuntime()) {
    return invoke<EdgeDockState>("get_edge_dock_state");
  }
  return { enabled: false, previewEdge: null, dockedEdge: null, collapsed: false };
}

export async function undockEdgeWindow(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("undock_edge_window");
  }
}

export async function expandEdgeWindow(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke<void>("expand_edge_window");
  }
}

export async function subscribeTauriDragDrop(
  onHover: (
    hovering: boolean,
    paths?: string[],
    position?: { x: number; y: number }
  ) => void,
  onDropPaths: (
    paths: string[],
    position?: { x: number; y: number }
  ) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  const toLogical = (pos?: { x: number; y: number } | null) => {
    if (!pos) return undefined;
    const dpr =
      typeof window !== "undefined" && window.devicePixelRatio
        ? window.devicePixelRatio
        : 1;
    return { x: pos.x / dpr, y: pos.y / dpr };
  };
  try {
    return await getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter") {
        onHover(true, payload.paths, toLogical(payload.position));
      } else if (payload.type === "over") {
        onHover(true, undefined, toLogical(payload.position));
      } else if (payload.type === "leave") {
        onHover(false, [], undefined);
      } else if (payload.type === "drop") {
        const logicalPos = toLogical(payload.position);
        onHover(false, [], undefined);
        if (payload.paths && payload.paths.length > 0) {
          onDropPaths(payload.paths, logicalPos);
        }
      }
    });
  } catch (err) {
    void appendAppLog("ERROR", "drag-drop", `Failed to subscribe drag-drop: ${String(err)}`);
    return () => {};
  }
}

export async function listenEvent<T>(
  name: string,
  handler: (payload: T) => void
): Promise<UnlistenFn> {
  if (isTauriRuntime()) {
    return listen<T>(name, (ev) => handler(ev.payload));
  }

  // Web mode: subscribe to Local Bridge WebSocket
  try {
    const wsUrl = `${getBridgeBaseUrl().replace(/^http/, "ws")}/api/v1/ws`;
    const ws = new WebSocket(wsUrl);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          event?: string;
          target?: T;
          progress?: T;
        };
        if (name === "target-app-changed" && msg.event === "target_app_changed" && msg.target) {
          handler(msg.target);
        } else if (name === "task-progress" && msg.event === "task_progress" && msg.progress) {
          handler(msg.progress);
        } else if (
          name === "image-match-progress" &&
          msg.event === "image_match_progress" &&
          msg.progress
        ) {
          handler(msg.progress);
        } else if (
          name === "library-updated" &&
          (msg.event === "library_updated" ||
            msg.event === "font_activated" ||
            msg.event === "font_deactivated")
        ) {
          handler(msg as unknown as T);
        }
      } catch {
        // ignore
      }
    };
    return () => ws.close();
  } catch {
    return () => {};
  }
}

export const windowControls = {
  async minimize() {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().minimize();
  },
  async toggleMaximize() {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().toggleMaximize();
  },
  async isMaximized(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return getCurrentWindow().isMaximized();
  },
  async closeToTray() {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().close();
  },
  async startDragging() {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().startDragging();
    } catch {
      await invoke("start_main_window_dragging").catch(() => {});
    }
  },
  async getBounds(): Promise<{ width: number; height: number; x: number; y: number } | null> {
    if (!isTauriRuntime()) return null;
    const win = getCurrentWindow();
    const factor = await win.scaleFactor();
    const size = (await win.innerSize()).toLogical(factor);
    const pos = (await win.outerPosition()).toLogical(factor);
    return { width: size.width, height: size.height, x: pos.x, y: pos.y };
  },
  async setMiniMode(
    enable: boolean,
    restoreBounds?: { width: number; height: number; x: number; y: number } | null
  ) {
    if (!isTauriRuntime()) return;
    invoke("set_mini_mode_state", { enabled: enable }).catch(() => {});
    const win = getCurrentWindow();
    if (enable) {
      const wasMax = await win.isMaximized();
      if (wasMax) await win.unmaximize();
      await win.setAlwaysOnTop(true);
      await win.setSize(new LogicalSize(365, 680));
    } else {
      await win.setAlwaysOnTop(false);
      if (restoreBounds) {
        await win.setSize(new LogicalSize(restoreBounds.width, restoreBounds.height));
        await win.setPosition(new LogicalPosition(restoreBounds.x, restoreBounds.y));
      } else {
        await win.setSize(new LogicalSize(760, 700));
      }
    }
  },
  async adjustWidth(
    deltaLogicalPx: number,
    extraShiftX = 0
  ): Promise<{ appliedDelta: number; shiftedX: number; wasClamped: boolean }> {
    const roundedDelta = Math.round(deltaLogicalPx);
    const roundedExtraX = Math.round(extraShiftX);
    if (!isTauriRuntime() || (roundedDelta === 0 && roundedExtraX === 0)) {
      return { appliedDelta: 0, shiftedX: 0, wasClamped: false };
    }
    const win = getCurrentWindow();
    if ((await win.isMaximized()) || (await win.isMinimized())) {
      return { appliedDelta: 0, shiftedX: 0, wasClamped: true };
    }
    const factor = await win.scaleFactor();
    const inner = (await win.innerSize()).toLogical(factor);
    const pos = (await win.outerPosition()).toLogical(factor);
    const monitor = await currentMonitor().catch(() => null);
    const monX = monitor ? monitor.workArea.position.toLogical(factor).x : -Infinity;
    const monW = monitor ? monitor.workArea.size.toLogical(factor).width : Infinity;

    const MIN_W = 480;
    const curW = Math.round(inner.width);
    const curH = Math.round(inner.height);
    const curX = Math.round(pos.x);
    const curY = Math.round(pos.y);

    const rawTargetW = curW + roundedDelta;
    const nextW = Math.max(
      MIN_W,
      Number.isFinite(monW) ? Math.min(Math.floor(monW), rawTargetW) : rawTargetW
    );
    const appliedDelta = nextW - curW;
    const wasClamped = Math.abs(appliedDelta - roundedDelta) > 1;

    let nextX = curX + roundedExtraX;
    if (Number.isFinite(monW)) {
      const minX = Math.round(monX);
      const maxX = Math.round(monX + monW - nextW);
      nextX = Math.max(minX, Math.min(maxX, nextX));
    }
    const shiftedX = nextX - curX;

    if (shiftedX < 0) {
      await win.setPosition(new LogicalPosition(nextX, curY));
      await win.setSize(new LogicalSize(nextW, curH));
    } else {
      await win.setSize(new LogicalSize(nextW, curH));
      if (shiftedX !== 0) {
        await win.setPosition(new LogicalPosition(nextX, curY));
      }
    }

    return { appliedDelta, shiftedX, wasClamped };
  },
};

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
    throw new Error("Only http/https URLs are supported");
  }
  if (isTauriRuntime()) {
    await invoke<void>("open_external_url", { url: trimmed });
    return;
  }
  if (typeof window !== "undefined") {
    window.open(trimmed, "_blank", "noopener,noreferrer");
  }
}

const SEARCH_WIDTH_MOBILE = 420;
const SEARCH_WIDTH_DESKTOP = 760;
const SEARCH_MOBILE_KEY = "shibafont_search_mobile";
/** A current Android Chrome: engines then serve their compact mobile pages. */
const MOBILE_USER_AGENT =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

export interface SearchWindowLabels {
  mobile: string;
  desktop: string;
  openInBrowser: string;
  close: string;
}

/** Mobile layout unless the user switched the search window to desktop. */
export function getSearchMobilePref(): boolean {
  try {
    return window.localStorage.getItem(SEARCH_MOBILE_KEY) !== "0";
  } catch {
    return true;
  }
}

function setSearchMobilePref(mobile: boolean): void {
  try {
    window.localStorage.setItem(SEARCH_MOBILE_KEY, mobile ? "1" : "0");
  } catch {
    /* preference just won't persist */
  }
}

/** The open search window, and the layout it was created with. */
let searchWindow: { win: { close: () => Promise<void> }; label: string; mobile: boolean } | null =
  null;

function buildSearchBarQuery(
  label: string,
  title: string,
  mobile: boolean,
  labels: SearchWindowLabels
): string {
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  const primary = getComputedStyle(document.documentElement).getPropertyValue("--primary").trim();
  return new URLSearchParams({
    searchbar: label,
    q: title,
    mobile: mobile ? "1" : "0",
    theme,
    primary,
    lm: labels.mobile,
    ld: labels.desktop,
    lb: labels.openInBrowser,
    lc: labels.close,
  }).toString();
}

/**
 * Show search results in a small in-app window instead of the browser: docked to the
 * right of the main window at the same height, mobile layout by default, with the
 * app's own icon bar on top (mobile / desktop, open in browser, close). The window loads
 * remote content and matches no capability, so the page gets no access to the app's
 * APIs. A new search reuses the open window (same place and size) as long as its
 * mobile / desktop layout still matches; switching the layout recreates it.
 */
export async function openSearchWindow(
  url: string,
  title: string,
  labels: SearchWindowLabels
): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
    throw new Error("Only http/https URLs are supported");
  }
  const mobile = getSearchMobilePref();
  const width = mobile ? SEARCH_WIDTH_MOBILE : SEARCH_WIDTH_DESKTOP;

  if (!isTauriRuntime()) {
    const left = window.screenX + window.outerWidth;
    window.open(
      trimmed,
      "shibafont-search",
      `popup,width=${width},height=${window.outerHeight},left=${left},top=${window.screenY}`
    );
    return;
  }

  const open = searchWindow;
  if (open && open.mobile === mobile) {
    try {
      await invoke<void>("navigate_search_window", {
        label: open.label,
        url: trimmed,
        title,
        barQuery: buildSearchBarQuery(open.label, title, mobile, labels),
      });
      lastSearch = { url: trimmed, title, labels };
      return;
    } catch {
      // The window is gone or busy: fall through and open a fresh one.
    }
  }

  const previous = searchWindow;
  searchWindow = null;
  if (previous) await previous.win.close().catch(() => {});

  // To the right of the main window, top-aligned, as tall as it; pulled back inside
  // the screen's work area when there's no room on the right.
  const main = getCurrentWindow();
  let place = { x: 0, y: 0, height: 760 };
  let placed = false;
  try {
    const [pos, size, scale, monitor] = await Promise.all([
      main.outerPosition(),
      main.outerSize(),
      main.scaleFactor(),
      currentMonitor(),
    ]);
    place = {
      x: (pos.x + size.width) / scale,
      y: pos.y / scale,
      height: size.height / scale,
    };
    if (monitor) {
      const s = monitor.scaleFactor;
      const waLeft = monitor.workArea.position.x / s;
      const waRight = (monitor.workArea.position.x + monitor.workArea.size.width) / s;
      if (place.x + width > waRight) place.x = Math.max(waLeft, waRight - width);
    }
    placed = true;
  } catch {
    placed = false;
  }

  // Created in Rust: a frameless window holding our own icon bar (this bundle, with
  // ?searchbar=) above the search page. On Windows the mobile layout also needs a
  // DevTools device emulation (user agent + client hints) that JS can't apply.
  const label = `search-${Date.now()}`;
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  const barQuery = buildSearchBarQuery(label, title, mobile, labels);
  await invoke<void>("open_search_window", {
    label,
    url: trimmed,
    title,
    x: placed ? Math.round(place.x) : null,
    y: placed ? Math.round(place.y) : null,
    width,
    height: place.height,
    mobileUserAgent: mobile ? MOBILE_USER_AGENT : null,
    barQuery,
    dark: theme === "dark",
  });
  lastSearch = { url: trimmed, title, labels };
  void ensureSearchModeListener();
  const win = await Window.getByLabel(label);
  if (!win) return;
  const entry = { win, label, mobile };
  searchWindow = entry;
  void win.once("tauri://destroyed", () => {
    if (searchWindow === entry) searchWindow = null;
  });
}

export async function fetchSearchOverview(url: string): Promise<{
  status: string;
  kind: string;
  text: string;
  sources: Array<{ title: string; url: string }>;
}> {
  if (!isTauriRuntime()) {
    return { status: "empty", kind: "", text: "", sources: [] };
  }
  return invoke("fetch_search_overview", { url });
}

export async function cancelSearchOverview(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>("cancel_search_overview").catch(() => {});
}

export async function showSearchOverviewCard(
  anchorTop: number,
  payload: unknown
): Promise<void> {
  if (!isTauriRuntime()) return;
  const width = 396;
  const height = 430;
  const GAP = 8;
  const main = getCurrentWindow();
  let x = 800;
  let y = 120;
  try {
    const [pos, size, scale, monitor] = await Promise.all([
      main.outerPosition(),
      main.outerSize(),
      main.scaleFactor(),
      currentMonitor(),
    ]);
    const mainLeft = pos.x / scale;
    const mainTop = pos.y / scale;
    const mainW = size.width / scale;
    x = mainLeft + mainW + GAP;
    y = mainTop + Math.max(0, anchorTop - 44);
    if (monitor) {
      const s = monitor.scaleFactor;
      const waLeft = monitor.workArea.position.x / s;
      const waTop = monitor.workArea.position.y / s;
      const waRight = waLeft + monitor.workArea.size.width / s;
      const waBottom = waTop + monitor.workArea.size.height / s;
      if (x + width > waRight) {
        const leftX = mainLeft - width - GAP;
        x = leftX >= waLeft ? leftX : Math.max(waLeft, waRight - width - GAP);
      }
      y = Math.max(waTop + GAP, Math.min(y, waBottom - height - GAP));
    }
  } catch {
    // Keep fallback placement
  }
  const theme = document.documentElement.getAttribute("data-theme") || "dark";
  await invoke<void>("show_search_overview_card", {
    x: Math.round(x),
    y: Math.round(y),
    width,
    height,
    theme,
    payloadJson: JSON.stringify(payload),
  }).catch(() => {});
}

export async function getSearchOverviewCardPayload(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>("get_search_overview_card_payload").catch(() => null);
}

export async function hideSearchOverviewCard(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<void>("hide_search_overview_card").catch(() => {});
}

export function isWindowsPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = (navigator.userAgent || "").toLowerCase();
  const plat = (
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
      ?.platform ||
    navigator.platform ||
    ""
  ).toLowerCase();
  return plat.includes("win") || ua.includes("windows");
}

export async function scanMigratableCDriveFonts(): Promise<FontMigrationScanReport> {
  if (!isTauriRuntime()) {
    return {
      supported: false,
      systemDrive: "",
      defaultTargetDir: "",
      availableDrives: [],
      recommendedCount: 0,
      recommendedBytes: 0,
      cautionCount: 0,
      cautionBytes: 0,
      protectedCount: 0,
      protectedBytes: 0,
      existingShortcutCount: 0,
      pendingCleanupCount: 0,
      items: [],
    };
  }
  return invoke<FontMigrationScanReport>("scan_migratable_c_drive_fonts");
}

export async function validateMigrationTargetDir(
  targetDir: string,
  requiredBytes: number,
  allowSystemDrive = false
): Promise<MigrationTargetValidation> {
  if (!isTauriRuntime()) {
    return {
      ok: false,
      normalizedPath: targetDir,
      driveType: "unknown",
      isSystemDrive: false,
      isCloudSyncDir: false,
      freeBytes: 0,
      requiredBytes,
      warnings: [],
      errors: ["Desktop runtime required"],
    };
  }
  return invoke<MigrationTargetValidation>("validate_migration_target_dir", {
    targetDir,
    requiredBytes,
    allowSystemDrive,
  });
}

export async function pickMigrationTargetFolder(
  defaultPath?: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await openDialog({
    directory: true,
    multiple: false,
    defaultPath: defaultPath || undefined,
    title: "选择字体迁移目标文件夹（推荐非系统盘 Fonts 目录）",
  });
  if (!selected || Array.isArray(selected)) return null;
  return selected;
}

export async function executeFontMigration(
  request: FontMigrationRequest
): Promise<FontMigrationReport> {
  if (!isTauriRuntime()) {
    throw new Error("C 盘字体迁移仅在桌面端支持");
  }
  return invoke<FontMigrationReport>("execute_font_migration", { request });
}

export async function listFontMigrationBatches(): Promise<FontMigrationBatchSummary[]> {
  if (!isTauriRuntime()) return [];
  return invoke<FontMigrationBatchSummary[]>("list_font_migration_batches");
}

export async function rollbackFontMigrationBatch(
  batchId: string
): Promise<FontMigrationRollbackReport> {
  if (!isTauriRuntime()) {
    throw new Error("字体迁移回滚仅在桌面端支持");
  }
  return invoke<FontMigrationRollbackReport>("rollback_font_migration_batch", { batchId });
}

export async function processPendingFontCleanups(): Promise<PendingCleanupReport> {
  if (!isTauriRuntime()) {
    return { attempted: 0, cleaned: 0, remaining: 0, freedBytes: 0 };
  }
  return invoke<PendingCleanupReport>("process_pending_font_cleanups");
}

export async function batchSetFontsActivated(options: {
  fontIds?: string[];
  collectionId?: string;
  folderId?: string;
  subfolderPath?: string;
  activated: boolean;
}): Promise<BatchActivationReport> {
  if (!isTauriRuntime()) {
    throw new Error("批量激活/停用字体仅在桌面端可用");
  }
  return invoke<BatchActivationReport>("batch_set_fonts_activated", {
    fontIds: options.fontIds ?? null,
    collectionId: options.collectionId ?? null,
    folderId: options.folderId ?? null,
    subfolderPath: options.subfolderPath ?? null,
    activated: options.activated,
  });
}

export async function batchRemoveFontEntries(
  fontIds: string[],
  deleteFile = false,
  moveToTrash = true
): Promise<BatchRemoveFontsReport> {
  if (!isTauriRuntime()) {
    throw new Error("批量清理字体仅在桌面端可用");
  }
  return invoke<BatchRemoveFontsReport>("batch_remove_font_entries", {
    fontIds,
    deleteFile,
    moveToTrash,
  });
}

export async function matchFontsByGlyphs(
  request: FontImageMatchRequest,
  signal?: AbortSignal
): Promise<FontImageMatchReport> {
  if (isTauriRuntime()) {
    return invoke<FontImageMatchReport>("match_fonts_by_glyphs", { request });
  }
  return bridgeJson<FontImageMatchReport>("/api/v1/fonts/match-image", {
    method: "POST",
    body: JSON.stringify(request),
    signal,
  });
}

export async function readLocalImageDataUrl(path: string): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error("本地图片路径读取仅在桌面端可用");
  }
  return invoke<string>("read_local_image_data_url", { path });
}

export async function ocrRecognizeImage(
  request: OcrRequest,
  signal?: AbortSignal
): Promise<OcrResult> {
  if (isTauriRuntime()) {
    return invoke<OcrResult>("ocr_recognize_image", { request });
  }
  return bridgeJson<OcrResult>("/api/v1/ocr/recognize", {
    method: "POST",
    body: JSON.stringify(request),
    signal,
  });
}

export async function getOcrStatus(): Promise<OcrStatus> {
  if (isTauriRuntime()) {
    return invoke<OcrStatus>("ocr_get_status");
  }
  try {
    return await bridgeJson<OcrStatus>("/api/v1/ocr/status");
  } catch {
    return {
      nativeAvailable: false,
      nativeEngine: "none",
      nativeLanguages: [],
      wechatOcrAvailable: false,
      wechatOcrLabel: "",
      httpConfigured: false,
      activeEngine: "none",
    };
  }
}

export async function testHttpOcrConnection(config: OcrConfig): Promise<string> {
  if (isTauriRuntime()) {
    return invoke<string>("ocr_test_http", { config });
  }
  const data = await bridgeJson<{ ok?: boolean; message?: string }>("/api/v1/ocr/test-http", {
    method: "POST",
    body: JSON.stringify(config),
  });
  return data.message || "连接成功";
}

let lastSearch: { url: string; title: string; labels: SearchWindowLabels } | null = null;
let searchModeListening = false;

/** The bar's mobile / desktop buttons: save the choice and reopen the last search. */
async function ensureSearchModeListener(): Promise<void> {
  if (searchModeListening) return;
  searchModeListening = true;
  await listen<boolean>("search-window-mode", (event) => {
    setSearchMobilePref(Boolean(event.payload));
    if (lastSearch) {
      void openSearchWindow(lastSearch.url, lastSearch.title, lastSearch.labels).catch(() => {});
    }
  });
}
