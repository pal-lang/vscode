import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RuleJson } from "../../src/decisions.js";
import { type ContextJson, hereRows, hereRules, hereTree, type HereNode, NOT_MAPPED, RAISES_TOOLTIP } from "../../src/here.js";
import { sourcePaths } from "../../src/project.js";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const cli = resolve(workspace, "node_modules/.bin/pal-cli");
const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };
const SOURCES = sourcePaths(ACME["pal.toml"]!);
const REGISTER = "backend/app/auth/register.py";
const LOGIN = "backend/app/auth/login.py";

/** `context <target> --json` on the fixture as written, and with a refusal no rule covers added to `login`; its `decisions --json` rules. */
function samples(): { context: Map<string, ContextJson>; rules: RuleJson[]; files: Map<string, string> } {
  const root = mkdtempSync(join(tmpdir(), "pal-here-"));
  try {
    for (const [path, text] of Object.entries(ACME)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const run = (...args: string[]) => JSON.parse(spawnSync(cli, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as unknown;
    const context = new Map<string, ContextJson>();
    for (const target of [`${REGISTER}:13`, `${REGISTER}:14`, `${REGISTER}:8`, `${LOGIN}:13`, "pal/backend/auth/register.pal:3", "pal/backend/auth/register.pal:6", "pal.toml:1"]) context.set(target, run("context", target, "--json") as ContextJson);
    const rules = (run("decisions", "--json") as { rules: RuleJson[] }).rules;
    const login = readFileSync(join(root, LOGIN), "utf8").replace("    email = normalize_email(email)\n    check_lockout", "    email = normalize_email(email)\n    if not password:\n        raise MissingPassword()\n    check_lockout");
    writeFileSync(join(root, LOGIN), login);
    context.set(`${LOGIN}:8 refusing`, run("context", `${LOGIN}:8`, "--json") as ContextJson);
    return { context, rules, files: new Map([[LOGIN, login]]) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const { context, rules, files } = samples();
const textOf = (path: string, line: number, edited = false) => ((edited ? files.get(path) : undefined) ?? ACME[path]!).split("\n")[line - 1]!;
const tree = (target: string, open: { row: string; label: string; owner: "human" | "agent" | "implement"; place: { path: string; line: number; endLine?: number } }[] = [], known = rules) => {
  const [at, edited] = target.split(" ");
  const [path, line] = [at!.slice(0, at!.lastIndexOf(":")), Number(at!.slice(at!.lastIndexOf(":") + 1))];
  return hereTree({ context: context.get(target)!, rules: known, path, line, text: textOf(path, line, edited !== undefined), pal: path.endsWith(".pal"), sources: SOURCES, open });
};
const section = (nodes: readonly HereNode[], id: string) => nodes.find((node) => node.id === id);
const labels = (nodes: readonly HereNode[] | undefined) => (nodes ?? []).map(({ label }) => label);
const words = (slug: string) => rules.find((rule) => rule.slug === slug)!.text;

test("a marker's line: its rule first, on this line; the routine's other rule; the wide rules under their level; callers, callees and flows", () => {
  const here = tree(`${REGISTER}:13`);
  assert.equal(here.description, "register");
  // Whether a line is outside every marker is the CLI's word for the asked line: the answer holds for the marker span
  // the line is in (a move inside it asks nothing), or for the line alone (the marker's own comment, an unmarked line).
  assert.deepEqual(here.range, [13, 13], "the marker's comment line: that line alone");
  assert.deepEqual(tree(`${REGISTER}:14`).range, [14, 15], "a line the marker governs: its span");
  assert.deepEqual(tree(`${REGISTER}:8`).range, [8, 8], "an unmarked line of a marked routine: that line alone");
  assert.deepEqual(labels(here.nodes), ["Where", "Rules here (8)", "Used by (1)", "Relies on (3)", "Flows (2)"]);
  assert.deepEqual(labels(section(here.nodes, "where")!.children), ["register", "PAL: routine register(email, password) -> Session"]);
  assert.deepEqual(section(here.nodes, "where")!.children!.map(({ code, pal }) => code ?? pal), [{ path: REGISTER, line: 7, endLine: 19 }, { path: "pal/backend/auth/register.pal", line: 1, endLine: 6 }]);
  const listed = hereRules(here.nodes);
  assert.deepEqual(listed.slice(0, 2), [{ slug: "same_error", description: "[same_error] · on this line · proposed" }, { slug: "use_supabase", description: "[use_supabase] · in this routine · proposed · no test" }]);
  assert.deepEqual(new Set(listed.map(({ slug }) => slug)), new Set(context.get(`${REGISTER}:13`)!.intents!.map(({ slug }) => slug)), "every rule context names");
  const ruleRows = section(here.nodes, "rules")!.children!;
  assert.deepEqual(ruleRows.filter(({ kind }) => kind === "group").map(({ label, expanded }) => [label, expanded ?? false]), [["Whole project (3)", false], ["Whole backend (3)", false]]);
  // A rule: its words, its icon by state, its block and marker; under it the Decisions view's rows.
  const sameError = ruleRows[0]!;
  assert.deepEqual([sameError.label, sameError.look, sameError.pal, sameError.code, sameError.expect],
    [words("same_error"), { icon: "question", color: "charts.blue" }, { path: "pal/backend/auth/register.pal", line: 2, endLine: 5 }, { path: REGISTER, line: 13, endLine: 15 }, { marker: "same_error" }]);
  assert.deepEqual(labels(sameError.children), ["Marked at", "Tests", "Open: 1 for you, 6 for the agent"]);
  assert.deepEqual(labels(sameError.children![1]!.children), rules.find((rule) => rule.slug === "same_error")!.cases.map(({ text }) => text));
  assert.deepEqual(section(here.nodes, "used")!.children!.map(({ label, description, code }) => [label, description, code]), [["post_register", "routes.py:8", { path: "backend/app/auth/routes.py", line: 8 }]]);
  const relies = section(here.nodes, "relies")!.children!;
  assert.deepEqual(relies.map(({ label, description }) => [label, description]), [["Session", "at register.py:7"], ["normalize_email", "called at register.py:8 · [email_normalized]"], ["RegistrationError", "called at register.py:15"]]);
  assert.deepEqual(relies[1]!.children!.map(({ label, slug, code, expect }) => [label, slug, code, expect]), [[words("email_normalized"), "email_normalized", { path: REGISTER, line: 24 }, { marker: "email_normalized" }]]);
  const flows = section(here.nodes, "flows")!.children!;
  assert.deepEqual(flows.map(({ label, description }) => [label, description]), [["Stage of post_register", "routes.pal:3"], ["email|normalize_email|&create_user(password)|&send_verification|...", "in register"]]);
  assert.deepEqual(flows[1]!.children!.map(({ label, description, look }) => [label, description, look!.icon]), [
    ["normalize_email", "in the code · register.py:8", "pass"], ["&create_user", "here · in the code · register.py:10-15", "pass"],
    ["&send_verification", "in the code · register.py:18", "pass"], ["...", "left open · register.py:19", "ellipsis"]]);
  assert.equal(new Set(hereRows(here.nodes).map(({ id }) => id)).size, hereRows(here.nodes).length, "ids are unique");
});

test("a move inside the routine draws from the same answer, the rules on the new line first; Open here lists the Worklist rows in these lines", () => {
  const moved = hereTree({ context: context.get(`${REGISTER}:13`)!, rules, path: REGISTER, line: 12, text: textOf(REGISTER, 12), pal: false, sources: SOURCES,
    open: [{ row: "inside", label: "Helper changed · normalize_email", owner: "human", place: { path: REGISTER, line: 22, endLine: 24 } },
      { row: "here", label: "Marker · register", owner: "agent", place: { path: REGISTER, line: 13, endLine: 15 } },
      { row: "elsewhere", label: "Marker · login", owner: "human", place: { path: LOGIN, line: 13 } }] });
  assert.deepEqual(hereRules(moved.nodes).slice(0, 2).map(({ slug, description }) => [slug, description.split(" · ")[1]]), [["use_supabase", "on this line"], ["same_error", "in this routine"]]);
  assert.deepEqual(section(moved.nodes, "work")!.children!.map(({ label, description, row, look }) => [label, description, row, look!.icon]), [["Marker · register", "the agent closes", "here", "hubot"]]);
});

test("an unmarked line in a governed routine says no marker covers it; a refusal no rule covers is listed with its line", () => {
  const unmarked = tree(`${REGISTER}:8`);
  const gap = section(unmarked.nodes, "where")!.children!.find(({ kind }) => kind === "gap")!;
  assert.equal(gap.label, "No marker covers this line");
  assert.match(gap.tooltip!, /outside every marker's span/);
  assert.ok(hereRules(unmarked.nodes).every(({ description }) => !description.includes("on this line")));
  const refusing = tree(`${LOGIN}:8 refusing`);
  const raises = section(refusing.nodes, "raises")!;
  assert.deepEqual([raises.label, raises.tooltip, labels(raises.children), raises.children![0]!.code], ["Refuses without a rule (1)", RAISES_TOOLTIP, ["line 8: raise MissingPassword()"], { path: LOGIN, line: 8 }]);
});

test("a routine PAL does not declare: no PAL for it; its marker's rule on this line", () => {
  const here = tree(`${LOGIN}:13`);
  assert.equal(here.description, "check_lockout");
  assert.deepEqual(labels(section(here.nodes, "where")!.children), ["check_lockout", "No PAL for this routine"]);
  assert.match(section(here.nodes, "where")!.children![1]!.tooltip!, /routine login\(email, password\) -> Session/);
  assert.deepEqual(hereRules(here.nodes)[0], { slug: "lockout", description: "[lockout] · on this line · proposed · no test" });
});

test("a PAL file's line: the rule written there, on this line, and its routine; a routine's line names its code", () => {
  const rule = tree("pal/backend/auth/register.pal:3");
  assert.equal(rule.description, "[same_error]");
  assert.deepEqual(rule.range, [2, 5], "the rule's block: a move inside it asks nothing");
  assert.deepEqual(labels(section(rule.nodes, "where")!.children), ["PAL: routine register(email, password) -> Session"]);
  assert.deepEqual(hereRules(rule.nodes), [{ slug: "same_error", description: "[same_error] · on this line · proposed" }]);
  const routine = tree("pal/backend/auth/register.pal:6");
  assert.equal(routine.description, "register");
  assert.deepEqual(routine.range, [1, 6], "the routine's block in PAL");
  assert.deepEqual(section(routine.nodes, "where")!.children!.map(({ label, code }) => [label, code]), [["register", { path: REGISTER, line: 7, endLine: 19 }], ["PAL: routine register(email, password) -> Session", undefined]]);
});

test("a file PAL does not map, or no project reads, is one line; without the Decisions JSON a rule is named by context's own words", () => {
  for (const here of [tree("pal.toml:1"), hereTree({ context: null, rules, path: "notes.txt", line: 1, text: "", pal: false, sources: SOURCES })]) {
    assert.deepEqual(here.nodes.map(({ label, kind }) => [label, kind]), [[NOT_MAPPED, "none"]]);
    assert.equal(here.range, null);
  }
  const bare = tree(`${REGISTER}:13`, [], []);
  assert.deepEqual(hereRules(bare.nodes)[0], { slug: "same_error", description: "[same_error] · on this line" });
  assert.equal(section(bare.nodes, "rules")!.children![0]!.label, words("same_error"));
});

test("with the Notes view's list, Notes holds the notes in the routine's lines, security first, and a rule's tooltip names its doubt", () => {
  const note = (line: number, tags: string[], text: string, extra: Record<string, unknown> = {}) => ({ tags, text, file: "@backend/auth/register.py", line, col: 5, symbol: null, ...extra });
  const notes = [
    note(12, ["doubt"], "Is a timeout the same error too?", { rule: { slug: "same_error", text: words("same_error") } }),
    note(18, ["errors"], "Errors are logged.", { category: "security" }),
    note(23, ["trim"], "In normalize_email, not in register."),
  ];
  const at = `${REGISTER}:13`;
  const here = hereTree({ context: context.get(at)!, rules, path: REGISTER, line: 13, text: textOf(REGISTER, 13), pal: false, sources: SOURCES, notes });
  const listed = section(here.nodes, "notes")!;
  assert.equal(listed.label, "Notes (2)");
  assert.deepEqual(listed.children!.map(({ label, description, look, code }) => [label, description, look!.icon, code]), [
    ["Errors are logged.", "security · register.py:18 · #errors", "shield", { path: REGISTER, line: 18 }],
    ["Is a timeout the same error too?", "note · register.py:12 · #doubt", "note", { path: REGISTER, line: 12 }],
  ]);
  const rule = hereRows(here.nodes).find(({ kind, slug }) => kind === "rule" && slug === "same_error")!;
  assert.match(rule.tooltip!, /Doubt noted: Is a timeout the same error too\? \(backend\/app\/auth\/register.py:12\)/);
  // An empty list: no Notes section, and not the notes context names either.
  assert.equal(section(hereTree({ context: context.get(at)!, rules, path: REGISTER, line: 13, text: textOf(REGISTER, 13), pal: false, sources: SOURCES, notes: [] }).nodes, "notes"), undefined);
});
