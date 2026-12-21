#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Classifies a signed Tauri v2 release asset filename into its updater platform entry
 * (`os`, `arch`, `bundle`, primary-slot `priority`, and deterministic locale tiebreaker).
 *
 * Matches the platform key format emitted by `tauri-apps/tauri-action@v0` so existing
 * `tauri-plugin-updater` clients on Windows (NSIS & MSI), macOS (arm64 & x64), and Linux
 * (AppImage, deb, rpm) continue working seamlessly without parallel upload races.
 */
export function classifySignedAsset(assetName, { preferNsis = false } = {}) {
  const lower = assetName.toLowerCase();

  let os = null;
  let bundle = null;
  let priority = 0;
  let localeRank = 0;

  if (lower.endsWith(".app.tar.gz")) {
    os = "darwin";
    bundle = "app";
    priority = 100;
  } else if (lower.endsWith(".appimage") || lower.endsWith(".appimage.tar.gz")) {
    os = "linux";
    bundle = "appimage";
    priority = 100;
  } else if (lower.endsWith(".deb")) {
    os = "linux";
    bundle = "deb";
    priority = 80;
  } else if (lower.endsWith(".rpm")) {
    os = "linux";
    bundle = "rpm";
    priority = 70;
  } else if (lower.endsWith(".msi") || lower.endsWith(".msi.zip")) {
    os = "windows";
    bundle = "msi";
    priority = preferNsis ? 90 : 100;
    // Deterministic preference when multiple WiX MSI languages are bundled (e.g. zh-CN + en-US)
    if (lower.includes("zh-cn")) localeRank = 20;
    else if (lower.includes("en-us")) localeRank = 10;
  } else if (lower.endsWith(".exe") || lower.endsWith(".nsis.zip")) {
    os = "windows";
    bundle = "nsis";
    priority = preferNsis ? 100 : 90;
  } else {
    return null;
  }

  let arch = null;
  if (/(?:^|[._-])universal(?:[._-]|$)/.test(lower)) {
    arch = "universal";
  } else if (/(?:^|[._-])(?:aarch64|arm64)(?:[._-]|$)/.test(lower)) {
    arch = "aarch64";
  } else if (/(?:^|[._-])(?:x86_64|amd64|x64)(?:[._-]|$)/.test(lower)) {
    arch = "x86_64";
  } else if (/(?:^|[._-])(?:i686|x86)(?:[._-]|$)/.test(lower)) {
    arch = "i686";
  } else if (/(?:^|[._-])(?:armv7|armhf)(?:[._-]|$)/.test(lower)) {
    arch = "armv7";
  } else if (os === "windows") {
    arch = "x86_64";
  } else if (os === "linux") {
    arch = "x86_64";
  } else {
    return null;
  }

  return { os, arch, bundle, priority, localeRank };
}

/**
 * Builds the `latest.json` object from release assets and signature contents.
 *
 * @param {object} params
 * @param {string} params.repo - "owner/repo"
 * @param {string} params.version - semver without leading "v", e.g. "0.9.29"
 * @param {string} params.tagName - git tag, e.g. "v0.9.29"
 * @param {string} params.notes - release notes body
 * @param {string} [params.pubDate] - ISO timestamp
 * @param {Array<{name: string}>} params.assets - GitHub release assets
 * @param {Map<string, string>} params.signaturesBySigName - map of "<asset>.sig" -> signature text
 * @param {boolean} [params.preferNsis]
 * @param {boolean} [params.keepUniversal]
 */
