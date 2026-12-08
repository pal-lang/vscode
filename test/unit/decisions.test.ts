import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type DecisionNode, type DecisionsJson, decisionsTree, holdsRule, isOpen, NO_REASONS, nodeOf, perspective, reasonCounts, ruleAt, ruleLook, ruleNodes,
  type RuleJson, ruleStates, slugOnLine, stateWords } from "../../src/decisions.js";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const cli = resolve(workspace, "node_modules/.bin/pal-cli");
const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };

const NONE = { human: 0, agent: 0, implement: 0 };
/** A rule as `decisions --json` gives it, agreed and tested unless said otherwise. */
function rule(slug: string, more: Partial<RuleJson> = {}): RuleJson {
  return { slug, text: `the words of ${slug}`, file: `app/${slug}.py`, line: 3, more: 0, tests: "1/1", standing: "agreed", doubt: false,
    refuses: false, source: "app", pal: { path: `pal/app/${slug}.pal`, line: 1, endLine: 2 }, reasons: [],
    places: [{ path: `app/${slug}.py`, line: 2, endLine: 3 }],
    cases: [{ name: "one", text: "the first case", pal: { path: `pal/app/${slug}.pal`, line: 2, endLine: 2 }, tests: [{ file: `tests/test_${slug}.py`, test: "test_one", line: 4, endLine: 5 }] }],
    open: NONE, ...more };
}

/** Two levels of reasons: trust over legit over witness; `both` under trust and legit; `plain` names none. */
const CHAIN: RuleJson[] = [
  rule("plain", { file: "app/a.py", standing: "proposed" }),
  rule("witness", { file: "app/b.py", reasons: ["legit"], changed: true, open: { human: 1, agent: 2, implement: 0 } }),
  rule("both", { file: "app/b.py", reasons: ["trust", "legit"], doubt: true }),
  rule("legit", { file: "pal/app/legit.pal", line: null, places: [], cases: [], tests: null, under: 2, reasons: ["trust"] }),
  rule("trust", { file: "pal/app/trust.pal", line: null, places: [], cases: [], tests: null, under: 2, source: null }),
  rule("lonely", { file: "web/c.ts", source: "web", tests: null, cases: [] }),
];

const walk = (nodes: readonly DecisionNode[]): DecisionNode[] => nodes.flatMap((node) => [node, ...walk(node.children ?? [])]);

test("by reason: each decision with its rules under it, a reason that names a reason nested under it, then the rules that name none", () => {
  const { nodes, message, description } = decisionsTree({ rules: CHAIN });
  assert.equal(message, null);
  assert.equal(description, "6 intents · 2 served by others");
  assert.deepEqual(nodes.map(({ kind, label }) => [kind, label]), [["reason", "3 rules: the words of trust"], ["none", "Rules that name no reason (2)"]]);
  const trust = nodes[0]!;
  assert.equal(trust.description, "1 code changed · 1 doubt", "the rule count leads the label");
  assert.deepEqual(trust.children!.map(({ kind, slug }) => [kind, slug]), [["rule", "both"], ["reason", "legit"]]);
  const legit = trust.children![1]!;
  assert.deepEqual(legit.children!.map(({ slug }) => slug), ["witness", "both"]);
  assert.deepEqual([legit.label.split(":")[0], legit.description], ["2 rules", "1 code changed · 1 doubt"]);
  assert.deepEqual(nodes[1]!.children!.map(({ slug }) => slug), ["plain", "lonely"]);
  // Every rule is there once per reason it names, or once when it names none; a reason once, where it sits.
  const found = ruleNodes(nodes);
  for (const one of CHAIN) assert.equal(found.get(one.slug)?.length, Math.max(1, one.reasons.length), one.slug);
  assert.equal(walk(nodes).filter(({ kind }) => kind === "rule" || kind === "reason").length, CHAIN.reduce((sum, one) => sum + Math.max(1, one.reasons.length), 0));
  // Ids are unique, so the tree keeps what is expanded and reveal finds one node.
  const ids = walk(nodes).map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  // Show in Decisions takes the first: under trust for `both`.
  assert.equal(nodeOf(nodes, "both")!.id, "reason:trust/both");
  assert.equal(nodeOf(nodes, "legit")!.kind, "reason");
});

