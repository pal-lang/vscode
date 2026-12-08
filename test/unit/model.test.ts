import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { cliCommand } from "../../src/cli.js";
import { findRoot, pathOfFileId, sourcePaths } from "../../src/project.js";
import { decodeTokens, looksOf } from "../../src/tokens.js";
import { header, openCounts, type StatusJson, statusBar, type WorkItem, type WorkNode, worklistTree } from "../../src/worklist.js";

const CONFIG = '[[sources]]\nalias = "backend"\npal = "pal/backend"\npath = "backend/app/"\nlanguage = "python"\n\n[[sources]]\nalias = "web"\npath = "frontend/src"\nlanguage = "typescript"\n';
const SOURCES = sourcePaths(CONFIG);

test("pal.cliPath, else the workspace's node_modules/.bin/pal-cli, else pal-cli on the PATH", () => {
  const bin = join("/work", "node_modules", ".bin", process.platform === "win32" ? "pal-cli.cmd" : "pal-cli");
  assert.equal(cliCommand("/opt/pal-cli", ["/work"], () => true), "/opt/pal-cli");
  assert.equal(cliCommand("pal-cli", ["/other", "/work"], (path) => path === bin), bin);
  assert.equal(cliCommand("  ", ["/work"], () => false), "pal-cli");
  assert.equal(cliCommand("pal-cli", [], () => true), "pal-cli");
});

test("the root is the nearest directory with pal.toml", () => {
  const exists = (path: string) => path === join("/repo", "pal.toml");
  assert.equal(findRoot(join("/repo", "backend", "app"), exists), "/repo");
  assert.equal(findRoot("/repo", exists), "/repo");
  assert.equal(findRoot("/elsewhere", exists), null);
});

test("file IDs become repository paths through pal.toml's sources", () => {
  assert.deepEqual([...SOURCES], [["backend", "backend/app"], ["web", "frontend/src"]]);
  assert.equal(pathOfFileId("@backend/checkout/pricing.py", SOURCES), "backend/app/checkout/pricing.py");
  assert.equal(pathOfFileId("@web/api/client.ts", SOURCES), "frontend/src/api/client.ts");
  assert.equal(pathOfFileId("backend/tests/auth/test_register.py", SOURCES), "backend/tests/auth/test_register.py", "a file outside every source's path");
  assert.equal(pathOfFileId("@nowhere/x.py", SOURCES), null);
  assert.deepEqual([...sourcePaths("not toml [")], []);
});

test("semantic tokens decode with the legend, and the states become looks", () => {
  const legend = { tokenTypes: ["function", "anchor"], tokenModifiers: ["implemented", "pending", "declared", "unresolved", "mapped"] };
  const tokens = decodeTokens([5, 15, 15, 0, 0b10, 0, 16, 12, 1, 0b1, 0, 20, 5, 0, 0b100, 2, 3, 4, 1, 0b1000], legend);
  assert.deepEqual(tokens, [
    { line: 5, character: 15, length: 15, type: "function", modifiers: ["pending"] },
    { line: 5, character: 31, length: 12, type: "anchor", modifiers: ["implemented"] },
    { line: 5, character: 51, length: 5, type: "function", modifiers: ["declared"] },
    { line: 7, character: 3, length: 4, type: "anchor", modifiers: ["unresolved"] },
  ]);
  const looks = looksOf(tokens);
  assert.deepEqual([looks.pending.map((token) => token.character), looks.declared.map((token) => token.character), looks.unresolved.map((token) => token.line)], [[15], [51], [7]]);
});

const ITEM = (fields: Partial<WorkItem>): WorkItem => ({ kind: "unresolved", code_ref: "E202", action: "act", ...fields });

