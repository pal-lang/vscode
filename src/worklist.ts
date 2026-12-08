/**
 * The Worklist view's tree, built from `pal/status`: the JSON of
 * `pal-cli status --json`. No `vscode` here, so it is tested under plain Node.
 */
import { savedReport, type ReportPayload, type SavedReport } from "./saved-report.js";
import { type Expect, itemKind, itemOpens, placeText as rangeText, ruleRow, type RowKind, ROW_TITLES } from "./places.js";
import { pathOfFileId } from "./project.js";
import { type ClosedItem, type HumanItem, resolveScope } from "./record.js";

/** The fields of `status --json` the view reads. */
export interface StatusJson {
  implement: WorkItem[];
  report?: ReportPayload;
  changeGroups?: ChangeGroup[];
  codeEvidence?: EvidenceRow[];
  proposedDecisions?: EvidenceRow[];
  counts?: { implement: number; review: number; proposed: number };
  errors: unknown[];
  warnings: unknown[];
  problems?: string[];
}

export interface WorkItem {
  kind: string;
  reason?: string;
  code_ref: string;
  pal?: { file: string; line: number | null; decl: string };
  code?: { file: string; symbol: string | null; range: [number, number] | null };
  stage?: { text: string };
  intent?: { slug: string };
  proof_case?: { id: string };
  action: string;

}

/** Where an item opens: repository paths and 1-based lines. */
export interface Place {
  path: string;
  line: number;
  end?: number;
  endLine?: number;
  column?: number;
  endColumn?: number;
}

export interface WorkNode {
  label: string;
  itemId?: string;
  reference?: boolean;
  active?: boolean;
  description?: string;
  tooltip?: string;
  children?: WorkNode[];
  collapsed?: boolean;
  decisionKey?: string;
  /** The PAL command a row continues with, run by "Run next step". */
  next?: string;
  /** A plain-language hand-off for the agent, copied by "Copy for agent". */
  brief?: string;
  /** The scope approval starts from, when the row is started from. */
  scope?: string;
  /** Who may close the item: the agent, or a human decision. */
  closableBy?: "agent" | "human" | null;
  pal?: Place;
  code?: Place;
  previousPal?: Place;
  previousCode?: Place;
  /** What a click opens (places.ts): the rule, a marker, a routine, a test, ... */
  rowKind?: RowKind;
  /** The narrower subject inside the code range, 1-based: the marker line inside a routine. */
  focus?: number;
  /** What the code side's subject line holds: checked before revealing, since places are from the last save. */
  expect?: Expect;
  /** On a group: the report's bucket kind (`human-decision`, `agent`, `blocked`, `implementation`, ...). */
  group?: string;
  /** On a group: the open items its label counts. */
  count?: number;
  /** On a row that is the human's to answer (a code item, not wording): what recording it needs. */
  humanItem?: HumanItem;
  /** On a rule's row: every item of it that is the human's to answer, recorded together from the rule. */
  humanItems?: HumanItem[];
  /** On a rule's row: it holds wording waiting for the human's agreement. */
  wording?: boolean;
  /** Who closes it: on an open row, on a rule's row (the rows it holds in its group) and on a group. */
  owner?: Owner;
  /** What the row names: a routine, a marker's routine, a case, a stage. */
  routine?: string;
  /** The condition as the code has it now, when the CLI says it (`now \`ON\``). */
  condition?: string;
  /** In the grouping by changed code: a changed place, with the rules that reach it as its rows. */
  changedPlace?: boolean;
  /** On a rule's row: the rule's slug, so the Decisions view can show it. */
  slug?: string;
}

/**
 * The context value a row's menus match: `pal.decisionProposal` (wording to agree), `pal.humanItem` (a code item the
 * human answers), or a rule's row as `pal.root` with `.runnable` (a next step), `.human` (items the human answers)
 * and `.wording` (wording to agree) appended, so `when` clauses match each with a regular expression.
 */
export function contextValue(node: WorkNode): string | undefined {
  if (node.decisionKey) return "pal.decisionProposal";
  if (node.humanItem) return "pal.humanItem";
  if (node.changedPlace) return node.humanItems?.length ? "pal.changedPlace" : undefined;
  if (!node.brief) return undefined;
  return ["pal.root", ...(node.next ? ["runnable"] : []), ...(node.humanItems?.length ? ["human"] : []), ...(node.wording ? ["wording"] : []),
    ...(node.slug ? ["rule"] : [])].join(".");
}

interface ChangeGroup {
  title: string;
  next: string;
  current: { pal: Place | null; code: Place | null };
  previous: { pal: Place | null; code: Place | null };
  children: { id: string; kind: string; title: string; current: Place | null; previous: Place | null; selectionId: string | null; ref: string | null }[];
}

interface EvidenceRow {
  id?: string;
  category?: string;
  key: string;
  label?: string;
  wording?: string;
  before?: { wording?: string } | null;
  after?: { wording?: string } | null;
  pal?: Place;
  code?: Place;
}

export function header(status: StatusJson): string {
  return status.counts ? "As of the last save" : "PAL could not read this project";
}

/** Who closes an open row: the developer, the agent, or implementation work that comes before any check. */
export type Owner = "human" | "agent" | "implement";

