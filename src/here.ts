/**
 * The PAL Here view's tree, for the line under the cursor: from `pal/context` (`pal-cli context <file>:<line> --json`),
 * each rule with its own rows as the Decisions view shows them (`pal/decisions`), and the Worklist rows whose place lies
 * here. Facts are the commands'; this module orders them by the cursor's line and names them in plain words. No
 * `vscode` here, so it is tested under plain Node.
 */
import { type DecisionNode, type Doubts, type Look, type RuleJson, ruleLook, ruleRows, slugOnLine, stateWords } from "./decisions.js";
import { categoryOf, doubtsByRule, type NoteJson, noteRow, notesIn } from "./notes.js";
import type { Expect } from "./places.js";
import { pathOfFileId } from "./project.js";
import type { Owner, Place } from "./worklist.js";

/** A rule of `context --json`'s `intents[]`. */
export interface ContextIntent {
  slug: string;
  /** Where PAL declares it: `local` or `span` in a declaration, `module` for its file, `package`, `source`, `workspace`. */
  level: string;
  text: string;
  /** The declaration it is written in, by qualified name; `null` for a file-level or inherited rule. */
  owner: string | null;
  enforcement_points: { file: string; range: [number, number] }[];
  proof_cases: { id: string; text: string | null; tests: { id: string; file: string }[] }[];
}

interface RefSymbol { id: string; match: string; sites: { file: string; line: number; kind?: string; match: string }[] }
interface RefSide { total: number; files: { file: string; symbols: RefSymbol[] }[] }

/** The fields of `context --json` the view reads. */
export interface ContextJson {
  target?: { id: string; file: string; line: number | null };
  pal?: { file: string; line: number; text: string; decl: string | null; declarations?: { text: string }[] } | null;
  intents?: ContextIntent[];
  flows?: { owner: string | null; text: string; file: string | null;
    stages: { text: string; state: string; reason?: string; range?: [number, number] | null; fill?: [number, number] | null; you_are_here?: boolean }[] }[];
  used_by?: { file: string; line: number; decl: string }[];
  refs?: { up: RefSide; down: RefSide } | null;
  code?: { file: string; range: [number, number] | null } | null;
  unmarked_raises?: { file: string; total: number; items: { line: number; text: string; guard?: string }[] };
  relies_on?: { slug: string; text: string; via: string[]; file: string; line: number }[];
  code_users?: { items: { file: string; line: number; rules: string[] }[] };
  notes?: { items: { category?: string; tags: string[]; text: string; file: string; line: number }[]; omitted: number };
  ungoverned?: string | null;
  problems?: string[];
}

/** A row of the view. `row` is the Worklist row an "Open here" line shows. */
export interface HereNode<R = unknown> {
  id: string;
  kind: string;
  label: string;
  description?: string;
  /** Markdown. */
  tooltip?: string;
  slug?: string;
  look?: Look;
  children?: HereNode<R>[];
  /** Shown expanded at first; otherwise collapsed when it has children. */
  expanded?: boolean;
  pal?: Place;
  code?: Place;
  expect?: Expect;
  row?: R;
}

/** A Worklist row whose place may lie here: who closes it and its place, by repository path. */
export interface OpenRow<R> { row: R; label: string; owner: Owner; place: Place }

export interface HereInput<R> {
  /** `pal/context`'s answer; `null` when no PAL project reads the file. */
  context: ContextJson | null;
  /** `decisions --json`'s rules, for each rule's words, states and rows; empty when not known. */
  rules: readonly RuleJson[];
  /** The cursor's file, by repository path, and its line, 1-based, with that line's text. */
  path: string;
  line: number;
  text: string;
  /** The file is a PAL file. */
  pal: boolean;
  /** Each source alias with its path, from `pal.toml`. */
  sources: ReadonlyMap<string, string>;
  open?: readonly OpenRow<R>[];
  /**
   * The project's notes, as the Notes view loaded them (`pal/notes`): the Notes section lists those whose line lies in
   * the routine under the cursor, and a rule's tooltip names its doubts. Without them, the notes `context` names.
   */
  notes?: readonly NoteJson[];
}