test("the worklist tree mirrors status: groups with counts, each item's kind and subject, and where it opens", () => {
  const status: StatusJson = {
    counts: { implement: 4, review: 1, proposed: 0 },
    implement: [
      ITEM({ kind: "stage_pending", reason: "missing", pal: { file: "pal/backend/checkout/service.pal", line: 4, decl: "@backend/checkout/service.pal::CheckoutService.submit_order" }, code: { file: "@backend/checkout/service.py", symbol: "@backend/checkout/service::CheckoutService.submit_order", range: [2, 7] }, stage: { text: "::verify_email" }, action: "Call verify_email." }),
      ITEM({ kind: "proof_missing", pal: { file: "pal/backend/auth/register.pal", line: 5, decl: "@backend/auth/register.pal::register" }, proof_case: { id: "same_error/invalid_email" } }),
      ITEM({ kind: "intent_unplaced", pal: { file: "pal/backend/auth/register.pal", line: 2, decl: "@backend/auth/register.pal::register" }, intent: { slug: "same_error" } }),
      ITEM({ kind: "decl_missing", pal: { file: "pal/backend/auth/register.pal", line: null, decl: "@backend/auth/register.pal::audit" } }),
    ],
    codeEvidence: [{ key: "evidence", before: null, after: { wording: "Observed" } }],
    errors: [],
    warnings: [],
  };
  assert.equal(header(status), "As of the last save");
  const [implement, review] = worklistTree(status, SOURCES);
  assert.equal(implement!.label, "IMPLEMENT (4)");
  assert.deepEqual(implement!.children!.map((node) => [node.label, node.description]), [
    ["stage_pending", "::verify_email in CheckoutService.submit_order"],
    ["proof_missing", "same_error/invalid_email"],
    ["intent_unplaced", "[same_error]"],
    ["decl_missing", "audit"],
  ]);
  const pending = implement!.children![0]!;
  assert.deepEqual([pending.pal, pending.code, pending.tooltip], [{ path: "pal/backend/checkout/service.pal", line: 4 }, { path: "backend/app/checkout/service.py", line: 2, end: 7 }, "stage_pending (missing)\nCall verify_email."]);
  assert.deepEqual(implement!.children![3]!.pal, { path: "pal/backend/auth/register.pal", line: 1 }, "a declaration the tree no longer has opens its file");
  assert.equal(review!.label, "REVIEW (1)");
  assert.equal(review!.children![0]!.code, undefined, "an alias pal.toml lacks opens nothing");
  assert.deepEqual(worklistTree({ ...status, implement: [], codeEvidence: [] }, SOURCES), []);
});

test("saved decision and code evidence locations remain locally navigable", () => {
  const code = { path: "frontend/src/share.js", line: 3 };
  const pal = { path: "pal/web/share.pal", line: 5 };
  const [review] = worklistTree({
    implement: [], errors: [], warnings: [],
    codeEvidence: [{ key: "helper", code, pal, before: null, after: { wording: "Current" } }],
    proposedDecisions: [{ key: "share", label: "[share]", pal, before: { wording: "Old" }, after: { wording: "New" } }],
  }, SOURCES);
  assert.deepEqual(review?.children?.[0]?.code, code);
  assert.deepEqual(review?.children?.[1]?.pal, pal);
  assert.equal(review?.children?.[1]?.tooltip, "Old\n\nNew");
});

test("canonical worklist presents primary items once and references as navigation-only leaves", () => {
  const place = { path: "pal/web/App.pal", line: 2, column: 3, end: 2, endColumn: 11 };
  const previous = { path: "src/removed.ts", line: 8 };
  const status: StatusJson = {
    implement: [], errors: [{ code: "E402", message: "legacy duplicate" }], warnings: [],
    proposedDecisions: [{ id: "hash", key: "decision" }],
    report: {
      version: 1,
      buckets: [{ kind: "initial", title: "Review", roots: ["a", "b"] }],
      roots: [
        { id: "a", primitive: { kind: "intent", label: "Intent [publish]" }, case: "initial", trigger: "Assess wording",
          primary: ["wording"], references: [], location: place, nextActions: [] },
        { id: "b", primitive: { kind: "intent", label: "Intent [retry]" }, case: "initial", trigger: "Related",
          primary: [], references: ["wording"], location: place, nextActions: [] },
      ],
      items: [{
        id: "wording", kind: "wording", category: "Decision wording", label: "Assess wording",
        reason: "Inspect the precise wording.", active: true, informational: false, current: { pal: place, code: null },
        previous: { pal: null, code: previous }, selectionId: "w-hash", select: "w-0123456789ab", nextActions: [],
      }],
    },
  };
  const tree = worklistTree(status, SOURCES);
  assert.deepEqual(tree.map(({ label }) => label), ["Review (1)"]);
  const [root, other] = tree[0]!.children!;
  const primary = root!.children![0]!;
  const reference = other!.children![0]!;
  assert.equal(primary.itemId, reference.itemId);
  assert.equal(primary.decisionKey, "decision");
  assert.equal(reference.decisionKey, undefined);
  assert.equal(reference.children, undefined);
  assert.match(reference.label, /Also affects Intent \[publish\]/);
  assert.match(primary.description!, /Previous location/);
  assert.deepEqual(primary.pal, place);
  assert.deepEqual(primary.code, previous);
  assert.match(primary.tooltip!, /Select: `w-0123456789ab`/);
});

