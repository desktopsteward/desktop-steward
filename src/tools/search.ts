import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import fs from "node:fs/promises";
import { requireReadable, pretty, HIDDEN_GLOBS, isHiddenName } from "../policy/paths.js";
import { run, type Ctx } from "./shared.js";

/** The bundled ripgrep, or null where it is not shipped (the Claude directory plugin carries no binaries). */
async function rgBinary(): Promise<string | null> {
  try { return (await import("@vscode/ripgrep")).rgPath; } catch { return null; }
}

/** Plain Node walk used without ripgrep: same skips (hidden/system names, node_modules), same output shape ("./rel" or "./rel:line:text"). */
async function walkSearch(root: string, content: string | null, maxBytes: number): Promise<string> {
  const out: string[] = [];
  let size = 0;
  const deadline = Date.now() + 20_000;
  const q = content?.toLowerCase();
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
        if (!lines[i].toLowerCase().includes(q)) continue;
        const line = `${r}:${i + 1}:${lines[i].slice(0, 200)}`;
        out.push(line); size += line.length + 1; found++;
      }
    }
  }
  return out.join("\n");
}

async function rg(args: string[], cwd: string, maxBytes = 200_000, fallback?: () => Promise<string>): Promise<string> {
  const rgPath = await rgBinary();
  if (!rgPath && fallback) return fallback();
  if (!rgPath) throw new Error("search is not available");
  return new Promise((resolve, reject) => {
    const child = spawn(rgPath, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill(), 20_000);
    child.stdout.on("data", (d) => { if (out.length < maxBytes) out += d.toString(); else child.kill(); });
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 || code === 1 || code === null) resolve(out);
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
      description: "Finds files by name (part of the name, case-insensitive) or by text inside them. Searches only the folders opened to the AI. Hidden files and node_modules are skipped.",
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
        if (mode === "name") {
          const out = await rg(["--files", "--hidden", ...HIDDEN_GLOBS, "-g", "!node_modules", "."], root, 2_000_000, () => walkSearch(root, null, 2_000_000));
          const q = query.toLowerCase();
          const hits = out.split("\n").filter((l) => l && path.basename(l).toLowerCase().includes(q));
          if (!hits.length) return `No file names containing "${query}" in ${pretty(root)}.`;
          return [`${hits.length} match(es) in ${pretty(root)}${hits.length > max_results ? `, first ${max_results}` : ""}:`, ...hits.slice(0, max_results).map((h) => `  ${h.replace(/^\.\//, "")}`)].join("\n");
        }
        const out = await rg(["-n", "-i", "--max-count", "3", "--max-columns", "200", "-g", "!node_modules", ...HIDDEN_GLOBS, "--", query, "."], root, 200_000, () => walkSearch(root, query, 200_000));
        const lines = out.split("\n").filter(Boolean);
        if (!lines.length) return `No files containing "${query}" in ${pretty(root)}.`;
        return [`${lines.length} line(s) in ${pretty(root)}${lines.length > max_results ? `, first ${max_results}` : ""}:`, ...lines.slice(0, max_results).map((l) => `  ${l.replace(/^\.\//, "")}`)].join("\n");
      }),
  );
}
