/**
 * PAL's survey views in the editor, the parts that need no `vscode` (tested under plain Node): the views the installed
 * `pal-cli` lists, the target a view starts from, the page the CLI prints (`pal-cli survey --view <name> [target]
 * --format html`) made fit for a webview, the messages that page posts, and the CLI's own words when it refuses. The
 * extension draws no view of its own: the panel shows the CLI's page, one page and one renderer.
 */
import { isAbsolute, join, posix } from "node:path";
import type { CliRun } from "./cli.js";

/** One view as `pal-cli survey --view --json` lists it; `takes` and `needsTarget` only from a CLI that says them. */
export interface ViewEntry {
  name: string;
  question: string;
  command: string;
  /** What its target is, in the CLI's words ("a path or '!slug'"). */
  takes?: string;
  /** It starts somewhere (flow, impact): with no target the CLI prints what to give it, not the view. */
  needsTarget?: boolean;
}

export type ViewList = { views: ViewEntry[] } | { older: true } | { problem: CliProblem };

/** What an older `pal-cli` says when it has no views: its usage error for `--view`, `--format` or `survey`. */
const OLDER = /unknown option '--(?:view|format)'|unknown command 'survey'/;

/** Whether a run is an older `pal-cli` refusing the views' flags: the build mismatch, not a problem of the target. */
export function olderCli(run: CliRun): boolean {
  return run.code !== 0 && run.code !== null && OLDER.test(`${run.stderr}\n${run.stdout}`);
}

/** The views from `pal-cli survey --view --json`, in its order; a newer CLI's views are listed as it gives them. A view the CLI says has no page (`page: false`) is left out: a panel shows pages. */
export function viewList(run: CliRun): ViewList {
  if (olderCli(run)) return { older: true };
  let json: unknown;
  try { json = JSON.parse(run.stdout); } catch { json = null; }
  const views = (json as { views?: unknown } | null)?.views;
  if (run.code === 0 && Array.isArray(views)) {
    return {
      views: views.filter((one): one is ViewEntry => !!one && typeof one === "object" && typeof (one as ViewEntry).name === "string" && /^[\w-]+$/.test((one as ViewEntry).name) && (one as { page?: unknown }).page !== false)
        .map((one) => ({
          name: one.name, question: typeof one.question === "string" ? one.question : "", command: typeof one.command === "string" ? one.command : `pal-cli survey --view ${one.name}`,
          ...(typeof one.takes === "string" ? { takes: one.takes } : {}), ...(typeof one.needsTarget === "boolean" ? { needsTarget: one.needsTarget } : {}),
        })),
    };
  }
  const problems = (json as { problems?: unknown } | null)?.problems;
  const said = Array.isArray(problems) && problems.every((one) => typeof one === "string") ? (problems as string[]).join("\n") : "";
  return { problem: cliProblem(said ? { ...run, stderr: said } : run) };
}

/** One row of Open View's quick pick: the view's name, its question, and what it starts from. */
export interface ViewItem { label: string; description: string; detail: string; view: ViewEntry }

/** Open View's quick pick, from the CLI's list in its order: a view the extension has never heard of is a row like any. */
export function viewItems(views: readonly ViewEntry[]): ViewItem[] {
  return views.map((view) => ({
    label: view.name, description: view.question,
    detail: view.takes ? `Starts from ${view.takes}${view.needsTarget ? "" : ", or the whole workspace"}.` : `As text: ${view.command}`, view,
  }));
}

/** What Open View asks for the target: what the view takes, in the CLI's words, and whether empty means everything. */
export function targetPrompt(view: ViewEntry): string {
  if (!view.takes) return "Its target; empty for what the view shows without one.";
  return `Its target: ${view.takes}.${view.needsTarget ? "" : " Empty: the whole workspace."}`;
}

/** Where the cursor is: the file as a repository path (forward slashes), its line (1-based), the intent the line names. */
export interface EditorSpot {
  path: string;
  line: number;
  slug: string | null;
}

/** The views that start at a line rather than at a file, when the CLI does not say (an older list). */
const AT_A_LINE = new Set(["flow", "impact"]);

