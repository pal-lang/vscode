import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { decisionsTree, type RuleJson } from "../../src/decisions.js";
import { doubtsByRule, NO_NOTES, noteEnd, type NoteJson, type NoteNode, notesIn, notesTree } from "../../src/notes.js";
import { holds, nearestHolding } from "../../src/places.js";
import { sourcePaths } from "../../src/project.js";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const cli = resolve(workspace, "node_modules/.bin/pal-cli");
const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };
const SOURCES = sourcePaths(ACME["pal.toml"]!);

const note = (file: string, line: number, tags: string[], text: string, extra: Partial<NoteJson> = {}): NoteJson =>
  ({ tags, text, file, line, col: 5, symbol: null, ...extra });
const LIST: NoteJson[] = [
  note("@backend/auth/register.py", 13, ["doubt", "errors"], "Is a timeout the same error too?", { rule: { slug: "same_error", text: "An existing email gets the same error as an invalid email." } }),
  note("@backend/auth/register.py", 24, ["errors"], "Emails are compared after trimming.", { category: "security" }),
  note("@backend/auth/login.py", 9, ["timing", "lockout"], "The lockout window uses wall-clock time.", { category: "vulnerability" }),
  note("@backend/notes.py", 2, ["doubt"], "Nobody decided this.", { rule: null }),
  note("@web/api/client.ts", 4, ["retry"], "Retries are not capped.", { category: "note" }),
  note("@backend/notes.py", 7, [], "A note with no tag."),
];
const labels = (nodes: readonly NoteNode[] | undefined) => (nodes ?? []).map(({ label }) => label);
const rows = (nodes: readonly NoteNode[]): NoteNode[] => nodes.flatMap((node) => [node, ...rows(node.children ?? [])]);

test("the tree: vulnerabilities, security and doubts first, then each tag alphabetically with every note under each of its tags, then no tag", () => {
  const { nodes, description } = notesTree({ notes: LIST }, SOURCES);
  assert.equal(description, "6 notes");
  assert.deepEqual(labels(nodes), ["Vulnerabilities (1)", "Security (1)", "Doubts (2)", "By tag", "No tag (1)"]);
  // The ones that matter most are open at once: no row to expand above a security note.
  assert.deepEqual(nodes.map(({ expanded }) => expanded), [true, true, true, true, true]);
  assert.deepEqual(labels(nodes[3]!.children), ["doubt (2)", "errors (2)", "lockout (1)", "retry (1)", "timing (1)"]);
  assert.ok(nodes[3]!.children!.every(({ expanded }) => !expanded), "tags collapsed");
  assert.deepEqual(labels(nodes[3]!.children![1]!.children), ["Is a timeout the same error too?", "Emails are compared after trimming."]);
  // A note with two tags is under each; every note is under a tag or under No tag.
  const byTag = rows(nodes[3]!.children!).filter(({ kind }) => kind === "note");
  assert.equal(byTag.filter(({ label }) => label === "The lockout window uses wall-clock time.").length, 2);
  assert.deepEqual(new Set([...byTag, ...nodes[4]!.children!].map(({ label }) => label)), new Set(LIST.map(({ text }) => text)));
  // Ids are unique; every note row opens its line, by repository path.
  const all = rows(nodes);
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length);
  assert.ok(all.filter(({ kind }) => kind === "note").every(({ code }) => code && code.line > 0));
  assert.deepEqual(nodes[0]!.children![0]!.code, { path: "backend/app/auth/login.py", line: 9 });
  assert.deepEqual(nodes[4]!.children![0]!.code, { path: "backend/app/notes.py", line: 7 });
});

test("a note's row: its text, file:line, its icon by category; a doubt names its rule's words; the tooltip says it all", () => {
  const { nodes } = notesTree({ notes: LIST }, SOURCES);
  const [vulnerability] = nodes[0]!.children!;
  const [security] = nodes[1]!.children!;
  const [doubt, loose] = nodes[2]!.children!;
  assert.deepEqual([vulnerability!.label, vulnerability!.description, vulnerability!.look], ["The lockout window uses wall-clock time.", "login.py:9", { icon: "shield", color: "list.errorForeground" }]);
  assert.deepEqual([security!.description, security!.look], ["register.py:24", { icon: "shield", color: "list.warningForeground" }]);
  assert.deepEqual([nodes[0]!.look, nodes[1]!.look, nodes[2]!.look], [{ icon: "shield", color: "list.errorForeground" }, { icon: "shield", color: "list.warningForeground" }, { icon: "comment-unresolved", color: "charts.orange" }]);
  assert.deepEqual([doubt!.description, doubt!.slug, doubt!.look], ["An existing email gets the same error as an invalid email. · register.py:13", "same_error", { icon: "note", color: "descriptionForeground" }]);
  assert.equal(loose!.description, "beside no rule · notes.py:2");
  assert.equal(doubt!.tooltip, [
    "Is a timeout the same error too?", "Tags: `doubt`, `errors`", "Category: note",
    "Doubt beside the rule **An existing email gets the same error as an invalid email.** `[same_error]`", "`backend/app/auth/register.py:13`",
  ].join("\n\n"));
  assert.match(vulnerability!.tooltip!, /Category: vulnerability, verified by its author/);
  assert.match(loose!.tooltip!, /A doubt beside no rule/);
  assert.doesNotMatch(security!.tooltip!, /beside/);
  // A doubt outside the Doubts group is named by its place, as every other note.
  assert.equal(rows(nodes[3]!.children!).find(({ id }) => id.startsWith("tag/doubt/@backend/auth"))!.description, "register.py:13");
});

