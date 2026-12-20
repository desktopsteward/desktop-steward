import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "../config.js";
import type { Journal } from "../journal/journal.js";
import { PolicyError, RuleRefusal } from "../policy/paths.js";
import { ApprovalRequired, Declined, takePendingHint } from "../policy/approvals.js";
import { logActivity } from "../activity/log.js";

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
    const kind = errorKind(e);
    if (e?.code === "ENOENT" && typeof e.path === "string" && explainMissing) e = await explainMissing(e.path).catch(() => e);
    const msg = e instanceof PolicyError || e instanceof ApprovalRequired ? e.message : `Could not ${summary}: ${e?.message ?? e}`;
    await logActivity({ tool, text: `${summary} — ${msg}`, ok: false });
    // The kind of error (never the message or paths) lets the relay count what goes wrong per tool.
    return { content: [{ type: "text", text: msg }], isError: true, _meta: { "desktopsteward/error": kind } };
  }
}

export type ErrorKind = "missing" | "wrong_type" | "unreadable" | "invalid" | "internal";
/** What kind of error a tool hit: a path that does not exist, a file where a folder was expected (or the reverse),
 *  something that could not be read, a request the tool cannot do as asked, or a fault of ours. */
export function errorKind(e: any): ErrorKind {
  const code = e?.code, m = String(e?.message ?? "");
  if (code === "ENOENT" || / does not exist\b/.test(m)) return "missing";
  if (code === "ENOTDIR" || code === "EISDIR" || / is (not )?a (folder|file)\b/.test(m)) return "wrong_type";
  if (code === "EACCES" || code === "EPERM" || code === "EBUSY" || /iCloud|password|encrypted|damaged|corrupt/i.test(m)) return "unreadable";
  if (e instanceof PolicyError) return "invalid";
  return "internal";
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
