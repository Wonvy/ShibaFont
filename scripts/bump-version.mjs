#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const nextVersion = (process.argv[2] || "").trim().replace(/^v/i, "");
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion)) {
  console.error("Usage: npm run version:bump -- <semver> (e.g. 0.2.0)");
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 1. package.json
const pkgPath = path.join(rootDir, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = nextVersion;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");

// 2. src-tauri/tauri.conf.json
const tauriConfPath = path.join(rootDir, "src-tauri", "tauri.conf.json");
const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8"));
tauriConf.version = nextVersion;
fs.writeFileSync(tauriConfPath, JSON.stringify(tauriConf, null, 2) + "\n", "utf8");

// 3. src-tauri/Cargo.toml
const cargoTomlPath = path.join(rootDir, "src-tauri", "Cargo.toml");
const cargoToml = fs.readFileSync(cargoTomlPath, "utf8");
const updatedCargo = cargoToml.replace(
  /^(version\s*=\s*")[^"]+(")/m,
  `$1${nextVersion}$2`
);
fs.writeFileSync(cargoTomlPath, updatedCargo, "utf8");

console.log(`Updated package.json, src-tauri/tauri.conf.json, and src-tauri/Cargo.toml to v${nextVersion}.`);
console.log(`Next steps to trigger automated GitHub Release + signed updater latest.json:`);
console.log(`  git add package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml`);
console.log(`  git commit -m "chore: release v${nextVersion}"`);
console.log(`  git tag v${nextVersion}`);
console.log(`  git push origin main --tags`);
