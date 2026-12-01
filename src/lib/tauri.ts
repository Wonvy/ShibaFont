import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize, LogicalPosition } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  ApiServerInfo,
  AppSettings,
  ApplyFontResult,
  FontCollection,
  FontInternalInfo,
  FontQuery,
  FontRecord,
  FontStats,
  FsListResponse,
  ResolveFontsReport,
  ScanReport,
  SyncSummary,
  TargetAppInfo,
  WatchedFolder,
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
  r2: {
    endpoint: "",
    bucket: "",
    accessKeyId: "",
    secretAccessKey: "",
    prefix: "shibafont/",
    publicBaseUrl: "",
  },
  cloudApi: {
    workerUrl: "",
    token: "",
  },
  locale: "zh-CN",
  customLocales: [],
  autoCheckUpdates: true,
  skippedUpdateVersion: null,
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

export async function rescanFolder(folderId: string): Promise<ScanReport> {
  if (isTauriRuntime()) {
    return invoke<ScanReport>("rescan_folder", { folderId });
  }
  const data = await bridgeJson<{ report: ScanReport }>(
    `/api/v1/folders/${encodeURIComponent(folderId)}/rescan`,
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

export async function importFontFileToBridge(file: File): Promise<{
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
  const res = await fetch(
    `${getBridgeBaseUrl()}/api/v1/fonts/import-file?fileName=${encodeURIComponent(file.name)}`,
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
  color?: string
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

export async function deleteCollection(collectionId: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("delete_collection", { collectionId });
  }
  await bridgeJson(`/api/v1/collections/${encodeURIComponent(collectionId)}`, {
    method: "DELETE",
  });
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

export async function revealInExplorer(path: string): Promise<void> {
  if (isTauriRuntime()) {
    return invoke<void>("reveal_in_explorer", { path });
  }
  await bridgeJson("/api/v1/fs/reveal", {
    method: "POST",
    body: JSON.stringify({ path }),
  });
}

export async function subscribeTauriDragDrop(
  onHover: (hovering: boolean) => void,
  onDropPaths: (paths: string[]) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  try {
    return await getCurrentWindow().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "enter" || payload.type === "over") {
        onHover(true);
      } else if (payload.type === "leave") {
        onHover(false);
      } else if (payload.type === "drop") {
        onHover(false);
        if (payload.paths && payload.paths.length > 0) {
          onDropPaths(payload.paths);
        }
      }
    });
  } catch {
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
        };
        if (name === "target-app-changed" && msg.event === "target_app_changed" && msg.target) {
          handler(msg.target);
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
    await getCurrentWindow().startDragging();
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
        await win.setSize(new LogicalSize(1200, 780));
      }
    }
  },
};
