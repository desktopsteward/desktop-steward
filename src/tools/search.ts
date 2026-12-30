import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import fs from "node:fs/promises";
import { requireReadable, pretty, HIDDEN_GLOBS, isHiddenName } from "../policy/paths.js";
import { run, extraReaders, type Ctx } from "./shared.js";
import { readAsText } from "./files.js";

/** The bundled ripgrep, or null where it is not shipped (the Claude directory plugin carries no binaries). */
async function rgBinary(): Promise<string | null> {
  try { return (await import("@vscode/ripgrep")).rgPath; } catch { return null; }
}

/** Plain Node walk used without ripgrep: same skips (hidden/system names, node_modules), same output shape ("./rel" or "./rel:line:text"). */
async function walkSearch(root: string, content: string | null, maxBytes: number): Promise<Found> {
  const out: string[] = [];
  let size = 0;
  const deadline = Date.now() + 20_000;
  const q = content?.normalize("NFC").toLowerCase();
  const stack = ["."];
  while (stack.length && size < maxBytes && Date.now() < deadline) {
    const rel = stack.pop()!;
    let entries;
    try { entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (isHiddenName(e.name) || e.name === "node_modules") continue;
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) { stack.push(r); continue; }
      if (!e.isFile()) continue;
      if (q === undefined) { out.push(r); size += r.length + 1; continue; }
      let buf: Buffer;
      try {
        const st = await fs.stat(path.join(root, r));
        if (st.size > 10_000_000) continue;
        buf = await fs.readFile(path.join(root, r));
      } catch { continue; }
      if (buf.subarray(0, 8192).includes(0)) continue;
      let found = 0;
      const lines = buf.toString("utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length && found < 3; i++) {
        if (!lines[i].normalize("NFC").toLowerCase().includes(q)) continue;
        const line = `${r}:${i + 1}:${lines[i].slice(0, 200)}`;
        out.push(line); size += line.length + 1; found++;
      }
    }
  }
  return { text: out.join("\n"), partial: stack.length ? (size >= maxBytes ? "cap" : "timeout") : null };
}

type Found = { text: string; partial: "timeout" | "cap" | "skipped" | null };

/** Documents whose text search_files looks inside (besides plain text files, which ripgrep searches). */
const DOCS = /\.(pdf|docx|xlsx|xlsm|pptx)$/i;
const DOC_MAX_BYTES = 40 * 1024 * 1024;
/** Text lines of documents already opened (by path, size and date), so searching the same folder again is quick. */
const docCache = new Map<string, { lines: string[]; chars: number }>();
let docCacheChars = 0;
function keepDoc(key: string, lines: string[]): void {
  const chars = lines.reduce((n, l) => n + l.length + 1, 0);
  if (chars > 20_000_000) return;
  docCache.delete(key);
  docCache.set(key, { lines, chars });
  docCacheChars += chars;
  while (docCacheChars > 150_000_000 && docCache.size > 1) {
    const first = docCache.keys().next().value as string;
    docCacheChars -= docCache.get(first)!.chars;
    docCache.delete(first);
  }
}

/** A document's text as lines, with markers saying where they are: "--- page N ---" (PDF), "--- Slide N ---" (PowerPoint),
 *  "### Sheet: name" (Excel; one line per row). Empty for a PDF without a text layer (a scan). */
async function docLines(file: string): Promise<string[]> {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".pdf") {
    const unpdf = await import("unpdf").catch(() => { throw new NoReader(); });
    const pdf = await unpdf.getDocumentProxy(new Uint8Array(await fs.readFile(file)), { verbosity: 0 });
    try {
      const { text } = await unpdf.extractText(pdf, { mergePages: false });
      return (text as string[]).flatMap((t, i) => (t.trim() ? [`--- page ${i + 1} ---`, ...t.split(/\r?\n/)] : []));
    } finally { await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {}); }
  }
  const extra = extraReaders.get(ext);
  if (!extra && ext !== ".docx") throw new NoReader();
  const t = extra ? await extra(file) : await readAsText(file).catch((e) => { throw /cannot read PDF or Word/.test(String(e?.message)) ? new NoReader() : e; });
  return t ? t.split(/\r?\n/) : [];
}
/** This build has no reader for the type (the Claude directory plugin ships without the PDF and Word readers). */
class NoReader extends Error {}

