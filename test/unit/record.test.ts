import { test } from "node:test";
import assert from "node:assert/strict";
import { sourcePaths } from "../../src/project.js";
import { closingLine, firstSentence, type HumanItem, KEEP_DETAIL, keepArgs, keepPrompt, putBackBrief, refusal, resolveScope, runLine, shellWord } from "../../src/record.js";
import { contextValue, type StatusJson, type WorkNode, worklistTree } from "../../src/worklist.js";

const SOURCES = sourcePaths('[[sources]]\nalias = "app"\npath = "app"\n');
const at = (path: string, line: number, endLine = line) => ({ path, line, column: 1, endLine, endColumn: 1 });
const RULE = at("pal/backend/auth.pal", 2, 3);
const MARKER = at("app/auth.py", 42, 54);
const HELPER = at("app/auth.py", 72, 76);
const action = (kind: string, ...argv: string[]) => ({ kind, argv, display: `pal-cli ${argv.map(shellWord).join(" ")}` });
const RESOLVE = action("assess", "review", "resolve", "!private_db", "--select", "c-helper", "--select", "c-own", "--disposition", "preserved");

const item = (id: string, kind: string, category: string, label: string, closableBy: "agent" | "human" | null, code = HELPER, active = true) => ({
  id, kind, category, label, reason: `${label} changed`, active, informational: !active,
  current: { pal: RULE, code }, previous: { pal: null, code: null },
  selectionId: active && closableBy ? `${kind === "wording" ? "w" : "c"}-${id}-full` : null, select: active && closableBy ? `${kind === "wording" ? "w" : "c"}-${id}` : null,
  nextActions: [], closableBy,
});

/** One rule with a helper item and a routine item for the human, one for the agent, a marker and wording to agree. */
function report(nextActions = [action("inspect", "review", "!private_db", "--details"), RESOLVE], wording = true): StatusJson {
  const items = [
    // One answer on the helper also closes the agent's row and leaves the routine's own item to the agent (the report says so).
    { ...item("helper", "code", "Dependency impact", "[private_db] AuthStore._connect · its conditions changed", "human"), closesWith: ["c-agent-full"], toAgent: ["c-own-full"] },
    item("own", "evidence", "evidence", "[private_db] · condition changed", "human", at("app/auth.py", 40, 70)),
    item("agent", "code", "Governed code", "[private_db] · changed since its last review", "agent", at("app/auth.py", 40, 70)),
    item("marker", "marker", "marker", "AuthStore.__init__", null, MARKER, false),
    ...(wording ? [item("wording", "wording", "Decision wording", "[private_db]", "human", MARKER)] : []),
  ];
  const key = JSON.stringify(["backend", "pal/backend/auth.pal", "@backend/auth.pal::AuthStore", "private_db"]);
  return {
    implement: [], errors: [], warnings: [],
    ...(wording ? { proposedDecisions: [{ id: "wording-full", key, after: { wording: JSON.stringify({ text: "credential files are owner-only" }) } }] } : {}),
    report: {
      version: 1,
      buckets: [{ kind: "human-decision", title: "Needs human decision", roots: ["rule"] }],
      roots: [{ id: "rule", primitive: { kind: "intent", label: "Intent [private_db] · edited, markers aligned" }, case: "aligned-change",
        trigger: "Does the code still do what the rule says?", primary: items.map(({ id }) => id), references: [], location: RULE,
        nextActions, navigation: { pal: RULE, code: MARKER }, slug: "private_db", text: "credential files are owner-only" }],
      items,
    },
  };
}

const rows = (nodes: readonly WorkNode[]): WorkNode[] => nodes.flatMap((node) => [node, ...rows(node.children ?? [])]);

test("a code item the human answers carries what recording it needs; wording and the agent's rows do not", () => {
  const tree = worklistTree(report(), SOURCES);
  const all = rows(tree);
  const helper = all.find(({ itemId }) => itemId === "helper")!;
  assert.deepEqual(helper.humanItem, {
    select: "c-helper", selectionId: "c-helper-full", scope: "!private_db", slug: "private_db", rule: "credential files are owner-only",
    label: "Helper changed · AuthStore._connect",
    reason: "[private_db] AuthStore._connect · its conditions changed changed", place: "app/auth.py:72-76",
    alsoCloses: [{ selectionId: "c-agent-full", rule: "credential files are owner-only", slug: "private_db", place: "app/auth.py:40-70" }],
    toAgent: [{ selectionId: "c-own-full", rule: "credential files are owner-only", slug: "private_db", place: "app/auth.py:40-70" }],
  });
  assert.equal(contextValue(helper), "pal.humanItem");
  const own = all.find(({ itemId }) => itemId === "own")!;
  assert.equal(own.humanItem?.select, "c-own");
  assert.equal(own.humanItem?.place, "app/auth.py:40-70");
  // Wording waits for agreement, not for this answer: its row keeps the approval action.
  const wording = all.find(({ itemId }) => itemId === "wording")!;
  assert.equal(wording.humanItem, undefined);
  assert.equal(contextValue(wording), "pal.decisionProposal");
  // The agent's row and the marker row record nothing from the editor.
  for (const id of ["agent", "marker"]) {
    const node = all.find(({ itemId }) => itemId === id);
    if (node) assert.equal(contextValue(node), undefined, id);
  }
  // The group header and the reference rows have no action either.
  assert.equal(contextValue(tree[0]!), undefined);
});

