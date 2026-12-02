import pkg from "../../package.json";
import { isTauriRuntime } from "./tauri";

export const REPO_OWNER = "Wonvy";
export const REPO_NAME = "ShibaFont";

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt?: string;
  downloadUrl?: string;
  assetName?: string;
  canAutoUpdate?: boolean;
}

export interface UpdateDownloadProgress {
  phase: "downloading" | "installing" | "restarting";
  downloadedBytes: number;
  totalBytes?: number;
  percent?: number;
}

type TauriUpdateHandle = {
  version: string;
  body?: string;
  date?: string;
  downloadAndInstall: (
    onEvent?: (event: {
      event: string;
      data?: { contentLength?: number; chunkLength?: number };
    }) => void
  ) => Promise<void>;
};

let pendingTauriUpdate: TauriUpdateHandle | null = null;

export async function getCurrentAppVersion(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      return await getVersion();
    } catch {
      // fallback
    }
  }
  return pkg.version;
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url) return;
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("open_external_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function pickPlatformAsset(
  assets: { name: string; browser_download_url: string }[]
): { name: string; url: string } | undefined {
  if (!Array.isArray(assets) || assets.length === 0) return undefined;
  const ua = (typeof navigator !== "undefined" ? navigator.userAgent : "").toLowerCase();

  const findBy = (pred: (name: string) => boolean) =>
    assets.find((a) => pred(a.name.toLowerCase()));

  let match;
  if (ua.includes("win")) {
    match =
      findBy((n) => n.endsWith("-setup.exe") || n.endsWith(".exe")) ??
      findBy((n) => n.endsWith(".msi"));
  } else if (ua.includes("mac")) {
    match = findBy((n) => n.endsWith(".dmg"));
  } else {
    match =
      findBy((n) => n.endsWith(".appimage")) ?? findBy((n) => n.endsWith(".deb"));
  }

  return match
    ? { name: match.name, url: match.browser_download_url }
    : undefined;
}

async function checkViaGithubReleases(
  currentVersion: string
): Promise<UpdateCheckResult> {
  const res = await fetch(
    `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`,
    {
      headers: {
        Accept: "application/vnd.github+json",
      },
    }
  );

  if (res.status === 404) {
    return {
      hasUpdate: false,
      currentVersion,
      latestVersion: currentVersion,
      releaseUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`,
      releaseNotes: "",
      canAutoUpdate: false,
    };
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  const latestTag: string = data?.tag_name || currentVersion;
  const latestVersion = latestTag.replace(/^v/i, "");
  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
  const asset = pickPlatformAsset(data?.assets ?? []);

  return {
    hasUpdate,
    currentVersion,
    latestVersion,
    releaseUrl:
      data?.html_url ||
      `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`,
    releaseNotes: data?.body || "",
    publishedAt: data?.published_at,
    downloadUrl: asset?.url,
    assetName: asset?.name,
    canAutoUpdate: false,
  };
}

async function fetchGithubReleaseMeta(
  version: string
): Promise<{ body: string; publishedAt?: string; htmlUrl?: string } | null> {
  const cleanVer = version.replace(/^v/i, "").trim();
  if (!cleanVer) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/tags/v${encodeURIComponent(cleanVer)}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
        },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const body = typeof data?.body === "string" ? data.body.trim() : "";
    return {
      body,
      publishedAt: typeof data?.published_at === "string" ? data.published_at : undefined,
      htmlUrl: typeof data?.html_url === "string" ? data.html_url : undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  const currentVersion = await getCurrentAppVersion();
  pendingTauriUpdate = null;

  if (isTauriRuntime()) {
    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      if (update) {
        pendingTauriUpdate = update as unknown as TauriUpdateHandle;
        const latestVersion = update.version.replace(/^v/i, "");
        let releaseNotes = (update.body || "").trim();
        let publishedAt = update.date;
        let releaseUrl = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/tag/v${latestVersion}`;

        if (!releaseNotes) {
          const meta = await fetchGithubReleaseMeta(latestVersion);
          if (meta) {
            if (meta.body) releaseNotes = meta.body;
            if (!publishedAt && meta.publishedAt) publishedAt = meta.publishedAt;
            if (meta.htmlUrl) releaseUrl = meta.htmlUrl;
          }
        }

        return {
          hasUpdate: true,
          currentVersion,
          latestVersion,
          releaseUrl,
          releaseNotes,
          publishedAt,
          canAutoUpdate: true,
        };
      }
      return {
        hasUpdate: false,
        currentVersion,
        latestVersion: currentVersion,
        releaseUrl: `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`,
        releaseNotes: "",
        canAutoUpdate: true,
      };
    } catch {
      // Fallback to GitHub Releases API
    }
  }

  return checkViaGithubReleases(currentVersion);
}

export async function installPendingUpdate(
  onProgress?: (progress: UpdateDownloadProgress) => void
): Promise<void> {
  if (!isTauriRuntime() || !pendingTauriUpdate) {
    throw new Error("In-app auto-update is only available in packaged desktop builds");
  }

  let totalBytes: number | undefined;
  let downloadedBytes = 0;

  onProgress?.({
    phase: "downloading",
    downloadedBytes: 0,
    percent: 0,
  });

  await pendingTauriUpdate.downloadAndInstall((event) => {
    if (event.event === "Started") {
      totalBytes = event.data?.contentLength;
      downloadedBytes = 0;
      onProgress?.({
        phase: "downloading",
        downloadedBytes,
        totalBytes,
        percent: totalBytes ? 0 : undefined,
      });
    } else if (event.event === "Progress") {
      downloadedBytes += event.data?.chunkLength ?? 0;
      const percent =
        totalBytes && totalBytes > 0
          ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
          : undefined;
      onProgress?.({
        phase: "downloading",
        downloadedBytes,
        totalBytes,
        percent,
      });
    } else if (event.event === "Finished") {
      onProgress?.({
        phase: "installing",
        downloadedBytes,
        totalBytes,
        percent: 100,
      });
    }
  });

  onProgress?.({
    phase: "restarting",
    downloadedBytes,
    totalBytes,
    percent: 100,
  });

  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
