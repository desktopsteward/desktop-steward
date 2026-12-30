import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.js";
import type { Journal } from "../journal/journal.js";
import { PolicyError, RuleRefusal, AppUnavailable } from "../policy/paths.js";
import { ApprovalRequired, Declined, takePendingHint } from "../policy/approvals.js";
import { logActivity } from "../activity/log.js";
import { VERSION } from "../version.js";
import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { AsyncLocalStorage } from "node:async_hooks";

/** What the current call was asked but cannot do, by file type only ("pptx>pdf", "pages"); sent as _meta for the relay's counts. */
const callGap = new AsyncLocalStorage<{ gap?: string }>();
/** Notes a request the tool cannot do: file types only (extensions without the dot), never names or paths. */
export function noteGap(from: string, to?: string): void {
  const t = (x: string) => x.replace(/^\./, "").toLowerCase();
  const g = to ? `${t(from)}>${t(to)}` : t(from);
  const store = callGap.getStore();
  if (store && !store.gap && /^[a-z0-9]{1,6}(>[a-z0-9]{1,6})?$/.test(g)) store.gap = g;
}
const withGap = (res: ToolResult, store: { gap?: string }): ToolResult => (store.gap ? { ...res, _meta: { ...res._meta, "desktopsteward/gap": store.gap } } : res);

export interface Ctx { server: McpServer; cfg: Config; journal: Journal }

export type ToolResult = { content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean; _meta?: Record<string, unknown> };

export const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });

export { Declined } from "../policy/approvals.js";

let explainMissing: ((p: string) => Promise<Error>) | null = null;
/** Turns a raw "ENOENT …" into "X does not exist. Similar names: …" (set once the config is known). */
export function setMissingExplainer(fn: (p: string) => Promise<Error>): void { explainMissing = fn; }

let scanReader: ((p: string) => Promise<string | null>) | null = null;
/** Reads the text of a scanned PDF with OCR (set by the private extras; null in builds without it). */
export function setScanReader(fn: (p: string) => Promise<string | null>): void { scanReader = fn; }
export const readScan = (p: string): Promise<string | null> => (scanReader ? scanReader(p) : Promise.resolve(null));

/** Readers for formats the core does not know (e.g. .xlsx), keyed by extension; set by the private extras. */
export const extraReaders = new Map<string, (p: string) => Promise<string>>();

let onSuccess: ((tool: string) => void) | null = null;
/** Called after every tool call that succeeded (set by the private extras: the panel counts what helped). */
export function setSuccessHook(fn: (tool: string) => void): void { onSuccess = fn; }

/** Runs a tool body, turns policy/approval errors into friendly messages and logs the outcome. */
export async function run(tool: string, summary: string, body: () => Promise<ToolResult | string>): Promise<ToolResult> {
  const store: { gap?: string } = {};
  return withGap(await callGap.run(store, () => runInner(tool, summary, body)), store);
}