test("a rule's row holds every human item of it, and its context value says what its menus match", () => {
  const [human] = worklistTree(report(), SOURCES);
  const root = human!.children![0]!;
  assert.deepEqual(root.humanItems?.map(({ select }) => select), ["c-helper", "c-own"]);
  assert.equal(root.wording, true);
  assert.equal(contextValue(root), "pal.root.runnable.human.wording.rule");
  assert.match(contextValue(root)!, /^pal\.root\b.*\.human\b/);
  assert.match(contextValue(root)!, /^pal\.root\b.*\.runnable\b/);
  assert.match(contextValue(root)!, /^pal\.root\b.*\.wording\b/);
  const [plain] = worklistTree(report([], false), SOURCES);
  const only = plain!.children![0]!;
  assert.equal(only.wording, undefined);
  assert.equal(contextValue(only), "pal.root.human.rule");
  assert.doesNotMatch(contextValue(only)!, /\.runnable\b|\.wording\b/);
  assert.equal(contextValue({ label: "Intent [x]", brief: "PAL: x" }), "pal.root");
  // A rule's row (it has words and a slug) also offers Show in Decisions.
  assert.equal(contextValue({ label: "The rule's words", brief: "PAL: x", slug: "x", humanItems: [] }), "pal.root.rule");
});

test("the scope is the one the report's resolve command names, else the rule, else its PAL file", () => {
  const scope = (status: StatusJson) => rows(worklistTree(status, SOURCES)).find(({ itemId }) => itemId === "helper")!.humanItem!.scope;
  assert.equal(scope(report([action("assess", "review", "resolve", "pal/backend/auth.pal", "--select", "c-helper", "--disposition", "preserved")])), "pal/backend/auth.pal");
  assert.equal(scope(report([])), "!private_db");
  const unnamed = report([]);
  const root = (unnamed.report as { roots: { primitive: { label: string }; slug?: string; text?: string }[] }).roots[0]!;
  root.primitive.label = "Routine connect";
  delete root.slug;
  delete root.text;
  assert.equal(scope(unnamed), "pal/backend/auth.pal");
  assert.equal(resolveScope(["review", "resolve", "!a", "--select", "c-1"]), "!a");
  assert.equal(resolveScope(["review", "resolve", "a.py", "b.py", "--select", "c-1"]), null, "two targets: not one scope");
  assert.equal(resolveScope(["review", "!a", "--details"]), null);
  assert.equal(resolveScope(undefined), null);
});

const ITEM: HumanItem = { select: "c-1", selectionId: "c-1-full", scope: "!private_db", slug: "private_db", rule: "credential files are owner-only",
  label: "Helper changed · AuthStore._connect · now `ON`", reason: "Helper code changed", place: "app/auth.py:72-76" };