test("primitive navigation takes precedence over the first dependency child in both report encodings", () => {
  const pal = { path: "pal/app/store.pal", line: 3, column: 1, endLine: 3, endColumn: 1 };
  const marker = { path: "src/store.py", line: 9, column: 1, endLine: 11, endColumn: 21 };
  const helper = { path: "src/store.py", line: 2, column: 1, endLine: 4, endColumn: 21 };
  const status: StatusJson = { implement: [], errors: [], warnings: [], report: {
    version: 1,
    buckets: [{ kind: "initial", title: "Initial", roots: ["root"] }],
    roots: [{ id: "root", primitive: { kind: "intent", label: "Session" }, case: "initial", trigger: "Review", primary: ["dep"], references: [], location: pal, nextActions: [], navigation: { pal, code: marker } }],
    items: [{ id: "dep", kind: "code", category: "Dependency impact", label: "_connect", reason: "Review", active: true, informational: false, current: { pal, code: helper }, previous: { pal: null, code: null }, selectionId: null, select: null, nextActions: [] }],
  } };
  const check = (input: StatusJson) => {
    const node = worklistTree(input, SOURCES)[0]!.children![0]!;
    assert.deepEqual(node.code, marker);
    assert.match(node.description!, /Marker src\/store.py:9-11/);
    assert.match(node.tooltip!, /Marker src\/store.py:9-11/);
    assert.equal(node.children![0]!.label, "Marker");
    assert.equal(node.children![0]!.active, false);
    assert.deepEqual(node.children![0]!.code, marker);
    assert.deepEqual(node.children![1]!.code, helper);
  };
  check(status);
  check({ ...status, report: {
    version: 1, encoding: "string-table",
    strings: ["root", "intent", "Session", "initial", "Review", "pal/app/store.pal", "src/store.py", "dep", "code", "Dependency impact", "_connect", "Initial"],
    roots: [[0, [1, 2], 3, 4, [7], [], [5, 3, 1, 3, 1], [], [[5, 3, 1, 3, 1], [6, 9, 1, 11, 21]]]],
    items: [[7, 8, 9, 10, 4, true, false, [[5, 3, 1, 3, 1], [6, 2, 1, 4, 21]], [null, null], null, null, []]],
    buckets: [[3, 11, [0]]],
  } });
});

test("the human's decisions come first in plain words; the agent's group is collapsed; roots carry a next step and a brief", () => {
  const pal = { path: "pal/app/calc.pal", line: 2, column: 1, endLine: 2, endColumn: 1 };
  const code = { path: "src/calc.py", line: 4, column: 1, endLine: 6, endColumn: 1 };
  const next = [{ display: "pal-cli review '!add' --details" }];
  const item = (id: string, kind: string, category: string, closableBy: "agent" | "human") => ({
    id, kind, category, label: "[add]", reason: "No previous code assessment", active: true, informational: false,
    current: { pal, code }, previous: { pal: null, code: null }, selectionId: `${kind === "wording" ? "w" : "c"}-${id}`, select: null, nextActions: next, closableBy,
  });
  const status: StatusJson = {
    implement: [], errors: [], warnings: [],
    proposedDecisions: [{ id: "wording", key: JSON.stringify(["app", "pal/app/calc.pal", "@app/calc.pal::calc", "add"]), after: { wording: JSON.stringify({ text: "increase the value" }) } }],
    report: {
      version: 1,
      buckets: [{ kind: "human-decision", title: "Needs human decision", roots: ["human"] }, { kind: "agent", title: "Closes on verify", roots: ["agent"] }],
      roots: [
        { id: "human", primitive: { kind: "intent", label: "Intent [add]" }, case: "initial", trigger: "Decision wording changed", primary: ["wording"], references: [], location: pal, nextActions: next,
          slug: "add", text: "increase the value" },
        { id: "agent", primitive: { kind: "intent", label: "Intent [halve]" }, case: "initial", trigger: "Code evidence changed", primary: ["code"], references: [], location: pal, nextActions: [] },
      ],
      items: [item("wording", "wording", "Decision wording", "human"), item("code", "code", "Governed code", "agent")],
    },
  };
  const [human, agent] = worklistTree(status, SOURCES);
  assert.equal(human!.label, "For you (1)");
  assert.equal(human!.collapsed, undefined);
  assert.equal(agent!.label, "The agent closes (1)");
  assert.equal(agent!.collapsed, true);
  const root = human!.children![0]!;
  // A rule by its words; its slug and file are the description; the state its old label carried is the tooltip's.
  assert.equal(root.label, "add");
  assert.equal(root.description, "pal/app/calc.pal:2");
  assert.match(root.tooltip!, /^\*\*increase the value\*\* `\[add\]`/);
  assert.equal(root.next, "pal-cli review '!add' --details");
  assert.equal(root.scope, "!add");
  assert.equal(root.children![0]!.label, "Wording to agree", "the rule's own slug is not repeated under it");
  assert.match(root.brief!, /^PAL: Intent \[add\]\nDecision: increase the value\nWhat changed: Decision wording changed\nAffected code:\n- src\/calc.py:4-6/);
  assert.match(root.brief!, /Continue with: pal-cli review '!add' --details/);
  assert.equal(agent!.children![0]!.next, undefined);
  assert.equal(agent!.children![0]!.label, "Intent [halve]", "a rule the report gives no words for keeps its label");
  assert.equal(agent!.children![0]!.children![0]!.label, "First check · [add]");
});

