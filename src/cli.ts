/** Finding and running `pal-cli`. No `vscode` here, so it is tested under plain Node. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_CLI = "pal-cli";

/**
 * The executable to run: `pal.cliPath` when it is set to anything but the
 * default; else the first workspace folder's `node_modules/.bin/pal-cli`;
 * else `pal-cli` on the `PATH`.
 */
export function cliCommand(setting: string, folders: readonly string[], exists: (path: string) => boolean = existsSync): string {
  const configured = setting.trim();
  if (configured && configured !== DEFAULT_CLI) return configured;
  const bin = process.platform === "win32" ? "pal-cli.cmd" : "pal-cli";
  for (const folder of folders) {
    const local = join(folder, "node_modules", ".bin", bin);
    if (exists(local)) return local;
  }
  return DEFAULT_CLI;
}

export interface CliRun {
  stdout: string;
  stderr: string;
  /** The exit code; `null` when it could not be started. */
  code: number | null;
  /** Why it could not be started. */
  error?: string;
}

/** Runs `pal-cli` once; never rejects. */
export function runCli(command: string, args: readonly string[], cwd: string): Promise<CliRun> {
  return new Promise((resolve) => {
    execFile(command, [...args], { cwd, shell: process.platform === "win32", maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") resolve({ stdout, stderr, code: null, error: error.message });
      else resolve({ stdout, stderr, code: error ? (error.code as number) : 0 });
    });
  });
}
