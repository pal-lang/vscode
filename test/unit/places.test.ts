import { test } from "node:test";
import assert from "node:assert/strict";
import { holds, itemKind, itemOpens, nearestHolding, placeText, ROW_TITLES, ruleRow } from "../../src/places.js";
import { sourcePaths } from "../../src/project.js";
import { md, type StatusJson, type WorkNode, worklistTree } from "../../src/worklist.js";

const SOURCES = sourcePaths('[[sources]]\nalias = "app"\npath = "src"\n');
const at = (path: string, line: number, endLine = line) => ({ path, line, column: 1, endLine, endColumn: 1 });
const RULE = at("pal/app/auth.pal", 2, 3);
const MARKER = at("app/auth.py", 42, 54);
const none = { pal: null, code: null };
const item = (kind: string, category: string, label: string, code: ReturnType<typeof at> | null, pal = RULE) =>
  ({ kind, category, label, current: { pal, code }, previous: none });

test("each row kind opens what it names, and says so first in its tooltip", () => {
  const marker = itemOpens(item("marker", "marker", "AuthStore.__init__", MARKER), "private_db", MARKER);
  assert.deepEqual(marker, { kind: "marker", pal: RULE, code: MARKER, expect: { marker: "private_db" }, title: "Marker and governed lines" });

  // The routine that changed: the cursor and a stronger shade go to the marker line when it lies inside.
  const routine = at("app/auth.py", 40, 70);
  const governed = itemOpens(item("evidence", "evidence", "[private_db] · changed since its last review", routine), "private_db", MARKER);
  assert.deepEqual(governed, { kind: "governed", pal: RULE, code: routine, focus: 42, expect: { marker: "private_db" }, title: ROW_TITLES.governed });
  assert.equal(itemOpens(item("code", "Governed code", "[x]", routine), "x", at("app/auth.py", 90, 91)).focus, undefined, "a marker outside the routine");
  assert.equal(itemOpens(item("code", "Governed code", "[x]", routine), "x", at("app/other.py", 42, 43)).focus, undefined, "a marker in another file");

  const helper = at("app/auth.py", 72, 76);
  for (const row of [item("dependency", "dependency", "[private_db] AuthStore._connect", helper), item("code", "Dependency impact", "[private_db] AuthStore._connect", helper)]) {
    assert.deepEqual(itemOpens(row, "private_db", MARKER), { kind: "dependency", pal: RULE, code: helper, title: "A routine this rule's code calls, changed" });
  }

  const tag = at("tests/test_auth.py", 25, 26);
  const proof = itemOpens(item("proof", "proof", "private_db/permissions", tag, at("pal/app/auth.pal", 3)), "private_db", MARKER);
  assert.deepEqual(proof, { kind: "test", pal: at("pal/app/auth.pal", 3), code: tag, expect: { proof: "private_db/permissions" }, title: "The test for this case" });

  assert.deepEqual(itemOpens(item("wording", "Decision wording", "[private_db]", MARKER), "private_db", MARKER),
    { kind: "wording", pal: RULE, code: MARKER, expect: { marker: "private_db" }, title: "Wording to agree" });
  // A marker left under the old slug promises that slug, not the rule's new one.
  assert.deepEqual(itemOpens(item("marker", "marker", "still uses same_error", MARKER), "same_error_renamed", MARKER).expect, { marker: "same_error" });
  assert.deepEqual(itemOpens(item("proof", "proof", "still uses old/case", tag), "new", MARKER).expect, { proof: "old/case" });

  const stage = itemOpens(item("diagnostic", "E202", "E202 · unresolved", at("app/calc.py", 3)), null);
  assert.deepEqual(stage, { kind: "other", pal: RULE, code: at("app/calc.py", 3), title: "E202 · unresolved" });

  // Gone: no code now and none recorded; the row opens its PAL and is named by its label.
  assert.deepEqual(itemOpens(item("code", "Governed code", "[csv_shape]", null), "csv_shape", null), { kind: "other", pal: RULE, title: "[csv_shape]" });
  const moved = { ...item("marker", "marker", "Previous location", null), previous: { pal: null, code: at("src/removed.ts", 8) } };
  assert.deepEqual(itemOpens(moved, "x", MARKER), { kind: "previous", pal: RULE, code: at("src/removed.ts", 8), title: "Where it was at the last agreement" });

  assert.equal(itemKind({ kind: "code", category: "Governed code", label: "x" }), "governed");
  assert.equal(itemKind({ kind: "code", category: "Stage evidence", label: "x" }), "other");
  assert.equal(itemKind({ kind: "code", category: "Something", label: "[x] · outside its marker, same routine" }), "governed");
  assert.deepEqual(ruleRow("Intent [x]", true, "x"), { kind: "rule", title: "The rule and the code it governs", expect: { marker: "x" } });
  assert.deepEqual(ruleRow("pal/app/todos.pal", false, null), { kind: "other", title: "pal/app/todos.pal" });
});

test("a place is said as file:line, or file:line-end over several lines", () => {
  assert.equal(placeText(at("app/auth.py", 42, 54)), "app/auth.py:42-54");
  assert.equal(placeText(at("app/auth.py", 42)), "app/auth.py:42");
  assert.equal(placeText({ path: "a.py", line: 3, end: 5 }), "a.py:3-5");
  assert.equal(placeText({ path: "a.py", line: 3 }), "a.py:3");
});