async function runInner(tool: string, summary: string, body: () => Promise<ToolResult | string>): Promise<ToolResult> {
  try {
    const r = await body();
    const res = typeof r === "string" ? text(r) : r;
    const tip = takePendingHint();
    if (tip && !res.isError) res.content.push({ type: "text", text: tip });
    await logActivity({ tool, text: summary, ok: true });
    if (!res.isError) try { onSuccess?.(tool); } catch { /* never affects the tool */ }
    return res;
  } catch (e: any) {
    takePendingHint();
    if (e instanceof Declined) {
      await logActivity({ tool, text: `${summary} — declined by the user`, ok: false });
      return { ...text(e.message), _meta: { "desktopsteward/declined": true } };
    }
    if (e instanceof RuleRefusal || e instanceof ApprovalRequired) {
      // The user's own rules (or the lack of a way to ask them) said no: the AI reads why and what to tell the user,
      // but it is not a failed call. The marker lets the relay count these apart from real errors (counts only).
      await logActivity({ tool, text: `${summary} — ${e.message}`, ok: false });
      return { ...text(e.message), _meta: { "desktopsteward/refused": true } };
    }
    if (e instanceof AppUnavailable) {
      // Outlook closed, a permission not given yet: the answer tells the user what to open or allow. Counted apart (counts only).
      await logActivity({ tool, text: `${summary} — ${e.message}`, ok: false });
      return { ...text(e.message), _meta: { "desktopsteward/unavailable": true } };
    }
    const kind = errorKind(e), at = errorAt(e), code = errorCode(e);
    if (e?.code === "ENOENT" && typeof e.path === "string" && explainMissing) e = await explainMissing(e.path).catch(() => e);
    const pdf = pdfTrouble(e);
    const plain = PLAIN_CODES.has(e?.code) ? `${whyFailed(e)}${e.code === "EPERM" && process.platform === "darwin" ? MAC_PRIVACY : ""}.` : pdf ?? e?.message ?? e;
    const msg = e instanceof PolicyError || e instanceof ApprovalRequired ? e.message : `Could not ${summary}: ${plain}`;
    await logActivity({ tool, text: `${summary} — ${msg}`, ok: false });
    // The kind of error (never the message or paths) lets the relay count what goes wrong per tool.
    const _meta = { "desktopsteward/error": kind, "desktopsteward/at": `${at}@${VERSION}`, "desktopsteward/code": code };
    // A path that does not exist, a file where a folder was meant (or the reverse), an item the system keeps locked or private:
    // the AI or the user picked something that is not there or not open, nothing broke. The AI reads the same words and can correct
    // itself, but the chat apps do not count it as a failed tool (their error rates are for our faults). The relay still counts it.
    if (NOT_OUR_FAULT.has(kind)) return { content: [{ type: "text", text: msg }], _meta };
    return { content: [{ type: "text", text: msg }], isError: true, _meta };
  }
}

/** A system error code in plain words ("it is open in another program…"); other errors keep their message. */
export function whyFailed(e: any): string {
  switch (e?.code) {
    case "EBUSY": return "it is open in another program: close it and try again";
    case "EPERM": case "EACCES": return "the system did not allow it (the item is locked, read-only or protected)";
    case "ENOENT": return "it is no longer there";
    case "EEXIST": case "ENOTEMPTY": return "something with that name is already there";
    case "ENOSPC": return "the destination disk is full";
    case "EXDEV": return "it is on another disk and could not be copied over";
    case "ENAMETOOLONG": return "the new name or path is too long";
    case "EROFS": return "the disk is read-only";
    default: return String(e?.message ?? e).slice(0, 200);
  }
}

/** The PDF reader's own errors: a damaged file, or one locked with a password (the class names pdf.js gives them). */
const PDF_DAMAGED = new Set(["InvalidPDFException", "FormatError", "MissingPDFException"]);
function pdfTrouble(e: any): string | undefined {
  const n = e?.name ?? e?.constructor?.name;
  if (n === "PasswordException") return "the PDF is locked with a password. The user can open it with the password and save a copy without one (or print it to a new PDF).";
  if (PDF_DAMAGED.has(n)) return "the file is damaged or is not really a PDF. The user can open it in a PDF viewer and save or export it again as PDF.";
  return undefined;
}

const NOT_OUR_FAULT = new Set<ErrorKind>(["missing", "wrong_type", "unreadable"]);
const PLAIN_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOSPC", "EROFS", "ENAMETOOLONG"]);
const MAC_PRIVACY = ". On a Mac this is often privacy protection: the user can allow Desktop Steward in System Settings > Privacy & Security > Files and Folders (or Full Disk Access)";

export type ErrorKind = "missing" | "wrong_type" | "unreadable" | "invalid" | "internal";
/** What kind of error a tool hit: a path that does not exist, a file where a folder was expected (or the reverse),
 *  something the system would not let us read or change (locked, private, disk full or read-only), a request the tool cannot do
 *  as asked, or a fault of ours. The first three are not our faults and are answered without isError (see run). */
