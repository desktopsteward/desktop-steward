import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import { requireReadable, requireWritable, pretty, PolicyError, isHiddenName, missing } from "../policy/paths.js";
import { confirm } from "../policy/approvals.js";
import { startJob, endJob } from "./progress.js";
import { t } from "../policy/i18n.js";

/** How long a folder scan may run before it answers with what it has (chat apps give up on a call after about a minute). */
export const SCAN_BUDGET_MS = 35_000;
import { run, text, human, Declined, setMissingExplainer, readScan, extraReaders, readFileTool, type Ctx, type ToolResult, whyFailed } from "./shared.js";

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const MAX_WRITE_BYTES = 20 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 200 * 1024 * 1024;
/** One read_file page stays well under the 512 KB remote message limit. */
const MAX_PAGE_CHARS = 100_000;
const MAX_LINE_CHARS = 2_000;
/** write_file writes plain text; these would come out as broken files. */
const BINARY_DOC = /\.(docx?|xlsx?|pptx?|pdf|odt|ods|odp|pages|numbers|key|zip|rar|7z|png|jpe?g|gif|webp|heic|tiff?|mp3|mp4|mov)$/i;
const sameCase = process.platform === "linux" ? (a: string) => a : (a: string) => a.normalize("NFC").toLowerCase();

/** The folders the user opened for changes must never be moved or deleted as a whole. */
async function refuseRoot(real: string, cfg: Ctx["cfg"]): Promise<void> {
  const { realize, isInside, RuleRefusal } = await import("../policy/paths.js");
  for (const w of cfg.writeFolders) {
    const rw = await realize(w);
    if (isInside(real, rw)) throw new RuleRefusal(`${pretty(real)} is one of the folders opened to the AI (or contains one). It can be tidied inside, but not moved or deleted itself.`);
  }
}

async function hashFile(p: string): Promise<string> {
  const { createReadStream } = await import("node:fs");
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha1");
    createReadStream(p).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });
}

/** The Claude directory plugin ships without the PDF and Word readers (bundled files must stay small). */
const NO_READER = "This build of Desktop Steward cannot read PDF or Word text. Open the file with your own file reader, or install the full Desktop Steward from https://desktopsteward.com/download/.";

/** Writes the history entry of a job with several items at most every 2 s while it runs (nothing for a single item). */
function progressSaver(save: () => Promise<unknown>, total: number): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (total < 2 || Date.now() - last < 2000) return;
    last = Date.now();
    await save().catch(() => { /* the final entry is written at the end anyway */ });
  };
}

async function readAsText(p: string): Promise<string | null> {
  const ext = path.extname(p).toLowerCase();
  const buf = await fs.readFile(p);
  if (ext === ".pdf") {
    const unpdf = await import("unpdf").catch(() => null);
    if (!unpdf) throw new Error(NO_READER);
    const { extractText, getDocumentProxy } = unpdf;
    const pdf = await getDocumentProxy(new Uint8Array(buf));
    const { text } = await extractText(pdf, { mergePages: true });
    return text as string;
  }
  if (ext === ".docx") {
    const mammoth = await import("mammoth").catch(() => null);
    if (!mammoth) throw new Error(NO_READER);
    return (await mammoth.extractRawText({ buffer: buf })).value;
  }
  // Binary sniff: NUL byte in the first 8 KB.
  if (buf.subarray(0, 8192).includes(0)) return null;
  return buf.toString("utf8");
}