export function buildLatestJsonFromAssets({
  repo,
  version,
  tagName,
  notes,
  pubDate = new Date().toISOString(),
  assets,
  signaturesBySigName,
  preferNsis = false,
  keepUniversal = false,
}) {
  const assetNameSet = new Set(assets.map((a) => a.name));
  const candidates = [];

  for (const [sigName, rawSig] of signaturesBySigName.entries()) {
    if (!sigName.endsWith(".sig")) continue;
    const binaryName = sigName.slice(0, -4);
    if (!assetNameSet.has(binaryName)) continue;

    const info = classifySignedAsset(binaryName, { preferNsis });
    if (!info) continue;

    const signature = String(rawSig || "").trim();
    if (!signature) continue;

    const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(
      tagName
    )}/${encodeURIComponent(binaryName)}`;

    candidates.push({
      binaryName,
      signature,
      url,
      ...info,
    });
  }

  // Deterministic ordering: native arches before universal, higher priority first,
  // higher localeRank first, then lexical name.
  candidates.sort((a, b) => {
    const aUni = a.arch === "universal" ? 1 : 0;
    const bUni = b.arch === "universal" ? 1 : 0;
    if (aUni !== bUni) return aUni - bUni;
    if (a.priority !== b.priority) return b.priority - a.priority;
    if (a.localeRank !== b.localeRank) return b.localeRank - a.localeRank;
    return a.binaryName.localeCompare(b.binaryName);
  });

  const platforms = {};

  for (const item of candidates) {
    const entry = {
      signature: item.signature,
      url: item.url,
    };

    if (item.os === "darwin" && item.arch === "universal") {
      for (const targetArch of ["aarch64", "x86_64"]) {
        const primaryKey = `darwin-${targetArch}`;
        const bundleKey = `darwin-${targetArch}-${item.bundle}`;
        if (!platforms[primaryKey]) platforms[primaryKey] = entry;
        if (!platforms[bundleKey]) platforms[bundleKey] = entry;
      }
      if (keepUniversal) {
        if (!platforms["darwin-universal"]) platforms["darwin-universal"] = entry;
        if (!platforms[`darwin-universal-${item.bundle}`]) {
          platforms[`darwin-universal-${item.bundle}`] = entry;
        }
      }
      continue;
    }

    const primaryKey = `${item.os}-${item.arch}`;
    const bundleKey = `${item.os}-${item.arch}-${item.bundle}`;
    if (!platforms[primaryKey]) {
      platforms[primaryKey] = entry;
    }
    if (!platforms[bundleKey]) {
      platforms[bundleKey] = entry;
    }
  }

  return {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };
}

async function githubFetch(url, token, init = {}) {
  const headers = {
    "User-Agent": "ShibaFont-Release-Bot",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    ...(init.headers || {}),
  };
  return fetch(url, { ...init, headers });
}

async function listAllReleaseAssets(apiBase, repo, releaseId, token) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await githubFetch(
      `${apiBase}/repos/${repo}/releases/${releaseId}/assets?per_page=100&page=${page}`,
      token,
      { headers: { Accept: "application/vnd.github+json" } }
    );
    if (!res.ok) {
      throw new Error(
        `Failed to list release assets (HTTP ${res.status}): ${await res.text()}`
      );
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function downloadReleaseAssetText(apiBase, repo, assetId, token) {
  // Handle redirect manually so the Authorization header is never forwarded to
  // pre-signed object storage URLs (objects.githubusercontent.com).
  const res = await githubFetch(
    `${apiBase}/repos/${repo}/releases/assets/${assetId}`,
    token,
    {
      headers: { Accept: "application/octet-stream" },
      redirect: "manual",
    }
  );
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`Redirect without Location header for asset ${assetId}`);
    }
    const follow = await fetch(location, {
      headers: { "User-Agent": "ShibaFont-Release-Bot" },
    });
    if (!follow.ok) {
      throw new Error(
        `Failed to download redirected asset ${assetId} (HTTP ${follow.status})`
      );
    }
    return follow.text();
  }
  if (!res.ok) {
    throw new Error(
      `Failed to download asset ${assetId} (HTTP ${res.status}): ${await res.text()}`
    );
  }
  return res.text();
}

async function uploadLatestJsonAsset(apiBase, repo, releaseId, token, jsonBytes) {
  const uploadBase = apiBase.replace("://api.", "://uploads.");
  const uploadUrl = `${uploadBase}/repos/${repo}/releases/${releaseId}/assets?name=latest.json`;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const res = await githubFetch(uploadUrl, token, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "Content-Length": String(jsonBytes.byteLength),
      },
      body: jsonBytes,
    });
    if (res.ok) {
      return res.json();
    }
    lastErr = new Error(
      `Upload latest.json failed on attempt ${attempt} (HTTP ${res.status}): ${await res.text()}`
    );
    if (res.status < 500 && res.status !== 429) {
      throw lastErr;
    }
    await new Promise((r) => setTimeout(r, attempt * 1500));
  }
  throw lastErr;
}

async function main() {
  const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim();
  const repo = (process.env.GITHUB_REPOSITORY || "").trim();
  const releaseId = (process.env.RELEASE_ID || "").trim();
  const tagName = (process.env.TAG_NAME || "").trim();
  const version = (process.env.APP_VERSION || tagName.replace(/^v/i, "")).trim();
  const notes = process.env.RELEASE_BODY || "";
  const apiBase = (process.env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/+$/,
    ""
  );
  const preferNsis =
    (process.env.UPDATER_PREFER_NSIS || "").toLowerCase() === "true";

  if (!token || !repo || !releaseId || !tagName || !version) {
    throw new Error(
      "Missing required env vars: GH_TOKEN/GITHUB_TOKEN, GITHUB_REPOSITORY, RELEASE_ID, TAG_NAME, APP_VERSION"
    );
  }

  const assets = await listAllReleaseAssets(apiBase, repo, releaseId, token);
  const sigAssets = assets.filter((a) => a.name.endsWith(".sig"));
  if (sigAssets.length === 0) {
    console.log(
      "No .sig updater signature assets found on release; skipping latest.json generation."
    );
    return;
  }

  const signaturesBySigName = new Map();
  for (const sig of sigAssets) {
    const text = await downloadReleaseAssetText(apiBase, repo, sig.id, token);
    signaturesBySigName.set(sig.name, text);
  }

  const manifest = buildLatestJsonFromAssets({
    repo,
    version,
    tagName,
    notes,
    assets,
    signaturesBySigName,
    preferNsis,
  });

  const platformKeys = Object.keys(manifest.platforms);
  if (platformKeys.length === 0) {
    console.log(
      "No recognizable platform updater entries generated from .sig assets; skipping latest.json upload."
    );
    return;
  }

  const jsonString = JSON.stringify(manifest, null, 2) + "\n";
  const outPath = path.resolve(process.cwd(), "latest.json");
  fs.writeFileSync(outPath, jsonString, "utf8");

  // Delete any pre-existing latest.json cleanly (e.g. when re-running publish-release).
  const existingLatest = assets.find((a) => a.name === "latest.json");
  if (existingLatest) {
    const delRes = await githubFetch(
      `${apiBase}/repos/${repo}/releases/assets/${existingLatest.id}`,
      token,
      {
        method: "DELETE",
        headers: { Accept: "application/vnd.github+json" },
      }
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(
        `Failed to delete stale latest.json (HTTP ${delRes.status}): ${await delRes.text()}`
      );
    }
  }

  await uploadLatestJsonAsset(
    apiBase,
    repo,
    releaseId,
    token,
    Buffer.from(jsonString, "utf8")
  );
  console.log(
    `Uploaded latest.json for ${tagName} with ${platformKeys.length} platform entries: ${platformKeys.join(", ")}`
  );
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