/**
 * The target a view is offered with: the intent under the cursor for intents, the file and line for a view that starts
 * at a line (flow, impact), else the file; with no file in the editor, the whole workspace (impact: your change).
 */
export function defaultTarget(view: ViewEntry, spot: EditorSpot | null): string {
  const atLine = view.needsTarget ?? AT_A_LINE.has(view.name);
  if (!spot) return view.name === "impact" ? "changed" : "";
  if (view.name === "intents" && spot.slug) return `!${spot.slug}`;
  return atLine ? `${spot.path}:${spot.line}` : spot.path;
}

/** The command line of a view's page. */
export function viewArgs(name: string, target: string | undefined): string[] {
  return ["survey", "--view", name, ...(target ? [target] : []), "--format", "html"];
}

/** How a view and its target are shown in a title or a message: `flow app/x.py:12`. */
export function viewLabel(name: string, target: string | undefined): string {
  return target ? `${name} ${target}` : name;
}

/**
 * The webview's content security policy: nothing may load from anywhere; the only style and script that run are the
 * document's own inline ones, which carry this nonce.
 */
export function webviewCsp(nonce: string): string {
  return `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`;
}

/** A fresh nonce's form: base64 of random bytes. Anything else could break out of the attribute or the policy. */
const NONCE = /^[A-Za-z0-9+/]{16,}={0,2}$/;

/**
 * The CLI's page as the webview shows it: its own content security policy (which allows any inline style and script,
 * for a file opened in a browser) replaced by `webviewCsp`, and the nonce put on each of its inline `<style>` and
 * `<script>` elements. A script or style with a source of its own gets no nonce, so the policy blocks it. Everything
 * else is the CLI's bytes. `null` when the text is not an HTML document.
 */
