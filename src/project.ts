/** A PAL project as the extension needs it: its root, and the paths of the IDs `pal-cli` prints. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { parse } from "smol-toml";

export const CONFIG_FILE = "pal.toml";

/** The nearest directory at or above `start` holding `pal.toml`; `null` when there is none. */
export function findRoot(start: string, exists: (path: string) => boolean = existsSync): string | null {
  for (let dir = start; ; dir = dirname(dir)) {
    if (exists(join(dir, CONFIG_FILE))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

/** Each source alias with its `path`, from `pal.toml`'s `[[sources]]`; empty when the file does not parse. */
export function sourcePaths(configText: string): Map<string, string> {
  const paths = new Map<string, string>();
  let config: unknown;
  try {
    config = parse(configText);
  } catch {
    return paths;
  }
  const sources = (config as { sources?: unknown }).sources;
  if (!Array.isArray(sources)) return paths;
  for (const source of sources as { alias?: unknown; path?: unknown }[]) {
    if (typeof source.alias === "string" && typeof source.path === "string") paths.set(source.alias, source.path.replace(/\/+$/, ""));
  }
  return paths;
}

export function readSourcePaths(root: string): Map<string, string> {
  try {
    return sourcePaths(readFileSync(join(root, CONFIG_FILE), "utf8"));
  } catch {
    return new Map();
  }
}

/**
 * The repository path of a file as `pal-cli` writes it: `@alias/rest`
 * is `rest` under that source's `path`; any other is already a repository
 * path. `null` for an alias `pal.toml` does not have.
 */
export function pathOfFileId(file: string, sources: ReadonlyMap<string, string>): string | null {
  const match = /^@([^/]+)\/(.+)$/.exec(file);
  if (!match) return file;
  const base = sources.get(match[1]!);
  return base === undefined ? null : posix.join(base, match[2]!);
}
