/**
 * The Decisions view's trees, built from `pal/decisions`: the JSON of `pal-cli decisions --json`. Every rule under the
 * decision it exists because of (its `^^` line), or by code file; under a rule its reasons, its marked places, its
 * cases with their tests and its open items. Facts are the command's; this module only shapes them and names them in
 * plain words. No `vscode` here, so it is tested under plain Node.
 */
import { type Expect, placeText } from "./places.js";
import type { Place } from "./worklist.js";

/** Lines of a file as the command gives them: repository path, 1-based, inclusive. */
export interface Span { path: string; line: number; endLine: number }

/** A rule of `decisions --json`'s `rules[]`. */
export interface RuleJson {
  slug: string;
  text: string;
  /** Its first marker's code file, or its PAL file when no marker places it. */
  file: string;
  line: number | null;
  more: number;
  /** Cases with a tagged test over the cases it needs; `null` when it names none. */
  tests: string | null;
  standing: "agreed" | "proposed";
  doubt: boolean;
  refuses: boolean;
  /** How many rules name it as their reason. */
  under?: number;
  changed?: boolean;
  source: string | null;
  pal: Span;
  reasons: string[];
  places: Span[];
  cases: { name: string; text: string | null; pal: Span | null; tests: { file: string; test: string; line: number; endLine: number }[] }[];
  open: { human: number; agent: number; implement: number };
}

/** The fields of `decisions --json` the view reads. */
export interface DecisionsJson {
  rules?: RuleJson[];
  errors?: unknown[];
  problems?: string[];
}

/** A rule's states, worst first: what its description says and its icon shows. Agreed and tested says nothing. */
export type RuleState = "proposed" | "changed" | "doubt" | "untested";

export const STATE_WORDS: Record<RuleState, string> = { proposed: "proposed", changed: "code changed", doubt: "doubt", untested: "no test" };

/** An icon (codicon) and its theme colour. */
export interface Look { icon: string; color?: string }

/** By state, worst first (group README section 5). */
export const STATE_LOOKS: Record<RuleState | "agreed", Look> = {
  proposed: { icon: "question", color: "charts.blue" },
  changed: { icon: "warning", color: "list.warningForeground" },
  doubt: { icon: "comment-unresolved", color: "charts.orange" },
  untested: { icon: "beaker", color: "descriptionForeground" },
  agreed: { icon: "pass", color: "testing.iconPassed" },
};
const NONE: ReadonlyMap<string, readonly { text: string; path: string; line: number }[]> = new Map();
const REASON_LOOK: Look = { icon: "milestone" };
const MARKER_LOOK: Look = { icon: "tag", color: "descriptionForeground" };
const TEST_LOOK: Look = { icon: "beaker", color: "descriptionForeground" };

