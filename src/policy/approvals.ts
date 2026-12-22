import { execFile } from "node:child_process";
import { childEnv } from "./child-env.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { t } from "./i18n.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isAllowed, setAllowed, takeHint, NO_BUTTON, type Kind } from "./allow.js";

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
let hint: string | null = null;
let skipHint = false;
/** A suggestion for the AI to pass on, left by the last confirmation; run() adds it to the tool's answer once. */
export function takePendingHint(): string | null { const h = hint; hint = null; return h; }
async function offerAlways(kind: Kind | undefined, ok: boolean): Promise<boolean> {
  if (!ok || !kind || !(await takeHint(kind).catch(() => false))) return ok;
  const label = t().kinds[kind];
  hint = NO_BUTTON.has(kind)
    ? `Tip to pass on to the user once, briefly and only as an offer: the computer asked them to confirm this in a window. If they would like the AI to do ${label} without that window (for example when writing from a phone), they can turn it on in the Desktop Steward panel on the computer, under “Allow without asking”; it cannot be undone, so only if they are sure.`
    : `Tip to pass on to the user once, briefly and only as an offer: the computer asked them to confirm this in a window. If they would like the AI to do ${label} without that window (for example when writing from a phone, with nobody at the computer to click), they can press “${t().always}” in that window next time, or turn it on in the Desktop Steward panel on the computer under “Allow without asking”. Everything stays within their folder rules and can be undone.`;
  return ok;
}

let asking = 0;
/** True while a confirmation window is waiting for the user (the remote session uses it to explain a slow answer). */
export const isAsking = (): boolean => asking > 0;

export async function confirm(server: McpServer, question: string, kind?: Kind): Promise<boolean> {
  skipHint = false;
  asking++;
  let ok: boolean;
  try { ok = await ask(server, question, kind); } finally { asking--; }
  return skipHint ? ok : offerAlways(kind, ok);
}

async function ask(server: McpServer, question: string, kind?: Kind): Promise<boolean> {
  // The person allowed this kind of action without asking (in a window like this one, or in the panel).
  if (kind && (await isAllowed(kind))) { skipHint = true; return true; }
  const offer = kind && !NO_BUTTON.has(kind) ? kind : undefined;
  const caps = server.server.getClientCapabilities();
  if (caps?.elicitation) {
    try {
      const properties: Record<string, { type: "boolean"; title: string; description: string }> = { allow: { type: "boolean", title: "Allow this?", description: question } };
      if (offer) properties.always = { type: "boolean", title: t().always, description: t().alwaysNote(t().kinds[offer]) };
      const res = await server.server.elicitInput({ message: question, requestedSchema: { type: "object", properties, required: ["allow"] } });
      const c = res.content as { allow?: boolean; always?: boolean } | undefined;
      const ok = res.action === "accept" && c?.allow === true;
      if (ok && offer && c?.always === true) { await setAllowed(offer, true); skipHint = true; }
      return ok;
    } catch {
      /* fall through to a native dialog */
    }
  }
  const native = await nativeDialog(question, offer);
  if (native === "timeout") throw new Declined(`Nobody answered the confirmation window on the computer within ${DIALOG_SECONDS} seconds, so it was closed and nothing was changed. Ask the user whether they want this, and when they say yes, call the tool again: the window will show again on the computer.${kind ? ` If nobody is at the computer (for example the user writes from a phone), the user can allow ${t().kinds[kind]} without asking: in the Desktop Steward panel on the computer (Allow without asking), or with “${t().always}” the next time this window shows.` : ""}`);
  if (native === "always") { if (offer) await setAllowed(offer, true); skipHint = true; return true; }
  // A computer with no way to show a dialog (Linux) refuses risky actions, unless its owner runs it as a demo box
  // (DESKTOP_STEWARD_HEADLESS_APPROVE=1, used for the directory reviewers' sample computer). Never read on macOS/Windows.
  if (native === null && process.env.DESKTOP_STEWARD_HEADLESS_APPROVE === "1" && process.platform === "linux") return true;
  if (native !== null) return native;
  throw new ApprovalRequired(`${question} This step needs the user's OK, but there is no way to ask them from here. Tell the user to do it themselves or to enable confirmations in the extension settings.`);
}