test("a rule's node: its words, its slug and states in words, its icon by the worst state, and its reasons, places, tests and open items", () => {
  const { nodes } = decisionsTree({ rules: CHAIN });
  const witness = nodeOf(nodes, "witness")!;
  assert.equal(witness.label, "witness");
  assert.equal(witness.description, "code changed");
  assert.match(witness.tooltip!, /the words of witness/);
  assert.deepEqual(witness.look, { icon: "warning", color: "list.warningForeground" });
  assert.deepEqual([witness.pal, witness.code, witness.expect, witness.rowKind], [{ path: "pal/app/witness.pal", line: 1, endLine: 2 },
    { path: "app/witness.py", line: 2, endLine: 3 }, { marker: "witness" }, "rule"]);
  assert.deepEqual(witness.children!.map(({ label }) => label), ["Because of", "Marked at", "Tests", "Open: 1 for you, 2 for the agent"]);
  const [because, marked, tests, open] = witness.children!;
  assert.deepEqual(because!.children!.map(({ kind, slug, label, description, look }) => [kind, slug, label, description, look]),
    [["link", "legit", "the words of legit", "[legit]", { icon: "milestone" }]]);
  assert.deepEqual(marked!.children!.map(({ label, description, code, rowKind, expect, look }) => [label, description, code, rowKind, expect, look?.icon]),
    [["witness.py:2-3", "app", { path: "app/witness.py", line: 2, endLine: 3 }, "marker", { marker: "witness" }, "tag"]]);
  assert.deepEqual(tests!.children!.map(({ label, description, pal, code, expect }) => [label, description, pal, code, expect]),
    [["the first case", "tests/test_witness.py::test_one", { path: "pal/app/witness.pal", line: 2, endLine: 2 }, { path: "tests/test_witness.py", line: 4, endLine: 5 }, { proof: "witness/one" }]]);
  assert.deepEqual([open!.kind, open!.slug, open!.look], ["open", "witness", { icon: "account", color: "list.warningForeground" }]);
  // A case with no test says so; a rule marked nowhere says so; a reason held by its rules says neither.
  const untested = decisionsTree({ rules: [rule("x", { places: [], cases: [{ name: "c", text: null, pal: null, tests: [] }], tests: "0/1" })] }).nodes;
  const x = nodeOf(untested, "x")!;
  assert.deepEqual(x.children!.map(({ label }) => label), ["Not marked in code", "Tests"]);
  assert.deepEqual(x.children![1]!.children!.map(({ label, description, code }) => [label, description, code]), [["c", "no test", undefined]]);
  assert.ok(!nodeOf(nodes, "trust")!.children!.some(({ kind }) => kind === "unmarked" || kind === "because"));
});

test("each state's words and icon, worst first: proposed, code changed, doubt, no test, agreed", () => {
  const all = rule("all", { standing: "proposed", changed: true, doubt: true, tests: "0/2" });
  assert.deepEqual(ruleStates(all), ["proposed", "changed", "doubt", "untested"]);
  assert.deepEqual(stateWords(all), ["proposed", "code changed", "doubt", "no test"]);
  const looks: [Partial<RuleJson>, string, string, string[]][] = [
    [{ standing: "proposed" }, "question", "charts.blue", ["proposed"]],
    [{ changed: true }, "warning", "list.warningForeground", ["code changed"]],
    [{ doubt: true }, "comment-unresolved", "charts.orange", ["doubt"]],
    [{ tests: null, cases: [] }, "beaker", "descriptionForeground", ["no test"]],
    [{ tests: "1/2" }, "beaker", "descriptionForeground", ["1/2 tested"]],
    [{}, "pass", "testing.iconPassed", []],
    // A decision other rules exist because of needs no test of its own.
    [{ tests: null, cases: [], under: 2 }, "pass", "testing.iconPassed", []],
  ];
  for (const [more, icon, color, words] of looks) {
    const one = rule("r", more);
    assert.deepEqual([ruleLook(one), stateWords(one)], [{ icon, color }, words], JSON.stringify(more));
    const node = nodeOf(decisionsTree({ rules: [one] }).nodes, "r")!;
    assert.equal(node.description, words.length ? words.join(" · ") : undefined, "nothing when agreed and tested");
  }
  assert.equal(reasonCounts([rule("a", { standing: "proposed" }), rule("b", { changed: true, standing: "proposed" }), rule("c")]), "3 rules · 2 proposed · 1 code changed");
  assert.equal(reasonCounts([rule("a")]), "1 rule");
});