test("the confirmation lists exactly what the answer closes, each by its rule's words and place, then what it leaves to the agent", () => {
  const alone = keepPrompt([ITEM]);
  assert.equal(alone.message, "Rule: credential files are owner-only");
  assert.equal(alone.detail, `Changed: ${ITEM.label}\nHelper code changed\napp/auth.py:72-76\n\nThis answer closes 1 item:\n- credential files are owner-only [private_db] · app/auth.py:72-76\n\n${KEEP_DETAIL}`);
  assert.deepEqual([alone.closes, alone.toAgent], [["c-1-full"], []]);
  assert.equal(keepPrompt([{ ...ITEM, rule: undefined as never }]).message, "Rule: [private_db]", "no words: the slug");
  const two = keepPrompt([ITEM, { ...ITEM, select: "c-2", selectionId: "c-2-full", label: "Changed code", place: "app/auth.py:40-70" }]);
  assert.equal(two.detail, [`Changed: ${ITEM.label} (app/auth.py:72-76)`, "Changed: Changed code (app/auth.py:40-70)", "", "This answer closes 2 items:",
    "- credential files are owner-only [private_db] · app/auth.py:72-76", "- credential files are owner-only [private_db] · app/auth.py:40-70", "", KEEP_DETAIL].join("\n"));
  // A helper several rules call: the record line is the helper's, so the answer closes its item under each of them.
  const other = (n: number, slug: string, rule: string) => ({ selectionId: `c-${n}-full`, slug, rule, place: "app/auth.py:72-76" });
  const shared = { ...ITEM, alsoCloses: [other(2, "password_hash", "passwords are hashed")], toAgent: [{ selectionId: "c-own-full", slug: "private_db", rule: "credential files are owner-only", place: "app/auth.py:73-74" }] };
  const prompt = keepPrompt([shared]);
  assert.equal(prompt.detail, [`Changed: ${ITEM.label}`, "Helper code changed", "app/auth.py:72-76", "", "This answer closes 2 items:",
    "- credential files are owner-only [private_db] · app/auth.py:72-76", "Also closed, because the same routine is recorded once:", "- passwords are hashed [password_hash] · app/auth.py:72-76",
    "Then the agent's to check, since this answer covers the change that made them yours:", "- credential files are owner-only [private_db] · app/auth.py:73-74", "", KEEP_DETAIL].join("\n"));
  assert.deepEqual([prompt.closes, prompt.toAgent], [["c-1-full", "c-2-full"], ["c-own-full"]]);
  // The changed place, in the grouping by changed code: titled by the place; an item two selected rows close is listed once.
  const place = keepPrompt([{ ...shared, scope: "." }, { ...ITEM, select: "c-2", selectionId: "c-2-full", slug: "password_hash", rule: "passwords are hashed", scope: ".",
    alsoCloses: [{ selectionId: "c-1-full" }], toAgent: shared.toAgent }], { name: "AuthStore._connect", place: "app/auth.py:72-76" });
  assert.equal(place.message, "Changed: AuthStore._connect (app/auth.py:72-76)");
  assert.match(place.detail, /^Helper changed · AuthStore\._connect · now `ON`\n\nThis answer closes 2 items:\n- credential files are owner-only \[private_db\] · app\/auth\.py:72-76\n- passwords are hashed \[password_hash\] · app\/auth\.py:72-76\nThen the agent's to check, [^\n]+\n- credential files are owner-only \[private_db\] · app\/auth\.py:73-74\n\n/);
  assert.doesNotMatch(place.detail, /Also closed/);
  // More than ten: the first ten, then how many more, which the PAL output lists in full.
  const many = keepPrompt([{ ...ITEM, alsoCloses: Array.from({ length: 13 }, (_, n) => other(n + 2, `rule_${n}`, `rule ${n}`)) }]);
  assert.equal(many.detail.split("\n").filter((line) => line.startsWith("- ")).length, 10);
  assert.match(many.detail, /\n\+4 more \(see the PAL output\)\n/);
  assert.equal(many.lines.filter((line) => line.startsWith("- ")).length, 14);
  assert.equal(KEEP_DETAIL, "Records that this code still does what the rule says. If it does not, cancel and hand it to your agent.");
  assert.deepEqual(keepArgs([ITEM, { ...ITEM, select: "c-2" }]), ["review", "resolve", "!private_db", "--select", "c-1", "--select", "c-2", "--disposition", "preserved"]);
});

test("what is said after: the CLI's first line (the PAL output has the rest); a refusal in its own words, and the run it asks for", () => {
  assert.equal(closingLine("Closed 1 code evidence item(s).\nOpen items on [private_db]: 0 for the human, 1 for you\nNext: pal-cli verify '!private_db' --run closes yours once the map agrees.\n"),
    "Closed 1 code evidence item(s).");
  assert.equal(closingLine("Closed 4 item(s):\n  passwords are hashed [password_hash] · Dependency impact · app/auth.py:72\n"), "Closed 4 item(s):");
  const stale = "Current passing evidence is required for the selected tagged proof cases. Not current:\n  private_db/permissions: inputs changed since its last run (app/tests/test_auth.py::test_permissions)\nRun: pal-cli verify '!private_db/permissions' --run\n";
  assert.equal(refusal("", stale), "Current passing evidence is required for the selected tagged proof cases. Not current: private_db/permissions: inputs changed since its last run (app/tests/test_auth.py::test_permissions) Run: pal-cli verify '!private_db/permissions' --run");
  assert.equal(runLine(stale), "pal-cli verify '!private_db/permissions' --run");
  assert.equal(runLine("Invalid or stale review selection: pal-cli review <scope> --details lists the current Select ids.\n"), null);
  assert.equal(refusal("Something\nThe last line says why\n", ""), "The last line says why");
  assert.equal(refusal("", "", "spawn pal-cli ENOENT"), "spawn pal-cli ENOENT");
  assert.equal(firstSentence("Nothing to prepare: every intent in this scope is agreed as worded. Code changed under an agreed intent is not listed here: pal-cli review !private_db lists it.\n"),
    "Nothing to prepare: every intent in this scope is agreed as worded.");
});

test("the hand-off to put the code back names the rule, the place and the check to run; nothing else", () => {
  assert.equal(putBackBrief(ITEM), [
    `PAL: ${ITEM.label}`,
    "Rule: credential files are owner-only",
    "Changed place: app/auth.py:72-76",
    "The owner says this no longer does what the rule says. Restore the behaviour the rule states, then run pal-cli verify '!private_db'.",
  ].join("\n"));
  assert.equal(shellWord("pal/backend/auth.pal"), "pal/backend/auth.pal");
  assert.equal(shellWord("it's"), "'it'\\''s'");
});
