import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { VERSION } from "../version.js";
import { isAsking } from "../policy/approvals.js";
import { jobOf, copyingNow } from "./progress.js";

/**
 * Wraps the server's tools/call handler:
 * - arguments the SDK rejected before our code ran come back tagged like our own errors (kind invalid, the zod issue code,
 *   and args.<parameter> as the place), so the counts show which parameter the AI gets wrong; values are never included.
 * - budgetMs (remote sessions only: the relay gives up after 60 s) answers in plain words before the relay times out,
 *   while the work itself keeps going on the computer.
 */
export function guardCalls(server: McpServer, opts: { budgetMs?: number } = {}): void {
  const handlers: Map<string, (req: any, extra: any) => Promise<any>> = (server.server as any)._requestHandlers;
  const orig = handlers?.get("tools/call");
  if (!orig) return;
  handlers.set("tools/call", async (req, extra) => {
    const name: string = req?.params?.name ?? "";
    const work = Promise.resolve(orig(req, extra)).then((r) => tagInvalid(server, name, req?.params?.arguments, r));
    if (!opts.budgetMs) return work;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(lateAnswer(name)), opts.budgetMs); });
    try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
  });
}

async function tagInvalid(server: McpServer, name: string, args: unknown, r: any): Promise<any> {
  const text: string = r?.content?.[0]?.text ?? "";
  if (!r?.isError || r._meta || !/^(MCP error -32602: )?(Input validation error|Invalid arguments)/.test(text)) return r;
  let param = "args", code = "InputValidation";
  try {
    const schema = (server as any)._registeredTools?.[name]?.inputSchema;
    const res = schema?.safeParseAsync ? await schema.safeParseAsync(args ?? {}) : undefined;
    const issue = res && !res.success ? res.error?.issues?.[0] : undefined;
    if (issue) {
      const top = issue.path?.find((x: unknown) => typeof x === "string");
      if (top && /^[A-Za-z0-9_]{1,40}$/.test(top)) param = `args.${top}`;
      if (typeof issue.code === "string" && /^[a-z_]{1,30}$/.test(issue.code)) code = issue.code;
    }
  } catch { /* keep the generic tag */ }
  return { ...r, _meta: { "desktopsteward/error": "invalid", "desktopsteward/at": `${param}@${VERSION}`, "desktopsteward/code": code } };
}

export function lateAnswer(tool: string) {
  const asking = isAsking();
  const job = jobOf(tool);
  // Why it is late, as one word the relay counts: a confirmation window still open, a copy to another disk, a cloud folder.
  const why = asking ? "asking" : job && copyingNow() ? "copy" : job?.cloud ? "cloud" : "working";
  const text = asking
    ? `A confirmation window is open on the computer and nobody has answered it yet. If the user allows it there, ${tool} will finish on its own; the history tool then shows the result. Tell the user to look at the computer screen, or ask them whether to try again later.`
    : job
      ? `${tool} is still working on the computer: ${job.done} of ${job.total} item${job.total === 1 ? "" : "s"} ${job.verb} so far${why === "copy" ? " (large items are being copied to another disk, which takes a while)" : why === "cloud" ? " (the items are in a cloud folder such as iCloud Drive, OneDrive or Dropbox, which can be slow)" : ""}. It keeps going on its own: do not run the same request again. In a minute or two the history tool shows what was done, and undo works for it.`
      : `${tool} is still working on the computer after almost a minute, so this answer comes before it finishes. This usually means Mail, Calendar or Outlook is slow or busy, or the computer is showing a permission window. Suggest a smaller request (for example fewer days), or trying again in a minute; changes it makes still appear in the history tool.`;
  return { content: [{ type: "text", text }], _meta: { "desktopsteward/late": why } };
}
