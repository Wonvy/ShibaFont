import type { FontRecord, WatchedFolder } from "../types";

const SUPPORTED_EXTS = new Set(["ttf", "otf", "ttc", "woff2"]);

export interface BrowserFolderBundle {
  folder: WatchedFolder;
  fonts: FontRecord[];
}

export function buildBrowserFolderFromFiles(files: FileList): BrowserFolderBundle {
  const fontFiles: File[] = [];
  let rootName = "浏览器本地字体目录";

  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (i === 0 && rel.includes("/")) {
      rootName = rel.split("/")[0] || rootName;
    }
    const dot = f.name.lastIndexOf(".");
    const ext = dot >= 0 ? f.name.slice(dot + 1).toLowerCase() : "";
    if (SUPPORTED_EXTS.has(ext)) {
      fontFiles.push(f);
    }
  }

  const folderId = `browser_${Date.now()}`;
  const now = Math.floor(Date.now() / 1000);

  const fonts: FontRecord[] = fontFiles.map((file, idx) => {
    const dot = file.name.lastIndexOf(".");
    const stem = dot >= 0 ? file.name.slice(0, dot) : file.name;
    const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "ttf";
    const blobUrl = URL.createObjectURL(file);
    const hasCjk = /[\u4e00-\u9fff]/.test(stem);

    return {
      id: `${folderId}_${idx}`,
      filePath: blobUrl,
      fileName: file.name,
      fileExt: ext,
      fileSize: file.size,
      fileSha256: `browser_${folderId}_${idx}`,
      sourceType: "folder",
      folderId,
      displayName: stem,
      familyZh: hasCjk ? stem : null,
      familyEn: stem,
      subfamily: "Regular",
      postscriptName: stem.replace(/\s+/g, ""),
      fullName: stem,
      weightClass: 400,
      isItalic: false,
      version: null,
      copyright: "浏览器本地授权目录加载",
      pinyinFull: stem.toLowerCase(),
      pinyinInitials: stem.toLowerCase(),
      isInstalled: false,
      isActivated: false,
      isFavorite: false,
      tags: ["浏览器本地"],
      collectionIds: [],
      licenseTier: "commercial_check",
      useCount: 0,
      lastUsedAt: null,
      cloudSynced: false,
      cloudKey: null,
      updatedAt: now,
    };
  });

  const folder: WatchedFolder = {
    id: folderId,
    path: `浏览器授权://${rootName}`,
    name: `${rootName} (网页)`,
    fontCount: fonts.length,
    lastScannedAt: now,
  };

  return { folder, fonts };
}
