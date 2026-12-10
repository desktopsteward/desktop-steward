/**
 * Environment for helper processes (PowerShell dialogs and scripts): only the variables Windows and PowerShell need to
 * start, plus the helper's own inputs. Never the whole environment: it can hold tokens and keys that a helper has no use for.
 */
const BASE = [
  "SystemRoot", "windir", "SystemDrive", "ComSpec", "Path", "PATHEXT", "TEMP", "TMP",
  "USERPROFILE", "USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "ProgramData", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)",
  "PSModulePath", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS", "OneDrive",
];

export function childEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of BASE) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...extra };
}