test("no reason anywhere: the rules by file, and the message says why; by file: source, then file, in the command's order", () => {
  const flat = CHAIN.map((one) => ({ ...one, reasons: [], under: undefined as never }));
  const { nodes, message, description } = decisionsTree({ rules: flat });
  assert.equal(message, NO_REASONS);
  assert.equal(description, "6 intents");
  assert.deepEqual(nodes, decisionsTree({ rules: flat }, "file").nodes);
  const byFile = decisionsTree({ rules: CHAIN }, "file");
  assert.equal(byFile.message, null);
  assert.deepEqual(byFile.nodes.map(({ kind, label, description: said }) => [kind, label, said]), [["source", "app", "4 rules"], ["source", "Whole project", "1 rule"], ["source", "web", "1 rule"]]);
  assert.deepEqual(byFile.nodes[0]!.children!.map(({ label, description: said }) => [label, said]),
    [["a.py", "1 rule · app"], ["b.py", "2 rules · app"], ["legit.pal", "1 rule · pal/app · not marked"]]);
  assert.deepEqual(byFile.nodes[0]!.children![1]!.children!.map(({ slug }) => slug), ["witness", "both"], "the command's order kept");
  // Each rule once by file.
  assert.equal(walk(byFile.nodes).filter(({ kind }) => kind === "rule").length, CHAIN.length);
  // One source: its files at the top.
  assert.deepEqual(decisionsTree({ rules: [rule("a"), rule("b")] }, "file").nodes.map(({ kind, label }) => [kind, label]), [["file", "a.py"], ["file", "b.py"]]);
  assert.deepEqual(decisionsTree({ rules: [] }), { nodes: [], message: null, description: "0 intents" });
});

test("Only open: rules with an open item or a state other than agreed, and the reasons above them", () => {
  const rules = [rule("calm"), rule("busy", { open: { human: 0, agent: 1, implement: 0 } }), rule("new", { standing: "proposed" }),
    rule("held", { reasons: ["top"] }), rule("top", { places: [], cases: [], tests: null, under: 1 })];
  assert.deepEqual(rules.map(isOpen), [false, true, true, false, false]);
  const open = decisionsTree({ rules }, "reason", true);
  assert.equal(open.description, "2 of 5 intents · 1 served by others");
  assert.deepEqual(walk(open.nodes).filter(({ kind }) => kind === "rule" || kind === "reason").map(({ slug }) => slug), ["busy", "new"]);
  assert.deepEqual(walk(decisionsTree({ rules }, "file", true).nodes).filter(({ kind }) => kind === "rule").map(({ slug }) => slug), ["busy", "new"]);
  // A reason stays while a rule under it is open.
  const under = decisionsTree({ rules: rules.map((one) => one.slug === "held" ? { ...one, doubt: true } : one) }, "reason", true);
  assert.deepEqual(under.nodes[0]!.slug, "top");
  assert.deepEqual(under.nodes[0]!.children!.map(({ slug }) => slug), ["held"]);
});

test("reasons that lead back to a rule are still shown, once on the way, and a slug already on the path is a leaf", () => {
  const rules = [rule("a", { reasons: ["b"], under: 1 }), rule("b", { reasons: ["a"], under: 1 }), rule("c", { reasons: ["nobody"] })];
  const { nodes } = decisionsTree({ rules });
  const found = ruleNodes(nodes);
  for (const slug of ["a", "b", "c"]) assert.ok(found.get(slug)?.length, slug);
  assert.ok(walk(nodes).some(({ kind }) => kind === "cycle"));
  // A reason no rule has: the rule is under "name no reason", and its Because of says the name is no rule's.
  const c = nodeOf(nodes, "c")!;
  assert.equal(nodes.find(({ kind }) => kind === "none")!.children![0], c);
  assert.equal(c.children![0]!.children![0]!.description, "[nobody] · no rule has this name");
});

test("the rule a line names: a marker, a proof tag, a rule's !! line, a ^^ line (the one under the cursor)", () => {
  assert.equal(slugOnLine("    # pal-intent: same_error An existing email ...", false), "same_error");
  assert.equal(slugOnLine("    // pal-intent: no_4xx_retry:prove{1,3} @owner text", false), "no_4xx_retry");
  assert.equal(slugOnLine("    # /pal-intent: same_error", false), "same_error");
  assert.equal(slugOnLine("# pal-proof: same_error/existing_email registering", false), "same_error");
  const tags = "# pal-proof: first_rule/a, second_rule/b";
  assert.equal(slugOnLine(tags, false), "first_rule");
  assert.equal(slugOnLine(tags, false, tags.indexOf("second_rule") + 2), "second_rule");
  assert.equal(slugOnLine("  !! [generic_5xx] a 5xx response", true), "generic_5xx");
  assert.equal(slugOnLine("!! [total_floor:prove{2,4}] a discount", true), "total_floor");
  const reasons = "     ^^ [api_envelope, no_secret_logs]";
  assert.equal(slugOnLine(reasons, true), "api_envelope");
  assert.equal(slugOnLine(reasons, true, reasons.indexOf("no_secret") + 3), "no_secret_logs");
  for (const [line, pal] of [["    return email", false], ["  ?? [case] words", true], ["# pal-intent-like: x", false], ["!! [x] in code", false]] as const) {
    assert.equal(slugOnLine(line, pal), null, line);
    assert.equal(holdsRule(line, pal), false, line);
  }
  assert.ok(holdsRule("# pal-intent: x", false) && holdsRule("# pal-proof: x/y", false) && holdsRule("  !! [x] t", true) && holdsRule("  ^^ [x]", true));
});