/** Group names in plain words, by the report's bucket kind, in the order the Worklist shows them. */
export const GROUPS: Record<string, string> = {
  "human-decision": "For you",
  agent: "The agent closes",
  implementation: "To implement",
  blocked: "Blocked until the code and PAL agree",
};
const ORDER = Object.keys(GROUPS);
const OWNER_OF_GROUP: Record<string, Owner> = { "human-decision": "human", agent: "agent", implementation: "implement", blocked: "implement" };

/** What a row is, in plain words, before what it names. */
export const ROW_KINDS: Record<string, string> = {
  wording: "Wording to agree", governed: "Changed code", dependency: "Helper changed", marker: "Marker", test: "Test",
  stage: "Stage", boundary: "Boundary", change: "Relationship", candidate: "Possible place", first: "First check",
};
/** The report's reason for a rule asked about again because a decision it serves was reworded; it names that decision. */
const SERVES_REWORDED = /^An intent this one serves was reworded\b.*?\bnew words of \[([a-z][a-z0-9_]*)\]/;
/** The report's reason for code PAL has no earlier reading of: nothing changed, it is checked for the first time. */
const FIRST_CHECK = "No previous code assessment";
const KIND_OF_ITEM: Record<string, string> = {
  evidence: "governed", dependency: "dependency", proof: "test", wording: "wording", marker: "marker", stage: "stage",
  boundary: "boundary", change: "change", candidate: "candidate",
};
const KIND_OF_CODE: Record<string, string> = {
  "Governed code": "governed", "Dependency impact": "dependency", "Stage evidence": "stage", "Proof tests": "test",
};

/** A rule's state, as its old label carried it (`edited, markers aligned`), in plain words: the tooltip's first line. */
const STATES: Record<string, string> = {
  "aligned-change": "The code under this rule was edited; its markers still match.",
  "retained-mismatch": "The code and this rule no longer agree.",
  reconnected: "The code under this rule moved; its markers still match.",
  "detached-mismatch": "The code and this rule no longer agree, and the code it was in is gone.",
  "detached-unknown": "The code this rule was in is gone.",
  removal: "This rule and the code under it were removed.",
  "human-review": "The agent asked you to look at this.",
};

type ReportItem = SavedReport["items"][number];
type ReportRoot = SavedReport["roots"][number];

const implementing = (item: Pick<ReportItem, "category" | "kind">) =>
  item.category === "Implementation" || item.kind === "diagnostic" || item.kind === "implementation";

/** Who closes an open item, by the report's `closableBy`; implementation work has none. `null`: not open, or not said. */
function ownerOf(item: ReportItem): Owner | null {
  if (!item.active) return null;
  if (item.closableBy === "human" || item.closableBy === "agent") return item.closableBy;
  return item.closableBy === null || implementing(item) ? "implement" : null;
}

/** A rule's words, when the root is a rule's and the report gives them. */
function ruleWords(root: ReportRoot): string | null {
  return root.primitive.kind === "intent" && root.slug && root.text ? root.text : null;
}