export function registerFileTools(ctx: Ctx): void {
  const { server, cfg, journal } = ctx;
  setMissingExplainer((p) => missing(p, cfg));

  server.registerTool(
    "list_folder",
    { annotations: { readOnlyHint: true, openWorldHint: false },
      title: "List a folder",
      description: "Shows files and sub-folders with sizes and dates. Use depth 2–3 to see inside sub-folders. Only folders the user opened to the AI are visible.",
      inputSchema: { path: z.string().describe("Folder path, e.g. ~/Downloads"), depth: z.number().int().min(1).max(4).default(1) },
    },
    async ({ path: p, depth }) =>
      run("list_folder", `list ${p}`, async () => {
        const root = await requireReadable(p, cfg);
        const rs = await fs.stat(root).catch(() => null);
        // Given a file instead of a folder: show that file, not an error.
        if (rs?.isFile()) return `${pretty(root)} is a file, not a folder: ${human(rs.size)}, changed ${rs.mtime.toISOString().slice(0, 10)}. Use read_file to read it, or list_folder on ${pretty(path.dirname(root))}.`;
        const lines: string[] = [];
        let count = 0;
        const walk = async (dir: string, level: number) => {
          let ents;
          try { ents = await fs.readdir(dir, { withFileTypes: true }); }
          catch (e: any) { if (level === 0) throw e; lines.push(`${"  ".repeat(level)}(no access)`); return; }
          ents.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
          for (const e of ents) {
            const cloud = /^\.(.+)\.icloud$/.exec(e.name);
            if (cloud) {
              if (++count > 500) { lines.push("… more items not shown (limit 500). Use search_files to narrow down."); return; }
              lines.push(`${"  ".repeat(level)}${cloud[1]}  (in iCloud, not downloaded to this Mac)`);
              continue;
            }
            if (isHiddenName(e.name)) continue;
            if (++count > 500) { lines.push("… more items not shown (limit 500). Use search_files to narrow down."); return; }
            const full = path.join(dir, e.name);
            const st = await fs.stat(full).catch(() => null);
            const indent = "  ".repeat(level);
            if (e.isDirectory()) {
              lines.push(`${indent}[${e.name}]`);
              if (level + 1 < depth) await walk(full, level + 1);
            } else {
              lines.push(`${indent}${e.name}  ${st ? human(st.size) : ""}  ${st ? st.mtime.toISOString().slice(0, 10) : ""}`);
            }
            if (count > 500) return;
          }
        };
        await walk(root, 0);
        return `${pretty(root)}\n${lines.join("\n") || "(empty)"}`;
      }),
  );

  readFileTool.handle = server.registerTool(
    "read_file",
    { annotations: { readOnlyHint: true, openWorldHint: false },
      title: "Read a file",
      description: "Reads text files, PDFs and Word documents as text, and shows images. Large files come in pages: use offset and limit (in lines).",
      inputSchema: { path: z.string(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(2000).default(400) },
    },
    async ({ path: p, offset, limit }) =>
      run("read_file", `read ${p}`, async () => {
        const real = await requireReadable(p, cfg);
        const st = await fs.stat(real).catch(async (e) => {
          const stub = path.join(path.dirname(real), `.${path.basename(real)}.icloud`);
          if (await fs.stat(stub).then(() => true, () => false)) throw new PolicyError(`${pretty(real)} is stored in iCloud and not downloaded to this Mac. Ask the user to open it once in Finder (or click the cloud icon) and try again.`);
          throw e;
        });
        if (st.isDirectory()) throw new PolicyError(`${pretty(real)} is a folder. Use list_folder.`);
        const ext = path.extname(real).toLowerCase();
        if (IMAGE_TYPES[ext]) {
          if (st.size > 5 * 1024 * 1024) return `${pretty(real)} is an image of ${human(st.size)}, too large to show.`;
          const data = (await fs.readFile(real)).toString("base64");
          return { content: [{ type: "image", data, mimeType: IMAGE_TYPES[ext] }] } as ToolResult;
        }
        if (st.size > 50 * 1024 * 1024) return `${pretty(real)} is ${human(st.size)}, too large to read here.`;
        const extra = extraReaders.get(ext);
        let content = extra ? await extra(real) : await readAsText(real);
        // A scan has no text layer: read its pages with the system's text recognition where available.
        if (content !== null && !content.trim() && ext === ".pdf") content = (await readScan(real)) ?? content;
        if (content === null) return `${pretty(real)} is a binary file (${human(st.size)}), nothing to read as text.`;
        if (!content.trim() && ext === ".pdf") return `${pretty(real)} has no text layer (probably a scan or photos of pages), so there is no text to read. The user can open it to look at it.`;
        const all = content.split(/\r?\n/);
        if (offset >= all.length && all.length) throw new PolicyError(`${pretty(real)} has only ${all.length} lines; offset ${offset} is past the end.`);
        // Page by lines, but also keep each page small enough for remote chats: cap very long lines and the page size.
        const page: string[] = [];
        let chars = 0;
        for (let i = offset; i < Math.min(all.length, offset + limit); i++) {
          let line = all[i];
          if (line.length > MAX_LINE_CHARS) line = `${line.slice(0, MAX_LINE_CHARS)} … (${line.length - MAX_LINE_CHARS} more characters on this line)`;
          if (page.length && chars + line.length > MAX_PAGE_CHARS) break;
          page.push(line); chars += line.length + 1;
        }
        const next = offset + page.length;
        const more = next < all.length ? `\n… ${all.length - next} more lines. Call again with offset ${next}.` : "";
        return `${pretty(real)} (lines ${offset + 1}–${next} of ${all.length})\n${page.join("\n")}${more}`;
      }),
  );

  server.registerTool(
    "write_file",
    { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      title: "Write a file",
      description: "Creates or replaces a text file inside the folders opened for changes. Replacing an existing file asks the user first; the old version is kept so it can be undone.",
      inputSchema: { path: z.string(), content: z.string(), mode: z.enum(["rewrite", "append"]).default("rewrite") },
    },
    async ({ path: p, content, mode }) =>
      run("write_file", `write ${p}`, async () => {
        if (Buffer.byteLength(content) > MAX_WRITE_BYTES) throw new PolicyError(`That is more than ${human(MAX_WRITE_BYTES)} of text; write it in smaller parts with mode "append".`);
        if (BINARY_DOC.test(p)) throw new PolicyError(`write_file writes plain text, so ${path.basename(p)} would be a broken file. Write .txt, .md, .csv or .html instead; to get a PDF, write one of those and turn it into a PDF with make_pdf.`);
        const real = await requireWritable(p, cfg);
        const st = await fs.stat(real).catch(() => null);
        if (st && !st.isFile()) throw new PolicyError(`${pretty(real)} is a folder.`);
        const existed = st !== null;
        if (existed && st.size > MAX_SNAPSHOT_BYTES) throw new PolicyError(`${pretty(real)} is ${human(st.size)}; files this large are not replaced because a copy for undo cannot be kept.`);
        if (existed && mode === "rewrite") {
          const ok = await confirm(server, t().replace(pretty(real)), "files");
          if (!ok) throw new Declined("The user did not allow replacing this file.");
        }
        const id = journal.newId();
        const snapshot = await journal.snapshot(id, real);
        await fs.mkdir(path.dirname(real), { recursive: true });
        if (mode === "append") await fs.appendFile(real, content);
        else await fs.writeFile(real, content);
        const item = { path: real, snapshot };
        await journal.stamp(item, real);
        await journal.record({ id, action: "write", summary: `${existed ? "Changed" : "Created"} ${pretty(real)}`, items: [item] });
        return `${existed ? "Updated" : "Created"} ${pretty(real)} (${human(Buffer.byteLength(content))}). Undo id: ${id}`;
      }),
  );

  server.registerTool(
    "edit_file",
    { annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      title: "Edit part of a file",
      description: "Replaces an exact piece of text in a file with new text. The piece must appear exactly expected_count times. The old version is kept for undo.",
      inputSchema: { path: z.string(), find: z.string(), replace: z.string(), expected_count: z.number().int().min(1).default(1) },
    },
    async ({ path: p, find, replace, expected_count }) =>
      run("edit_file", `edit ${p}`, async () => {
        const real = await requireWritable(p, cfg);
        const st = await fs.stat(real);
        if (!st.isFile()) throw new PolicyError(`${pretty(real)} is not a file.`);
        if (st.size > MAX_WRITE_BYTES) throw new PolicyError(`${pretty(real)} is ${human(st.size)}; files over ${human(MAX_WRITE_BYTES)} are not edited in place.`);
        if (!find) throw new PolicyError("The text to find is empty. Give the exact text to replace.");
        const before = await fs.readFile(real, "utf8");
        // read_file shows Windows line endings as plain new lines; match and keep the file's own endings.
        if (before.includes("\r\n") && find.includes("\n") && !find.includes("\r\n")) {
          find = find.replace(/\n/g, "\r\n");
          replace = replace.replace(/\r?\n/g, "\r\n");
        }
        const count = before.split(find).length - 1;
        if (count !== expected_count) throw new PolicyError(count === 0
          ? `The text to find is not in ${pretty(real)}. Nothing changed. Read the file again and copy the text exactly (spaces and line breaks too).`
          : `Found the text ${count} time(s), expected ${expected_count}. Nothing changed. Make the text to find more specific, or set expected_count to ${count}.`);
        const id = journal.newId();
        const snapshot = await journal.snapshot(id, real);
        await fs.writeFile(real, before.split(find).join(replace));
        const item = { path: real, snapshot };
        await journal.stamp(item, real);
        await journal.record({ id, action: "edit", summary: `Edited ${pretty(real)}`, items: [item] });
        return `Edited ${pretty(real)}: replaced ${count} occurrence(s). Undo id: ${id}`;
      }),
  );

  server.registerTool(
    "create_folder",
    { annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, title: "Create a folder", description: "Creates a folder (and parents) inside the folders opened for changes.", inputSchema: { path: z.string() } },
    async ({ path: p }) =>
      run("create_folder", `create folder ${p}`, async () => {
        const real = await requireWritable(p, cfg);
        if (await fs.stat(real).then(() => true, () => false)) return `${pretty(real)} already exists.`;
        await fs.mkdir(real, { recursive: true });
        const id = journal.newId();
        await journal.record({ id, action: "mkdir", summary: `Created folder ${pretty(real)}`, items: [{ path: real }] });
        return `Created folder ${pretty(real)}. Undo id: ${id}`;
      }),
  );

  server.registerTool(
    "move_files",
    { annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      title: "Move or rename files",
      description: `Moves or renames files and folders. Never overwrites. Moving more than ${cfg.confirmThreshold} items asks the user first. Every move can be undone.`,
      inputSchema: { moves: z.array(z.object({ from: z.string(), to: z.string() })).min(1).max(cfg.maxFilesPerOperation, { message: `At most ${cfg.maxFilesPerOperation} items in one call: do the first ${cfg.maxFilesPerOperation}, then call again with the rest` }) },
    },
    async ({ moves }) =>
      run("move_files", `move ${moves.length} item(s)`, async () => {
        const plan: Array<{ from: string; to: string; caseOnly: boolean }> = [];
        const { isInside } = await import("../policy/paths.js");
        const seenFrom = new Map<string, string>();
        const seenTo = new Map<string, string>();
        for (const m of moves) {
          const from = await requireWritable(m.from, cfg);
          await refuseRoot(from, cfg);
          const fst = await fs.lstat(from).catch(() => null);
          if (!fst) throw await missing(from, cfg);
          let to = await requireWritable(m.to, cfg);
          let tst = await fs.lstat(to).catch(() => null);
          // Same file under another letter case (report.txt → Report.txt) is a rename, not a clash.
          // (realpath returns the name as stored, so the requested spelling comes from the request itself.)
          const wanted = path.basename(m.to.replace(/[\\/]+$/, ""));
          let caseOnly = false;
          if (tst && tst.ino === fst.ino && tst.dev === fst.dev && wanted !== path.basename(from) && sameCase(wanted) === sameCase(path.basename(from))) {
            caseOnly = true;
            to = path.join(path.dirname(from), wanted);
          }
          if (tst && !caseOnly && tst.isDirectory() && !fst.isDirectory()) {
            // "Move a.pdf to ~/Documents/Invoices" means into that folder, like mv.
            to = await requireWritable(path.join(to, path.basename(from)), cfg);
            tst = await fs.lstat(to).catch(() => null);
          }
          if (tst && !caseOnly) throw new PolicyError(`${pretty(to)} already exists; moves never overwrite. Pick another name.`);
          if (!caseOnly && isInside(from, to)) throw new PolicyError(`Cannot move ${pretty(from)} into itself.`);
          const kf = sameCase(from), kt = sameCase(to);
          if (seenFrom.has(kf)) throw new PolicyError(`${pretty(from)} is listed twice. Move each item once.`);
          if (seenTo.has(kt)) throw new PolicyError(`${pretty(seenTo.get(kt)!)} and ${pretty(from)} would both become ${pretty(to)}; one would overwrite the other. Give them different names.`);
          seenFrom.set(kf, from); seenTo.set(kt, from);
          plan.push({ from, to, caseOnly });
        }
        for (const m of plan) {
          if (seenFrom.has(sameCase(m.to)) && !m.caseOnly) throw new PolicyError(`${pretty(m.to)} is also being moved away in the same request; do it in two steps.`);
        }
        if (plan.length > cfg.confirmThreshold) {
          const ok = await confirm(server, t().move(plan.length, pretty(plan[0].from), pretty(plan[0].to)), "files");
          if (!ok) throw new Declined("The user did not allow this move.");
        }
        const id = journal.newId();
        const items: Array<{ path: string; to: string }> = [];
        const { moveAnywhere } = await import("../journal/journal.js");
        const failed: Array<{ path: string; why: string; e: any }> = [];
        // One busy, locked or protected item does not stop the rest; each finished move stays undoable.
        // A long move (copies to another disk, cloud folders) is written to history as it goes: if the chat gets a
        // "still working" answer first, history and undo already show what was moved.
        const job = startJob("move_files", plan.length, "moved", plan.flatMap((m) => [m.from, m.to]));
        const keep = progressSaver(() => journal.record({ id, action: "move", summary: `Moving: ${items.length} of ${plan.length} item(s) moved so far`, items }), plan.length);
        try {
          for (const m of plan) {
            try {
              if (m.caseOnly) {
                const tmp = `${m.from}.ds-rename-${process.pid}`;
                await fs.rename(m.from, tmp);
                await fs.rename(tmp, m.to);
              } else await moveAnywhere(m.from, m.to);
              const item = { path: m.from, to: m.to };
              await journal.stamp(item, m.to);
              items.push(item);
              job.done = items.length;
              await keep();
            } catch (e: any) { failed.push({ path: m.from, why: whyFailed(e), e }); }
          }
        } finally { endJob("move_files", job); }
        const list = (f: typeof failed, n: number) => f.slice(0, n).map((x) => `${pretty(x.path)} (${x.why})`).join("; ") + (f.length > n ? `; and ${f.length - n} more` : "");
        if (!items.length) throw withCode(new PolicyError(`Nothing was moved: ${list(failed, 5)}.`), failed[0]?.e);
        await journal.record({ id, action: "move", summary: `Moved ${items.length} item(s)${failed.length ? ` (${failed.length} could not be moved)` : ""}`, items });
        if (failed.length) return `Moved ${items.length} of ${plan.length} item(s). Undo id: ${id}\nNot moved (${failed.length}): ${list(failed, 10)}.`;
        return `Moved ${items.length} item(s). Undo id: ${id}`;
      }),
  );

  server.registerTool(
    "delete_files",
    { annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
      title: "Delete files",
      description: "Deletes files or folders. Always asks the user first. Nothing is lost right away: deleted items are kept for a week and can be brought back with undo.",
      inputSchema: { paths: z.array(z.string()).min(1).max(cfg.maxFilesPerOperation, { message: `At most ${cfg.maxFilesPerOperation} items in one call: do the first ${cfg.maxFilesPerOperation}, then call again with the rest` }) },
    },
    async ({ paths }) =>
      run("delete_files", `delete ${paths.length} item(s)`, async () => {
        const reals: string[] = [], gone: string[] = [];
        for (const p of paths) {
          const real = await requireWritable(p, cfg);
          await refuseRoot(real, cfg);
          if (!(await fs.lstat(real).catch(() => null))) { gone.push(real); continue; }
          if (!reals.includes(real)) reals.push(real);
        }
        // Nothing left to delete: one missing path is most likely a wrong name, so explain it (with similar names).
        if (!reals.length) {
          if (gone.length === 1) throw await missing(gone[0], cfg);
          return `Nothing to delete: none of the ${gone.length} items exist any more (already deleted or moved).`;
        }
        if (cfg.askBeforeDelete) {
          const sample = reals.slice(0, 3).map(pretty).join(", ") + (reals.length > 3 ? ", …" : "");
          const ok = await confirm(server, t().del(reals.length, sample, cfg.keepHistoryDays), "delete");
          if (!ok) throw new Declined("The user did not allow deleting.");
        }
        const id = journal.newId();
        const items: Array<{ path: string; trash: any }> = [];
        const failed: Array<{ path: string; why: string; e: any }> = [];
        // One busy or locked item does not stop the rest. Items on another disk are copied into the kept history, so a long
        // delete is written to history as it goes (see move_files).
        const job = startJob("delete_files", reals.length, "deleted", reals);
        const keep = progressSaver(() => journal.record({ id, action: "delete", summary: `Deleting: ${items.length} of ${reals.length} item(s) deleted so far`, items }), reals.length);
        try {
          for (const r of reals) {
            try { items.push({ path: r, trash: await journal.toTrash(id, r) }); job.done = items.length; await keep(); }
            catch (e: any) { failed.push({ path: r, why: whyFailed(e), e }); }
          }
        } finally { endJob("delete_files", job); }
        if (!items.length) throw withCode(new PolicyError(`Nothing was deleted: ${failed.slice(0, 5).map((f) => `${pretty(f.path)} (${f.why})`).join("; ")}${failed.length > 5 ? `; and ${failed.length - 5} more` : ""}.`), failed[0]?.e);
        await journal.record({ id, action: "delete", summary: `Deleted ${items.length} item(s)${failed.length ? ` (${failed.length} could not be deleted)` : ""}`, items });
        const lines = [`Deleted ${items.length} item(s). They are kept for ${cfg.keepHistoryDays} days. Undo id: ${id}`];
        if (failed.length) lines.push(`Not deleted (${failed.length}): ${failed.slice(0, 10).map((f) => `${pretty(f.path)} (${f.why})`).join("; ")}${failed.length > 10 ? `; and ${failed.length - 10} more` : ""}.`);
        if (gone.length) lines.push(`Already gone (${gone.length}, nothing to do): ${gone.slice(0, 10).map(pretty).join(", ")}${gone.length > 10 ? ", …" : ""}.`);
        return lines.join("\n");
      }),
  );

  server.registerTool(
    "file_info",
    { annotations: { readOnlyHint: true, openWorldHint: false }, title: "File details", description: "Size, dates and type of a file or folder.", inputSchema: { path: z.string() } },
    async ({ path: p }) =>
      run("file_info", `info ${p}`, async () => {
        const real = await requireReadable(p, cfg);
        const st = await fs.stat(real);
        return [`${pretty(real)}`, `type: ${st.isDirectory() ? "folder" : "file"}`, `size: ${human(st.size)}`, `modified: ${st.mtime.toISOString()}`, `created: ${st.birthtime.toISOString()}`].join("\n");
      }),
  );

  server.registerTool(
    "disk_usage",
    { annotations: { readOnlyHint: true, openWorldHint: false },
      title: "What takes space",
      description: "Lists the biggest files and sub-folders inside a folder, to find what fills the disk.",
      inputSchema: { path: z.string(), top: z.number().int().min(5).max(100).default(20) },
    },
    async ({ path: p, top }) =>
      run("disk_usage", `disk usage ${p}`, async () => {
        const root = await requireReadable(p, cfg);
        const rs = await fs.stat(root).catch(() => null);
        if (rs?.isFile()) return `${pretty(root)} is a file of ${human(rs.size)}. Use disk_usage on ${pretty(path.dirname(root))} to see what else takes space there.`;
        const files: Array<[string, number]> = [];
        const dirs = new Map<string, number>();
        let scanned = 0;
        // Answer within ~35 s (chat apps give up after about a minute): a huge folder gets a partial scan, not a timeout.
        const deadline = Date.now() + SCAN_BUDGET_MS;
        let late = false;
        const walk = async (dir: string): Promise<number> => {
          let total = 0;
          const ents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
          for (const e of ents) {
            if (scanned++ > 200_000) break;
            if (Date.now() > deadline) { late = true; break; }
            const full = path.join(dir, e.name);
            if (e.isSymbolicLink()) continue;
            if (e.isDirectory()) total += await walk(full);
            else {
              const st = await fs.stat(full).catch(() => null);
              if (st) { if (!isHiddenName(e.name)) files.push([full, st.size]); total += st.size; }
            }
          }
          dirs.set(dir, total);
          return total;
        };
        const total = await walk(root);
        const topDirs = [...dirs].filter(([d]) => d !== root && path.dirname(d) === root).sort((a, b) => b[1] - a[1]).slice(0, top);
        const topFiles = files.sort((a, b) => b[1] - a[1]).slice(0, top);
        return [
          `${pretty(root)}: ${human(total)} in ${files.length} files${late ? " (partial: the folder is too big to scan in time; run disk_usage on its biggest sub-folders for exact numbers)" : scanned > 200_000 ? " (partial scan)" : ""}`,
          "", "Biggest sub-folders:", ...topDirs.map(([d, s]) => `  ${human(s).padStart(8)}  ${path.basename(d)}`),
          "", "Biggest files:", ...topFiles.map(([f, s]) => `  ${human(s).padStart(8)}  ${pretty(f)}`),
        ].join("\n");
      }),
  );

  server.registerTool(
    "find_duplicates",
    { annotations: { readOnlyHint: true, openWorldHint: false },
      title: "Find duplicate files",
      description: "Finds files with identical content inside a folder (same size, then same checksum). Shows groups so the user can decide which copies to delete.",
      inputSchema: { path: z.string(), min_size_kb: z.number().int().min(0).default(10) },
    },
    async ({ path: p, min_size_kb }) =>
      run("find_duplicates", `duplicates in ${p}`, async () => {
        const root = await requireReadable(p, cfg);
        const rs = await fs.stat(root).catch(() => null);
        if (rs?.isFile()) return `${pretty(root)} is a file. Use find_duplicates on a folder, such as ${pretty(path.dirname(root))}.`;
        const bySize = new Map<number, string[]>();
        let n = 0;
        // Answer within ~40 s: listing gets 15 s, comparing contents the rest; the biggest candidates are compared first.
        const start = Date.now();
        let late = false;
        const walk = async (dir: string) => {
          for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
            if (Date.now() - start > 15_000) { late = true; return; }
            if (n++ > 50_000 || isHiddenName(e.name) || e.isSymbolicLink()) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) await walk(full);
            else {
              const st = await fs.stat(full).catch(() => null);
              if (st && st.size >= min_size_kb * 1024) bySize.set(st.size, [...(bySize.get(st.size) ?? []), full]);
            }
          }
        };
        await walk(root);
        const groups: Array<{ size: number; files: string[] }> = [];
        const cands = [...bySize].filter(([, f]) => f.length > 1).sort((a, b) => b[0] * (b[1].length - 1) - a[0] * (a[1].length - 1));
        let unchecked = 0;
        for (const [size, files] of cands) {
          if (Date.now() - start > SCAN_BUDGET_MS) { late = true; unchecked++; continue; }
          const byHash = new Map<string, string[]>();
          for (const f of files) {
            if (size > 2 * 1024 * 1024 * 1024) continue;
            const h = await hashFile(f);
            byHash.set(h, [...(byHash.get(h) ?? []), f]);
          }
          for (const g of byHash.values()) if (g.length > 1) groups.push({ size, files: g });
        }
        groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
        const partial = late ? `\n\n(Partial: ${pretty(root)} is too big to check fully in time${unchecked ? `; ${unchecked} smaller group(s) of same-size files were not compared` : ""}. Run find_duplicates on its sub-folders, or with a larger min_size_kb, to check the rest.)` : "";
        if (!groups.length) return `No duplicates found in ${pretty(root)}.${partial}`;
        const wasted = groups.reduce((s, g) => s + g.size * (g.files.length - 1), 0);
        return [`${groups.length} duplicate group(s) in ${pretty(root)}, ${human(wasted)} could be freed:`, ...groups.slice(0, 50).flatMap((g) => ["", `${human(g.size)} × ${g.files.length}:`, ...g.files.map((f) => `  ${pretty(f)}`)])].join("\n") + partial;
      }),
  );
}

export { text };

/** Keeps the system's error code (EBUSY, EPERM…) on our plain-words error, so the counts show the real cause. */
function withCode<T extends Error>(err: T, cause: any): T {
  if (typeof cause?.code === "string") (err as any).code = cause.code;
  return err;
}
