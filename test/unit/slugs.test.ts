import { test } from "node:test";
import assert from "node:assert/strict";
import type { RuleJson } from "../../src/decisions.js";
import { slugMarks } from "../../src/slugs.js";

const NONE = { human: 0, agent: 0, implement: 0 };
function rule(slug: string, more: Partial<RuleJson> = {}): RuleJson {
  return { slug, text: slug, file: "app/a.py", line: 3, more: 0, tests: null, standing: "agreed", doubt: false, refuses: false, source: "app",
    pal: { path: "pal/a.pal", line: 1, endLine: 2 }, reasons: [], places: [{ path: "app/a.py", line: 2, endLine: 3 }], cases: [], open: NONE, ...more };
}
const test_ = { file: "tests/t.py", test: "test_x", line: 1, endLine: 2 };
const RULES = [
  rule("top", { places: [], under: 2 }),
  rule("placed", { reasons: ["top"], cases: [{ name: "tested", text: null, pal: null, tests: [test_] }, { name: "untested", text: null, pal: null, tests: [] }] }),
  rule("unplaced", { places: [], reasons: ["top", "gone"] }),
];
const shown = (lines: string[], pal: boolean) => slugMarks(lines, pal, RULES).map(({ line, start, end, kind, state }) => `${lines[line]!.slice(start, end)} ${kind} ${state}`);

test("in PAL, each name has its kind; an intent is held once marked or served, a served name once an intent has it, a case once a test is tagged", () => {
  const lines = ["!! [top] the reason", "", "routine f() -> x", "  !! [placed]", "     words", "     ^^ [top]", "     ?? [tested] with words", "     ?? [untested]",
    "  !! [unplaced]: words", "     ^^ [top, gone]", "  !! [typed_not_saved]", "     ?? [its_case]", "  | ::stage [not_a_name]"];
  assert.deepEqual(shown(lines, true), ["top intent held", "placed intent held", "top serves held", "tested case held", "untested case missing",
    "unplaced intent missing", "top serves held", "gone serves missing"]);
  const marks = slugMarks(lines, true, RULES);
  assert.deepEqual(marks.map(({ why }) => why), ["Intent other intents serve: it needs no marker of its own.", "Intent, marked in code at 1 place.", "The intent this one serves.",
    "Proof case with 1 tagged test.", "Proof case with no test tagged `pal-proof: placed/untested` yet.", "Intent with no `pal-intent: unplaced` marker in code yet.",
    "The intent this one serves.", "No intent is named [gone]."]);
  assert.deepEqual([marks[0]!.line, marks[0]!.start, marks[0]!.end], [0, 4, 7]);
});

test("in code, a marker's name is held once PAL has the intent, a tag's once PAL has the case; each tag of a line is its own", () => {
  const lines = ["def f():", "    # pal-intent: placed", "    x = 1  # /pal-intent: placed", "    # pal-intent: nowhere", "# pal-proof: placed/tested, placed/renamed, nowhere/one",
    "print('pal-intentional: no')", "y = palette"];
  assert.deepEqual(shown(lines, false), ["placed intent held", "placed intent held", "nowhere intent missing", "placed/tested case held", "placed/renamed case missing", "nowhere/one case missing"]);
  assert.deepEqual(slugMarks(lines, false, RULES).slice(-2).map(({ why }) => why), ["The intent [placed] has no case named [renamed].", "No intent in PAL is named [nowhere]."]);
  assert.deepEqual(slugMarks(lines, false, []).map(({ state }) => state), ["missing", "missing", "missing", "missing", "missing", "missing"]);
});