export interface HereTree<R> {
  nodes: HereNode<R>[];
  /** The routine's name, the rule's slug or the file's name. */
  description: string;
  /**
   * The lines of the cursor's file this answer holds for: a move inside them asks nothing. In a routine with markers, the
   * marker span of the asked line or that line alone (whether a line is outside every marker is the CLI's word for the
   * asked line); otherwise the routine or the rule's block. `null`: every move asks.
   */
  range: [number, number] | null;
}

/** How many callers and callees a section lists before "n more". */
export const SHOWN_REFS = 12;
export const NOT_MAPPED = "PAL does not map this file";
export const RAISES_TOOLTIP = "A refusal no rule's marker covers: a rule to map, or a check of no business weight.";
const OWNER_WORDS: Record<Owner, string> = { human: "for you", agent: "the agent closes", implement: "to implement" };
const OWNER_LOOKS: Record<Owner, Look> = {
  human: { icon: "account", color: "list.warningForeground" },
  agent: { icon: "hubot", color: "descriptionForeground" },
  implement: { icon: "error", color: "list.errorForeground" },
};
const STAGE_LOOKS: Record<string, Look> = {
  implemented: { icon: "pass", color: "testing.iconPassed" },
  pending: { icon: "warning", color: "list.warningForeground" },
  fill: { icon: "ellipsis", color: "descriptionForeground" },
};
const DIM = (icon: string): Look => ({ icon, color: "descriptionForeground" });
const WIDE: Record<string, string> = { module: "Whole file", package: "Whole package", workspace: "Whole project" };

