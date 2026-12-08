import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sourcePaths } from "../../src/project.js";
import { savedReport } from "../../src/saved-report.js";
import { byChangedCode, contextValue, look, MARK_BADGE, MARK_COLOR, markTooltip, nestByReason, openCounts, rowLabel, type StatusJson, waitingFiles, type WorkNode, worklistTree } from "../../src/worklist.js";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const cli = resolve(workspace, "node_modules/.bin/pal-cli");
const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };

/** The fixture's `status --json` in four states: as written, with a stage to implement, agreed with a helper's condition changed, agreed. */
function fixtureStatuses(): { name: string; status: StatusJson; root: string }[] {
  const root = mkdtempSync(join(tmpdir(), "pal-glance-"));
  try {
    for (const [path, text] of Object.entries(ACME)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const run = (...args: string[]) => spawnSync(cli, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
    const status = () => JSON.parse(run("status", "--json").stdout) as StatusJson;
    const edit = (path: string, from: string, to: string) => {
      const text = readFileSync(join(root, path), "utf8");
      assert.ok(text.includes(from), `${path} holds ${from}`);
      writeFileSync(join(root, path), text.replace(from, to));
    };
    const states = [{ name: "as written", status: status(), root }];
    const pricing = "pal/backend/checkout/pricing.pal";
    const before = readFileSync(join(root, pricing), "utf8");
    edit(pricing, "&clamp_total|...", "&clamp_total|&round_cents");
    states.push({ name: "with a stage to implement", status: status(), root });
    writeFileSync(join(root, pricing), before);
    assert.equal(run("approve", "preview", ".", "--name", "glance").status, 0);
    assert.equal(run("approve", "record", "glance").status, 0);
    states.push({ name: "agreed", status: status(), root });
    edit("backend/app/core/errors.py", '    return {"data": value', '    if error is None:\n        error = ""\n    return {"data": value');
    edit("backend/app/auth/register.py", "    return email.strip().lower()\n", '    if not email:\n        return ""\n    return email.strip().lower()\n');
    states.push({ name: "agreed, two helpers' conditions changed", status: status(), root });
    return states;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const STATES = fixtureStatuses();
const SOURCES = sourcePaths(ACME["pal.toml"]!);
const rows = (nodes: readonly WorkNode[]): WorkNode[] => nodes.flatMap((node) => [node, ...rows(node.children ?? [])]);
const activeCounts = (status: StatusJson) => (status.report as unknown as { activeCounts: { humanReview: number; review: number; implementation: number } }).activeCounts;
const group = (tree: readonly WorkNode[], kind: string) => tree.find((node) => node.group === kind);

/** A mixed report: a rule for the developer with the agent's rows and implementation work, a blocked one, one to implement. */
function mixed(): StatusJson {
  const place = (path: string, line: number, endLine = line) => ({ path, line, column: 1, endLine, endColumn: 1 });
  const item = (id: string, kind: string, category: string, label: string, closableBy: "agent" | "human" | null, code = place("src/a.py", 4, 6), active = true) => ({
    id, kind, category, label, reason: label, active, informational: !active, current: { pal: place("pal/a.pal", 2, 3), code }, previous: { pal: null, code: null },
    selectionId: closableBy && active ? `c-${id}-full` : null, select: closableBy && active ? `c-${id}` : null, nextActions: [], closableBy,
  });
  const root = (id: string, primary: string[], slug?: string) => ({ id, primitive: { kind: slug ? "intent" : "related", label: slug ? `Intent [${slug}]` : "pal/a.pal" },
    case: "initial", trigger: "Changed", primary, references: [] as string[], location: place("pal/a.pal", 2), nextActions: [],
    ...(slug ? { slug, text: `${slug} words` } : {}) });
  return { implement: [], errors: [], warnings: [], report: {
    version: 1,
    buckets: [{ kind: "human-decision", title: "Needs human decision", roots: ["h"] }, { kind: "agent", title: "Closes on verify", roots: ["a"] },
      { kind: "blocked", title: "Blocked", roots: ["b"] }, { kind: "implementation", title: "Implementation required", roots: ["i"] }],
    roots: [root("h", ["h1", "h2", "h3", "h4"], "h"), root("a", ["a1"], "a"), root("b", ["b1", "b2"], "b"), root("i", ["i1"])],
    items: [item("h1", "code", "Dependency impact", "[h] helper · its conditions changed, now `x`: what [h] allows may have changed", "human", place("src/helper.py", 1, 3)),
      item("h2", "code", "Governed code", "[h] · changed since its last review", "agent"), item("h3", "implementation", "Implementation", "stage_pending · Call it.", null),
      item("h4", "marker", "marker", "handler", null, place("src/a.py", 4, 6), false),
      item("a1", "code", "Dependency impact", "[a] helper · its conditions changed", "agent", place("src/helper.py", 1, 3)),
      item("b1", "code", "Governed code", "[b] · 2 lines to read", "agent"), item("b2", "diagnostic", "E101", "E101 · the name resolves to nothing", null),
      item("i1", "implementation", "Implementation", "decl_missing · Implement it.", null)],
  } } as StatusJson;
}

test("the group counts, the badge and the file marks come from one count, the report's activeCounts, in both groupings", () => {
  const cases = [...STATES.map(({ name, status }) => ({ name, status })), { name: "mixed", status: mixed() },
    { name: "empty", status: { implement: [], errors: [], warnings: [], report: { version: 1, buckets: [], roots: [], items: [] } } as StatusJson }];
  for (const { name, status } of cases) {
    const expected = status.report && "activeCounts" in status.report ? activeCounts(status)
      : { humanReview: 0, review: 0, implementation: 0, ...(name === "mixed" ? { humanReview: 1, review: 3, implementation: 3 } : {}) };
    for (const grouping of ["rule", "code"] as const) {
      const tree = worklistTree(status, SOURCES, grouping);
      const counts = openCounts(tree);
      assert.deepEqual(counts, { human: expected.humanReview, agent: expected.review, implement: expected.implementation }, `${name}, by ${grouping}`);
      // The number in each group header is the open rows it lists, once each.
      for (const node of tree.filter(({ group: kind }) => kind)) {
        const listed = new Set(rows(node.children ?? []).filter(({ active, itemId }) => active && itemId).map(({ itemId }) => itemId));
        assert.equal(node.count, listed.size, `${name}, by ${grouping}: ${node.label}`);
        assert.match(node.label, new RegExp(` \\(${node.count}\\)$`));
      }
      // The file marks count the same rows: every open row for the developer is in a marked file.
      const marked = new Set([...waitingFiles(tree).values()].flatMap((ids) => [...ids]));
      assert.equal(marked.size, counts.human, `${name}, by ${grouping}: marks`);
    }
  }
});

test("every open row is under who closes it: the developer's rule with the agent's rows and implementation work is shown in each group", () => {
  const tree = worklistTree(mixed(), SOURCES);
  assert.deepEqual(tree.map(({ label }) => label), ["For you (1)", "The agent closes (3)", "To implement (1)", "Blocked until the code and PAL agree (2)"]);
  const labels = (kind: string) => group(tree, kind)!.children!.map((root) => [root.label, root.children!.map(({ label }) => label)]);
  assert.deepEqual(labels("human-decision"), [["h", ["Helper changed · helper · now `x`", "Marker · handler"]]]);
  assert.deepEqual(labels("agent"), [["h", ["Changed code"]], ["a", ["Helper changed · helper"]], ["b", ["Changed code · 2 lines to read"]]]);
  assert.deepEqual(labels("implementation"), [["pal/a.pal", ["Implement it."]]]);
  assert.deepEqual(labels("blocked"), [["h", ["Call it."]], ["b", ["the name resolves to nothing"]]]);
  const diagnostic = group(tree, "blocked")!.children![1]!.children![0]!;
  assert.match(diagnostic.description!, /^E101 · /, "a diagnostic's code is in the description, not the label");
  assert.match(group(tree, "agent")!.children![2]!.tooltip!, /once the work under Blocked until the code and PAL agree is done/);
});

test("a row's icon and colour say whose it is; a row only shown is a dim icon of what it is", () => {
  const tree = worklistTree(mixed(), SOURCES);
  const all = rows(tree);
  const human = all.find(({ itemId }) => itemId === "h1")!;
  const agent = all.find(({ itemId }) => itemId === "a1")!;
  const work = all.find(({ itemId }) => itemId === "i1")!;
  const marker = all.find(({ itemId }) => itemId === "h4")!;
  assert.deepEqual(look(human), { icon: "account", color: "list.warningForeground" });
  assert.deepEqual(look(agent), { icon: "hubot", color: "descriptionForeground" });
  assert.deepEqual(look(work), { icon: "error", color: "list.errorForeground" });
  assert.deepEqual(look(marker), { icon: "tag", color: "descriptionForeground" });
  assert.deepEqual(look({ label: "Test", rowKind: "test", itemId: "t" }), { icon: "beaker", color: "descriptionForeground" });
  assert.deepEqual(look({ label: "x", rowKind: "dependency", itemId: "r", reference: true }), { icon: "symbol-method", color: "descriptionForeground" });
  assert.deepEqual(tree.map(look), [{ icon: "account", color: "list.warningForeground" }, { icon: "hubot", color: "descriptionForeground" },
    { icon: "error", color: "list.errorForeground" }, { icon: "error", color: "list.errorForeground" }]);
  assert.deepEqual(look(group(tree, "human-decision")!.children![0]!), { icon: "account", color: "list.warningForeground" }, "a rule's row: whose rows it holds");
  assert.equal(look({ label: "Nothing to do: the saved code honours PAL" }), undefined);
});

test("by changed code, a helper several rules call is one row with the rules under it, the same rows as by rule, recorded once for all", () => {
  const { status } = STATES.at(-1)!;
  const byRule = worklistTree(status, SOURCES);
  const byCode = worklistTree(status, SOURCES, "code");
  const human = (tree: readonly WorkNode[]) => rows(group(tree, "human-decision")!.children!).filter(({ humanItem }) => humanItem)
    .map(({ itemId, humanItem }) => `${itemId} ${humanItem!.selectionId} ${humanItem!.scope}`).sort();
  assert.deepEqual(human(byCode), human(byRule), "the same human items, with the same answers, in both groupings");
  assert.deepEqual(byCode.filter(({ group: kind }) => kind !== "human-decision"), byRule.filter(({ group: kind }) => kind !== "human-decision"), "other groups unchanged");
  const places = group(byCode, "human-decision")!.children!;
  const helper = places.find(({ label }) => label === "normalize_email")!;
  assert.ok(helper, places.map(({ label }) => label).join(", "));
  assert.equal(contextValue(helper), "pal.changedPlace");
  assert.match(helper.description!, /^backend\/app\/auth\/register\.py:22-26 · 5 rules reach it$/);
  assert.deepEqual(helper.children!.map(({ humanItem }) => humanItem!.slug).sort(), ["email_normalized", "login_route", "register_route", "same_error", "use_supabase"]);
  assert.equal(helper.children![0]!.label, "use_supabase", "each rule by its slug");
  assert.equal(helper.children![0]!.description, "now `not email`");
  assert.equal(contextValue(helper.children![0]!), "pal.humanItem", "each rule's row records just its own, as by rule");
  // One Record on the place: one resolve with every --select, in the whole project's scope.
  assert.deepEqual(new Set(helper.humanItems!.map(({ scope }) => scope)), new Set(["."]));
  assert.deepEqual(helper.humanItems!.map(({ select }) => select).sort(), helper.children!.map(({ humanItem }) => humanItem!.select).sort());
  // Every helper row at the place names, from the report, the other rules' rows one answer closes (the helper is one
  // record line) and the rule marked inside the helper that the answer leaves to the agent; that rule's own row closes alone.
  for (const row of helper.children!) {
    const item = row.humanItem!;
    if (item.slug === "email_normalized") {
      assert.deepEqual([item.alsoCloses, item.toAgent], [undefined, undefined]);
      continue;
    }
    assert.deepEqual(item.alsoCloses!.map(({ slug }) => slug).sort(), ["login_route", "register_route", "same_error", "use_supabase"].filter((slug) => slug !== item.slug));
    assert.ok(item.alsoCloses!.every(({ rule, place }) => rule && place === "backend/app/auth/register.py:22-26"));
    assert.deepEqual(item.toAgent!.map(({ slug, place }) => [slug, place]), [["email_normalized", "backend/app/auth/register.py:22-26"]]);
  }
  // The rule whose own marker is inside a changed routine: its own place, one rule; a narrower place than the routine's.
  const envelope = places.find(({ description }) => description?.startsWith("backend/app/core/errors.py:20-22"))!;
  assert.ok(envelope, places.map(({ description }) => description).join(", "));
  assert.match(envelope.description!, / · 1 rule reaches it$/);
  assert.equal(envelope.children![0]!.humanItem!.alsoCloses, undefined);
  assert.equal(group(byCode, "human-decision")!.count, group(byRule, "human-decision")!.count);
});

test("by changed code, rows with no changed code stay under their rule", () => {
  const { status } = STATES[0]!;
  const byRule = worklistTree(status, SOURCES);
  const byCode = worklistTree(status, SOURCES, "code");
  // As written, the developer's rows are wording: there is no changed code to group by.
  assert.deepEqual(byCode, byRule);
  assert.ok(byChangedCode(byRule).length === byRule.length);
});

test("rows say what they are in plain words, then what they name, without the rule they are under", () => {
  const row = (kind: string, category: string, label: string) => ({ kind, category, label });
  assert.equal(rowLabel(row("dependency", "dependency", "[private_db] AuthStore._connect · its conditions cannot be compared with its last review (recorded before PAL kept them), now `ON`: what [private_db] allows may have changed (the human's to judge)"), "private_db"),
    "Helper changed · AuthStore._connect · now `ON`");
  assert.equal(rowLabel(row("code", "Dependency impact", "[filter_commit] listTodos · its conditions changed, now `request(completed === null ? \"/a\" : `/a?c=${completed}`)`: what [filter_commit] allows"), "filter_commit"),
    "Helper changed · listTodos · now `request(completed === null ? \"/a\" : `/a?c=${completed}`)`");
  assert.equal(rowLabel(row("code", "Dependency impact", "[x] TodoStore.list · its conditions changed, now `WHERE owner_id = ?`, `completed is not None`, ...: what [x] allows"), "x"),
    "Helper changed · TodoStore.list · now `WHERE owner_id = ?`, `completed is not None`, ...");
  assert.equal(rowLabel(row("evidence", "evidence", "[email_normalized] · changed since its last review, now a.py:22-26 · condition changed since its last review, now `not email` (the human's to judge)"), "email_normalized"),
    "Changed code · now `not email`");
  assert.equal(rowLabel(row("evidence", "evidence", "[private_db] · changed since its last review, now app/auth.py:40-70"), "private_db"), "Changed code");
  assert.equal(rowLabel(row("code", "Governed code", "[use_fastapi] · 1 line to read · its marker governs 1 of the 6 code lines of create_app ([use_fastapi], covers more?)"), "use_fastapi"),
    "Changed code · 1 line to read");
  assert.equal(rowLabel(row("code", "Stage evidence", "[lockout] check_lockout · 4 lines to read"), "lockout"), "Stage · check_lockout · 4 lines to read");
  assert.equal(rowLabel(row("code", "Proof tests", "[same_error] tagged tests · 2 lines to read"), "same_error"), "Test · tagged tests · 2 lines to read");
  assert.equal(rowLabel(row("proof", "proof", "private_db/permissions"), "private_db"), "Test · permissions");
  assert.equal(rowLabel(row("marker", "marker", "still uses same_error"), "same_error_renamed"), "Marker · still uses same_error");
  assert.equal(rowLabel(row("wording", "Decision wording", "[api_envelope]"), "api_envelope"), "Wording to agree");
  assert.equal(rowLabel(row("wording", "Decision wording", "[add] renamed to [increment], wording unchanged"), "increment"), "Wording to agree · [add] renamed to [increment], wording unchanged");
  assert.equal(rowLabel(row("diagnostic", "E204", "E204 · a stage resolves to nothing"), null), "a stage resolves to nothing");
  assert.equal(rowLabel(row("unresolved", "Implementation", "unresolved · Implement round_cents."), null), "Implement round_cents.");
  assert.equal(rowLabel(row("code", "Stage evidence", "add_error_handlers · 1 line to read"), null), "Stage · add_error_handlers · 1 line to read");
  for (const { status } of STATES) {
    for (const node of rows(group(worklistTree(status, SOURCES), "human-decision")?.children ?? [])) {
      assert.doesNotMatch(node.label, /^Intent \[|Dependency impact|Governed code|Decision wording/, node.label);
    }
  }
});

test("a rule's slug and words travel in both report encodings; a file mark's badge is two characters at most", () => {
  const packed = savedReport({ version: 1, encoding: "string-table", strings: ["r", "intent", "Intent [add]", "initial", "Changed", "add", "increase the value", "other", "related", "x.pal"],
    items: [], buckets: [], roots: [[0, [1, 2], 3, 4, [], [], null, [], null, [5, 6]], [7, [8, 9], 3, 4, [], [], null, []]] } as never)!;
  assert.deepEqual(packed.roots.map(({ slug, text }) => [slug, text]), [["add", "increase the value"], [undefined, undefined]]);
  assert.equal(packed.roots[0]!.navigation, undefined);
  // What one answer on a human item also closes, and leaves to the agent, packed after who closes it (protocol 7).
  const item = (together?: [number[], number[]]) => [0, 1, 1, 2, 2, true, false, [null, null], [null, null], 3, 3, [], "human", ...(together ? [together] : [])];
  const items = savedReport({ version: 1, encoding: "string-table", strings: ["i", "code", "x", "c-1", "c-2", "c-3"], buckets: [], roots: [],
    items: [item([[4], [5]]), item([[], [5]]), item()] } as never)!.items;
  assert.deepEqual(items.map(({ closesWith, toAgent }) => [closesWith, toAgent]), [[["c-2"], ["c-3"]], [undefined, ["c-3"]], [undefined, undefined]]);
  // A letter, not a number, so it is not read as Problems' count beside it; the count is in the tooltip.
  assert.deepEqual([MARK_BADGE, MARK_COLOR, markTooltip(1), markTooltip(140)], ["P", "charts.purple", "PAL: 1 waiting for you", "PAL: 140 waiting for you"]);
  for (const { status } of STATES) {
    const roots = (status.report as unknown as { roots: { primitive: { kind: string }; slug?: string; text?: string }[] }).roots;
    for (const root of roots.filter(({ primitive }) => primitive.kind === "intent")) assert.ok(root.slug && root.text, JSON.stringify(root.primitive));
  }
});

test("For you nests a rule's row under the row of the rule it serves, at any depth, and lists the quiet rules below; the count stays", () => {
  const link = (slug: string, reasons: string[] = []) => ({ slug, text: `the words of ${slug}`, reasons, pal: { path: `pal/${slug}.pal`, line: 1, endLine: 2 } });
  const row = (slug: string): WorkNode => ({ label: `the words of ${slug}`, slug, brief: slug, description: `[${slug}] · pal/${slug}.pal:1`, collapsed: true,
    children: [{ label: "Wording to agree", itemId: slug, active: true, owner: "human" }] });
  const rules = [link("top"), link("mid", ["top"]), link("other", ["top"]), link("leaf", ["mid"]), link("quiet", ["mid"]), link("deep", ["quiet"]),
    link("skip", ["unasked"]), link("unasked", ["top"]), link("alone")];
  const tree: WorkNode[] = [{ label: "For you (6)", group: "human-decision", count: 6, children: ["top", "mid", "other", "leaf", "skip", "alone"].map(row) },
    { label: "The agent closes (1)", group: "agent", count: 1, children: [row("mid")] }];
  const [human, agent] = nestByReason(tree, rules);
  const shape = (nodes: readonly WorkNode[]): unknown[] => nodes.filter(({ slug }) => slug).map((node) => {
    const under = shape(node.children ?? []);
    return under.length ? [node.slug, under] : node.slug;
  });
  // skip serves top through a rule with no row; quiet and deep have nothing open and are listed under mid; unasked under top.
  assert.deepEqual(shape(human!.children!), [["top", [["mid", ["leaf", ["quiet", ["deep"]]]], "other", "skip", ["unasked", []].slice(0, 1)[0]]], "alone"]);
  const top = human!.children![0]!;
  assert.equal(top.collapsed, false);
  assert.equal(top.description, "4 under it wait too · [top] · pal/top.pal:1");
  assert.equal(top.label, "(4) the words of top", "the number of rows nested under it first");
  assert.equal(top.children![0]!.label, "Wording to agree", "its own rows first");
  const mid = top.children!.find(({ slug }) => slug === "mid")!;
  assert.equal(mid.description, "1 under it waits too · [mid] · pal/mid.pal:1");
  assert.deepEqual([mid.label, top.children!.find(({ slug }) => slug === "other")!.label], ["(1) the words of mid", "the words of other"]);
  const quiet = mid.children!.find(({ slug }) => slug === "quiet")!;
  assert.deepEqual([quiet.description, quiet.active, quiet.owner, quiet.brief, quiet.pal], ["nothing open", undefined, undefined, undefined, { path: "pal/quiet.pal", line: 1, endLine: 2 }]);
  assert.equal(contextValue(quiet), undefined, "a quiet rule offers nothing to record");
  // Nothing open is added or lost, and the other groups are left as they are.
  assert.deepEqual([openCounts([human!]).human, human!.count, agent], [6, 6, tree[1]]);
  assert.equal(human!.children!.at(-1), tree[0]!.children!.at(-1), "a rule in no nest is the same row");
  // Flat: every row stays at the top; each shows what serves it beneath, with the number of those that wait.
  const flat = nestByReason(tree, rules, true)[0]!;
  assert.deepEqual(flat.children!.map(({ slug, label }) => [slug, label]), [["top", "(4) the words of top"], ["mid", "(1) the words of mid"], ["other", "the words of other"],
    ["leaf", "the words of leaf"], ["skip", "the words of skip"], ["alone", "the words of alone"]]);
  assert.deepEqual(shape(flat.children![0]!.children!), [["mid", ["leaf", ["quiet", ["deep"]]]], "other", ["unasked", ["skip"]]]);
  assert.deepEqual(flat.children![0]!.children!.filter(({ slug }) => slug).map(({ description, active, brief }) => [description, active, brief]),
    [["waits too, in its own row", undefined, undefined], ["waits too, in its own row", undefined, undefined], ["nothing open", undefined, undefined]]);
  assert.deepEqual([openCounts([flat]).human, flat.count], [6, 6]);
  // With no links, or none between the rows, the tree is unchanged.
  assert.deepEqual(nestByReason(tree, []), tree);
  assert.deepEqual(nestByReason(tree, rules.map((one) => ({ ...one, reasons: [] }))), tree);
});

test("a rule asked about again because a decision it serves was reworded asks whether it still holds; code read for the first time is a first check", () => {
  const reason = "An intent this one serves was reworded: ask the human whether it still holds under the new words of [sso_sign_in]; agreeing it (approve '!checked' --record) closes this";
  assert.equal(rowLabel({ kind: "wording", category: "Decision wording", label: "[checked]", reason }, "checked"), "Still holds under the new [sso_sign_in]?");
  assert.equal(rowLabel({ kind: "wording", category: "Decision wording", label: "[checked]", reason: "Changed agreed wording: if the human made this edit, record it once the code follows; otherwise ask" }, "checked"), "Wording to agree");
  const first = "No previous code assessment";
  assert.equal(rowLabel({ kind: "code", category: "Dependency impact", label: "[paused] helper · 6 lines to read", reason: first }, "paused"), "First check · helper · 6 lines to read");
  assert.equal(rowLabel({ kind: "code", category: "Governed code", label: "[paused] routine", reason: first }, "paused"), "First check · routine");
  assert.equal(rowLabel({ kind: "code", category: "Dependency impact", label: "[paused] helper", reason: "The helper changed" }, "paused"), "Helper changed · helper");
  assert.equal(rowLabel({ kind: "code", category: "Proof tests", label: "[paused] test_x", reason: first }, "paused"), "Test · test_x");
});
