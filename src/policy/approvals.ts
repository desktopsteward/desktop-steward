import { execFile } from "node:child_process";
import { childEnv } from "./child-env.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { t } from "./i18n.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export class ApprovalRequired extends Error {}
/** The user said No in a confirmation window: not an error for the AI, but the panel must not show it as done. */
export class Declined extends Error {}
/** A remote call waits 60 s at the relay: the window closes before that, so the AI hears what happened instead of a timeout. */
export const DIALOG_SECONDS = 45;

/**
 * Asks the person before a risky step, through a channel the model cannot fake:
 * 1. the chat app's own confirmation dialog (MCP elicitation), or
 * 2. a native system dialog on this computer (macOS / Windows), or
 * 3. refuse.
 * There is deliberately no "confirmed: true" argument: a model could set it without asking anyone.
 */
export async function confirm(server: McpServer, question: string): Promise<boolean> {
  const caps = server.server.getClientCapabilities();
  if (caps?.elicitation) {
    try {
      const res = await server.server.elicitInput({
        message: question,
        requestedSchema: {
          type: "object",
          properties: { allow: { type: "boolean", title: "Allow this?", description: question } },
          required: ["allow"],
        },
      });
      return res.action === "accept" && (res.content as { allow?: boolean } | undefined)?.allow === true;
    } catch {
      /* fall through to a native dialog */
    }
  }
  const native = await nativeDialog(question);
  if (native === "timeout") throw new Declined(`Nobody answered the confirmation window on the computer within ${DIALOG_SECONDS} seconds, so it was closed and nothing was changed. Ask the user whether they want this, and when they say yes, call the tool again: the window will show again on the computer.`);
  // A computer with no way to show a dialog (Linux) refuses risky actions, unless its owner runs it as a demo box
  // (DESKTOP_STEWARD_HEADLESS_APPROVE=1, used for the directory reviewers' sample computer). Never read on macOS/Windows.
  if (native === null && process.env.DESKTOP_STEWARD_HEADLESS_APPROVE === "1" && process.platform === "linux") return true;
  if (native !== null) return native;
  throw new ApprovalRequired(`${question} This step needs the user's OK, but there is no way to ask them from here. Tell the user to do it themselves or to enable confirmations in the extension settings.`);
}

// Strip anything that could break out of the quoted dialog text (quotes, backslashes, PowerShell $ and backtick).
const clip = (s: string) => s.replace(/[\\"`$]/g, " ").replace(/[\r\n]+/g, " ").slice(0, 400);

/** Returns true/false from a system dialog, or null when no dialog is possible on this platform. */
function nativeDialog(question: string): Promise<boolean | null | "timeout"> {
  const q = clip(question);
  if (process.platform === "darwin") {
    const icns = fileURLToPath(new URL("../../icon.icns", import.meta.url));
    const icon = existsSync(icns) ? `with icon POSIX file "${icns}"` : "with icon caution";
    const s = t();
    const script = `display dialog "${q}" with title "${s.title}" buttons {"${s.deny}", "${s.allow}"} default button "${s.deny}" cancel button "${s.deny}" ${icon} giving up after ${DIALOG_SECONDS}`;
    return new Promise((resolve) => execFile("osascript", ["-e", script], { timeout: (DIALOG_SECONDS + 15) * 1000 }, (err, out) => resolve(err ? false : out.includes("gave up:true") ? "timeout" : out.includes(`button returned:${s.allow}`))));
  }
  if (process.platform === "win32") {
    // The text goes in through environment variables, never into the script, so Windows paths keep their backslashes.
    // An invisible topmost owner window keeps the box in front: a background process cannot bring a plain message box
    // over the app the user is in (it opened behind classic Outlook and timed out unseen).
    const ps = `Add-Type -AssemblyName PresentationFramework; $w=New-Object System.Windows.Window -Property @{Topmost=$true;ShowInTaskbar=$false;WindowStyle="None";AllowsTransparency=$true;Opacity=0;Width=1;Height=1;WindowStartupLocation="CenterScreen"}; $w.Show(); $w.Activate() | Out-Null; $r=[System.Windows.MessageBox]::Show($w,$env:DS_Q,$env:DS_T,[System.Windows.MessageBoxButton]::YesNo,[System.Windows.MessageBoxImage]::Warning,[System.Windows.MessageBoxResult]::No); $w.Close(); if($r -eq "Yes"){"ALLOW"}else{"DENY"}`;
    const env = childEnv({ DS_Q: question.replace(/[\r\n]+/g, " ").slice(0, 400), DS_T: t().title });
    return new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: DIALOG_SECONDS * 1000, env }, (err, out) => resolve(err ? ((err as { killed?: boolean }).killed ? "timeout" : false) : /ALLOW/.test(out))));
  }
  return Promise.resolve(null);
}