/** Markdown text with the characters that would format it escaped; `code spans` are kept. */
export function md(text: string): string {
  return text.split(/(`[^`]*`)/).map((part, index) => index % 2 ? part : part.replace(/[\\*_[\]<>#|]/g, "\\$&")).join("");
}

/** A row's parts: what it is in plain words, what it names, and the facts short enough for its label. */
export function rowParts(item: Pick<ReportItem, "kind" | "category" | "label"> & { reason?: string }, slug: string | null): { kind: string | null; name: string | null; facts: string[] } {
  const found = /outside its marker, same routine/.test(item.label) ? "governed"
    : item.kind === "code" ? KIND_OF_CODE[item.category] : KIND_OF_ITEM[item.kind];
  // Code read for the first time is not "changed": the report's reason says there is nothing earlier to compare with.
  const kindKey = item.reason === FIRST_CHECK && (found === "governed" || found === "dependency") ? "first" : found;
  const kind = kindKey ? ROW_KINDS[kindKey]! : item.kind === "code" ? item.category : null;
  // Under its own rule the row does not repeat the rule: `[slug] name · ...`, `[slug] · ...`, `slug/case`.
  const own = slug !== null;
  const unnamed = own && (item.label === `[${slug}]` || item.label.startsWith(`[${slug}] · `));
  const body = !own ? item.label : unnamed ? item.label.slice(slug.length + 5)
    : item.label.startsWith(`[${slug}] `) ? item.label.slice(slug.length + 3)
      : item.label.startsWith(`${slug}/`) ? item.label.slice(slug.length + 1) : item.label;
  const parts = body.split(" · ").filter(Boolean);
  const name = unnamed || !parts.length ? null : parts.shift()!;
  // The condition as it is now, and how much there is to read; the rest of the CLI's words go to the tooltip whole.
  const now = parts.map((part) => /\bnow `.+?`(?:, \.\.\.)?(?=: what | \(|$)/.exec(part)?.[0]).find(Boolean);
  const facts = [...(now ? [now] : []), ...parts.filter((part) => /^\d+ lines? to read$/.test(part)),
    ...(parts.some((part) => part.startsWith("referred to the human")) ? ["the agent asks you"] : [])];
  return { kind, name, facts };
}

/** A row's label: what it is in plain words, then what it names, then the condition as it is now when there is one. */
export function rowLabel(item: Pick<ReportItem, "kind" | "category" | "label"> & { reason?: string }, slug: string | null): string {
  if (item.kind === "diagnostic") return item.label.replace(/^[EW]\d{3} · /, "");
  // Its own words did not change: the question is whether it still holds under the decision that did.
  const reworded = item.kind === "wording" && item.reason ? SERVES_REWORDED.exec(item.reason)?.[1] : null;
  if (reworded) return `Still holds under the new [${reworded}]?`;
  if (implementing(item)) return item.label.replace(/^[\w-]+ · /, "");
  const { kind, name, facts } = rowParts(item, slug);
  const label = [kind, name, ...facts].filter(Boolean).join(" · ");
  return kind || name ? label : item.label;
}

/** A short hand-off an agent can act on: the decision, the affected code, what changed and the command to continue. */
export function agentBrief(title: string, trigger: string, decision: string | null, rows: readonly WorkNode[], next: string | null): string {
  const where = (place: Place) => `${place.path}:${place.line}${(place.endLine ?? place.end ?? place.line) > place.line ? `-${place.endLine ?? place.end}` : ""}`;
  const seen = new Set<string>();
  const files = rows.flatMap((row) => [row.code, row.pal].flatMap((place) => {
    if (!place || seen.has(where(place))) return [];
    seen.add(where(place));
    return [`- ${where(place)}  (${row.label})`];
  }));
  return [
    `PAL: ${title}`,
    ...(decision ? [`Decision: ${decision}`] : []),
    `What changed: ${trigger}`,
    ...(files.length ? ["Affected code:", ...files] : []),
    ...(next ? [`Continue with: ${next}`] : []),
    "Read the code critically, keep the decision, and report in terms of the code and its behavior.",
  ].join("\n");
}

/** Commands as a tooltip shows them: in a code block. */
const commandBlock = (commands: readonly string[]) => commands.length ? [`\`\`\`\n${commands.join("\n")}\n\`\`\``] : [];

function canonicalTree(status: StatusJson, report: SavedReport): WorkNode[] {
  const items = new Map(report.items.map((item) => [item.id, item]));
  const primaryRoot = new Map(report.roots.flatMap((root) => root.primary.map((id) => [id, root] as const)));
  const placeText = (place: Place) => `${place.path}:${place.line}`;
  const nameOf = (root: ReportRoot) => ruleWords(root) ?? root.primitive.label;
  // What one answer on a row also closes, and leaves for the agent, as the report names them (`closesWith`,
  // `toAgent`): each by its rule's words and its place, found by its id in the same report.
  const bySelection = new Map(report.items.flatMap((item) => item.selectionId ? [[item.selectionId, item] as const] : []));
  const closedItem = (selectionId: string): ClosedItem => {
    const item = bySelection.get(selectionId);
    const root = item && primaryRoot.get(item.id);
    const at = item?.current.code ?? item?.current.pal;
    return { selectionId, ...(root?.text ? { rule: root.text } : {}), ...(root?.slug ? { slug: root.slug } : {}), ...(at ? { place: rangeText(at) } : {}) };
  };
  const nodeOf = (item: ReportItem, reference = false): WorkNode => {
    // A row opens what it is about: its rule's block, and the marker, routine, helper or test it names (places.ts).
    const owner = primaryRoot.get(item.id);
    const slug = owner?.slug ?? null;
    const opens = itemOpens(item, slug, owner?.navigation?.code);
    const loc = opens.code ?? opens.pal;
    const proposal = !reference && item.kind === "wording" &&
      status.proposedDecisions?.find((row) => row.id === item.selectionId?.slice(2));
    // A diagnostic's code (`E204`) goes before its place, not in the label.
    const diagnostic = item.kind === "diagnostic" ? /^([EW]\d{3})(?: · |$)/.exec(item.label)?.[1] ?? null : null;
    const description = loc ? `${diagnostic ? `${diagnostic} · ` : ""}${opens.kind === "previous" ? "Previous location · " : ""}${rangeText(loc)}` : diagnostic ?? undefined;
    const label = reference ? `Also affects ${owner ? owner.slug ?? nameOf(owner) : item.label}` : rowLabel(item, slug);
    // The human's own code item: recorded with the scope the report's resolve command names (decision 2 of the group).
    const scope = owner && (owner.nextActions.map(({ argv }) => resolveScope(argv)).find(Boolean) ?? (slug ? `!${slug}` : owner.location?.path));
    const humanItem: HumanItem | null = !reference && !proposal && item.active && item.closableBy === "human" && item.kind !== "wording" &&
      item.select && item.selectionId && scope ? { select: item.select, selectionId: item.selectionId, scope, ...(slug ? { slug } : {}),
        ...(owner?.text ? { rule: owner.text } : {}), label, reason: item.reason,
        ...(loc && opens.kind !== "previous" ? { place: rangeText(loc) } : {}),
        ...(item.closesWith?.length ? { alsoCloses: item.closesWith.map(closedItem) } : {}),
        ...(item.toAgent?.length ? { toAgent: item.toAgent.map(closedItem) } : {}) } : null;
    const words = owner && ruleWords(owner);
    const parts = rowParts(item, slug);
    const routine = !reference ? parts.name : null;
    const condition = parts.facts.find((fact) => fact.startsWith("now `"));
    return { label,
      itemId: item.id, reference, active: !reference && item.active, closableBy: reference ? null : item.closableBy ?? null,
      ...(!reference && ownerOf(item) ? { owner: ownerOf(item)! } : {}),
      ...(description ? { description } : {}),
      tooltip: [...(words ? [`**${md(words)}** \`[${slug}]\``] : []), ...(opens.kind === "other" ? [] : [md(opens.title)]),
        ...(reference ? [] : [md(item.label)]), ...(item.reason && item.reason !== item.label ? [md(item.reason)] : []),
        ...(loc ? [md(rangeText(loc))] : []), ...(item.select && !reference ? [`Select: \`${item.select}\``] : []),
        ...commandBlock(item.nextActions.map(({ display }) => display))].join("\n\n"),
      ...(routine && itemKind(item) !== "other" ? { routine } : {}), ...(condition && !reference ? { condition } : {}),
      ...(proposal ? { decisionKey: proposal.key } : {}),
      ...(humanItem ? { humanItem } : {}),
      ...(opens.pal ? { pal: opens.pal } : {}), ...(opens.code ? { code: opens.code } : {}),
      ...(item.previous.pal ? { previousPal: item.previous.pal } : {}),
      ...(item.previous.code ? { previousCode: item.previous.code } : {}),
      rowKind: opens.kind, ...(opens.focus ? { focus: opens.focus } : {}), ...(opens.expect ? { expect: opens.expect } : {}) };
  };

  // Each open row is under who closes it: a rule with rows for the developer, the agent and implementation work is
  // shown once in each of those groups, with that group's rows. Implementation work of a rule whose other rows the
  // agent closes blocks them: it is "Blocked until the code and PAL agree"; otherwise "To implement". Markers, tests
  // and references stay with the rule's first copy. So each group's number counts what it lists, and the numbers are
  // the report's own `activeCounts`.
  const copies = new Map<string, { root: ReportRoot; rows: ReportItem[]; main: boolean; owner: Owner | null }[]>();
  const kinds: string[] = [...ORDER];
  for (const bucket of report.buckets) {
    if (!kinds.includes(bucket.kind)) kinds.push(bucket.kind);
    for (const id of bucket.roots) {
      const root = report.roots.find((candidate) => candidate.id === id);
      if (!root) continue;
      const primary = root.primary.flatMap((key) => items.get(key) ?? []);
      const blocks = primary.some((item) => ownerOf(item) === "agent");
      const home = (item: ReportItem): string | null => {
        const owner = ownerOf(item);
        return owner === "human" ? "human-decision" : owner === "agent" ? "agent" : owner === "implement" ? blocks ? "blocked" : "implementation" : null;
      };
      const used = new Set(primary.map(home).filter((kind): kind is string => kind !== null));
      const main = ["human-decision", "blocked", "implementation", "agent"].find((kind) => used.has(kind)) ?? bucket.kind;
      const rows = new Map<string, ReportItem[]>([[main, []]]);
      for (const item of primary) {
        const kind = home(item) ?? main;
        rows.set(kind, [...rows.get(kind) ?? [], item]);
      }
      for (const [kind, held] of rows) {
        copies.set(kind, [...copies.get(kind) ?? [], { root, rows: held, main: kind === main, owner: OWNER_OF_GROUP[kind] ?? null }]);
      }
    }
  }
  const result: WorkNode[] = [];
  let expandedBlocking = false;
  for (const kind of kinds) {
    const children = (copies.get(kind) ?? []).map(({ root, rows, main, owner }): WorkNode => {
      const references = main ? root.references.flatMap((key) => items.get(key) ?? []) : [];
      const blocking = rows.some((item) => item.kind === "diagnostic" && /^E[01]/.test(item.category));
      const collapsed = !blocking || expandedBlocking;
      if (blocking) expandedBlocking = true;
      const leaves = [...rows.map((item) => nodeOf(item)), ...references.map((item) => nodeOf(item, true))];
      const first = leaves.find((item) => item.active && (item.pal || item.code));
      const pal = root.navigation?.pal ?? first?.pal ?? leaves.find((item) => item.pal)?.pal;
      const code = root.navigation?.code ?? first?.code ?? leaves.find((item) => item.code)?.code;
      const mapped = root.navigation?.code;
      const marker = mapped ? `${root.primitive.kind === "intent" ? "Marker" : "Code"} ${rangeText(mapped)}` : null;
      const where = [root.location && placeText(root.location), marker].filter(Boolean).join(" → ");
      const slug = root.slug;
      const words = ruleWords(root);
      if (main && root.primitive.kind === "intent" && mapped && !root.primary.some((key) => {
        const item = items.get(key);
        return item?.kind === "marker" && item.current.code?.path === mapped.path && item.current.code.line === mapped.line;
      })) {
        leaves.unshift({ label: ROW_KINDS.marker!, description: rangeText(mapped),
          tooltip: [...(words ? [`**${md(words)}** \`[${slug}]\``] : []), md(ROW_TITLES.marker), md(where)].join("\n\n"),
          reference: true, active: false, ...(root.navigation?.pal ? { pal: root.navigation.pal } : {}), code: mapped,
          rowKind: "marker", ...(slug ? { expect: { marker: slug } } : {}) });
      }
      const rule = ruleRow(root.primitive.label, root.primitive.kind === "intent" && !!mapped, slug ?? null);
      const next = root.nextActions[0]?.display ?? null;
      const scope = slug ? `!${slug}` : root.location?.path;
      const humanItems = leaves.flatMap(({ humanItem }) => humanItem ? [humanItem] : []);
      const state = STATES[root.case];
      const waits = owner === "agent" && copies.get("blocked")?.some((copy) => copy.root === root)
        ? ["The agent closes these once the work under Blocked until the code and PAL agree is done."] : [];
      // A rule is named by its slug, the name its markers carry; its words are the tooltip's first line and in PAL.
      return { label: words && slug ? slug : root.primitive.label, collapsed, ...(owner ? { owner } : {}), ...(words && slug ? { slug } : {}),
        ...(next ? { next } : {}), ...(scope ? { scope } : {}),
        ...(humanItems.length ? { humanItems } : {}), ...(leaves.some(({ decisionKey }) => decisionKey) ? { wording: true } : {}),
        brief: agentBrief(root.primitive.label, root.trigger, root.text ?? null, leaves.filter(({ active }) => active), next),
        ...(words ? { description: root.location ? placeText(root.location) : marker ?? "" }
          : where ? { description: marker ?? where } : {}),
        tooltip: [...(state ? [md(state)] : []), words ? `**${md(words)}** \`[${slug}]\`` : `**${md(root.primitive.label)}**`,
          ...(rule.kind === "rule" ? [md(rule.title)] : []), ...(where ? [md(where)] : []), md(root.trigger), ...waits.map(md),
          ...commandBlock(root.nextActions.map(({ display }) => display))].join("\n\n"),
        ...(pal ? { pal } : {}), ...(code ? { code } : {}),
        rowKind: rule.kind, ...(rule.expect && code === mapped ? { expect: rule.expect } : {}),
        children: leaves };
    });
    if (!children.length) continue;
    const count = openOf(children).size;
    result.push({ label: `${GROUPS[kind] ?? report.buckets.find((bucket) => bucket.kind === kind)?.title ?? kind} (${count})`, group: kind, count,
      ...(OWNER_OF_GROUP[kind] ? { owner: OWNER_OF_GROUP[kind] } : {}), children, ...(kind === "agent" ? { collapsed: true } : {}) });
  }
  if (!result.length) result.push({ label: "Nothing to do: the saved code honours PAL" });
  return result;
}

/** The open items under some rows, by their report ids: what a group's number counts, once each. */
function openOf(nodes: readonly WorkNode[], found = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.active && node.itemId) found.add(node.itemId);
    if (node.children) openOf(node.children, found);
  }
  return found;
}

