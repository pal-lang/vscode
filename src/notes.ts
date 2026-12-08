/**
 * The Notes view's tree, built from `pal/notes`: every note `pal-cli note --category <c> --json` lists for the three
 * categories. The ones that matter most first (vulnerabilities, security, doubts), then every note under each of its
 * tags. Facts are the command's; this module only shapes them and names them in plain words. No `vscode` here, so it
 * is tested under plain Node.
 */
import type { Look } from "./decisions.js";
import { pathOfFileId } from "./project.js";
import type { Place } from "./worklist.js";

/** A note of `note --json`'s `notes[]`. */
export interface NoteJson {
  /** `security` or `vulnerability`; absent (or `note`) for an ordinary note. */
  category?: string;
  tags: string[];
  text: string;
  /** The code file, as the CLI names it: `@alias/path` or a repository path. */
  file: string;
  line: number;
  col: number;
  symbol: string | null;
  /** For a note tagged `doubt`: the rule it sits beside, or `null` when it sits beside none. */
  rule?: { slug: string; text: string } | null;
}

/** What `pal/notes` returns. */
export interface NotesJson {
  notes?: NoteJson[];
  total?: number;
  errors?: unknown[];
  problems?: string[];
}

export type NoteKind = "group" | "tag" | "note" | "none";

export interface NoteNode {
  /** Unique in the tree. */
  id: string;
  kind: NoteKind;
  label: string;
  description?: string;
  /** Markdown. */
  tooltip?: string;
  look?: Look;
  children?: NoteNode[];
  /** Shown expanded at first; otherwise collapsed when it has children. */
  expanded?: boolean;
  /** The note's line in its code file, by repository path. */
  code?: Place;
  /** The rule a doubt sits beside. */
  slug?: string;
}

export interface NotesTree {
  nodes: NoteNode[];
  /** "5 notes". */
  description: string;
}

/** By category, with the words a row uses for it. */
export const NOTE_LOOKS: Record<"vulnerability" | "security" | "note", Look> = {
  vulnerability: { icon: "shield", color: "list.errorForeground" },
  security: { icon: "shield", color: "list.warningForeground" },
  note: { icon: "note", color: "descriptionForeground" },
};
const CATEGORY_WORDS: Record<keyof typeof NOTE_LOOKS, string> = { vulnerability: "vulnerability, verified by its author", security: "security", note: "note" };
const DOUBTS_LOOK: Look = { icon: "comment-unresolved", color: "charts.orange" };
export const NO_NOTES = "No notes yet. A session leaves one with a pal-note: comment.";

const md = (text: string) => text.replace(/[\\*_[\]<>#|`]/g, "\\$&");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A note's category, `note` when it names none. */
export function categoryOf(note: NoteJson): keyof typeof NOTE_LOOKS {
  return note.category === "vulnerability" || note.category === "security" ? note.category : "note";
}

/** The note's place: its repository path and line. */
export function notePlace(note: NoteJson, sources: ReadonlyMap<string, string>): Place {
  return { path: pathOfFileId(note.file, sources) ?? note.file, line: note.line };
}

/** A note's tooltip: its text, its tags, its category, the rule a doubt sits beside, and its place. */
export function noteTooltip(note: NoteJson, place: Place): string {
  return [md(note.text), `Tags: ${note.tags.map((tag) => `\`${tag}\``).join(", ") || "none"}`, `Category: ${CATEGORY_WORDS[categoryOf(note)]}`,
    ...(note.rule ? [`Doubt beside the rule **${md(note.rule.text || `[${note.rule.slug}]`)}** \`[${note.rule.slug}]\``] : note.rule === null ? ["A doubt beside no rule"] : []),
    `\`${place.path}:${place.line}\``].join("\n\n");
}

/** A note's row: its text, `file:line` (or what is given), its icon by category; a click opens its line. */
export function noteRow(note: NoteJson, id: string, sources: ReadonlyMap<string, string>, description?: string): NoteNode {
  const place = notePlace(note, sources);
  return { id, kind: "note", label: note.text, description: description ?? `${base(place.path)}:${place.line}`, look: NOTE_LOOKS[categoryOf(note)],
    tooltip: noteTooltip(note, place), code: place, ...(note.rule ? { slug: note.rule.slug } : {}) };
}

/**
 * The Notes view's tree: "Vulnerabilities (n)", "Security (n)", "Doubts (n)" (each doubt with its rule's words), then
 * "By tag" (each tag with its count, alphabetical, a note under every tag it has), then "No tag (n)"; each left out
 * when empty.
 */