test("an intent with a human item and agent items lists its agent rows under the agent's group, as pal-cli review does", () => {
  const pal = { path: "pal/app/calc.pal", line: 2, column: 1, endLine: 2, endColumn: 1 };
  const code = { path: "src/calc.py", line: 4, column: 1, endLine: 6, endColumn: 1 };
  const next = [{ display: "pal-cli review '!add' --details" }];
  const item = (id: string, kind: string, category: string, closableBy: "agent" | "human" | null, active = true) => ({
    id, kind, category, label: "[add]", reason: "Changed", active, informational: !active,
    current: { pal, code }, previous: { pal: null, code: null }, selectionId: `c-${id}`, select: null, nextActions: next, closableBy,
  });
  const mixed = { id: "mixed", primitive: { kind: "intent", label: "Intent [add]" }, case: "initial", trigger: "Decision wording changed",
    primary: ["wording", "code", "marker", "note"], references: [] as string[], location: pal, nextActions: next };
  const items = [item("wording", "wording", "Decision wording", "human"), item("code", "code", "Governed code", "agent"),
    item("marker", "marker", "Marker", "agent"), item("note", "change", "Relationship", null, false), item("other", "code", "Governed code", "agent")];
  const tree = (buckets: { kind: string; title: string; roots: string[] }[], extra: typeof mixed[] = []) => worklistTree({
    implement: [], errors: [], warnings: [], report: { version: 1, buckets, roots: [mixed, ...extra], items },
  }, SOURCES);
  const labels = (node: { children?: { label: string }[] }) => node.children!.map(({ label }) => label);

  const [human, agent, ...rest] = tree([{ kind: "human-decision", title: "Needs human decision", roots: ["mixed"] }]);
  assert.equal(rest.length, 0);
  assert.equal(human!.label, "For you (1)");
  assert.deepEqual(labels(human!.children![0]!), ["Wording to agree · [add]", "Relationship · [add]"]);
  assert.equal(agent!.label, "The agent closes (2)");
  assert.equal(agent!.collapsed, true);
  assert.deepEqual(labels(agent!.children![0]!), ["Changed code · [add]", "Marker · [add]"]);
  assert.doesNotMatch(human!.children![0]!.brief!, /Changed code/);

  // With an agent group already present, the mixed intent's agent rows come first in it.
  const other = { ...mixed, id: "other", primitive: { kind: "intent", label: "Intent [halve]" }, primary: ["other"] };
  const [, withAgent] = tree([{ kind: "human-decision", title: "Needs human decision", roots: ["mixed"] },
    { kind: "agent", title: "Closes on verify", roots: ["other"] }], [other]);
  assert.equal(withAgent!.label, "The agent closes (3)");
  assert.deepEqual(labels(withAgent!), ["Intent [add]", "Intent [halve]"]);
});

/** The numbers in the tree's group labels, by who closes them, as a developer reads them. */
const labelCounts = (tree: readonly WorkNode[]) => {
  const counts = { human: 0, agent: 0, implement: 0 };
  for (const { label } of tree) {
    const match = /^(.*) \((\d+)\)$/.exec(label);
    if (!match) continue;
    const owner = /^For you/.test(match[1]!) ? "human" : /^(To implement|Blocked|IMPLEMENT)/.test(match[1]!) ? "implement" : "agent";
    counts[owner] += Number(match[2]);
  }
  return counts;
};