export function webviewHtml(page: string, nonce: string): string | null {
  if (!NONCE.test(nonce)) throw new Error("webviewHtml: the nonce must be base64");
  if (!/^\s*<!doctype html>/i.test(page)) return null;
  const head = /<head\b[^>]*>/i.exec(page);
  if (!head) return null;
  const policy = `<meta http-equiv="Content-Security-Policy" content="${webviewCsp(nonce)}">`;
  let out = "";
  let at = 0;
  const tag = /<(script|style|meta)\b([^>]*)>/gi;
  for (let match = tag.exec(page); match; match = tag.exec(page)) {
    const [whole, name, attributes] = match as unknown as [string, string, string];
    const element = name.toLowerCase();
    out += page.slice(at, match.index);
    at = match.index + whole.length;
    if (element === "meta") {
      // The page's own policy goes, with its line; the webview's stands first in the head.
      if (!/http-equiv\s*=\s*["']?content-security-policy/i.test(attributes)) out += whole;
      else if (page[at] === "\n") at += 1;
      continue;
    }
    const inline = !/\s(?:src|href)\s*=/i.test(attributes) && !/\snonce\s*=/i.test(attributes);
    out += inline ? `<${name} nonce="${nonce}"${attributes}>` : whole;
    // Raw text: what is inside, up to its end tag, is the element's own (a script's strings, the embedded model).
    // (Searched in the page itself: lower-casing a text can change its length, and so every index after it.)
    const closing = new RegExp(`</${element}`, "gi");
    closing.lastIndex = at;
    const stop = closing.exec(page)?.index ?? page.length;
    out += page.slice(at, stop);
    at = stop;
    tag.lastIndex = stop;
  }
  out += page.slice(at);
  const opened = /<head\b[^>]*>/i.exec(out)!;
  return out.slice(0, opened.index + opened[0].length) + `\n${policy}` + out.slice(opened.index + opened[0].length);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'" };

/** The page's title (`<title>`), as text: the panel's title. */
export function pageTitle(page: string): string | null {
  const match = /<title>([\s\S]*?)<\/title>/i.exec(page);
  return match ? match[1]!.replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITIES[name]!).trim() || null : null;
}

/** Where the page was, as it says after each change: the levels it came through (their commands), focus, what-if, scroll. */
export interface PageState {
  trail: string[];
  focus: string | null;
  whatIf: string | null;
  scroll: [number, number][];
}

/** A place the page asks the editor to open: absolute path, its first line and last line. */
export interface PagePlace { path: string; line: number; endLine: number }

export type PageMessage = { ready: true } | { state: PageState } | { open: PagePlace; place: string } | { intent: string };

const SLUG = /^[A-Za-z0-9_][\w.-]*$/;

/**
 * A message the page posted, checked: `{open: "path:line"}` must name a file inside the project (a repository path,
 * no `..`), `{intent}` a slug, `{state}` the page's own shape. Anything else is `null` and ignored.
 */
export function pageMessage(message: unknown, root: string): PageMessage | null {
  if (!message || typeof message !== "object") return null;
  const one = message as Record<string, unknown>;
  if (one.ready === true) return { ready: true };
  if (typeof one.open === "string") {
    const match = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/.exec(one.open.trim());
    if (!match) return null;
    const path = match[1]!;
    const parts = path.split(/[\\/]/);
    if (isAbsolute(path) || /^[A-Za-z]:/.test(path) || parts.includes("..") || path.startsWith("@")) return null;
    const line = Math.max(1, Number(match[2] ?? 1));
    const endLine = Math.max(line, Number(match[3] ?? line));
    return { open: { path: join(root, ...posix.normalize(path).split("/")), line, endLine }, place: one.open.trim() };
  }
  if (typeof one.intent === "string") return SLUG.test(one.intent) ? { intent: one.intent } : null;
  if (one.state && typeof one.state === "object") {
    const state = one.state as Record<string, unknown>;
    const strings = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string") ? value as string[] : [];
    const text = (value: unknown) => typeof value === "string" ? value : null;
    const scroll = Array.isArray(state.scroll) ? state.scroll.map((pair): [number, number] =>
      Array.isArray(pair) && pair.length === 2 && pair.every((n) => typeof n === "number" && Number.isFinite(n)) ? [pair[0] as number, pair[1] as number] : [0, 0]) : [];
    return { state: { trail: strings(state.trail), focus: text(state.focus), whatIf: text(state.whatIf), scroll } };
  }
  return null;
}

/** A command the CLI names after its words, with its label: `List (the entries of this file)`. */
export interface NamedCommand { label: string; command: string }

/** What the CLI said when it gave no page: its words, as one paragraph per sentence block, and the commands it names. */
export interface CliProblem { words: string; commands: NamedCommand[] }

const LABELLED = /^\s*((?:Next|Then|Run|Wait|List|See|Open|How|More|For you|For the human)(?: \([^)]*\))?):\s+(pal-cli\b.*)$/;

/**
 * The CLI's words when it printed no page (a refusal on stderr, or a view's guide on stdout): `error:` and the layout's
 * line wrapping taken off, the labelled commands (`List (…): pal-cli …`) taken out to be copied.
 */
export function cliProblem(run: CliRun): CliProblem {
  if (run.code === null) return { words: `could not run pal-cli (${run.error ?? "it did not start"}). Install pal-cli or set pal.cliPath.`, commands: [] };
  const text = (run.stderr.trim() || run.stdout.trim()).replace(/^error:\s*/, "");
  const commands: NamedCommand[] = [];
  const paragraphs: string[] = [];
  let current: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const named = LABELLED.exec(line);
    if (named) { commands.push({ label: named[1]!, command: named[2]!.trim() }); continue; }
    if (!line.trim() || line.trim() === "Next step") { if (current.length) paragraphs.push(current.join(" ")); current = []; continue; }
    // A line the layout wrapped goes on with an indent: one sentence again.
    current.push(line.trim().replace(/\s{2,}/g, " "));
  }
  if (current.length) paragraphs.push(current.join(" "));
  return { words: paragraphs.join(" ") || `pal-cli exited with ${run.code} and said nothing.`, commands };
}

/** One panel per project, view and target. */
export function panelKey(root: string, name: string, target: string | undefined): string {
  return `${root}\n${name}\n${target ?? ""}`;
}