/** Where a line of docLines is, from the markers above it: "page 3", "slide 2", "sheet Sales, row 14". */
function whereIn(lines: string[], i: number): string {
  for (let j = i, rows = 0; j >= 0; j--) {
    const l = lines[j];
    let m;
    if ((m = /^--- page (\d+) ---$/.exec(l))) return `page ${m[1]}`;
    if ((m = /^--- Slide (\d+) ---$/.exec(l))) return `slide ${m[1]}`;
    if ((m = /^### Sheet: (.*) \([\d,+]+ rows/.exec(l))) return `sheet ${m[1]}, row ${rows}`;
    if (j < i) rows++;
    else rows = 1;
  }
  return "";
}

/** Looks for text inside the PDF, Word, Excel and PowerPoint files under root (4 at a time, until the deadline). */
async function searchDocs(root: string, files: string[], query: string, deadline: number): Promise<{ hits: string[]; left: number; scans: number; failed: number; unread: number }> {
  const q = query.normalize("NFC").toLowerCase();
  const hits: string[] = [];
  let next = 0, scans = 0, failed = 0, done = 0, unread = 0;
  const worker = async () => {
    while (next < files.length && Date.now() < deadline) {
      const rel = files[next++];
      const full = path.join(root, rel);
      try {
        const st = await fs.stat(full);
        if (st.size > DOC_MAX_BYTES) { failed++; done++; continue; }
        const key = `${full}\0${st.size}\0${st.mtimeMs}`;
        let lines = docCache.get(key)?.lines;
        if (!lines) {
          // A damaged file or one that hangs the reader must not hold up the answer.
          lines = await Promise.race([docLines(full), new Promise<never>((_, rej) => setTimeout(() => rej(new Error("slow")), Math.max(1000, deadline - Date.now())).unref?.())]);
          keepDoc(key, lines);
        }
        if (!lines.length && /\.pdf$/i.test(rel)) scans++;
        let found = 0;
        for (let i = 0; i < lines.length && found < 3; i++) {
          if (!lines[i].normalize("NFC").toLowerCase().includes(q)) continue;
          const where = whereIn(lines, i);
          hits.push(`${rel}${where ? ` (${where})` : ""}: ${lines[i].trim().slice(0, 200)}`);
          found++;
        }
      } catch (e) { if (e instanceof NoReader) unread++; else failed++; }
      done++;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { hits, left: files.length - done, scans, failed, unread };
}

async function rg(args: string[], cwd: string, maxBytes = 200_000, fallback?: () => Promise<Found>): Promise<Found> {
  const rgPath = await rgBinary();
  if (!rgPath && fallback) return fallback();
  if (!rgPath) throw new Error("search is not available");
  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    let partial: Found["partial"] = null;
    const timer = setTimeout(() => { partial = "timeout"; child.kill(); }, 20_000);
    child.stdout.on("data", (d) => { if (out.length < maxBytes) out += d.toString(); else { partial ??= "cap"; child.kill(); } });
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      // 2 = finished, but some files or folders could not be read (no permission, system folders): what was found still counts.
      if (code === 2 && !partial) partial = "skipped";
      if (code === 0 || code === 1 || code === 2 || code === null || partial) resolve({ text: partial === "cap" ? out.slice(0, out.lastIndexOf("\n") + 1) : out, partial });
      else reject(new Error(err.trim() || `search failed (${code})`));
    });
  });
}