export function notesTree(json: NotesJson, sources: ReadonlyMap<string, string>): NotesTree {
  const notes = json.notes ?? [];
  const key = (note: NoteJson) => `${note.file}:${note.line}:${note.col}`;
  const nodes: NoteNode[] = [];
  const group = (id: string, label: string, held: readonly NoteJson[], look: Look | undefined, tooltip: string, row: (note: NoteJson) => NoteNode) => {
    if (held.length) nodes.push({ id, kind: "group", label: `${label} (${held.length})`, expanded: true, ...(look ? { look } : {}), tooltip, children: held.map(row) });
  };
  group("vulnerability", "Vulnerabilities", notes.filter((note) => categoryOf(note) === "vulnerability"), NOTE_LOOKS.vulnerability,
    "Notes whose author verified an issue: the code may break an agreed rule there.", (note) => noteRow(note, `vulnerability/${key(note)}`, sources));
  group("security", "Security", notes.filter((note) => categoryOf(note) === "security"), NOTE_LOOKS.security,
    "Security observations or questions, as their author classified them.", (note) => noteRow(note, `security/${key(note)}`, sources));
  group("doubt", "Doubts", notes.filter((note) => note.tags.includes("doubt")), DOUBTS_LOOK,
    "Behaviour that may be unintended: a question for the developer, shown with the rule it sits beside.", (note) => {
      const place = notePlace(note, sources);
      const beside = note.rule ? note.rule.text || `[${note.rule.slug}]` : "beside no rule";
      return noteRow(note, `doubt/${key(note)}`, sources, `${beside} · ${base(place.path)}:${place.line}`);
    });
  const tags = [...new Set(notes.flatMap((note) => note.tags))].sort((a, b) => a.localeCompare(b, "en"));
  if (tags.length) {
    nodes.push({ id: "tags", kind: "group", label: "By tag", expanded: true, tooltip: "Every note under each of its tags.", children: tags.map((tag) => {
      const held = notes.filter((note) => note.tags.includes(tag));
      return { id: `tag/${tag}`, kind: "tag", label: `${tag} (${held.length})`, tooltip: `${plural(held.length, "note")} tagged \`${tag}\``,
        children: held.map((note) => noteRow(note, `tag/${tag}/${key(note)}`, sources)) };
    }) });
  }
  group("untagged", "No tag", notes.filter((note) => !note.tags.length), undefined, "Notes that carry no tag.", (note) => noteRow(note, `untagged/${key(note)}`, sources));
  return { nodes, description: notes.length ? plural(notes.length, "note") : "" };
}

/** The notes of a file whose line lies in `[start, end]`, vulnerabilities first, then security, then by line: what PAL Here lists. */
export function notesIn(notes: readonly NoteJson[], path: string, range: readonly [number, number], sources: ReadonlyMap<string, string>): NoteJson[] {
  const rank = (note: NoteJson) => ["vulnerability", "security", "note"].indexOf(categoryOf(note));
  return notes.filter((note) => notePlace(note, sources).path === path && range[0] <= note.line && note.line <= range[1])
    .sort((a, b) => rank(a) - rank(b) || a.line - b.line);
}

/** A rule's doubts, by slug: their text and place, for its tooltip and its Doubts rows. */
export function doubtsByRule(notes: readonly NoteJson[], sources: ReadonlyMap<string, string>): Map<string, { text: string; path: string; line: number }[]> {
  const found = new Map<string, { text: string; path: string; line: number }[]>();
  for (const note of notes) {
    if (!note.rule) continue;
    const place = notePlace(note, sources);
    found.set(note.rule.slug, [...found.get(note.rule.slug) ?? [], { text: note.text, path: place.path, line: place.line }]);
  }
  return found;
}

/**
 * The last line a note's highlight covers: its own lines (the continuation lines, written with the comment token and
 * two or more spaces), then the statement below it, past the comments in between. The note's line alone when the line
 * holds no `pal-note:`. 1-based.
 */
export function noteEnd(lines: readonly string[], line: number): number {
  const token = /^\s*(\S+?)\s*pal-note:/.exec(lines[line - 1] ?? "")?.[1];
  if (!token) return line;
  const comment = (text: string) => text.trimStart().startsWith(token);
  let end = line;
  while (end < lines.length && new RegExp(`^\\s*${token.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\s{2,}\\S`).test(lines[end]!)) end++;
  for (let at = end + 1; at <= lines.length && at <= end + 10; at++) {
    const text = lines[at - 1]!;
    if (!text.trim() || comment(text)) continue;
    return at;
  }
  return end;
}