test("what a line promises: the rule's marker, or the case's tag", () => {
  assert.ok(holds("    # pal-intent: private_db @AuthStore credential files", { marker: "private_db" }));
  assert.ok(holds("  // pal-intent: share_todo", { marker: "share_todo" }));
  assert.ok(!holds("    # pal-intent: private_db_v2 x", { marker: "private_db" }), "another slug that starts the same");
  assert.ok(!holds("    # pal-anchor: private_db", { marker: "private_db" }));
  assert.ok(holds("# pal-proof: private_db/permissions new files", { proof: "private_db/permissions" }));
  assert.ok(holds("# pal-proof: a/b, c/d", { proof: "c/d" }), "a tag naming several cases");
  assert.ok(!holds("# pal-proof: a/bc", { proof: "a/b" }));
  assert.ok(!holds("# private_db/permissions", { proof: "private_db/permissions" }));
});

test("a place that moved since the last save is found near where it was, within 20 lines", () => {
  const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
  lines[29] = "    # pal-intent: add increase";
  const expect = { marker: "add" };
  assert.equal(nearestHolding(lines, 30, expect), 30);
  assert.equal(nearestHolding(lines, 27, expect), 30, "typed three lines above");
  assert.equal(nearestHolding(lines, 45, expect), 30);
  assert.equal(nearestHolding(lines, 51, expect), null, "more than 20 lines away");
  lines[33] = "    # pal-intent: add again";
  assert.equal(nearestHolding(lines, 33, expect), 34, "the nearest of two");
  assert.equal(nearestHolding(lines, 31, expect), 30, "a tie goes to the line above");
  assert.equal(nearestHolding(["x"], 5, expect), null, "past the end");
});

test("the Worklist's rows carry what they open: the rule's block, the marker line in a routine, the test", () => {
  const pal = at("pal/app/auth.pal", 2, 4);
  const marker = at("src/auth.py", 6, 8);
  const routine = at("src/auth.py", 5, 20);
  const helper = at("src/auth.py", 30, 34);
  const tag = at("tests/test_auth.py", 10, 11);
  const row = (id: string, kind: string, category: string, label: string, code: ReturnType<typeof at>, place = pal) => ({
    id, kind, category, label, reason: "Changed", active: true, informational: false, current: { pal: place, code }, previous: none,
    selectionId: null, select: null, nextActions: [], closableBy: "agent" as const,
  });
  const status: StatusJson = { implement: [], errors: [], warnings: [], report: {
    version: 1,
    buckets: [{ kind: "agent", title: "Closes on verify", roots: ["root"] }],
    roots: [{ id: "root", primitive: { kind: "intent", label: "Intent [private_db] · edited, markers aligned" }, case: "aligned-change", trigger: "Changed",
      primary: ["marker", "evidence", "helper", "proof"], references: [], location: pal, nextActions: [], navigation: { pal, code: marker },
      slug: "private_db", text: "credential files are owner-only" }],
    items: [row("marker", "marker", "marker", "AuthStore.__init__", marker), row("evidence", "evidence", "evidence", "[private_db] · changed", routine),
      row("helper", "dependency", "dependency", "[private_db] AuthStore._connect", helper),
      row("proof", "proof", "proof", "private_db/permissions", tag, at("pal/app/auth.pal", 3))],
  } };
  const [group] = worklistTree(status, SOURCES);
  const root = group!.children![0]!;
  // The tooltip: the state in plain words, the rule's words in bold, then what a click opens.
  const lines = (node: WorkNode) => node.tooltip!.split("\n\n");
  const fields = (node: WorkNode) => {
    const { label, description, rowKind, focus, expect, pal: from, code } = node;
    return { label, description, rowKind, focus, expect, pal: from && placeText(from), code: code && placeText(code) };
  };
  assert.deepEqual(fields(root), { label: "private_db", description: "pal/app/auth.pal:2", rowKind: "rule", focus: undefined,
    expect: { marker: "private_db" }, pal: "pal/app/auth.pal:2-4", code: "src/auth.py:6-8" });
  assert.deepEqual(lines(root).slice(0, 3), ["The code under this rule was edited; its markers still match.", "**credential files are owner-only** `[private_db]`",
    "The rule and the code it governs"]);
  assert.deepEqual(root.children!.map(fields), [
    { label: "Marker · AuthStore.__init__", description: "src/auth.py:6-8", rowKind: "marker", focus: undefined, expect: { marker: "private_db" },
      pal: "pal/app/auth.pal:2-4", code: "src/auth.py:6-8" },
    { label: "Changed code", description: "src/auth.py:5-20", rowKind: "governed", focus: 6, expect: { marker: "private_db" },
      pal: "pal/app/auth.pal:2-4", code: "src/auth.py:5-20" },
    { label: "Helper changed · AuthStore._connect", description: "src/auth.py:30-34", rowKind: "dependency", focus: undefined, expect: undefined,
      pal: "pal/app/auth.pal:2-4", code: "src/auth.py:30-34" },
    { label: "Test · permissions", description: "tests/test_auth.py:10-11", rowKind: "test", focus: undefined, expect: { proof: "private_db/permissions" },
      pal: "pal/app/auth.pal:3", code: "tests/test_auth.py:10-11" },
  ]);
  // Each row's tooltip: the rule's words, what a click opens, the CLI's own words, the place.
  assert.deepEqual(root.children!.map((node) => lines(node).slice(0, 2)), [
    ["**credential files are owner-only** `[private_db]`", "Marker and governed lines"],
    ["**credential files are owner-only** `[private_db]`", md(ROW_TITLES.governed)],
    ["**credential files are owner-only** `[private_db]`", md(ROW_TITLES.dependency)],
    ["**credential files are owner-only** `[private_db]`", "The test for this case"],
  ]);
  assert.ok(lines(root.children![2]!).includes(md("[private_db] AuthStore._connect")), "the CLI's words, whole");
  assert.equal(group!.rowKind, undefined, "a group header opens nothing");
});