/**
 * The tree with "For you" grouped by changed code: each changed place once (its routine, `file:line-end`, how many
 * rules reach it), the rules under it, each being the same row as in the grouping by rule. Rows with no current
 * code place (wording, a place that is gone) stay under their rule. The other groups are unchanged.
 */
export function byChangedCode(tree: readonly WorkNode[]): WorkNode[] {
  return tree.map((group) => {
    if (group.group !== "human-decision" || !group.children) return group;
    const children: WorkNode[] = [];
    const places = new Map<string, WorkNode & { children: WorkNode[] }>();
    for (const root of group.children) {
      const rest: WorkNode[] = [];
      for (const row of root.children ?? []) {
        const item = row.humanItem;
        if (!item || !row.code || row.rowKind === "previous") {
          rest.push(row);
          continue;
        }
        const key = rangeText(row.code);
        let place = places.get(key);
        if (!place) {
          place = { label: "", changedPlace: true, owner: "human", code: row.code, rowKind: row.rowKind!,
            ...(row.focus ? { focus: row.focus } : {}), ...(row.expect ? { expect: row.expect } : {}), children: [] };
          places.set(key, place);
          children.push(place);
        }
        if (!place.routine && row.routine) place.routine = row.routine;
        place.children.push({ ...row, label: item.slug ?? item.rule ?? row.label, description: row.condition ?? row.label });
      }
      if (rest.some(({ active }) => active)) {
        const humanItems = rest.flatMap(({ humanItem }) => humanItem ? [humanItem] : []);
        const { humanItems: _all, ...kept } = root;
        children.push({ ...kept, ...(humanItems.length ? { humanItems } : {}), children: rest });
      }
    }
    for (const [key, place] of places) {
      const n = place.children.length;
      const first = place.children[0]!;
      place.label = place.routine ?? first.humanItem!.label.split(" · ")[0]!;
      place.description = `${key} · ${n} ${n === 1 ? "rule reaches it" : "rules reach it"}`;
      // One Record here answers for every rule under it: one resolve, every --select, the whole project's scope.
      place.humanItems = place.children.map(({ humanItem }) => ({ ...humanItem!, scope: "." }));
      place.tooltip = [`**${md(place.label)}** changed`, md(key), md(first.humanItem!.label),
        `${n === 1 ? "The rule" : `The ${n} rules`} under it:`, place.children.map(({ label, humanItem }) =>
          `- \`[${md(label)}]\`${humanItem?.rule ? ` ${md(humanItem.rule)}` : ""}`).join("\n"),
        "One Record here answers for all of them."].join("\n\n");
    }
    return { ...group, children };
  });
}

