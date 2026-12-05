#!/usr/bin/env node
// Builds the compact license reference that the app embeds (src-tauri/resources/
// maoken-license-reference.json) from the full maoken table in docs/reference/.
// Re-run after refreshing docs/reference/maoken-fonts-license.json:
//   npm run license-ref:build
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(rootDir, "docs", "reference", "maoken-fonts-license.json");
const outPath = path.join(rootDir, "src-tauri", "resources", "maoken-license-reference.json");

const src = JSON.parse(fs.readFileSync(srcPath, "utf8"));

// Fixed order of the 17 maoken use columns, packed one char each into `uses`.
const USE_ORDER = [
  "poster", "packaging", "brochure", "office", "printAd", "outdoorAd", "merchandise",
  "filmWork", "filmAd", "webAd", "website", "eshop", "selfMedia", "vi", "trademark",
  "publication", "embedded",
];
const CODE = { 可以: "Y", 不可: "N", 未知: "?", 无数据: "-" };

const KIND = {
  OFL: "SIL OFL 1.1",
  APL: "Apache 2.0",
  MIT: "MIT",
  作者声明: "免费商用声明",
  自由共享: "免费商用声明",
  文鼎99: "免费商用声明",
};

const isMaoken = (u) => /(^|\.)maoken\.com\//i.test(u.replace(/^https?:\/\//i, ""));

const fonts = src.fonts.map((f) => {
  const sources = String(f.licenseSourceUrls || "")
    .split(/\s+/)
    .filter((u) => /^https?:\/\//i.test(u) && !isMaoken(u));
  const blockedBy = [];
  if (f.embedFinal === "不可") blockedBy.push("embed");
  if (f.redistribute === "不可") blockedBy.push("redistribute");
  return {
    id: f.maokenId,
    name: f.name,
    ps: f.psName,
    dev: f.developer,
    license: f.license,
    licenseName: f.licenseName,
    kind: KIND[f.license] || f.licenseName,
    tier: f.suggestedTier,
    note: f.commercialNote,
    embed: f.embedFinal,
    modify: f.modify,
    redistribute: f.redistribute,
    sell: f.sellStandalone,
    attribution: f.attribution,
    copyleft: f.copyleft,
    conditions: f.conditions,
    uses: USE_ORDER.map((k) => CODE[f.uses[k]] || "?").join(""),
    sources: sources.slice(0, 3),
    blockedBy,
  };
});

const out = {
  source: src.source,
  crawledAt: src.crawledAt,
  useOrder: USE_ORDER,
  disclaimer: src.disclaimer,
  fonts,
};
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(out) + "\n", "utf8");

const blocked = fonts.filter((f) => f.blockedBy.length);
console.log(
  `wrote ${path.relative(rootDir, outPath)}: ${fonts.length} fonts, ` +
    `${blocked.length} download-blocked ` +
    `(embed ${blocked.filter((f) => f.blockedBy.includes("embed")).length}, ` +
    `redistribute ${blocked.filter((f) => f.blockedBy.includes("redistribute")).length}), ` +
    `${(fs.statSync(outPath).size / 1024).toFixed(0)} KiB`
);
