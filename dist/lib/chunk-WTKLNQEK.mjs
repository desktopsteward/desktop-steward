// src/config.ts
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
var HOME = os.homedir();
var APP_DIR = process.env.DESKTOP_STEWARD_HOME ?? path.join(HOME, ".desktop-steward");
var CONFIG_FILE = path.join(APP_DIR, "config.json");
var HISTORY_DIR = path.join(APP_DIR, "history");
var TRASH_DIR = path.join(APP_DIR, "trash");
var ACTIVITY_FILE = path.join(APP_DIR, "activity.jsonl");
var DEFAULTS = {
  mode: "simple",
  readFolders: ["~/Desktop", "~/Documents", "~/Downloads", "~/Pictures"],
  writeFolders: ["~/Documents/AI Workspace", "~/Downloads"],
  forbiddenFolders: [],
  askBeforeDelete: true,
  confirmThreshold: 10,
  keepHistoryDays: 7,
  maxFilesPerOperation: 200
};
var known = null;
function knownFolders() {
  if (known) return known;
  known = [];
  if (process.platform !== "win32" || process.env.DESKTOP_STEWARD_NO_KNOWN_FOLDERS) return known;
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders"], { timeout: 3e3, windowsHide: true }).toString();
    const names = { Desktop: "Desktop", Personal: "Documents", "My Pictures": "Pictures", "{374DE290-123F-4565-9164-39C4925E467B}": "Downloads" };
    for (const line of out.split(/\r?\n/)) {
      const m = /^\s+(.+?)\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/.exec(line);
      if (!m || !names[m[1]]) continue;
      const vars = { USERPROFILE: process.env.USERPROFILE, ONEDRIVE: process.env.OneDrive, ONEDRIVECONSUMER: process.env.OneDriveConsumer, ONEDRIVECOMMERCIAL: process.env.OneDriveCommercial, SYSTEMDRIVE: process.env.SystemDrive, HOMEDRIVE: process.env.HOMEDRIVE, HOMEPATH: process.env.HOMEPATH };
      const real = m[2].replace(/%([^%]+)%/g, (x, v) => vars[v.toUpperCase()] ?? x);
      if (!/%/.test(real) && path.isAbsolute(real) && path.resolve(real).toLowerCase() !== path.join(HOME, names[m[1]]).toLowerCase()) known.push([names[m[1]], path.resolve(real)]);
    }
  } catch {
  }
  return known;
}
function mapKnown(abs) {
  for (const [name, real] of knownFolders()) {
    const plain = path.join(HOME, name);
    const l = abs.toLowerCase(), pl = plain.toLowerCase();
    if (l === pl || l.startsWith(pl + path.sep) || l.startsWith(pl + "/")) return real + abs.slice(plain.length);
  }
  return abs;
}
function expandHome(p) {
  if (p === "~") return HOME;
  if (p.startsWith("~/") || p.startsWith("~\\")) return mapKnown(path.join(HOME, p.slice(2)));
  const e = p.replace(/\$\{HOME\}|\$HOME|%USERPROFILE%/g, HOME);
  return process.platform === "win32" && path.isAbsolute(e) ? mapKnown(path.normalize(e)) : e;
}
function splitList(v) {
  if (!v || !v.trim() || v.includes("${")) return void 0;
  const t = v.trim();
  if (t.startsWith("[")) {
    try {
      const arr = JSON.parse(t);
      if (Array.isArray(arr)) return arr.map(String).map((s) => s.trim()).filter(Boolean);
    } catch {
    }
  }
  const sep = process.platform === "win32" ? /[;\n]+/ : /[:;\n]+/;
  const parts = t.split(sep).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (process.platform === "win32" && /^[a-zA-Z]$/.test(part)) {
      out.push(part + ":");
      continue;
    }
    if (out.length && /^[a-zA-Z]:$/.test(out[out.length - 1])) out[out.length - 1] += part;
    else out.push(part);
  }
  return out.length ? out : void 0;
}
async function loadConfig() {
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(await fs.readFile(CONFIG_FILE, "utf8"));
  } catch {
  }
  const env = {
    DESKTOP_STEWARD_MODE: process.env.DESKTOP_STEWARD_MODE,
    DESKTOP_STEWARD_READ_FOLDERS: process.env.DESKTOP_STEWARD_READ_FOLDERS,
    DESKTOP_STEWARD_WRITE_FOLDERS: process.env.DESKTOP_STEWARD_WRITE_FOLDERS,
    DESKTOP_STEWARD_ASK_BEFORE_DELETE: process.env.DESKTOP_STEWARD_ASK_BEFORE_DELETE
  };
  const cfg = {
    ...DEFAULTS,
    ...fileCfg,
    mode: env.DESKTOP_STEWARD_MODE || fileCfg.mode || DEFAULTS.mode,
    readFolders: splitList(env.DESKTOP_STEWARD_READ_FOLDERS) ?? fileCfg.readFolders ?? DEFAULTS.readFolders,
    writeFolders: splitList(env.DESKTOP_STEWARD_WRITE_FOLDERS) ?? fileCfg.writeFolders ?? DEFAULTS.writeFolders,
    askBeforeDelete: env.DESKTOP_STEWARD_ASK_BEFORE_DELETE !== void 0 ? env.DESKTOP_STEWARD_ASK_BEFORE_DELETE !== "false" : fileCfg.askBeforeDelete ?? DEFAULTS.askBeforeDelete
  };
  if (!["simple", "standard", "expert"].includes(cfg.mode)) cfg.mode = "simple";
  cfg.readFolders = cfg.readFolders.map(expandHome);
  cfg.writeFolders = cfg.writeFolders.map(expandHome);
  cfg.forbiddenFolders = cfg.forbiddenFolders.map(expandHome);
  return cfg;
}
async function ensureDirs(cfg) {
  await fs.mkdir(APP_DIR, { recursive: true, mode: 448 });
  await fs.chmod(APP_DIR, 448).catch(() => {
  });
  await fs.mkdir(HISTORY_DIR, { recursive: true, mode: 448 });
  await fs.mkdir(TRASH_DIR, { recursive: true, mode: 448 });
  for (const w of cfg.writeFolders) {
    await fs.mkdir(w, { recursive: true }).catch(() => {
    });
  }
}

export {
  HOME,
  APP_DIR,
  HISTORY_DIR,
  TRASH_DIR,
  ACTIVITY_FILE,
  expandHome,
  loadConfig,
  ensureDirs
};