/** A row's icon and its theme colour: whose it is when it is open, a dim icon of what it is when it is only shown. */
export interface Look { icon: string; color: string }

const OWNER_LOOK: Record<Owner, Look> = {
  human: { icon: "account", color: "list.warningForeground" },
  agent: { icon: "hubot", color: "descriptionForeground" },
  implement: { icon: "error", color: "list.errorForeground" },
};

/** How a row looks (group README section 5): every view that shows these rows uses this. */
export function look(node: WorkNode): Look | undefined {
  if (node.group) {
    const owner = OWNER_OF_GROUP[node.group];
    return owner ? OWNER_LOOK[owner] : undefined;
  }
  if (node.owner && (node.active || node.children?.length)) return OWNER_LOOK[node.owner];
  if (node.itemId || node.rowKind) {
    return { icon: node.rowKind === "marker" ? "tag" : node.rowKind === "test" ? "beaker" : "symbol-method", color: "descriptionForeground" };
  }
  return undefined;
}

/**
 * The files that hold something for the developer: each file with an open row of "For you" (its code place or its PAL
 * place), with the report ids of those rows. Files with only the agent's rows are not listed.
 */
export function waitingFiles(nodes: readonly WorkNode[]): Map<string, Set<string>> {
  const files = new Map<string, Set<string>>();
  const walk = (rows: readonly WorkNode[]) => {
    for (const row of rows) {
      if (row.active && row.itemId && row.owner === "human") {
        for (const place of [row.pal, row.code]) if (place) files.set(place.path, (files.get(place.path) ?? new Set()).add(row.itemId));
      }
      if (row.children) walk(row.children);
    }
  };
  walk(nodes.filter(({ group }) => group === "human-decision"));
  return files;
}