export function registerSearchTools(ctx: Ctx): void {
  const { server, cfg } = ctx;
  server.registerTool(
    "search_files",
    { annotations: { readOnlyHint: true, openWorldHint: false },
      title: "Search files",
      description: "Finds files by name (part of the name, case-insensitive) or by text inside them: in: \"content\" looks inside text files and inside PDF, Word, Excel and PowerPoint documents, and says on which page, sheet and row or slide the text is. Searches only the folders opened to the AI. Hidden files and node_modules are skipped.",
      inputSchema: {
        folder: z.string().describe("Where to search, e.g. ~/Documents"),
        query: z.string().describe("Part of a file name, or text to look for inside files"),
        in: z.enum(["name", "content"]).default("name"),
        max_results: z.number().int().min(1).max(500).default(100),
      },
    },
    async ({ folder, query, in: mode, max_results }) =>
      run("search_files", `search "${query}" in ${folder}`, async () => {
        const root = await requireReadable(folder, cfg);
        const rel = (l: string) => l.replace(/^\.[\\/]/, "");
        const note = (p: Found["partial"]) => p === "timeout" ? " (search stopped after 20 seconds: results are partial; search a smaller folder for all of them)" : p === "cap" ? " (too many results: list is partial; use a more specific query)" : p === "skipped" ? " (some files or folders here could not be opened and were skipped)" : "";
        if (mode === "name") {
          // --no-ignore: a folder's .gitignore must not hide the user's own files.
          const found = await rg(["--files", "--hidden", "--no-ignore", ...HIDDEN_GLOBS, "-g", "!node_modules", "."], root, 2_000_000, () => walkSearch(root, null, 2_000_000));
          const q = query.trim().normalize("NFC").toLowerCase();
          // "*.pdf" or "report?.docx": the model often sends a wildcard pattern; otherwise "part of the name".
          const glob = /[*?]/.test(q) ? new RegExp(`^${q.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`) : null;
          const hits = found.text.split("\n").filter((l) => {
            if (!l) return false;
            const name = path.basename(l.replace(/\\/g, "/")).normalize("NFC").toLowerCase();
            return glob ? glob.test(name) : name.includes(q);
          });
          if (!hits.length) return `No file names ${glob ? "matching" : "containing"} "${query}" in ${pretty(root)}${note(found.partial)}.`;
          return [`${hits.length} match(es) in ${pretty(root)}${hits.length > max_results ? `, first ${max_results}` : ""}${note(found.partial)}:`, ...hits.slice(0, max_results).map((h) => `  ${rel(h)}`)].join("\n");
        }
        const started = Date.now();
        // -F: the query is plain text ("(draft", "$100"), not a pattern.
        const found = await rg(["-n", "-i", "-F", "--no-ignore", "--max-count", "3", "--max-columns", "200", "-g", "!node_modules", ...HIDDEN_GLOBS, "--", query.normalize("NFC"), "."], root, 200_000, () => walkSearch(root, query, 200_000));
        const lines = found.text.split("\n").filter(Boolean).map(rel);
        // Then inside documents (PDF, Word, Excel, PowerPoint), within what is left of about 30 seconds.
        const listed = lines.length >= max_results ? null : await rg(["--files", "--hidden", "--no-ignore", ...HIDDEN_GLOBS, "-g", "!node_modules", "."], root, 2_000_000, () => walkSearch(root, null, 2_000_000));
        const docs = (listed?.text.split("\n") ?? []).filter((l) => l && DOCS.test(l)).map(rel);
        const d = docs.length ? await searchDocs(root, docs, query, started + 30_000) : { hits: [], left: 0, scans: 0, failed: 0, unread: 0 };
        const all = [...lines, ...d.hits];
        const docNote = [
          d.left ? ` ${d.left} of ${docs.length} documents were not searched in time (search a smaller folder for all of them).` : "",
          d.scans ? ` ${d.scans} PDF(s) are scans without a text layer and were not searched (read_file reads a scan).` : "",
          d.failed ? ` ${d.failed} document(s) could not be opened (too big, damaged or locked) and were skipped.` : "",
          d.unread ? ` ${d.unread} document(s) were not searched: this build of Desktop Steward cannot read their text (the full app from desktopsteward.com can).` : "",
        ].join("");
        if (!all.length) return `No files containing "${query}" in ${pretty(root)}${note(found.partial)}.${docs.length ? ` Looked inside text files and ${docs.length - d.left - d.unread} document(s) (PDF, Word, Excel, PowerPoint).` : ""}${docNote}`;
        return [`${all.length} match(es) in ${pretty(root)}${all.length > max_results ? `, first ${max_results}` : ""}${note(found.partial)}:${docNote}`, ...all.slice(0, max_results).map((l) => `  ${l}`)].join("\n");
      }),
  );
}