const md = (text: string) => text.replace(/[\\*_[\]<>#|`]/g, "\\$&");
/** Text in a Markdown code span: shown as written. */
const literal = (text: string) => `\`${text.replace(/`/g, "'")}\``;
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const lines = ([start, end]: readonly [number, number]) => start === end ? `${start}` : `${start}-${end}`;
/** `normalize_email` from `@backend/auth/register::normalize_email`, `CheckoutService.submit_order` from `...::CheckoutService.submit_order#anchor`. */
const shortName = (id: string) => id.includes("::") ? id.slice(id.lastIndexOf("::") + 2).replace(/#.*$/, "") : `top-level code of ${base(id.replace(/#.*$/, ""))}`;

/** The routine a target names, by its qualified name; `null` for a rule, a file or top-level code. */
export function routineOf(context: ContextJson): string | null {
  const id = context.target?.id ?? "";
  return !id.startsWith("!") && id.includes("::") ? shortName(id) : null;
}

/** The PAL view's tree for a line. */
export function hereTree<R>(input: HereInput<R>): HereTree<R> {
  const { context, path, line, sources } = input;
  if (!context || context.problems?.length || !context.target) {
    return { nodes: [{ id: "none", kind: "none", label: NOT_MAPPED, tooltip: context?.problems?.map(md).join("\n\n") ?? "No PAL project reads this file." }],
      description: base(path), range: null };
  }
  const repo = (file: string) => pathOfFileId(file, sources) ?? file;
  const bySlug = new Map(input.rules.map((rule) => [rule.slug, rule]));
  const doubts: Doubts = input.notes ? doubtsByRule(input.notes, sources) : new Map();
  const target = context.target;
  const ruleTarget = target.id.startsWith("!") ? target.id.slice(1) : null;
  const routine = routineOf(context);
  const code = context.code && context.code.range ? { path: repo(context.code.file), range: context.code.range } : null;
  const palBlock = context.pal ? { path: context.pal.file, line: context.pal.line, endLine: context.pal.line + context.pal.text.split("\n").length - 1 } : null;
  // The lines the answer is about (the routine, the rule's block), and the lines it may be drawn again for without asking.
  const about = answerRange(context, bySlug, path, code, palBlock);
  const range = about && ruleTarget === null && code && code.path === path ? governedRange(context, about, line, path, repo) : about;
  const sections: HereNode<R>[] = [];
  const section = (id: string, label: string, children: HereNode<R>[], tooltip?: string) => {
    if (children.length) sections.push({ id, kind: "section", label, expanded: true, children, ...(tooltip ? { tooltip } : {}) });
  };

  // Where: the routine and its PAL.
  const where: HereNode<R>[] = [];
  if (ruleTarget === null && code) {
    where.push(routine
      ? { id: "where/routine", kind: "where", label: routine, description: `${base(code.path)}:${lines(code.range)}`, look: DIM("symbol-method"),
        tooltip: `The routine under the cursor: ${literal(`${code.path}:${lines(code.range)}`)}`, code: { path: code.path, line: code.range[0], endLine: code.range[1] } }
      : { id: "where/routine", kind: "where", label: "Top-level code", description: `${base(code.path)}:${lines(code.range)}`, look: DIM("symbol-file"),
        tooltip: "A line outside every routine of this file.", code: { path: code.path, line: code.range[0], endLine: code.range[1] } });
  } else if (ruleTarget === null && target.line === null && context.code) {
    const covered = repo(context.code.file);
    where.push({ id: "where/covers", kind: "where", label: `Covers ${base(covered)}`, description: covered, look: DIM("file-code"), code: { path: covered, line: 1 } });
  }
  const head = context.pal?.text.split("\n")[0]?.trim() ?? "";
  if (context.pal && (context.pal.decl || ruleTarget)) {
    where.push({ id: "where/pal", kind: "pal", label: `PAL: ${head}`, description: `${base(context.pal.file)}:${context.pal.line}`, look: DIM("file-code"),
      tooltip: `The PAL of this routine, at ${literal(`${context.pal.file}:${context.pal.line}`)}`, pal: palBlock! });
  } else if (context.pal && routine) {
    const declared = context.pal.declarations?.map(({ text }) => text) ?? [];
    where.push({ id: "where/pal", kind: "pal", label: "No PAL for this routine", description: base(context.pal.file), look: DIM("file-code"),
      tooltip: [`This file's PAL is ${literal(context.pal.file)}.`, ...(declared.length ? [`It declares ${declared.map((text) => `${literal(text)}`).join(", ")}.`] : [])].join(" "),
      pal: { path: context.pal.file, line: 1 } });
  } else if (context.pal && ruleTarget === null && target.line !== null) {
    where.push({ id: "where/pal", kind: "pal", label: `PAL: ${base(context.pal.file)}`, description: "this file's PAL", look: DIM("file-code"), pal: { path: context.pal.file, line: 1 } });
  } else if (!context.pal && !input.pal) {
    where.push({ id: "where/pal", kind: "pal", label: "No PAL file covers this code", look: DIM("file-code") });
  }
  if (context.ungoverned) where.push({ id: "where/gap", kind: "gap", label: "No marker covers this line", look: DIM("info"), tooltip: md(context.ungoverned) });
  section("where", "Where", where);

  // Rules here: on this line, in this routine, from its class; then the file's, the source's and the project's.
  const named = slugOnLine(input.text, input.pal);
  const inFile = (point: { file: string }) => repo(point.file) === path;
  const placeOf = (intent: ContextIntent): string => {
    const points = intent.enforcement_points.filter(inFile);
    if (intent.slug === named || intent.slug === ruleTarget || points.some(({ range: [start, end] }) => start <= line && line <= end)) return "on this line";
    if (code && points.some(({ range: [start, end] }) => start <= code.range[1] && end >= code.range[0])) return "in this routine";
    if ((intent.level === "local" || intent.level === "span") && intent.owner) return intent.owner === routine ? "in this routine" : `from ${intent.owner}`;
    return WIDE[intent.level] ?? `Whole ${/^@([^/]+)\//.exec(target.file)?.[1] ?? intent.level}`;
  };
  const ruleNode = (intent: ContextIntent, at: string, id: string): HereNode<R> => {
    const rule = bySlug.get(intent.slug);
    if (!rule) return { id, kind: "rule", slug: intent.slug, label: intent.text || `[${intent.slug}]`,
      description: [`[${intent.slug}]`, ...(at.startsWith("Whole ") ? [] : [at])].join(" · "), look: DIM("law"),
      tooltip: `**${md(intent.text)}** \`[${intent.slug}]\`` };
    const { rows, tooltip } = ruleRows(rule, id, bySlug, doubts);
    const first = rule.places[0];
    // A rule listed under its level's row does not repeat the level.
    return { id, kind: "rule", slug: rule.slug, label: rule.text || `[${rule.slug}]`, description: [`[${rule.slug}]`, ...(at.startsWith("Whole ") ? [] : [at]), ...stateWords(rule)].join(" · "),
      look: ruleLook(rule), tooltip: `${tooltip}\n\n${md(at.replace(/^Whole /, "For the whole "))}`, children: rows.map((row) => fromDecision<R>(row)),
      pal: { path: rule.pal.path, line: rule.pal.line, endLine: rule.pal.endLine },
      ...(first ? { code: { path: first.path, line: first.line, endLine: first.endLine }, expect: { marker: rule.slug } } : {}) };
  };
  const order = ["on this line", "in this routine"];
  const rank = (at: string) => order.includes(at) ? order.indexOf(at) : order.length;
  const placed = (context.intents ?? []).map((intent) => ({ intent, at: placeOf(intent) }));
  const near = placed.filter(({ at }) => !at.startsWith("Whole ")).sort((a, b) => rank(a.at) - rank(b.at));
  const wide = new Map<string, ContextIntent[]>();
  for (const { intent, at } of placed) if (at.startsWith("Whole ")) wide.set(at, [...wide.get(at) ?? [], intent]);
  const rules: HereNode<R>[] = near.map(({ intent, at }) => ruleNode(intent, at, `rules/${intent.slug}`));
  for (const [at, intents] of wide) {
    rules.push({ id: `rules/${at}`, kind: "group", label: `${at} (${intents.length})`, look: DIM("law"),
      tooltip: `Rules written for ${md(at.replace(/^Whole /, "the whole ").toLowerCase())}: they apply here too.`,
      children: intents.map((intent) => ruleNode(intent, at, `rules/${at}/${intent.slug}`)) });
  }
  section("rules", `Rules here (${placed.length})`, rules);

  // Open here: the Worklist rows whose place lies in these lines, with whose they are.
  const holds = (place: Place) => about ? place.path === path && place.line <= about[1] && Math.max(place.line, place.endLine ?? place.end ?? place.line) >= about[0]
    : place.path === path && place.line === line;
  const open = (input.open ?? []).filter(({ place }) => holds(place));
  section("work", `Open here (${open.length})`, open.map(({ row, label, owner }, index) => ({
    id: `work/${index}`, kind: "work", label, description: OWNER_WORDS[owner], look: OWNER_LOOKS[owner], row,
    tooltip: `${md(label)}\n\n${md(OWNER_WORDS[owner])}: shows it in the Worklist.` })));

  // Refuses without a rule.
  const raised = context.unmarked_raises;
  if (raised) {
    const file = repo(raised.file);
    const rows: HereNode<R>[] = raised.items.map(({ line: at, text, guard }) => ({ id: `raises/${at}`, kind: "raise", label: `line ${at}: ${text}`,
      ...(guard ? { description: `when ${guard}` } : {}), look: DIM("circle-slash"), tooltip: RAISES_TOOLTIP, code: { path: file, line: at } }));
    if (raised.total > raised.items.length) rows.push(more(`raises/more`, raised.total - raised.items.length, `pal-cli context ${file}:${line}`));
    section("raises", `Refuses without a rule (${raised.total})`, rows, RAISES_TOOLTIP);
  }

  // Used by and Relies on: the direct callers and callees, certain matches first, each opening its site.
  const users = new Map((context.code_users?.items ?? []).map(({ file, line: at, rules: slugs }) => [`${repo(file)}:${at}`, slugs]));
  const refRows = (side: RefSide | undefined, kind: "user" | "callee"): HereNode<R>[] => {
    if (!side) return [];
    const symbols = side.files.flatMap(({ symbols: listed }) => listed).sort((a, b) => Number(a.match !== "certain") - Number(b.match !== "certain"));
    const shown = symbols.slice(0, SHOWN_REFS).map((symbol, index): HereNode<R> => {
      const site = symbol.sites[0];
      const file = site ? repo(site.file) : null;
      const slugs = kind === "user" && file && site ? users.get(`${file}:${site.line}`) ?? [] : [];
      const relied = kind === "callee" ? (context.relies_on ?? []).filter(({ via }) => via[0] === symbol.id) : [];
      const facts = [...(site && file ? [`${kind === "callee" ? site.kind === "call" ? "called at " : "at " : ""}${base(file)}:${site.line}`] : []), ...(symbol.match === "certain" ? [] : ["by name only"]),
        ...[...slugs, ...relied.map(({ slug }) => slug)].map((slug) => `[${slug}]`)];
      return { id: `${kind}/${index}`, kind, label: shortName(symbol.id), description: facts.join(" · "), look: DIM(kind === "user" ? "call-incoming" : "call-outgoing"),
        tooltip: [`${literal(symbol.id)}`, ...(symbol.match === "certain" ? [] : ["Matched by its name only: the receiver was not resolved."]),
          ...(slugs.length ? [`Rules marked there: ${slugs.map((slug) => `\`[${slug}]\``).join(", ")}`] : [])].join("\n\n"),
        ...(site && file ? { code: { path: file, line: site.line } } : {}),
        ...(relied.length ? { expanded: true, children: relied.map((rule) => reliedNode<R>(rule, `${kind}/${index}/${rule.slug}`, repo, bySlug)) } : {}) };
    });
    const rest = side.total - shown.length;
    return rest > 0 ? [...shown, more(`${kind}/more`, rest, `pal-cli refs ${target.id}${kind === "user" ? " --up 30" : ""}`)] : shown;
  };
  section("used", `Used by (${context.refs?.up.total ?? 0})`, refRows(context.refs?.up, "user"), "The code that calls or names this routine: static references only.");
  const callees = refRows(context.refs?.down, "callee");
  const listed = new Set((context.refs?.down.files ?? []).flatMap(({ symbols }) => symbols.slice(0, SHOWN_REFS).map(({ id }) => id)));
  const deeper = (context.relies_on ?? []).filter(({ via }) => !listed.has(via[0] ?? ""))
    .map((rule) => reliedNode<R>(rule, `relied/${rule.slug}`, repo, bySlug, `via ${rule.via.map(shortName).join(" -> ")}`));
  section("relies", `Relies on (${context.refs?.down.total ?? callees.length})`, [...callees, ...deeper],
    "The code this routine calls, and the rules marked in it: this code relies on them.");

  // Flows: the flows this routine is a stage of, and its own stages with their state.
  const flows: HereNode<R>[] = (context.used_by ?? []).map(({ file, line: at, decl }, index) => ({ id: `flows/of/${index}`, kind: "stageOf",
    label: `Stage of ${decl}`, description: `${base(file)}:${at}`, look: DIM("type-hierarchy-super"), pal: { path: file, line: at },
    tooltip: `A PAL flow of ${literal(decl)} runs this as a stage, at ${literal(`${file}:${at}`)}.` }));
  (context.flows ?? []).forEach((flow, index) => {
    const file = flow.file ? repo(flow.file) : null;
    flows.push({ id: `flows/${index}`, kind: "flow", label: flow.text, ...(flow.owner ? { description: `in ${flow.owner}` } : {}), look: DIM("arrow-right"),
      expanded: true, ...(palBlock ? { pal: palBlock } : {}), children: flow.stages.map((stage, at): HereNode<R> => {
        const shown = stage.text === "..." ? stage.fill : stage.range;
        const state = stage.state === "implemented" ? "in the code" : stage.state === "pending" ? `not in the code yet${stage.reason ? ` (${stage.reason.replace(/_/g, " ")})` : ""}`
          : stage.state === "fill" ? "left open" : stage.state;
        return { id: `flows/${index}/${at}`, kind: "stage", label: stage.text,
          description: [...(stage.you_are_here ? ["here"] : []), state, ...(shown && file ? [`${base(file)}:${lines(shown)}`] : [])].join(" · "),
          look: STAGE_LOOKS[stage.state] ?? DIM("question"), ...(shown && file ? { code: { path: file, line: shown[0], endLine: shown[1] } } : {}) };
      }) });
  });
  section("flows", `Flows (${flows.length})`, flows);

  // Notes left in the code here: from the project's list, those in the routine's lines; else the ones context names.
  if (input.notes) {
    const held = about ? notesIn(input.notes, path, about, sources) : [];
    section("notes", `Notes (${held.length})`, held.map((note, index) => {
      const row = noteRow(note, `notes/${index}`, sources);
      return { ...row, description: [categoryOf(note), row.description!, ...note.tags.map((tag) => `#${tag}`)].join(" · ") };
    }));
  }
  const notes = input.notes ? undefined : context.notes;
  if (notes?.items.length) {
    const rows: HereNode<R>[] = notes.items.map((note, index) => ({ id: `notes/${index}`, kind: "note", label: note.text,
      description: [note.category ?? "note", `${base(repo(note.file))}:${note.line}`, ...note.tags.map((tag) => `#${tag}`)].join(" · "),
      look: DIM(note.category === "security" || note.category === "vulnerability" ? "shield" : "note"), code: { path: repo(note.file), line: note.line } }));
    if (notes.omitted) rows.push(more("notes/more", notes.omitted, "pal-cli note <tag>"));
    section("notes", `Notes (${notes.items.length + notes.omitted})`, rows);
  }

  return { nodes: sections, description: ruleTarget ? `[${ruleTarget}]` : routine ?? base(code?.path ?? path), range };
}

/** The lines of the cursor's file an answer holds for: the routine's code, or in PAL the rule's or the routine's block. */
function answerRange(context: ContextJson, bySlug: ReadonlyMap<string, RuleJson>, path: string, code: { path: string; range: [number, number] } | null,
  palBlock: Place | null): [number, number] | null {
  const ruleTarget = context.target?.id.startsWith("!") ? context.target.id.slice(1) : null;
  if (ruleTarget) {
    const rule = bySlug.get(ruleTarget);
    return rule && rule.pal.path === path ? [rule.pal.line, rule.pal.endLine] : null;
  }
  if (code && code.path === path) return code.range;
  if (palBlock && palBlock.path === path && context.pal?.decl) return [palBlock.line, palBlock.endLine ?? palBlock.line];
  return null;
}

/**
 * The lines of a routine an answer speaks for. Whether a line is outside every marker (`ungoverned`) is the CLI's word
 * for the asked line only, so in a routine with markers the answer holds for the marker span the asked line lies in, or
 * for that line alone; a move past it asks again. A routine with no marker reads the same on every line.
 */
function governedRange(context: ContextJson, routine: [number, number], line: number, path: string, repo: (file: string) => string): [number, number] {
  const spans = (context.intents ?? []).flatMap((intent) => intent.enforcement_points)
    .filter((point) => repo(point.file) === path && point.range[0] <= routine[1] && point.range[1] >= routine[0]).map((point) => point.range);
  if (!spans.length) return routine;
  const holding = context.ungoverned ? [] : spans.filter(([start, end]) => start <= line && line <= end);
  if (!holding.length) return [line, line];
  return [Math.max(routine[0], ...holding.map(([start]) => start)), Math.min(routine[1], ...holding.map(([, end]) => end))];
}

/** "n more": the command that lists them all. */
function more<R>(id: string, count: number, command: string): HereNode<R> {
  return { id, kind: "more", label: `${count} more`, description: command, tooltip: `${literal(command)} lists them all.` };
}

/** A rule the code relies on through what it calls: its words, opening where it is marked. */
function reliedNode<R>(rule: { slug: string; text: string; file: string; line: number }, id: string, repo: (file: string) => string,
  bySlug: ReadonlyMap<string, RuleJson>, via?: string): HereNode<R> {
  const known = bySlug.get(rule.slug);
  return { id, kind: "relied", slug: rule.slug, label: known?.text || rule.text || `[${rule.slug}]`,
    description: [`[${rule.slug}]`, ...(via ? [via] : []), ...(known ? stateWords(known) : [])].join(" · "), look: known ? ruleLook(known) : DIM("law"),
    tooltip: `**${md(rule.text)}** \`[${rule.slug}]\`\n\nMarked in code this routine calls: it relies on this rule.`,
    code: { path: repo(rule.file), line: rule.line }, expect: { marker: rule.slug },
    ...(known ? { pal: { path: known.pal.path, line: known.pal.line, endLine: known.pal.endLine } } : {}) };
}

/** A Decisions row (Because of, Marked at, Tests, Open) as a row of this view. */
function fromDecision<R>(node: DecisionNode): HereNode<R> {
  const { rowKind: _kind, children, ...rest } = node;
  return { ...rest, ...(children ? { children: children.map((child) => fromDecision<R>(child)) } : {}) };
}

/** Every row of a tree, depth first. */
export function hereRows<R>(nodes: readonly HereNode<R>[]): HereNode<R>[] {
  return nodes.flatMap((node) => [node, ...hereRows(node.children ?? [])]);
}

/** The rules a tree lists, in its order (each rule once per place it is listed). */
export function hereRules<R>(nodes: readonly HereNode<R>[]): { slug: string; description: string }[] {
  return hereRows(nodes).filter(({ kind }) => kind === "rule").map(({ slug, description }) => ({ slug: slug!, description: description ?? "" }));
}
