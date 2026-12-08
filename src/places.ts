/**
 * What each Worklist row opens and what it is called: one meaning per row kind, named on the row. The places come
 * from the report `pal-cli status --json` prints; this module only picks which of them a row opens, the line its
 * subject is on, and the words that say so. No `vscode` here, so it is tested under plain Node.
 */
import type { Place } from "./worklist.js";

/** The kinds of row, by what a click opens. */
export type RowKind = "rule" | "marker" | "governed" | "dependency" | "test" | "wording" | "previous" | "other";

/** What the tooltip's first line names, by row kind; `other` rows are named by their label. */
export const ROW_TITLES: Record<Exclude<RowKind, "other">, string> = {
  rule: "The rule and the code it governs",
  marker: "Marker and governed lines",
  governed: "The routine that changed; PAL knows that it changed, not which line",
  dependency: "A routine this rule's code calls, changed",
  test: "The test for this case",
  wording: "Wording to agree",
  previous: "Where it was at the last agreement",
};

/** What the code line a row opens on must hold, checked against the open document before it is revealed: a note's row, a `pal-note:`. */
export type Expect = { marker: string } | { proof: string } | { note: true };

/** A report item's fields this module reads. */
export interface PlaceItem {
  kind: string;
  category: string;
  label: string;
}

/** The row kind of a report item that has a code place, before any previous location is considered. */
export function itemKind(item: PlaceItem): RowKind {
  if (item.kind === "marker") return "marker";
  if (item.kind === "proof") return "test";
  if (item.kind === "wording") return "wording";
  if (item.kind === "evidence" || item.kind === "code" && (item.category === "Governed code" || /outside its marker, same routine/.test(item.label))) return "governed";
  if (item.kind === "dependency" || item.kind === "code" && item.category === "Dependency impact") return "dependency";
  return "other";
}

/** The last line a place covers. */
export function lastLine(place: Place): number {
  return Math.max(place.line, place.endLine ?? place.end ?? place.line);
}

/** A place as a row's description ends with it: `file:line`, or `file:line-end` for more than one line. */
export function placeText(place: Place): string {
  const end = lastLine(place);
  return `${place.path}:${place.line}${end > place.line ? `-${end}` : ""}`;
}

/** What a row opens and how it is named. */
export interface Opens {
  kind: RowKind;
  pal?: Place;
  code?: Place;
  /** The narrower subject inside the code range (the marker line inside a routine), 1-based; the cursor goes there. */
  focus?: number;
  /** What the code side's subject line holds. */
  expect?: Expect;
  /** The tooltip's first line. */
  title: string;
}

/** What a report item's row opens. `marker` is the place of the marker of the rule the item belongs to, when known. */
export function itemOpens(item: PlaceItem & { current: { pal: Place | null; code: Place | null }; previous: { pal: Place | null; code: Place | null } },
  slug: string | null, marker?: Place | null): Opens {
  const pal = item.current.pal ?? item.previous.pal ?? undefined;
  const code = item.current.code ?? item.previous.code ?? undefined;
  const previous = !item.current.code && !!item.previous.code || !item.current.pal && !!item.previous.pal;
  // A row whose code is gone (no place, now or recorded) is named by its label: it opens only its PAL.
  const kind: RowKind = previous ? "previous" : code ? itemKind(item) : "other";
  const opens: Opens = { kind, ...(pal ? { pal } : {}), ...(code ? { code } : {}), title: kind === "other" ? item.label : ROW_TITLES[kind] };
  const markerSlug = /^still uses ([\w-]+)$/.exec(item.label)?.[1] ?? slug;
  if ((kind === "marker" || kind === "wording") && markerSlug) opens.expect = { marker: markerSlug };
  if (kind === "test") opens.expect = { proof: item.label.replace(/^still uses /, "") };
  if (kind === "governed" && code && marker && marker.path === code.path && marker.line >= code.line && marker.line <= lastLine(code)) {
    opens.focus = marker.line;
    if (slug) opens.expect = { marker: slug };
  }
  return opens;
}

/** How a rule's row (a starting point) is named: the rule and its marker when it has one, else by its label. */
export function ruleRow(label: string, marked: boolean, slug: string | null): Pick<Opens, "kind" | "title" | "expect"> {
  return marked ? { kind: "rule", title: ROW_TITLES.rule, ...(slug ? { expect: { marker: slug } } : {}) } : { kind: "other", title: label };
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a line holds what a row promises: the rule's `pal-intent:` marker, the case's `pal-proof:` tag, or a `pal-note:`. */
export function holds(text: string, expect: Expect): boolean {
  if ("note" in expect) return /(?:^|[^\w/-])pal-note:/.test(text);
  return "marker" in expect
    ? new RegExp(`pal-intent:\\s*${escape(expect.marker)}(?![\\w-])`).test(text)
    : new RegExp(`pal-proof:.*(?<![\\w/-])${escape(expect.proof)}(?![\\w/-])`).test(text);
}

/**
 * The line nearest to `line` (1-based) within `window` lines either side that holds what the row promises; `line`
 * itself when it does; `null` when none does. The places are from the last save, so typing above them moves them.
 */
export function nearestHolding(lines: readonly string[], line: number, expect: Expect, window = 20): number | null {
  for (let distance = 0; distance <= window; distance++) {
    for (const at of distance ? [line - distance, line + distance] : [line]) {
      if (at >= 1 && at <= lines.length && holds(lines[at - 1]!, expect)) return at;
    }
  }
  return null;
}