test("on the fixture's decisions --json, with and without two reasons: every rule as often as the reasons it names, with the command's words and states", () => {
  const root = mkdtempSync(join(tmpdir(), "pal-decisions-"));
  try {
    for (const [path, text] of Object.entries(ACME)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const decisions = () => JSON.parse(spawnSync(cli, ["decisions", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as DecisionsJson & { rules: RuleJson[] };
    const check = (json: DecisionsJson & { rules: RuleJson[] }) => {
      for (const grouping of ["reason", "file"] as const) {
        const { nodes } = decisionsTree(json, grouping);
        const found = ruleNodes(nodes);
        for (const one of json.rules) {
          const shown = found.get(one.slug) ?? [];
          const named = one.reasons.filter((slug) => json.rules.some((other) => other.slug === slug)).length;
          assert.equal(shown.length, grouping === "file" ? 1 : Math.max(1, named), `${grouping} ${one.slug}`);
          for (const node of shown) {
            assert.equal(node.kind === "reason" ? node.label.slice(node.label.indexOf(": ") + 2) : node.label, node.kind === "reason" ? one.text : one.slug);
            assert.ok(node.tooltip!.includes(`[${one.slug}]`));
            const tests = node.children?.find(({ kind }) => kind === "tests")?.children ?? [];
            assert.equal(tests.length, one.cases.length);
            assert.equal(tests.filter(({ code }) => code).length, one.tests ? Number(one.tests.split("/")[0]) : 0, `tests of ${one.slug}`);
            const places = node.children?.find(({ kind }) => kind === "marked")?.children ?? [];
            assert.equal(places.length, one.line === null ? 0 : one.more + 1, `places of ${one.slug}`);
          }
        }
      }
    };
    const plain = decisions();
    assert.ok(plain.rules.length >= 20);
    assert.equal(decisionsTree(plain).message, NO_REASONS);
    check(plain);
    const add = (path: string, from: string, to: string) => {
      const text = readFileSync(join(root, path), "utf8");
      assert.ok(text.includes(from), from);
      writeFileSync(join(root, path), text.replace(from, to));
    };
    add("pal/backend/core/errors.pal", "never the exception text\n", "never the exception text\n     ^^ [api_envelope, no_secret_logs]\n");
    add("pal/backend/auth/routes.pal", "POST /auth/register\n", "POST /auth/register\n     ^^ [api_envelope]\n");
    const reasoned = decisions();
    check(reasoned);
    const tree = decisionsTree(reasoned);
    assert.equal(tree.message, null);
    assert.equal(tree.description, `${reasoned.rules.length} intents · 2 served by others`);
    assert.deepEqual(tree.nodes.map(({ slug, kind }) => slug ?? kind), ["no_secret_logs", "api_envelope", "none"]);
    assert.deepEqual(tree.nodes[1]!.children!.filter(({ kind }) => kind === "rule").map(({ slug }) => slug).sort(), ["generic_5xx", "register_route"]);
    assert.match(tree.nodes[1]!.label, /^2 rules: /);
    assert.match(tree.nodes[1]!.description!, /^this one proposed, open: .* · 2 proposed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("from one intent's side: the intent, what it serves and what serves it, by file and by slug, collapsed unless asked open, and (n) where rows under it wait; the rule a line belongs to", () => {
  const waiting = { human: 1, agent: 0, implement: 0 };
  const rules = [rule("top", { open: waiting }), rule("mid", { reasons: ["top"], open: waiting }), rule("side", { reasons: ["top"], file: "app/mid.py" }),
    rule("leaf", { reasons: ["mid"], open: waiting }), rule("deep", { reasons: ["leaf"] }), rule("alone")];
  const files = (section: DecisionNode) => section.children!.map(({ kind, label, description, children }) => [kind, label, description, children!.map(({ label: slug }) => slug)]);
  const [own, serves, servedBy] = perspective({ rules }, "mid");
  assert.deepEqual([own!.slug, own!.kind, own!.expanded, serves!.label, servedBy!.label], ["mid", "rule", true, "Serves (1)", "Served by (1)"]);
  assert.deepEqual([serves!.expanded, servedBy!.expanded, serves!.description, servedBy!.description], [false, false, undefined, "2 in all · 1 waits for you"]);
  assert.deepEqual(files(serves!), [["file", "(1) top.py", "1 intent · app", ["top"]]]);
  assert.deepEqual(files(servedBy!), [["file", "(1) leaf.py", "1 intent · app", ["leaf"]], ["file", "deep.py", "1 intent · app", ["deep"]]]);
  assert.ok(servedBy!.children!.every(({ expanded }) => expanded === false));
  // The intent itself: its slug, the number waiting under it first, the "for you" icon, its words in the tooltip only.
  assert.equal(own!.label, "(1) mid");
  assert.deepEqual(own!.look, { icon: "account", color: "list.warningForeground" });
  assert.match(own!.description!, /^open: 1 for you/);
  assert.match(own!.tooltip!, /the words of mid/);
  assert.ok(own!.children!.every(({ kind }) => kind !== "because"), "what it serves is its own section");
  const leaf = servedBy!.children![0]!.children![0]!;
  assert.deepEqual([leaf.label, leaf.slug, leaf.look, leaf.pal], ["leaf", "leaf", { icon: "account", color: "list.warningForeground" }, { path: "pal/app/leaf.pal", line: 1, endLine: 2 }]);
  assert.match(leaf.tooltip!, /the words of leaf/);
  // From the top: everything under it at any depth, two intents of one file together; nothing above. Asked open.
  const [top, above, under] = perspective({ rules }, "top", undefined, true);
  assert.deepEqual([top!.label, above!.label, above!.description, above!.children, under!.label, under!.description],
    ["(2) top", "Serves (0)", "nothing: no ^^ line names an intent", [], "Served by (2)", "4 in all · 2 wait for you"]);
  assert.deepEqual(files(under!), [["file", "(1) mid.py", "2 intents · app", ["mid", "side"]], ["file", "(1) leaf.py", "1 intent · app", ["leaf"]], ["file", "deep.py", "1 intent · app", ["deep"]]]);
  assert.ok(above!.expanded && under!.expanded && under!.children!.every(({ expanded }) => expanded === true));
  // An intent with neither, and one the project does not have.
  const lone = perspective({ rules }, "alone");
  assert.deepEqual([lone[1]!.children, lone[2]!.children, lone[2]!.description], [[], [], "no intent names it with ^^"]);
  assert.deepEqual(perspective({ rules }, "no_such_rule"), []);
  // Its rows have ids of their own, and Show in Intents finds the intent itself first.
  assert.ok([own!, serves!, servedBy!].every(({ id }) => id.startsWith("at:mid/")));
  assert.equal(nodeOf([own!, serves!, servedBy!], "mid"), own);

  const spans = [rule("outer", { pal: { path: "pal/a.pal", line: 1, endLine: 20 }, places: [{ path: "app/a.py", line: 10, endLine: 40 }] }),
    rule("inner", { pal: { path: "pal/a.pal", line: 5, endLine: 8 }, places: [{ path: "app/a.py", line: 12, endLine: 14 }] })];
  assert.deepEqual([ruleAt(spans, "pal/a.pal", 6), ruleAt(spans, "pal/a.pal", 9), ruleAt(spans, "app/a.py", 13), ruleAt(spans, "app/a.py", 40), ruleAt(spans, "app/a.py", 41), ruleAt(spans, "app/b.py", 13)],
    ["inner", "outer", "inner", "outer", null, null]);
});

test("a decision's row says its own state and open items before the counts of the rules under it, with its state's icon", () => {
  const rules = [rule("top", { standing: "proposed", open: { human: 1, agent: 0, implement: 0 }, tests: null, under: 2, places: [] }),
    rule("calm", { tests: null, under: 1, places: [] }), rule("a", { reasons: ["top"], standing: "proposed" }), rule("b", { reasons: ["top", "calm"] })];
  const nodes = decisionsTree({ rules }).nodes;
  const top = nodeOf(nodes, "top")!;
  assert.equal(top.description, "this one proposed, open: 1 for you · 1 proposed");
  assert.deepEqual(top.look, ruleLook(rules[0]!));
  const calm = nodeOf(nodes, "calm")!;
  assert.deepEqual([calm.description, calm.look], [undefined, { icon: "milestone" }]);
});
