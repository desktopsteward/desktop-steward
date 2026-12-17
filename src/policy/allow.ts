/**
 * Kinds of action the person has allowed without asking (~/.desktop-steward/allow.json).
 * Only the person changes this: with "Always allow" in a confirmation window on this computer, or in the panel.
 * No tool can write it, so the AI cannot give itself permission.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { APP_DIR } from "../config.js";

export const KINDS = ["files", "delete", "mail", "calendar", "unsubscribe"] as const;
export type Kind = (typeof KINDS)[number];
/** Kinds that cannot be undone: allowed only from the panel, never offered as a button in the window. */
export const NO_BUTTON: ReadonlySet<Kind> = new Set<Kind>(["unsubscribe"]);

const FILE = () => path.join(APP_DIR, "allow.json");

export async function getAllowed(): Promise<Kind[]> {
  try {
    const j = JSON.parse(await fs.readFile(FILE(), "utf8"));
    return Array.isArray(j.always) ? j.always.filter((k: unknown): k is Kind => (KINDS as readonly string[]).includes(k as string)) : [];
  } catch { return []; }
}

type Stored = { always?: unknown; hinted?: Record<string, number> };
async function read(): Promise<Stored> { try { return JSON.parse(await fs.readFile(FILE(), "utf8")); } catch { return {}; } }
async function write(v: Stored): Promise<void> {
  await fs.mkdir(path.dirname(FILE()), { recursive: true });
  await fs.writeFile(FILE(), JSON.stringify(v, null, 2), { mode: 0o600 });
}

export async function setAllowed(kind: Kind, on: boolean): Promise<Kind[]> {
  const cur = new Set(await getAllowed());
  if (on) cur.add(kind); else cur.delete(kind);
  const next = KINDS.filter((k) => cur.has(k));
  await write({ ...(await read()), always: next });
  return next;
}

/** How many times the AI may suggest "allow without asking" for one kind after the person allowed it in the window. */
export const HINTS_PER_KIND = 2;
/** True (and counted) while this kind may still be suggested; never again once it is allowed. */
export async function takeHint(kind: Kind): Promise<boolean> {
  const v = await read();
  const n = v.hinted?.[kind] ?? 0;
  if (n >= HINTS_PER_KIND) return false;
  await write({ ...v, hinted: { ...(v.hinted ?? {}), [kind]: n + 1 } });
  return true;
}

export async function isAllowed(kind: Kind): Promise<boolean> {
  return (await getAllowed()).includes(kind);
}