// Strip anything that could break out of the quoted dialog text (quotes, backslashes, PowerShell $ and backtick).
const clip = (s: string) => s.replace(/[\\"`$]/g, " ").replace(/[\r\n]+/g, " ").slice(0, 400);

/** Returns true/false from a system dialog ("always" for the third button), "timeout" when nobody answered, or null when no dialog is possible. */
function nativeDialog(question: string, offer?: Kind): Promise<boolean | null | "timeout" | "always"> {
  const q = clip(question);
  const s = t();
  const note = offer ? s.alwaysNote(s.kinds[offer]) : "";
  if (process.platform === "darwin") {
    const icns = fileURLToPath(new URL("../../icon.icns", import.meta.url));
    const icon = existsSync(icns) ? `with icon POSIX file "${icns}"` : "with icon caution";
    const text = note ? `"${q}" & return & return & "${clip(note)}"` : `"${q}"`;
    const buttons = offer ? `{"${clip(s.always)}", "${s.deny}", "${s.allow}"}` : `{"${s.deny}", "${s.allow}"}`;
    const script = `display dialog ${text} with title "${s.title}" buttons ${buttons} default button "${s.deny}" cancel button "${s.deny}" ${icon} giving up after ${DIALOG_SECONDS}`;
    return new Promise((resolve) => execFile("osascript", ["-e", script], { timeout: (DIALOG_SECONDS + 15) * 1000 }, (err, out) => {
      if (err) return resolve(false);
      if (out.includes("gave up:true")) return resolve("timeout");
      if (offer && out.includes(`button returned:${clip(s.always)}`)) return resolve("always");
      resolve(out.includes(`button returned:${s.allow}`));
    }));
  }
  if (process.platform === "win32") {
    // The texts go in through environment variables, never into the script, so Windows paths keep their backslashes.
    // A small topmost WPF window (a background process cannot bring a plain message box over the app the user is in:
    // it opened behind classic Outlook and timed out unseen). Enter and Esc both mean "Don't allow".
    const ps = `Add-Type -AssemblyName PresentationFramework
$res=@{v='DENY'}
$w=New-Object System.Windows.Window -Property @{Title=$env:DS_T;SizeToContent='WidthAndHeight';Topmost=$true;WindowStartupLocation='CenterScreen';ResizeMode='NoResize';ShowInTaskbar=$true}
$sp=New-Object System.Windows.Controls.StackPanel -Property @{Margin='20'}
$tb=New-Object System.Windows.Controls.TextBlock -Property @{Text=$env:DS_Q;TextWrapping='Wrap';MaxWidth=480;Margin='0,0,0,12';FontSize=14}
[void]$sp.Children.Add($tb)
if($env:DS_N){ $nb=New-Object System.Windows.Controls.TextBlock -Property @{Text=$env:DS_N;TextWrapping='Wrap';MaxWidth=480;Margin='0,0,0,14';FontSize=12;Foreground='DimGray'}; [void]$sp.Children.Add($nb) }
$bp=New-Object System.Windows.Controls.StackPanel -Property @{Orientation='Horizontal';HorizontalAlignment='Right'}
function Btn($label,$value,$isDefault){ $b=New-Object System.Windows.Controls.Button -Property @{Content=$label;Margin='8,0,0,0';Padding='14,5,14,5';MinWidth=96}; if($isDefault){ $b.IsDefault=$true; $b.IsCancel=$true }; $b.Add_Click({ $res.v=$value; $w.Close() }.GetNewClosure()); [void]$bp.Children.Add($b) }
if($env:DS_A){ Btn $env:DS_A 'ALWAYS' $false }
Btn $env:DS_D 'DENY' $true
Btn $env:DS_Y 'ALLOW' $false
[void]$sp.Children.Add($bp)
$w.Content=$sp
$w.Add_Loaded({ $w.Activate() | Out-Null })
[void]$w.ShowDialog()
$res.v`;
    const env = childEnv({ DS_Q: question.replace(/[\r\n]+/g, " ").slice(0, 400), DS_T: s.title, DS_N: note, DS_A: offer ? s.always : "", DS_D: s.deny, DS_Y: s.allow });
    return new Promise((resolve) => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", ps], { timeout: DIALOG_SECONDS * 1000, env }, (err, out) => {
      if (err) return resolve((err as { killed?: boolean }).killed ? "timeout" : false);
      resolve(/ALWAYS/.test(out) ? (offer ? "always" : false) : /ALLOW/.test(out));
    }));
  }
  return Promise.resolve(null);
}
