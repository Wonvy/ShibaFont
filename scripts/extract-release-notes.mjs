#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(rootDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

const rawVersion = (process.argv[2] || pkg.version || "").trim();
const version = rawVersion.replace(/^v/i, "");

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractFromChangelog(ver) {
  const changelogPath = path.join(rootDir, "CHANGELOG.md");
  if (!fs.existsSync(changelogPath) || !ver) return "";

  const content = fs.readFileSync(changelogPath, "utf8").replace(/\r\n/g, "\n");
  const lines = content.split("\n");
  const headerRe = new RegExp(
    `^##\\s+(?:\\[?v?${escapeRegExp(ver)}\\]?)(?:\\s|$|-)`,
    "i"
  );

  let startIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (headerRe.test(lines[i].trim())) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return "";

  const sectionLines = [];
  for (let i = startIdx; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    sectionLines.push(lines[i]);
  }
  return sectionLines.join("\n").trim();
}

function fallbackFromGitLog(ver) {
  try {
    const tagsRaw = execSync("git tag --sort=-v:refname", {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const tags = tagsRaw
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean);
    const currentTag = ver ? `v${ver}` : "";
    const prevTag = tags.find((t) => t !== currentTag);
    const range = prevTag ? `${prevTag}..HEAD` : "HEAD";
    const logRaw = execSync(`git log ${range} --pretty=format:"- %s"`, {
      cwd: rootDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const filtered = logRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^- chore:\s*release\s+v/i.test(l));
    return filtered.slice(0, 25).join("\n").trim();
  } catch {
    return "";
  }
}

let notes = extractFromChangelog(version);
if (!notes) {
  notes = fallbackFromGitLog(version);
}

const extraNotes = (process.env.EXTRA_NOTES || "").trim();
if (extraNotes) {
  notes = notes ? `${notes}\n\n${extraNotes}` : extraNotes;
}

if (notes) {
  process.stdout.write(notes + "\n");
}