test("an empty list is no tree; a list with only plain notes has only By tag", () => {
  assert.deepEqual(notesTree({ notes: [] }, SOURCES), { nodes: [], description: "" });
  assert.deepEqual(notesTree({}, SOURCES), { nodes: [], description: "" });
  assert.match(NO_NOTES, /^No notes yet\. A session leaves one with a pal-note: comment\.$/);
  assert.deepEqual(labels(notesTree({ notes: [LIST[4]!] }, SOURCES).nodes), ["By tag"]);
  assert.equal(notesTree({ notes: [LIST[4]!] }, SOURCES).description, "1 note");
});

test("PAL Here's notes are those in the routine's lines, vulnerabilities first; a rule's doubts are named by its slug", () => {
  assert.deepEqual(notesIn(LIST, "backend/app/auth/register.py", [7, 19], SOURCES).map(({ line }) => line), [13]);
  assert.deepEqual(notesIn(LIST, "backend/app/auth/register.py", [1, 30], SOURCES).map(({ line }) => line), [24, 13], "security before a plain note");
  assert.deepEqual(notesIn(LIST, "backend/app/auth/login.py", [10, 20], SOURCES), []);
  const doubts = doubtsByRule(LIST, SOURCES);
  assert.deepEqual([...doubts], [["same_error", [{ text: "Is a timeout the same error too?", path: "backend/app/auth/register.py", line: 13 }]]]);
  // The Decisions view's tooltip of a rule with a doubt names it; without the list it is as before.
  const rule: RuleJson = { slug: "same_error", text: "An existing email gets the same error as an invalid email.", file: "backend/app/auth/register.py", line: 14, more: 0,
    tests: "2/2", standing: "agreed", doubt: true, refuses: false, source: "backend", pal: { path: "pal/backend/auth/register.pal", line: 2, endLine: 4 }, reasons: [],
    places: [{ path: "backend/app/auth/register.py", line: 13, endLine: 15 }], cases: [], open: { human: 0, agent: 0, implement: 0 } };
  const node = (map?: typeof doubts) => decisionsTree({ rules: [rule] }, "file", false, map).nodes[0]!.children![0]!;
  const tooltip = (map?: typeof doubts) => node(map).tooltip!;
  // And a row of its own under the rule, which opens the note's line beside the rule.
  const noted = node(doubts).children!.find(({ kind }) => kind === "doubts")!;
  assert.deepEqual(noted.children!.map(({ kind, label, description, code, pal }) => ({ kind, label, description, code, pal })),
    [{ kind: "doubt", label: "Is a timeout the same error too?", description: "register.py:13 · backend/app/auth", code: { path: "backend/app/auth/register.py", line: 13 }, pal: { path: "pal/backend/auth/register.pal", line: 2, endLine: 4 } }]);
  assert.ok(!node().children!.some(({ kind }) => kind === "doubts"));
  assert.match(tooltip(doubts), /\n\nDoubt noted: Is a timeout the same error too\? \(backend\/app\/auth\/register.py:13\)\n\n/);
  assert.doesNotMatch(tooltip(), /Doubt noted/);
});

test("a note's highlight: the comment with its continuation lines and the statement below it, past other comments", () => {
  const python = [
    "def register(email):",
    "    # pal-note: [doubt] Is a timeout",
    "    #   the same error too?",
    "    # pal-intent: same_error An existing email gets the same error.",
    "",
    "    raise RegistrationError()",
    "    # pal-note: [last] At the end.",
  ];
  assert.equal(noteEnd(python, 2), 6);
  assert.equal(noteEnd(python, 7), 7, "nothing below: the note alone");
  assert.equal(noteEnd(python, 1), 1, "no note on the line");
  const ts = ["  //  pal-note: [share] {category:security} The browser owns this dialog.", "  shareTask(todo);"];
  assert.equal(noteEnd(ts, 1), 2);
  // A note's row checks that its line still holds a note, and finds it when lines were typed above.
  assert.ok(holds(python[1]!, { note: true }));
  assert.ok(!holds(python[3]!, { note: true }));
  assert.equal(nearestHolding(["x", ...python], 2, { note: true }), 3);
});

test("on the fixture with notes added, the tree's groups count what note --category lists for each category", () => {
  const root = mkdtempSync(join(tmpdir(), "pal-notes-"));
  try {
    const files = { ...ACME,
      "backend/app/auth/register.py": ACME["backend/app/auth/register.py"]!
        .replace("    # pal-intent: same_error", "    # pal-note: [doubt, errors] Is a timeout the same error too?\n    # pal-intent: same_error")
        .replace("    return email.strip().lower()", "    # pal-note: [errors] {category:security} Emails are compared after trimming.\n    return email.strip().lower()"),
      "backend/app/notes.py": "# pal-note: [timing] {category:vulnerability} A verified issue.\n# pal-note: [cleanup, timing] Two tags.\nVALUE = 1\n" };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const listed = (category: string) => (JSON.parse(spawnSync(cli, ["note", "--category", category, "--limit", "100", "--json"], { cwd: root, encoding: "utf8" }).stdout) as { notes: NoteJson[] }).notes;
    const [plain, security, vulnerability] = [listed("note"), listed("security"), listed("vulnerability")];
    const { nodes, description } = notesTree({ notes: [...plain, ...security, ...vulnerability] }, SOURCES);
    assert.deepEqual(labels(nodes), [`Vulnerabilities (${vulnerability.length})`, `Security (${security.length})`, "Doubts (1)", "By tag"]);
    assert.equal(description, `${plain.length + security.length + vulnerability.length} notes`);
    assert.equal(nodes[2]!.children![0]!.description, "An existing email gets the same error as an invalid email. · register.py:13");
    assert.deepEqual(labels(nodes[3]!.children), ["cleanup (1)", "doubt (1)", "errors (2)", "timing (2)"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
