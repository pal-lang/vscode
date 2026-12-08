import type { Place } from "./worklist.js";

type Places = { pal: Place | null; code: Place | null };
/** A command the report names: `argv` without `pal-cli`, and how it is printed. */
type Action = { kind?: string; argv?: string[]; display: string };
type Item = {
  id: string; kind: string; category: string; label: string; reason: string;
  active: boolean; informational: boolean; current: Places; previous: Places;
  selectionId: string | null; select: string | null; nextActions: Action[];
  /** Who may close an active review item: the agent, or a human decision. */
  closableBy?: "agent" | "human" | null;
  /** A human's code item: the other open items one answer on it closes, and those it leaves to the agent (protocol 7). */
  closesWith?: string[]; toAgent?: string[];
};
type Root = {
  id: string; primitive: { kind: string; label: string }; case: string; trigger: string;
  primary: string[]; references: string[]; location: Place | null; nextActions: Action[]; navigation?: Places;
  /** A rule's root: its slug and its wording now (protocol 3). */
  slug?: string; text?: string | null;
};
type Bucket = { kind: string; title: string; roots: string[] };
export type SavedReport = {
  version: 1;
  items: Item[]; roots: Root[]; buckets: Bucket[];
};

type PackedPlace = [number, number, number, number, number] | null;
type PackedPlaces = [PackedPlace, PackedPlace];
type PackedAction = [number, number[], number];
type PackedItem = [number, number, number, number, number, boolean, boolean, PackedPlaces, PackedPlaces, number | null, number | null, PackedAction[], ("agent" | "human" | null)?, [number[], number[]]?];
type PackedRoot = [number, [number, number], number, number, number[], number[], PackedPlace, PackedAction[], (PackedPlaces | null)?, [number, number | null]?];
type PackedBucket = [number, number, number[]];
type PackedReport = Omit<SavedReport, "items" | "roots" | "buckets"> & {
  encoding: "string-table"; strings: string[];
  items: PackedItem[]; roots: PackedRoot[]; buckets: PackedBucket[];
};
export type ReportPayload = SavedReport | PackedReport | { version: number };

export function savedReport(payload: ReportPayload | undefined): SavedReport | null {
  if (payload?.version !== 1 || !("items" in payload)) return null;
  if (!("encoding" in payload)) return payload;
  if (payload.encoding !== "string-table") return null;
  const string = (index: number) => payload.strings[index]!;
  const place = (value: PackedPlace): Place | null => value && ({
    path: string(value[0]), line: value[1], column: value[2], endLine: value[3], endColumn: value[4],
  });
  const places = ([pal, code]: PackedPlaces): Places => ({ pal: place(pal), code: place(code) });
  const actions = (rows: PackedAction[]) => rows.map((row) => ({ kind: string(row[0]), argv: row[1].map(string), display: string(row[2]) }));
  return {
    version: 1,
    items: payload.items.map(([id, kind, category, label, reason, active, informational, current, previous, selectionId, select, next, closableBy, together]) => ({
      id: string(id), kind: string(kind), category: string(category), label: string(label), reason: string(reason),
      active, informational, current: places(current), previous: places(previous),
      selectionId: selectionId === null ? null : string(selectionId), select: select === null ? null : string(select),
      nextActions: actions(next), closableBy: closableBy ?? null,
      ...(together?.[0].length ? { closesWith: together[0].map(string) } : {}), ...(together?.[1].length ? { toAgent: together[1].map(string) } : {}),
    })),
    roots: payload.roots.map(([id, [kind, label], change, trigger, primary, references, location, next, navigation, rule]) => ({
      id: string(id), primitive: { kind: string(kind), label: string(label) }, case: string(change), trigger: string(trigger),
      primary: primary.map(string), references: references.map(string), location: place(location), nextActions: actions(next),
      ...(navigation ? { navigation: places(navigation) } : {}),
      ...(rule ? { slug: string(rule[0]), text: rule[1] === null ? null : string(rule[1]) } : {}),
    })),
    buckets: payload.buckets.map(([kind, title, roots]) => ({ kind: string(kind), title: string(title), roots: roots.map(string) })),
  };
}
