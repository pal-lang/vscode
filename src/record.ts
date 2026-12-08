/**
 * The human's answer on their own code items, as the Worklist records it: what the confirmation shows, what the
 * command runs, and what is said after. Every fact comes from the report or from `pal-cli`'s own output; this module
 * only words it. No `vscode` here, so it is tested under plain Node.
 */

/** One item that is the human's to answer: a changed condition or value under an agreed rule, or in code it calls. */
export interface HumanItem {
  /** The short id `review resolve --select` takes (`c-...`). */
  select: string;
  /** The full id: a fresh status must still list it, or the item changed since it was shown. */
  selectionId: string;
  /** The scope `review resolve` takes: the one the report's own resolve command names, else `!slug` or the PAL path. */
  scope: string;
  /** The rule's slug, when the item is under a rule. */
  slug?: string;
  /** The rule's words, as the report gives them. */
  rule?: string;
  /** The row as the Worklist names it. */
  label: string;
  /** Why it is open, as `pal-cli review` prints it. */
  reason: string;
  /** The changed place, `file:line-end`, when the report has one. */
  place?: string;
  /** The other open items one answer on this one closes, as the report names them (`closesWith`). */
  alsoCloses?: ClosedItem[];
  /** The developer's items one answer on this one leaves for the agent to check (`toAgent`). */
  toAgent?: ClosedItem[];
}

/** An item one answer closes, as the confirmation names it: its id, its rule's words and slug, and its place. */
export interface ClosedItem {
  selectionId: string;
  rule?: string;
  slug?: string;
  place?: string;
}

/** What the confirmation says before anything is recorded. */
export const KEEP_DETAIL = "Records that this code still does what the rule says. If it does not, cancel and hand it to your agent.";
/** The most item lines the confirmation shows; the PAL output has them all. */
export const MAX_LINES = 10;

/** A rule as the confirmation names it: its words, else `[slug]`, else the row. */
export function ruleName(item: Pick<HumanItem, "rule" | "slug" | "label">): string {
  return item.rule ?? (item.slug ? `[${item.slug}]` : item.label);
}

/** A rule in a list of the rules one record closes the item for: its words and its slug. */
export function ruleLine(rule: string | undefined | null, slug: string | undefined): string {
  return rule && slug ? `${rule} [${slug}]` : rule ?? (slug ? `[${slug}]` : "");
}

/** One item in the confirmation's list: its rule's words and slug, and its place. */
export function itemLine(item: ClosedItem): string {
  const rule = ruleLine(item.rule, item.slug) || item.selectionId;
  return `- ${rule}${item.place ? ` · ${item.place}` : ""}`;
}

/** What Record on these items closes, from the report: the items themselves, the others, and what goes to the agent. */
export function closing(items: readonly HumanItem[]): { selected: ClosedItem[]; also: ClosedItem[]; toAgent: ClosedItem[] } {
  const selected = items.map(({ selectionId, rule, slug, place }) => ({ selectionId, ...(rule ? { rule } : {}), ...(slug ? { slug } : {}), ...(place ? { place } : {}) }));
  const seen = new Set(selected.map(({ selectionId }) => selectionId));
  const once = (list: ClosedItem[]) => list.filter(({ selectionId }) => !seen.has(selectionId) && !!seen.add(selectionId));
  const also = once(items.flatMap((item) => item.alsoCloses ?? []));
  return { selected, also, toAgent: once(items.flatMap((item) => item.toAgent ?? [])) };
}

/**
 * The confirmation: the rule's words as the title (or the changed place, when the row is the place), what changed
 * and where, then exactly the items this answer closes, the others it closes as the same routine is recorded once,
 * and the developer's items it leaves for the agent, at most `MAX_LINES` lines (`lines` has them all), and what
 * Record does.
 */