/**
 * A file mark's badge: the letter P, for PAL, with the count in its tooltip. A number would read as Problems' count
 * beside it ("2, 4"); a letter, as Git's M and U, says whose mark it is.
 */
export const MARK_BADGE = "P";
/** A file mark's colour: one neither Problems (warning, error) nor Git's decorations use in the default themes. */
export const MARK_COLOR = "charts.purple";
/** A file mark's tooltip. */
export function markTooltip(count: number): string {
  return `PAL: ${count} waiting for you`;
}

/** A rule as the nesting reads it from `decisions --json`: its words, its block and the rules it names as its reasons. */
export interface RuleLink { slug: string; text: string; reasons: string[]; pal: { path: string; line: number; endLine: number } }

/**
 * "For you" with each rule's row under the row of the rule it serves (`^^`), at any depth: a reworded decision and the
 * rules PAL asks about again because of it read as one change, not as rows side by side. A row goes under its nearest
 * reason that has a row of its own in the group; with none it stays at the top. Under each row of such a nest, the
 * rules that serve it and have nothing open are listed too, dimmed and not counted, so the whole tree below the change
 * is in sight. A row with rows nested under it starts with their number, "(6)". Nothing is added or dropped from what
 * is open: the group's number is unchanged.
 */
export function nestByReason(tree: readonly WorkNode[], rules: readonly RuleLink[], flat = false): WorkNode[] {
  const bySlug = new Map(rules.map((rule) => [rule.slug, rule]));
  const under = new Map<string, RuleLink[]>();
  for (const rule of rules) for (const slug of rule.reasons) if (bySlug.has(slug) && slug !== rule.slug) under.set(slug, [...under.get(slug) ?? [], rule]);
  return tree.map((group) => {
    if (group.group !== "human-decision" || !group.children) return group;
    const rows = new Map<string, WorkNode>();
    for (const row of group.children) if (row.slug && !rows.has(row.slug)) rows.set(row.slug, row);
    // The nearest reason with a row of its own, breadth first up the `^^` lines.
    const above = (slug: string): string | null => {
      const seen = new Set([slug]);
      let level = [slug];
      while (level.length) {
        const next: string[] = [];
        for (const one of level) for (const reason of bySlug.get(one)?.reasons ?? []) {
          if (seen.has(reason)) continue;
          seen.add(reason);
          if (rows.has(reason)) return reason;
          next.push(reason);
        }
        level = next;
      }
      return null;
    };
    const nested = new Map<string, WorkNode[]>();
    const tops: WorkNode[] = [];
    for (const row of group.children) {
      const parent = row.slug && rows.get(row.slug) === row ? above(row.slug) : null;
      if (parent) nested.set(parent, [...nested.get(parent) ?? [], row]);
      else tops.push(row);
    }
    if (!nested.size) return group;
    if (flat) {
      // Flat: every row stays at the top, side by side; under each, the rules that serve it at any depth, shown only
      // (the ones that wait have their own row in the list), and the number of those that wait first.
      const shown = (slug: string, path: ReadonlySet<string>): WorkNode[] => (under.get(slug) ?? []).flatMap((rule): WorkNode[] => {
        if (path.has(rule.slug)) return [];
        const below = shown(rule.slug, new Set([...path, rule.slug]));
        const waits = rows.has(rule.slug);
        return [{ label: rule.slug, description: waits ? "waits too, in its own row" : "nothing open", slug: rule.slug, rowKind: "rule", collapsed: true,
          pal: { path: rule.pal.path, line: rule.pal.line, endLine: rule.pal.endLine },
          tooltip: [`**${md(rule.text || rule.slug)}** \`[${rule.slug}]\``, md(`Serves [${slug}]. ${waits ? "It waits for you too: it has its own row in this list." : "Nothing is open on it."}`)].join("\n\n"),
          ...(below.length ? { children: below } : {}) }];
      });
      const waiting = (slug: string, seen = new Set([slug])): number => (under.get(slug) ?? []).reduce((sum, rule) => {
        if (seen.has(rule.slug)) return sum;
        seen.add(rule.slug);
        return sum + (rows.has(rule.slug) ? 1 : 0) + waiting(rule.slug, seen);
      }, 0);
      return { ...group, children: group.children.map((row) => {
        if (!row.slug || rows.get(row.slug) !== row) return row;
        const below = shown(row.slug, new Set([row.slug]));
        if (!below.length) return row;
        const n = waiting(row.slug);
        return { ...row, ...(n ? { label: `(${n}) ${row.label}`, description: [`${n} under it ${n === 1 ? "waits" : "wait"} too`, row.description].filter(Boolean).join(" · ") } : {}),
          children: [...row.children ?? [], ...below] };
      }) };
    }
    // The rules that serve a rule and have no row: shown, not asked.
    const quiet = (slug: string, path: ReadonlySet<string>): WorkNode[] => (under.get(slug) ?? []).flatMap((rule): WorkNode[] => {
      if (rows.has(rule.slug) || path.has(rule.slug)) return [];
      const below = quiet(rule.slug, new Set([...path, rule.slug]));
      return [{ label: rule.slug, description: "nothing open", slug: rule.slug, rowKind: "rule", collapsed: true,
        pal: { path: rule.pal.path, line: rule.pal.line, endLine: rule.pal.endLine },
        tooltip: [`**${md(rule.text || rule.slug)}** \`[${rule.slug}]\``, md(`Serves [${slug}]. Nothing is open on it: PAL asks again only about the rules that name a reworded decision themselves.`)].join("\n\n"),
        ...(below.length ? { children: below } : {}) }];
    });
    const count = (row: WorkNode): number => (nested.get(row.slug!) ?? []).reduce((sum, child) => sum + 1 + count(child), 0);
    const build = (row: WorkNode, top: boolean): WorkNode => {
      const held = row.slug ? nested.get(row.slug) ?? [] : [];
      const inNest = !top || held.length > 0;
      if (!row.slug || !inNest) return row;
      const n = count(row);
      const also = n ? `${n} under it ${n === 1 ? "waits" : "wait"} too` : null;
      return { ...row, ...(held.length ? { collapsed: false } : {}), ...(n ? { label: `(${n}) ${row.label}` } : {}),
        ...(also ? { description: [also, row.description].filter(Boolean).join(" · "),
          tooltip: [row.tooltip, md(`${n === 1 ? "The rule" : `The ${n} rules`} under it ${n === 1 ? "serves" : "serve"} it and ${n === 1 ? "is" : "are"} open because of it: one change.`)].filter(Boolean).join("\n\n") } : {}),
        children: [...row.children ?? [], ...held.map((child) => build(child, false)), ...quiet(row.slug, new Set([row.slug]))] };
    };
    return { ...group, children: tops.map((row) => build(row, true)) };
  });
}