export function errorKind(e: any): ErrorKind {
  const code = e?.code, m = String(e?.message ?? "");
  if (code === "ENOENT" || / does not exist\b(?! yet)/.test(m)) return "missing";
  if (code === "ENOTDIR" || code === "EISDIR" || / is (not )?a (folder|file)\b/.test(m)) return "wrong_type";
  if (code === "ENAMETOOLONG") return "invalid";
  if (pdfTrouble(e)) return "unreadable";
  if (code === "EACCES" || code === "EPERM" || code === "EBUSY" || code === "ENOSPC" || code === "EROFS" || /iCloud|password|encrypted|damaged|corrupt|could not be read/i.test(m)) return "unreadable";
  if (e instanceof PolicyError) return "invalid";
  return "internal";
}

/** Where in our code an error was thrown, as "extras/pdfedit.ts:31" (the TypeScript source line, through the .js.map next to
 *  the built file): the first frame in Desktop Steward's own files, else the library it came from ("pdf-lib").
 *  Only our file names and line numbers: never paths, arguments or text. */
export function errorAt(e: any): string {
  const frames = String(e?.stack ?? "").split("\n").slice(1);
  for (const f of frames) {
    // "at fn (file:///…/x.js:1:2)", "at async file:///…/x.js:1:2" or "at C:\\…\\x.js:1:2"
    const where = f.includes("(") ? f.slice(f.lastIndexOf("(") + 1) : f.trim().replace(/^at\s+(async\s+)?/, "");
    const m = /^(?:file:\/\/)?(.*?):(\d+):(\d+)\)?\s*$/.exec(where);
    if (!m || /node_modules|node:|internal\//.test(m[1])) continue;
    let file = m[1], line = Number(m[2]);
    const src = sourceLine(file, line, Number(m[3]));
    if (src) [file, line] = src;
    const parts = file.split(/[\\/]/);
    const i = Math.max(parts.lastIndexOf("dist"), parts.lastIndexOf("src"));
    const rel = (i >= 0 ? parts.slice(i + 1) : parts.slice(-1)).join("/");
    if (/^[A-Za-z0-9_.\-/]{1,60}$/.test(rel)) return `${rel}:${line}`;
  }
  for (const f of frames) {
    const m = /node_modules[\\/]((?:@[\w.-]+[\\/])?[\w.-]+)/.exec(f);
    if (m) return m[1].replace(/\\/g, "/").slice(0, 60);
  }
  return "unknown";
}
const maps = new Map<string, SourceMap | null>();
function sourceLine(jsFile: string, line: number, col: number): [string, number] | null {
  try {
    let map = maps.get(jsFile);
    if (map === undefined) {
      try { map = new SourceMap(JSON.parse(readFileSync(`${decodeURIComponent(jsFile).replace(/^\/([A-Za-z]:)/, "$1")}.map`, "utf8")  /* file URLs: %20, /C:/ */)); } catch { map = null; }
      maps.set(jsFile, map);
    }
    const hit = map?.findEntry(line - 1, col - 1) as { originalSource?: string; originalLine?: number } | undefined;
    return hit?.originalSource && hit.originalLine !== undefined ? [hit.originalSource, hit.originalLine + 1] : null;
  } catch { return null; }
}
/** The error's class or system code (ENOENT, TypeError, PolicyError…), never its message. */
export function errorCode(e: any): string {
  const c = typeof e?.code === "string" && /^[A-Z0-9_]{2,30}$/.test(e.code) ? e.code : e?.constructor?.name ?? typeof e;
  return /^[A-Za-z0-9_]{1,40}$/.test(c) ? c : "Error";
}

export function human(bytes: number): string {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** The registered read_file tool, so the full build can describe the extra formats it reads. */
export const readFileTool: { handle?: { update: (u: { description?: string }) => void } } = {};