/** Cases with a tagged test and the cases it needs, from `tests` ("1/2"); `null` when it names none. */
function tested(rule: RuleJson): [number, number] | null {
  const match = rule.tests ? /^(\d+)\/(\d+)$/.exec(rule.tests) : null;
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * A rule's states, worst first. "No test": not every case it needs has a tagged test, or it names no case and no rule
 * sits under it (a decision other rules exist because of is held by them, as `pal-cli decisions` says).
 */
export function ruleStates(rule: RuleJson): RuleState[] {
  const count = tested(rule);
  const untested = count ? count[0] < count[1] : rule.tests === null && !rule.under;
  return [
    ...(rule.standing === "proposed" ? ["proposed" as const] : []),
    ...(rule.changed ? ["changed" as const] : []),
    ...(rule.doubt ? ["doubt" as const] : []),
    ...(untested ? ["untested" as const] : []),
  ];
}

/** The words of a rule's states, as its description says them: "1/2 tested" where some of its cases have a test. */
export function stateWords(rule: RuleJson): string[] {
  const count = tested(rule);
  return ruleStates(rule).map((state) => state === "untested" && count && count[0] > 0 ? `${count[0]}/${count[1]} tested` : STATE_WORDS[state]);
}

/** A rule's icon: its worst state's, or agreed. */
export function ruleLook(rule: RuleJson): Look {
  return STATE_LOOKS[ruleStates(rule)[0] ?? "agreed"];
}

/** Whether "Only open" shows it: it has an open item, or a state other than agreed. */
export function isOpen(rule: RuleJson): boolean {
  return rule.open.human + rule.open.agent + rule.open.implement > 0 || ruleStates(rule).length > 0;
}

/** "Open: 1 for you, 3 for the agent": the rule's open items in words; empty when none. */
export function openWords(open: RuleJson["open"]): string {
  const parts = [...(open.human ? [`${open.human} for you`] : []), ...(open.agent ? [`${open.agent} for the agent`] : []),
    ...(open.implement ? [`${open.implement} to implement`] : [])];
  return parts.length ? `Open: ${parts.join(", ")}` : "";
}

export type DecisionKind = "reason" | "rule" | "none" | "source" | "file" | "because" | "link" | "marked" | "place" | "unmarked" | "tests"
  | "case" | "open" | "cycle" | "doubts" | "doubt" | "serves" | "servedBy" | "from";

export interface DecisionNode {
  /** Unique in the tree: the path of slugs and rows to it. */
  id: string;
  kind: DecisionKind;
  label: string;
  description?: string;
  /** Markdown. */
  tooltip?: string;
  /** The rule a reason, rule, link, open or cycle row is about. */
  slug?: string;
  look?: Look;
  children?: DecisionNode[];
  /** Shown expanded at first; otherwise collapsed when it has children. */
  expanded?: boolean;
  /** What a click opens, as a Worklist row does: the PAL side and the code side. */
  pal?: Place;
  code?: Place;
  rowKind?: "rule" | "marker" | "test";
  expect?: Expect;
}

export type DecisionGrouping = "reason" | "file";

export interface DecisionTree {
  nodes: DecisionNode[];
  /** What the view says above the tree; `null` for nothing. */
  message: string | null;
  /** "2 decisions · 22 rules". */
  description: string;
}

export const NO_REASONS = "No rule names the decision it exists because of yet. Rules are listed by file.";

const place = ({ path, line, endLine }: Span): Place => ({ path, line, endLine });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Markdown text with the characters that would format it escaped. */
const md = (text: string) => text.replace(/[\\*_[\]<>#|`]/g, "\\$&");
const wordsOf = (rule: RuleJson) => rule.text || `[${rule.slug}]`;
const split = (path: string) => {
  const at = path.lastIndexOf("/");
  return at < 0 ? { name: path, dir: "" } : { name: path.slice(at + 1), dir: path.slice(0, at) };
};

/** The rules each rule names as its reasons and the rules that name each, among the rules the project has. */
function links(rules: readonly RuleJson[]) {
  const bySlug = new Map(rules.map((rule) => [rule.slug, rule]));
  const reasonsOf = new Map(rules.map((rule) => [rule.slug, rule.reasons.filter((slug) => bySlug.has(slug) && slug !== rule.slug)]));
  const underOf = new Map<string, RuleJson[]>();
  for (const rule of rules) for (const slug of reasonsOf.get(rule.slug)!) underOf.set(slug, [...underOf.get(slug) ?? [], rule]);
  return { bySlug, reasonsOf, underOf };
}

/** A rule's own rows: Because of, Marked at, Tests, Open. */
function detailRows(rule: RuleJson, id: string, bySlug: ReadonlyMap<string, RuleJson>, asReason: boolean, doubts: Doubts = NONE): DecisionNode[] {
  const rows: DecisionNode[] = [];
  const block = place(rule.pal);
  if (!asReason && rule.reasons.length) {
    rows.push({ id: `${id}/because`, kind: "because", label: "Because of", expanded: true, children: rule.reasons.map((slug, index) => {
      const reason = bySlug.get(slug);
      return { id: `${id}/because/${index}`, kind: "link", slug, label: reason ? wordsOf(reason) : `[${slug}]`,
        description: reason ? `[${slug}]` : `[${slug}] · no rule has this name`, look: REASON_LOOK,
        tooltip: reason ? `**${md(wordsOf(reason))}** \`[${slug}]\`\n\nShows this intent in the tree.` : `No rule is named \`[${slug}]\`.` };
    }) });
  }
  if (rule.places.length) {
    rows.push({ id: `${id}/marked`, kind: "marked", label: "Marked at", expanded: true, children: rule.places.map((span, index) => {
      const { name, dir } = split(span.path);
      const text = placeText(place(span));
      return { id: `${id}/marked/${index}`, kind: "place", label: `${name}:${text.slice(span.path.length + 1)}`, ...(dir ? { description: dir } : {}),
        look: MARKER_LOOK, tooltip: `Marker of \`[${rule.slug}]\`\n\n${md(text)}`,
        pal: block, code: place(span), rowKind: "marker", expect: { marker: rule.slug } };
    }) });
  } else if (!asReason && !rule.under) {
    rows.push({ id: `${id}/unmarked`, kind: "unmarked", label: "Not marked in code", look: MARKER_LOOK, pal: block,
      tooltip: `No \`pal-intent: ${rule.slug}\` marker places this rule in the code.` });
  }
  if (rule.cases.length) {
    rows.push({ id: `${id}/tests`, kind: "tests", label: "Tests", expanded: true, children: rule.cases.map((one, index) => {
      const [first, ...more] = one.tests;
      const test = first ? `${first.file}::${first.test}` : "no test";
      return { id: `${id}/tests/${index}`, kind: "case", label: one.text || one.name,
        description: `${test}${more.length ? ` +${more.length}` : ""}`, look: TEST_LOOK,
        tooltip: [`Case \`${rule.slug}/${one.name}\`${one.text ? `: ${md(one.text)}` : ""}`,
          ...(one.tests.length ? one.tests.map((tag) => `- ${md(`${tag.file}::${tag.test}`)} (line ${tag.line})`) : ["No test is tagged for it."])].join("\n\n"),
        pal: one.pal ? place(one.pal) : block, ...(first ? { code: { path: first.file, line: first.line, endLine: first.endLine } } : {}),
        rowKind: "test", ...(first ? { expect: { proof: `${rule.slug}/${one.name}` } } : {}) };
    }) });
  }
  const noted = doubts.get(rule.slug) ?? [];
  if (noted.length) {
    rows.push({ id: `${id}/doubts`, kind: "doubts", label: "Doubts", expanded: true, children: noted.map((doubt, index) => {
      const { name, dir } = split(doubt.path);
      return { id: `${id}/doubts/${index}`, kind: "doubt", label: doubt.text, description: [`${name}:${doubt.line}`, dir].filter(Boolean).join(" · "), look: STATE_LOOKS.doubt,
        tooltip: `Doubt noted beside \`[${rule.slug}]\`\n\n${md(doubt.text)}\n\n${md(`${doubt.path}:${doubt.line}`)}`, pal: block, code: { path: doubt.path, line: doubt.line } };
    }) });
  }
  const open = openWords(rule.open);
  if (open) {
    const look: Look = rule.open.human ? { icon: "account", color: "list.warningForeground" }
      : rule.open.agent ? { icon: "hubot", color: "descriptionForeground" } : { icon: "error", color: "list.errorForeground" };
    rows.push({ id: `${id}/open`, kind: "open", slug: rule.slug, label: open, look, tooltip: `${md(open)}\n\nShows this rule in the Worklist.` });
  }
  return rows;
}

/** A doubt noted beside a rule: its text and where the note is. */
export interface Doubt { text: string; path: string; line: number }
/** Each rule's doubts, by slug, from the Notes view's list (`pal/notes`). */
export type Doubts = ReadonlyMap<string, readonly Doubt[]>;

/** A rule's tooltip: its words and slug, its states, the doubts noted beside it, where it is written. */
function ruleTooltip(rule: RuleJson, under?: number, doubts: Doubts = NONE): string {
  const states = stateWords(rule);
  return [`**${md(wordsOf(rule))}** \`[${rule.slug}]\``, states.length ? md(states.join(", ")) : "agreed, and tested where it needs a test",
    ...(doubts.get(rule.slug) ?? []).map((doubt) => `Doubt noted: ${md(`${doubt.text} (${doubt.path}:${doubt.line})`)}`),
    ...(under ? [`${plural(under, "rule")} exist because of it`] : []),
    `Written at ${md(placeText(place(rule.pal)))}`, ...(rule.line !== null ? [`Marked at ${md(`${rule.file}:${rule.line}`)}${rule.more ? ` and ${plural(rule.more, "more place")}` : ""}`] : [])].join("\n\n");
}

/** A rule's node: its words, its slug and states in words, its icon by its worst state, and its own rows. */
function ruleNode(rule: RuleJson, id: string, bySlug: ReadonlyMap<string, RuleJson>, doubts: Doubts): DecisionNode {
  const first = rule.places[0];
  // The slug first: the name the code's markers carry. Its words are in the tooltip and in PAL, one click away.
  const states = stateWords(rule);
  return { id, kind: "rule", slug: rule.slug, label: rule.slug, ...(states.length ? { description: states.join(" · ") } : {}),
    look: ruleLook(rule), tooltip: ruleTooltip(rule, undefined, doubts), children: detailRows(rule, id, bySlug, false, doubts),
    pal: place(rule.pal), ...(first ? { code: place(first), expect: { marker: rule.slug } } : {}), rowKind: "rule" };
}

/** A rule's own rows (Because of, Marked at, Tests, Open) and its tooltip, as the Decisions view shows them: other views reuse them. */
export function ruleRows(rule: RuleJson, id: string, bySlug: ReadonlyMap<string, RuleJson>, doubts: Doubts = NONE): { rows: DecisionNode[]; tooltip: string } {
  return { rows: detailRows(rule, id, bySlug, false, doubts), tooltip: ruleTooltip(rule, undefined, doubts) };
}

/** "12 rules · 3 code changed": the distinct rules under a reason, and how many of them are in each state. */
export function reasonCounts(rules: readonly RuleJson[]): string {
  return [plural(rules.length, "rule"), ...stateCounts(rules)].join(" · ");
}

/** "3 code changed", "1 no test": how many of the rules are in each state other than agreed. */
function stateCounts(rules: readonly RuleJson[]): string[] {
  const counts = new Map<RuleState, number>();
  for (const rule of rules) for (const state of ruleStates(rule)) counts.set(state, (counts.get(state) ?? 0) + 1);
  return (["proposed", "changed", "doubt", "untested"] as const).filter((state) => counts.get(state)).map((state) => `${counts.get(state)} ${STATE_WORDS[state]}`);
}

/**
 * A reason's label: how many rules exist because of it, then its words ("3 rules: every API response body is ..."). The
 * number comes first because the side bar cuts a long label before its description.
 */
export function reasonLabel(rule: RuleJson, under: number): string {
  return `${plural(under, "rule")}: ${wordsOf(rule)}`;
}

/** Every rule under `slug`, at any depth, once each. */
function below(slug: string, underOf: ReadonlyMap<string, RuleJson[]>, seen = new Set<string>([slug])): RuleJson[] {
  const found: RuleJson[] = [];
  for (const rule of underOf.get(slug) ?? []) {
    if (seen.has(rule.slug)) continue;
    seen.add(rule.slug);
    found.push(rule, ...below(rule.slug, underOf, seen));
  }
  return found;
}

/** The tree by reason: each decision other rules exist because of, the rules under it; then the rules that name none. */
function byReason(rules: readonly RuleJson[], keep: (rule: RuleJson) => boolean, doubts: Doubts): DecisionNode[] {
  const { bySlug, reasonsOf, underOf } = links(rules);
  const build = (rule: RuleJson, id: string, path: ReadonlySet<string>): DecisionNode | null => {
    const under = underOf.get(rule.slug) ?? [];
    if (!under.length) return keep(rule) ? ruleNode(rule, id, bySlug, doubts) : null;
    const next = new Set([...path, rule.slug]);
    const children = under.flatMap((child): DecisionNode[] => {
      const childId = `${id}/${child.slug}`;
      // Cycles cannot reach here when the CLI refuses them (E209); a slug already on the path is shown as a leaf.
      if (next.has(child.slug)) return [{ id: childId, kind: "cycle", slug: child.slug, label: wordsOf(child),
        description: `[${child.slug}] · named above`, look: REASON_LOOK, tooltip: "This rule is already above, on the way here." }];
      const node = build(child, childId, next);
      return node ? [node] : [];
    });
    if (!children.length && !keep(rule)) return null;
    const all = below(rule.slug, underOf);
    const first = rule.places[0];
    const states = stateCounts(all);
    // Its own state first: a decision that is itself proposed or open says so, before what is under it.
    const own = [...stateWords(rule), ...(openWords(rule.open) ? [openWords(rule.open).replace(/^Open: /, "open: ")] : [])];
    const description = [...(own.length ? [`this one ${own.join(", ")}`] : []), ...states].join(" · ");
    return { id, kind: "reason", slug: rule.slug, label: reasonLabel(rule, all.length), ...(description ? { description } : {}), look: own.length ? ruleLook(rule) : REASON_LOOK,
      tooltip: ruleTooltip(rule, all.length, doubts),
      children: [...detailRows(rule, id, bySlug, true, doubts), ...children],
      pal: place(rule.pal), ...(first ? { code: place(first), expect: { marker: rule.slug } } : {}), rowKind: "rule" };
  };
  const tops = rules.filter((rule) => underOf.has(rule.slug) && !reasonsOf.get(rule.slug)!.length);
  // Rules whose reasons lead back to them (E209) reach no top: each is shown at the top, so none is missing.
  const reached = new Set(tops.flatMap(({ slug }) => [slug, ...below(slug, underOf).map((rule) => rule.slug)]));
  for (const rule of rules) {
    if (reached.has(rule.slug) || !reasonsOf.get(rule.slug)!.length) continue;
    tops.push(rule);
    for (const slug of [rule.slug, ...below(rule.slug, underOf).map((one) => one.slug)]) reached.add(slug);
  }
  const nodes = tops.flatMap((rule) => build(rule, `reason:${rule.slug}`, new Set()) ?? []);
  const none = rules.filter((rule) => !underOf.has(rule.slug) && !reasonsOf.get(rule.slug)!.length && keep(rule));
  if (none.length) nodes.push({ id: "none", kind: "none", label: `Rules that name no reason (${none.length})`,
    tooltip: "Rules with no `^^` line, which no other rule names as its reason.", children: none.map((rule) => ruleNode(rule, `none/${rule.slug}`, bySlug, doubts)) });
  return nodes;
}

/** The tree by file: source, then code file, then its rules in the command's order (rules whose code refuses first). */
function byFile(rules: readonly RuleJson[], keep: (rule: RuleJson) => boolean, doubts: Doubts): DecisionNode[] {
  const { bySlug } = links(rules);
  const sources = new Map<string, Map<string, RuleJson[]>>();
  for (const rule of rules) {
    if (!keep(rule)) continue;
    const source = rule.source ?? "";
    const files = sources.get(source) ?? new Map<string, RuleJson[]>();
    files.set(rule.file, [...files.get(rule.file) ?? [], rule]);
    sources.set(source, files);
  }
  const fileNodes = (source: string, files: Map<string, RuleJson[]>): DecisionNode[] => [...files].map(([file, held]) => {
    const { name, dir } = split(file);
    const id = `file:${source}:${file}`;
    const marked = held.some((rule) => rule.line !== null);
    return { id, kind: "file", label: name, description: [plural(held.length, "rule"), dir, ...(marked ? [] : ["not marked"])].filter(Boolean).join(" · "),
      tooltip: `${md(file)}\n\n${plural(held.length, "rule")}${marked ? "" : ", written here and marked in no code file"}`,
      look: { icon: "file" }, children: held.map((rule) => ruleNode(rule, `${id}/${rule.slug}`, bySlug, doubts)) };
  });
  // One source: its files at the top.
  if (sources.size === 1) return fileNodes(...[...sources][0]!);
  return [...sources].map(([source, files]) => {
    const count = [...files.values()].reduce((sum, held) => sum + held.length, 0);
    return { id: `source:${source}`, kind: "source", label: source || "Whole project", description: plural(count, "rule"),
      tooltip: source ? `Source \`${source}\` in pal.toml` : "Rules written at the project's root, marked in no source", look: { icon: "root-folder" },
      expanded: true, children: fileNodes(source, files) };
  });
}

/**
 * The Decisions view's tree from `decisions --json`, by reason (the default) or by file, all rules or only the open ones;
 * a rule's tooltip names the doubts noted beside it when they are known.
 */
export function decisionsTree(json: DecisionsJson, grouping: DecisionGrouping = "reason", onlyOpen = false, doubts: Doubts = NONE): DecisionTree {
  const rules = json.rules ?? [];
  const keep = onlyOpen ? isOpen : () => true;
  const reasons = links(rules).underOf.size;
  const shown = onlyOpen ? rules.filter(isOpen).length : rules.length;
  // The number that matters first: the side bar cuts the view's description at its end.
  const description = [onlyOpen ? `${shown} of ${plural(rules.length, "intent")}` : plural(rules.length, "intent"),
    ...(reasons ? [`${reasons} served by others`] : [])].join(" · ");
  if (grouping === "reason" && !reasons) return { nodes: byFile(rules, keep, doubts), message: rules.length ? NO_REASONS : null, description };
  return { nodes: grouping === "reason" ? byReason(rules, keep, doubts) : byFile(rules, keep, doubts), message: null, description };
}

/** The icon of a rule that holds something for the developer: the Worklist's "for you". */
const WAITS_LOOK: Look = { icon: "account", color: "list.warningForeground" };

/**
 * The tree from one intent's side: the intent with its own rows, then two sections, each by code file and each row an
 * intent's slug (its words are in its tooltip and one click away in PAL). "Serves": the intents it names with `^^`,
 * and the ones those serve, upward. "Served by": the intents that name it, and the ones that serve those, downward to
 * any depth. A row that holds something for the developer has the Worklist's "for you" icon; a file or the intent
 * itself starts with the number of such rows under it, "(3)". The sections and their files start collapsed unless
 * `open`. Empty when the project has no such intent.
 */
export function perspective(json: DecisionsJson, slug: string, doubts: Doubts = NONE, open = false): DecisionNode[] {
  const rules = json.rules ?? [];
  const { bySlug, reasonsOf, underOf } = links(rules);
  const rule = bySlug.get(slug);
  if (!rule) return [];
  const waits = (one: RuleJson) => one.open.human > 0;
  // Open and collapsed are rows of their own: the editor keeps a row's state by its id, and the toggle must change it.
  const base = `at:${slug}${open ? "/open" : ""}`;
  const row = (one: RuleJson, id: string, waiting: number, children: DecisionNode[]): DecisionNode => {
    const first = one.places[0];
    const words = openWords(one.open);
    const description = [...(words ? [words.replace(/^Open: /, "open: ")] : []), ...stateWords(one)].join(" · ");
    return { id, kind: "rule", slug: one.slug, label: `${waiting ? `(${waiting}) ` : ""}${one.slug}`, ...(description ? { description } : {}),
      look: waits(one) ? WAITS_LOOK : ruleLook(one),
      tooltip: [ruleTooltip(one, undefined, doubts), ...(words ? [md(words)] : []),
        ...(waiting ? [`(${waiting}): ${plural(waiting, "intent")} under it ${waiting === 1 ? "waits" : "wait"} for you.`] : [])].join("\n\n"),
      ...(children.length ? { children } : {}),
      pal: place(one.pal), ...(first ? { code: place(first), expect: { marker: one.slug } } : {}), rowKind: "rule" };
  };
  /** Every intent above `from`, at any height, once each. */
  const above = (from: string, seen = new Set<string>([from])): RuleJson[] => reasonsOf.get(from)!.flatMap((name) => {
    if (seen.has(name)) return [];
    seen.add(name);
    return [bySlug.get(name)!, ...above(name, seen)];
  });
  const byFiles = (id: string, held: readonly RuleJson[]): DecisionNode[] => {
    const files = new Map<string, RuleJson[]>();
    for (const one of held) files.set(one.file, [...files.get(one.file) ?? [], one]);
    return [...files].map(([file, inFile]) => {
      const { name, dir } = split(file);
      const waiting = inFile.filter(waits).length;
      return { id: `${id}/file:${file}`, kind: "file", label: `${waiting ? `(${waiting}) ` : ""}${name}`, description: [plural(inFile.length, "intent"), dir].filter(Boolean).join(" · "),
        tooltip: `${md(file)}\n\n${plural(inFile.length, "intent")}${waiting ? `, ${waiting} of them waiting for you` : ""}`, look: { icon: "file" }, expanded: open,
        children: inFile.map((one) => row(one, `${id}/file:${file}/${one.slug}`, 0, [])) };
    });
  };
  const up = above(slug);
  const down = below(slug, underOf);
  const direct = { up: reasonsOf.get(slug)!.length, down: (underOf.get(slug) ?? []).length };
  const waiting = down.filter(waits).length;
  const describe = (parts: string[]) => parts.length ? { description: parts.join(" · ") } : {};
  return [
    { ...row(rule, `${base}/self`, waiting, detailRows(rule, `${base}/self`, bySlug, true, doubts)), expanded: true },
    { id: `${base}/serves`, kind: "serves", label: `Serves (${direct.up})`, expanded: open, look: { icon: "arrow-up" },
      ...describe([...(up.length > direct.up ? [`${up.length} in all`] : []), ...(direct.up ? [] : ["nothing: no ^^ line names an intent"])]),
      tooltip: "The intents this one exists for: the ones its `^^` line names and the ones those serve, by code file.", children: byFiles(`${base}/serves`, up) },
    { id: `${base}/served-by`, kind: "servedBy", label: `Served by (${direct.down})`, expanded: open, look: { icon: "arrow-down" },
      ...describe([...(down.length > direct.down ? [`${down.length} in all`] : []), ...(waiting ? [`${waiting} ${waiting === 1 ? "waits" : "wait"} for you`] : []),
        ...(direct.down ? [] : ["no intent names it with ^^"])]),
      tooltip: "The intents that exist because of this one: the ones that name it on their `^^` line and the ones that serve those, by code file.", children: byFiles(`${base}/served-by`, down) },
  ];
}

/**
 * The rule a line of a file belongs to: the rule whose block in PAL, or whose marked lines in code, hold the line; the
 * narrowest when several do. `path` is the repository path; `null` when no rule holds the line.
 */
export function ruleAt(rules: readonly RuleJson[], path: string, line: number): string | null {
  let found: { slug: string; size: number } | null = null;
  for (const rule of rules) for (const span of [rule.pal, ...rule.places]) {
    if (span.path !== path || line < span.line || line > span.endLine) continue;
    const size = span.endLine - span.line;
    if (!found || size < found.size) found = { slug: rule.slug, size };
  }
  return found?.slug ?? null;
}

/** The first node of a rule or reason with this slug, depth first: what Show in Decisions selects. */
export function nodeOf(nodes: readonly DecisionNode[], slug: string): DecisionNode | undefined {
  for (const node of nodes) {
    if (node.slug === slug && (node.kind === "rule" || node.kind === "reason")) return node;
    const found = nodeOf(node.children ?? [], slug);
    if (found) return found;
  }
  return undefined;
}

/** Each node of a rule or reason (a rule under two reasons is in the tree twice), by slug. */
export function ruleNodes(nodes: readonly DecisionNode[], found = new Map<string, DecisionNode[]>()): Map<string, DecisionNode[]> {
  for (const node of nodes) {
    if (node.slug && (node.kind === "rule" || node.kind === "reason")) found.set(node.slug, [...found.get(node.slug) ?? [], node]);
    ruleNodes(node.children ?? [], found);
  }
  return found;
}

const SLUG = "[a-z][a-z0-9_]*";
const MARKER = new RegExp(`(?:^|[^\\w/-])/?pal-intent:\\s+(${SLUG})(?![a-z0-9_])`);
const PROOF = new RegExp(`(?:^|[^\\w/-])pal-proof:\\s+(${SLUG}/${SLUG}(?:\\s*,\\s*${SLUG}/${SLUG})*)`);
const RULE = new RegExp(`^\\s*!!\\s*\\[(${SLUG})(?=[\\]:])`);
const REASON = /^\s*\^\^\s*\[([^\]]*)\]/;

/** Whether a line holds a marker, a proof tag, or a rule's `!!` or `^^` line: what the editor's menu shows the command on. */
export function holdsRule(text: string, pal: boolean): boolean {
  return pal ? RULE.test(text) || REASON.test(text) : MARKER.test(text) || PROOF.test(text);
}

/**
 * The rule a line names, by the marker grammar: `pal-intent: <slug>`, `pal-proof: <slug>/<case>` (the tag under the
 * cursor when there are several), and in PAL `!! [<slug>]` or `^^ [<slug>, ...]` (the one under the cursor, else the
 * first). `null` when the line names none.
 */
export function slugOnLine(text: string, pal: boolean, character = -1): string | null {
  const pick = (list: string, start: number) => {
    const names = [...list.matchAll(new RegExp(SLUG + (pal ? "" : `/${SLUG}`), "g"))];
    const under = names.find((match) => character >= start + match.index! && character <= start + match.index! + match[0].length);
    return (under ?? names[0])?.[0].split("/")[0] ?? null;
  };
  if (pal) {
    const rule = RULE.exec(text);
    if (rule) return rule[1]!;
    const reason = REASON.exec(text);
    return reason ? pick(reason[1]!, text.indexOf("[") + 1) : null;
  }
  const marker = MARKER.exec(text);
  if (marker) return marker[1]!;
  const proof = PROOF.exec(text);
  return proof ? pick(proof[1]!, proof.index + proof[0].length - proof[1]!.length) : null;
}