/** Whether two or more rules hold an open item that is the developer's: only then can one be under another. */
export function needsRules(status: StatusJson): boolean {
  const report = savedReport(status.report);
  if (!report) return false;
  const human = new Set(report.items.filter((item) => item.active && item.closableBy === "human").map(({ id }) => id));
  return report.roots.filter((root) => root.slug && root.primary.some((id) => human.has(id))).length >= 2;
}

/** How "For you" is grouped: by rule (the report's starting points), or by the changed code the rules reach. */
export type Grouping = "rule" | "code";

export function worklistTree(status: StatusJson, sources: ReadonlyMap<string, string>, grouping: Grouping = "rule", rules: readonly RuleLink[] = []): WorkNode[] {
  const report = savedReport(status.report);
  // By rule: one tree, each rule's row under the row of the rule it serves. By changed code: the rows side by side
  // (code items under their changed place), each with the rules that serve it listed beneath.
  if (report) return grouping === "code" ? nestByReason(byChangedCode(canonicalTree(status, report)), rules, true) : nestByReason(canonicalTree(status, report), rules);
  const groups: WorkNode[] = status.report ? [{ label: "PAL report version unavailable. Showing legacy worklist." }] : [];
  if (status.implement.length) {
    groups.push({ label: `IMPLEMENT (${status.implement.length})`, group: "implementation", count: status.implement.length, children: status.implement.map((item) => itemNode(item, sources)) });
  }
  const review = [
    ...(status.codeEvidence ?? []).map((row) => ({ row, category: row.category ?? "Code evidence" })),
    ...(status.proposedDecisions ?? []).map((row) => ({
      row, category: row.wording === "needs-human-review" ? "Human review requested" : "Decision wording", decisionKey: row.key,
    })),
  ];
  const grouped = new Set<string>();
  const startingPoints = (status.changeGroups ?? []).map((change): WorkNode => {
    const pal = change.current.pal ?? change.previous.pal;
    const code = change.current.code ?? change.previous.code;
    return {
      label: change.title,
      collapsed: true,
      tooltip: change.next,
      ...(pal ? { pal } : {}),
      ...(code ? { code } : {}),
      ...(!change.current.code && change.previous.code ? { description: "Previous code location" } : {}),
      children: change.children.map((child) => {
        const decision = child.kind === "wording" && child.ref
          ? status.proposedDecisions?.find((row) => row.key === child.ref) : undefined;
        if (decision) grouped.add(decision.key);
        const evidence = status.codeEvidence?.find((row) => row.id === child.selectionId);
        if (evidence) grouped.add(evidence.key);
        const pointsToPal = child.kind === "wording" || child.kind === "implementation";
        const targetPal = decision?.pal ?? evidence?.pal ?? (pointsToPal ? child.current ?? pal : pal);
        const targetCode = decision?.code ?? evidence?.code ?? (pointsToPal ? code : child.current ?? child.previous);
        return {
          label: child.title,
          ...(decision ? { decisionKey: decision.key, description: decision.label ?? decision.key } :
            !child.current && child.previous ? { description: "Previous location" } : {}),
          ...(targetPal ? { pal: targetPal } : {}),
          ...(targetCode ? { code: targetCode } : {}),
        };
      }),
    };
  });
  const remaining = review.filter(({ row }) => !grouped.has(row.key));
  if (startingPoints.length || remaining.length) groups.push({
    label: `REVIEW (${startingPoints.length + remaining.length})`, group: "review", count: startingPoints.length + remaining.length,
    children: [...startingPoints, ...remaining.map(({ row, category, ...action }) => ({
      label: category,
      description: row.label ?? row.key,
      tooltip: [row.before?.wording, row.after?.wording].filter(Boolean).join("\n\n"),
      ...(row.pal ? { pal: row.pal } : {}),
      ...(row.code ? { code: row.code } : {}),
      ...action,
    }))],
  });
  for (const [label, items] of [["ERRORS", status.errors], ["WARNINGS", status.warnings]] as const) {
    if (!items.length) continue;
    groups.push({ label: `${label} (${items.length})`, children: items.map((item) => {
      const { code, message, file, line } = item as { code: string; message: string; file?: string; line?: number };
      const path = file && pathOfFileId(file, sources);
      return { label: code, tooltip: message, ...(path ? { pal: { path, line: line ?? 1 } } : {}) };
    }) });
  }
  return groups;
}