export function keepPrompt(items: readonly HumanItem[], changedPlace?: { name: string; place: string }): { message: string; detail: string; lines: string[]; closes: string[]; toAgent: string[] } {
  const first = items[0]!;
  const message = changedPlace ? `Changed: ${changedPlace.name} (${changedPlace.place})` : `Rule: ${ruleName(first)}`;
  const changed = changedPlace ? [first.label]
    : items.length === 1 ? [`Changed: ${first.label}`, first.reason, ...(first.place ? [first.place] : [])]
      : items.map((item) => `Changed: ${item.label}${item.place ? ` (${item.place})` : ""}`);
  const { selected, also, toAgent } = closing(items);
  const n = selected.length + also.length;
  const sections: [string, ClosedItem[]][] = [[`This answer closes ${n} ${n === 1 ? "item" : "items"}:`, selected],
    ["Also closed, because the same routine is recorded once:", also],
    ["Then the agent's to check, since this answer covers the change that made them yours:", toAgent]];
  const lines = sections.flatMap(([title, list]) => list.length ? [title, ...list.map(itemLine)] : []);
  // At most MAX_LINES items in the modal, each section under its title; all of them go to the PAL output first.
  let room = MAX_LINES;
  const shown = sections.flatMap(([title, list]) => {
    const kept = list.slice(0, Math.max(0, room));
    room -= kept.length;
    return kept.length ? [title, ...kept.map(itemLine)] : [];
  });
  const more = selected.length + also.length + toAgent.length - MAX_LINES;
  return { message, detail: [...changed.filter(Boolean), "", ...shown, ...(more > 0 ? [`+${more} more (see the PAL output)`] : []), "", KEEP_DETAIL].join("\n"),
    lines, closes: [...selected, ...also].map(({ selectionId }) => selectionId), toAgent: toAgent.map(({ selectionId }) => selectionId) };
}

/** The arguments of `pal-cli review resolve` for these items: one scope, every `--select`, `preserved` only. */
export function keepArgs(items: readonly HumanItem[]): string[] {
  return ["review", "resolve", items[0]!.scope, ...items.flatMap(({ select }) => ["--select", select]), "--disposition", "preserved"];
}

/** The scope a report action's `review resolve` command names, when it names exactly one. */
export function resolveScope(argv: readonly string[] | undefined): string | null {
  if (!argv || argv[0] !== "review" || argv[1] !== "resolve") return null;
  const end = argv.findIndex((word, index) => index >= 2 && word.startsWith("--"));
  const targets = argv.slice(2, end < 0 ? undefined : end);
  return targets.length === 1 ? targets[0]! : null;
}

/** What is said after a record: the command's first line ("Closed 4 item(s):"); the PAL output has the rest. */
export function closingLine(stdout: string): string {
  return stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
}

/** Why a command refused, in its own words: stderr, else stdout's last line; whitespace folded to one line. */
export function refusal(stdout: string, stderr: string, error?: string): string {
  const text = stderr.trim() || stdout.trim().split(/\r?\n/).pop()?.trim() || error || "";
  // The CLI's text form says `error:` first; the message here already says it is PAL's refusal.
  return text.replace(/^error:\s*/, "").replace(/\s+/g, " ").trim();
}

/** The command a refusal says to run first (`Run: pal-cli verify ... --run`), when it names one. */
export function runLine(stderr: string): string | null {
  return /^Run: (pal-cli .+)$/m.exec(stderr)?.[1]?.trim() ?? null;
}

/** A word as a shell reads it: quoted when it holds anything but plain path characters. */
export function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/** The hand-off when the human says the code no longer does what the rule says: nothing is recorded. */
export function putBackBrief(item: HumanItem): string {
  return [
    `PAL: ${item.label}`,
    `Rule: ${ruleName(item)}`,
    ...(item.place ? [`Changed place: ${item.place}`] : []),
    `The owner says this no longer does what the rule says. Restore the behaviour the rule states, then run pal-cli verify ${shellWord(item.scope)}.`,
  ].join("\n");
}

/** The first sentence of a CLI line: "Nothing to prepare: every decision in this scope is agreed as worded." */
export function firstSentence(text: string): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  return /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
}
