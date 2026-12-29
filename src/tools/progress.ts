/**
 * What a long file job (move_files, delete_files) is doing right now, so a "still working" answer can say how far it got
 * and why it is slow: copying to another disk, or a cloud folder. Counts and kinds only, never paths.
 */
export interface Job { done: number; total: number; verb: string; cloud: boolean }

const jobs = new Map<string, Job>();
let copies = 0;

export function startJob(tool: string, total: number, verb: string, paths: string[] = []): Job {
  const job = { done: 0, total, verb, cloud: paths.some(inCloud) };
  jobs.set(tool, job);
  return job;
}
export function endJob(tool: string, job: Job): void { if (jobs.get(tool) === job) jobs.delete(tool); }
export const jobOf = (tool: string): Job | undefined => jobs.get(tool);

/** A move across disks is a copy of every byte; moveAnywhere marks while one runs. */
export async function copying<T>(work: () => Promise<T>): Promise<T> {
  copies++;
  try { return await work(); } finally { copies--; }
}
export const copyingNow = (): boolean => copies > 0;

// iCloud Drive, the macOS File Provider folders (OneDrive, Dropbox, Google Drive …) and the usual Windows sync folders.
const CLOUD = /[\\/](Library[\\/](CloudStorage|Mobile Documents)|OneDrive( - [^\\/]+)?|Dropbox|Google Drive|iCloudDrive)([\\/]|$)/i;
export const inCloud = (p: string): boolean => CLOUD.test(p);