/** What is open, by who closes it: the numbers the tree's group labels show. */
export interface OpenCounts {
  /** For you: the human's decisions. */
  human: number;
  /** The agent closes. */
  agent: number;
  /** To implement, or blocked until the code and PAL agree. */
  implement: number;
}

/** The open items of a tree from `worklistTree`, summed from its groups' own counts. */
export function openCounts(nodes: readonly WorkNode[]): OpenCounts {
  const counts: OpenCounts = { human: 0, agent: 0, implement: 0 };
  for (const { group, count } of nodes) {
    if (group === undefined || count === undefined) continue;
    counts[group === "human-decision" ? "human" : group === "blocked" || group === "implementation" ? "implement" : "agent"] += count;
  }
  return counts;
}

/** What the status bar item shows. */
export type BarState =
  | { kind: "loading" }
  | { kind: "failed" | "mismatch"; why: string }
  | { kind: "ok"; projects: readonly { name: string; counts: OpenCounts }[] };

export interface Bar { text: string; tooltip: string; warning: boolean }

/** The status bar item's text and tooltip: codicons and numbers on the bar, the same in words in the tooltip. */
export function statusBar(state: BarState): Bar {
  if (state.kind === "loading") return { text: "$(sync~spin) PAL", tooltip: "PAL is reading the project", warning: false };
  if (state.kind !== "ok") return { text: "$(warning) PAL", tooltip: state.why, warning: true };
  const total = state.projects.reduce((sum, { counts }) => ({ human: sum.human + counts.human, agent: sum.agent + counts.agent,
    implement: sum.implement + counts.implement }), { human: 0, agent: 0, implement: 0 });
  if (!total.human && !total.agent && !total.implement) return { text: "$(pass) PAL", tooltip: "The saved code honours PAL", warning: false };
  const words = ({ human, agent, implement }: OpenCounts) =>
    [`${human} for you`, `${agent} the agent closes`, ...(implement ? [`${implement} to implement or blocked`] : [])].join(", ");
  return {
    text: [`$(account) ${total.human}`, `$(hubot) ${total.agent}`, ...(total.implement ? [`$(error) ${total.implement}`] : [])].join("  "),
    tooltip: state.projects.length === 1 ? words(total) : state.projects.map(({ name, counts }) => `${name}: ${words(counts)}`).join("\n"),
    warning: false,
  };
}

export function itemNode(item: WorkItem, sources: ReadonlyMap<string, string>): WorkNode {
  const node: WorkNode = { label: item.kind, description: what(item), tooltip: [item.reason ? `${item.kind} (${item.reason})` : item.kind, item.action].join("\n") };
  if (item.pal) node.pal = { path: item.pal.file, line: item.pal.line ?? 1 };
  const codePath = item.code ? pathOfFileId(item.code.file, sources) : null;
  if (item.code && codePath !== null) node.code = item.code.range ? { path: codePath, line: item.code.range[0], end: item.code.range[1] } : { path: codePath, line: 1 };
  return node;
}

/** What the item is about, as the Worklist shows it: `::verify_email in CheckoutService.submit_order`, `same_error/invalid_email`. */
function what(item: WorkItem): string {
  const owner = shortName(item.code?.symbol ?? item.pal?.decl ?? null);
  if (item.kind === "dependency_impact") return owner ?? "";
  if (item.stage) return owner ? `${item.stage.text} in ${owner}` : item.stage.text;
  if (item.proof_case) return item.proof_case.id;
  if (item.intent) return `[${item.intent.slug}]`;
  return owner ?? item.pal?.file ?? item.code?.file ?? "";
}

/** The part of an ID after its module: `@backend/checkout/service::CheckoutService.submit_order` is `CheckoutService.submit_order`. */
function shortName(id: string | null): string | null {
  if (!id) return null;
  const at = id.lastIndexOf("::");
  return at < 0 ? null : id.slice(at + 2);
}