test("every open row is under who closes it, and the group counts are the report's activeCounts, for a mixed report and the legacy one", () => {
  const pal = { path: "pal/app/calc.pal", line: 2, column: 1, endLine: 2, endColumn: 1 };
  const code = { path: "src/calc.py", line: 4, column: 1, endLine: 6, endColumn: 1 };
  const item = (id: string, kind: string, category: string, closableBy: "agent" | "human" | null) => ({
    id, kind, category, label: `[${id}]`, reason: "Changed", active: true, informational: false,
    current: { pal, code }, previous: { pal: null, code: null }, selectionId: `c-${id}`, select: null, nextActions: [], closableBy,
  });
  const root = (id: string, primary: string[]) => ({ id, primitive: { kind: "intent", label: `Intent [${id}]` }, case: "initial",
    trigger: "Changed", primary, references: [] as string[], location: pal, nextActions: [] });
  const status: StatusJson = { implement: [], errors: [], warnings: [], report: {
    version: 1,
    buckets: [{ kind: "human-decision", title: "Needs human decision", roots: ["a", "b"] }, { kind: "agent", title: "Closes on verify", roots: ["c"] },
      { kind: "blocked", title: "Blocked", roots: ["d"] }, { kind: "implementation", title: "Implementation required", roots: ["e"] }],
    roots: [root("a", ["a1"]), root("b", ["b1", "b2"]), root("c", ["c1", "c2", "c3"]), root("d", ["d1", "d2"]), root("e", ["e1"])],
    items: [item("a1", "code", "Governed code", "human"), item("b1", "code", "Dependency impact", "human"), item("b2", "wording", "Decision wording", "human"),
      item("c1", "code", "Governed code", "agent"), item("c2", "marker", "Marker", "agent"), item("c3", "code", "Governed code", "agent"),
      item("d1", "code", "Governed code", "agent"), item("d2", "implementation", "Implementation", null), item("e1", "implementation", "Implementation", null)],
  } };
  const tree = worklistTree(status, SOURCES);
  // The blocked rule's agent row is the agent's; its implementation work is what blocks it.
  assert.deepEqual(tree.map(({ label }) => label), ["For you (3)", "The agent closes (4)", "To implement (1)", "Blocked until the code and PAL agree (1)"]);
  assert.deepEqual(openCounts(tree), { human: 3, agent: 4, implement: 2 });
  assert.deepEqual(openCounts(tree), labelCounts(tree));
  const legacy = worklistTree({ counts: { implement: 1, review: 1, proposed: 0 }, errors: [], warnings: [],
    implement: [ITEM({ kind: "decl_missing", pal: { file: "pal/app/calc.pal", line: 1, decl: "@app/calc.pal::calc" } })],
    codeEvidence: [{ key: "evidence", before: null, after: { wording: "Observed" } }] }, SOURCES);
  assert.deepEqual(openCounts(legacy), { human: 0, agent: 1, implement: 1 });
  assert.deepEqual(openCounts(legacy), labelCounts(legacy));
  assert.deepEqual(openCounts(worklistTree({ implement: [], errors: [], warnings: [], report: { version: 1, buckets: [], roots: [], items: [] } }, SOURCES)), { human: 0, agent: 0, implement: 0 });
});

test("the status bar shows the counts with icons and says them in words", () => {
  const counts = (human: number, agent: number, implement: number) => ({ human, agent, implement });
  assert.deepEqual(statusBar({ kind: "loading" }), { text: "$(sync~spin) PAL", tooltip: "PAL is reading the project", warning: false });
  assert.deepEqual(statusBar({ kind: "ok", projects: [{ name: "todo", counts: counts(0, 0, 0) }] }), { text: "$(pass) PAL", tooltip: "The saved code honours PAL", warning: false });
  assert.deepEqual(statusBar({ kind: "ok", projects: [{ name: "todo", counts: counts(3, 17, 0) }] }), { text: "$(account) 3  $(hubot) 17", tooltip: "3 for you, 17 the agent closes", warning: false });
  assert.deepEqual(statusBar({ kind: "ok", projects: [{ name: "api", counts: counts(1, 0, 1) }, { name: "web", counts: counts(2, 4, 0) }] }),
    { text: "$(account) 3  $(hubot) 4  $(error) 1", tooltip: "api: 1 for you, 0 the agent closes, 1 to implement or blocked\nweb: 2 for you, 4 the agent closes", warning: false });
  assert.deepEqual(statusBar({ kind: "mismatch", why: "pal-cli is newer than this PAL extension. Install the extension from the same build." }),
    { text: "$(warning) PAL", tooltip: "pal-cli is newer than this PAL extension. Install the extension from the same build.", warning: true });
  assert.equal(statusBar({ kind: "failed", why: "PAL could not read this project" }).warning, true);
});
