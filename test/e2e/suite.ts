/**
 * The extension's functional tests, run inside VS Code on chapter 12's project
 * (`run.ts`). Each feature is read back through VS Code's own commands, the way
 * the editor asks for it, and compared with what `pal-cli` prints.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import * as vscode from "vscode";
import { CHANGED, type CheckResult, type DraftResult, type KeepResult, SAVE_FIRST } from "../../src/commands.js";
import type { DecisionViewNode } from "../../src/decisions-view.js";
import { type DecisionsJson, decisionsTree, type RuleJson, ruleNodes } from "../../src/decisions.js";
import { slugMarks } from "../../src/slugs.js";
import type { PalApi } from "../../src/extension.js";
import { type ContextJson, NOT_MAPPED, RAISES_TOOLTIP } from "../../src/here.js";
import { FROM_SAVE, type HereViewNode } from "../../src/here-view.js";
import type { NoteViewNode } from "../../src/notes-view.js";
import { readSourcePaths } from "../../src/project.js";
import { decodeTokens, type Legend } from "../../src/tokens.js";
import type { ViewNode } from "../../src/view.js";
import type { Shown, ViewPanel } from "../../src/views-panel.js";
import { contextValue, openCounts, type StatusJson, statusBar, type WorkNode, worklistTree } from "../../src/worklist.js";
import { runAll, test, until } from "./harness.js";

const root = process.env.PAL_FIXTURE!;
const cli = process.env.PAL_CLI!;
const uriOf = (path: string) => vscode.Uri.file(join(root, path));
const disk = (path: string) => readFileSync(join(root, path), "utf8");
/** The record's files (`.pal-record` under `pal/`), as repository paths. */
const recordFiles = (): string[] => {
  const found: string[] = [];
  const walk = (folder: string): void => {
    let names: import("node:fs").Dirent[];
    try { names = readdirSync(join(root, folder), { withFileTypes: true }); } catch { return; }
    for (const item of names) {
      if (item.isDirectory()) walk(`${folder}/${item.name}`);
      else if (item.name === ".pal-record") found.push(`${folder}/${item.name}`);
    }
  };
  walk("pal");
  return found.sort();
};
const recordText = (): string => recordFiles().map(disk).join("");
const removeRecord = (): void => {
  for (const path of recordFiles()) rmSync(join(root, path), { force: true });
  rmSync(join(root, "pal", ".gitattributes"), { force: true });
  rmSync(join(root, "pal-record.json"), { force: true });
};
let api: PalApi;

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<PalApi>("pal-lang.pal");
  assert.ok(extension, "the extension is installed under its ID");
  api = await extension.activate();
  await api.ready;
  await runAll();
}

async function open(path: string, column = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
  return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriOf(path)), { viewColumn: column, preview: false });
}

/** Replaces the whole buffer, leaving it unsaved. */
async function setText(editor: vscode.TextEditor, text: string): Promise<void> {
  const document = editor.document;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
  assert.ok(await vscode.workspace.applyEdit(edit));
}

/** Reverts every unsaved buffer to its file, then closes all editors. */
async function reset(): Promise<void> {
  for (const document of vscode.workspace.textDocuments) {
    if (!document.isDirty) continue;
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}

async function tokens(path: string) {
  const uri = uriOf(path);
  const legend = await vscode.commands.executeCommand<Legend | undefined>("vscode.provideDocumentSemanticTokensLegend", uri);
  const result = await vscode.commands.executeCommand<vscode.SemanticTokens | undefined>("vscode.provideDocumentSemanticTokens", uri);
  return legend && result ? decodeTokens(result.data, legend) : undefined;
}

async function hovers(path: string, line: number, character: number): Promise<string[]> {
  const found = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", uriOf(path), new vscode.Position(line, character));
  return found.flatMap((hover) => hover.contents.map((content) => (typeof content === "string" ? content : content.value)));
}

async function definitions(path: string, line: number, character: number): Promise<string[]> {
  const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>("vscode.executeDefinitionProvider", uriOf(path), new vscode.Position(line, character));
  return found.map((item) => {
    const [uri, range] = "targetUri" in item ? [item.targetUri, item.targetRange] : [item.uri, item.range];
    return `${relative(root, uri.fsPath)}:${range.start.line}:${range.start.character}`;
  });
}

const palDiagnostics = (path: string) => vscode.languages.getDiagnostics(uriOf(path)).filter((item) => item.source === "pal");

const PRICING = "pal/backend/checkout/pricing.pal";
const ROUND_CENTS = (text: string) => text.replace("&clamp_total|...", "&clamp_total|&round_cents");

test("registers PAL and starts pal-cli lsp serve from pal.cliPath", async () => {
  assert.ok((await vscode.languages.getLanguages()).includes("pal"));
  assert.equal(api.cli(), cli);
  assert.equal((await open("pal/backend/auth/register.pal")).document.languageId, "pal");
  await reset();
});

test("the server names protocol 7 and its build; the status bar shows the Worklist's counts and opens it", async () => {
  const server = api.server();
  assert.deepEqual((server?.capabilities as { experimental?: unknown }).experimental, { pal: { protocol: 7 } });
  const { version, build } = JSON.parse(spawnSync(cli, ["version", "--json"], { cwd: root, encoding: "utf8" }).stdout) as { version: string; build: string };
  assert.equal(server?.serverInfo?.version, `${version} ${build.slice("sha256:".length, "sha256:".length + 12)}`);
  const counted = () => openCounts(worklistTree(JSON.parse(spawnSync(cli, ["status", "--json"], { cwd: root, encoding: "utf8" }).stdout) as StatusJson, readSourcePaths(root)));
  await api.worklist.refresh();
  const expected = statusBar({ kind: "ok", projects: [{ name: "x", counts: counted() }] });
  assert.deepEqual(api.statusBar(), { ...expected, visible: true });
  assert.match(api.statusBar().text, /^\$\(account\) \d+  \$\(hubot\) \d+$/);
  const original = disk(PRICING);
  writeFileSync(join(root, PRICING), ROUND_CENTS(original));
  try {
    await until(() => api.statusBar().text.includes("$(error) 1"), "the bar after a stage to implement appears");
    assert.deepEqual(api.statusBar(), { ...statusBar({ kind: "ok", projects: [{ name: "x", counts: counted() }] }), visible: true });
    assert.match(api.statusBar().tooltip, /1 to implement or blocked$/);
  } finally {
    writeFileSync(join(root, PRICING), original);
  }
  await until(() => !api.statusBar().text.includes("$(error)"), "the bar after the stage is back");
  // The item's click: the Worklist view's own focus command.
  assert.ok((await vscode.commands.getCommands(true)).includes("pal.worklist.focus"));
  await vscode.commands.executeCommand("pal.worklist.focus");
});

test("a pal-cli from another build shows no data, names the older side and the fix, and fits again", async () => {
  const fitting = api.server()!;
  try {
    const older = await api.testOnly.applyServer({ experimental: { pal: { protocol: 0 } } }, { name: "pal-cli", version: "0.0.0 0123456789ab" });
    assert.deepEqual(older, { status: "mismatch", message: `This PAL extension is newer than the pal-cli it started (${cli}, 0.0.0 0123456789ab). Update pal-cli, or set pal.cliPath.` });
    assert.deepEqual(api.worklist.nodes, []);
    assert.deepEqual(api.statusBar(), { text: "$(warning) PAL", tooltip: older.message, warning: true, visible: true });
    const unknown = await api.testOnly.applyServer({ hoverProvider: true }, { name: "pal-cli" });
    assert.match(unknown.message!, /newer than the pal-cli it started \(.*, an older build\)/);
    assert.deepEqual(await api.worklist.refresh(), [], "a refresh loads nothing either");
    const newer = await api.testOnly.applyServer({ experimental: { pal: { protocol: 8 } } });
    assert.deepEqual(newer, { status: "mismatch", message: "pal-cli is newer than this PAL extension. Install the extension from the same build." });
    assert.deepEqual(api.worklist.nodes, []);
    await until(() => api.decisions.nodes.length === 0, "no rule in the Decisions view either");
  } finally {
    const back = await api.testOnly.applyServer(fitting.capabilities, fitting.serverInfo);
    assert.deepEqual(back, { status: "ok", message: null });
  }
  assert.ok(api.worklist.nodes.length > 0);
  await vscode.commands.executeCommand("pal.decisions.focus");
  await until(() => api.decisions.nodes.length > 0, "the Decisions view back once they fit");
  assert.equal(api.statusBar().warning, false);
});

test("diagnostics are published, ranged over the reference", async () => {
  await open("pal/backend/core/errors.pal");
  const [warning] = await until(() => palDiagnostics("pal/backend/core/errors.pal").length > 0 && palDiagnostics("pal/backend/core/errors.pal"), "W201 in errors.pal");
  assert.equal(warning!.code, "W201");
  assert.equal(warning!.severity, vscode.DiagnosticSeverity.Warning);
  assert.deepEqual([warning!.range.start.line, warning!.range.start.character, warning!.range.end.character], [0, 31, 39]);
  await reset();
});

test("stages are coloured by kind and state; code files keep their own language's tokens", async () => {
  await open("pal/backend/auth/register.pal");
  const register = await until(() => tokens("pal/backend/auth/register.pal"), "register.pal tokens");
  assert.deepEqual(
    register.map((token) => `${token.line}:${token.character} ${token.type} ${token.modifiers.join(",")}`),
    ["0:37 class mapped", "5:9 parameter mapped", "5:15 function implemented", "5:31 anchor implemented", "5:44 parameter mapped", "5:54 anchor implemented", "7:34 type mapped"],
  );
  assert.deepEqual(api.looks(uriOf("pal/backend/auth/register.pal")), { pending: [], declared: [], unresolved: [] }, "nothing dim or underlined when every stage is implemented");
  await open("pal/web/api/client.pal");
  const client = await until(() => tokens("pal/web/api/client.pal"), "client.pal tokens");
  assert.ok(client.some((token) => token.line === 9 && token.character === 6 && token.type === "anchor" && token.modifiers.includes("implemented")));
  await open("backend/app/auth/register.py");
  assert.equal(await tokens("backend/app/auth/register.py"), undefined, "PAL answers no tokens for code");
  await reset();
});

test("pending, declared and unresolved stages get their looks as unsaved edits are typed", async () => {
  const pal = await open("pal/backend/auth/register.pal");
  await until(() => tokens("pal/backend/auth/register.pal"), "tokens");
  const code = await open("backend/app/auth/register.py", vscode.ViewColumn.Two);
  await setText(code, code.document.getText().replace("    email = normalize_email(email)\n", ""));
  const pending = await until(() => api.looks(pal.document.uri).pending.length > 0 && api.looks(pal.document.uri).pending, "a pending look");
  assert.deepEqual(pending.map((range) => [range.start.line, range.start.character, range.end.character]), [[5, 15, 30]]);

  await vscode.window.showTextDocument(pal.document, vscode.ViewColumn.One);
  await setText(pal, pal.document.getText().replace("&send_verification|...", "&send_verification|audit|...") + "\nroutine audit(email)\n");
  const declared = await until(() => api.looks(pal.document.uri).declared.length > 0 && api.looks(pal.document.uri).declared, "a declared look");
  assert.deepEqual(declared.map((range) => [range.start.line, range.start.character, range.end.character]), [[5, 73, 78]]);

  const pricing = await open(PRICING);
  await setText(pricing, ROUND_CENTS(pricing.document.getText()));
  const unresolved = await until(() => api.looks(pricing.document.uri).unresolved.length > 0 && api.looks(pricing.document.uri).unresolved, "an unresolved look");
  assert.deepEqual(unresolved.map((range) => [range.start.line, range.start.character, range.end.character]), [[2, 55, 67]]);
  assert.equal(disk(PRICING).includes("&round_cents"), false, "nothing is written");
  await reset();
  await open(PRICING);
  await until(() => api.looks(uriOf(PRICING)).unresolved.length === 0, "the look gone after reverting");
  await reset();
});

test("hovers on stages, omissions, intents, markers and proof tags", async () => {
  await open("pal/backend/auth/register.pal");
  const stage = await until(async () => (await hovers("pal/backend/auth/register.pal", 5, 35)).find((text) => text.includes("&create_user")), "a stage hover");
  assert.match(stage, /^\*\*`&create_user`\*\* · anchored stage · implemented\n\n`@backend\/auth\/register\.py:10-15` in `register\(\)`[\s\S]*governed by: same_error \(local\) \+ 7 inherited$/);
  assert.ok((await hovers("pal/backend/auth/register.pal", 5, 74)).includes("**omission fill** · `@backend/auth/register.py:19`\n\n```python\n    return session.Session(user=user)\n```"));
  assert.ok((await hovers("pal/backend/auth/register.pal", 1, 4)).some((text) => text.startsWith("**`[same_error]`** · placed\n\nAn existing email gets the same error as an invalid email.")));
  await open("backend/app/auth/register.py");
  assert.ok((await hovers("backend/app/auth/register.py", 12, 8)).includes("**`[same_error]`** · placed · `pal/backend/auth/register.pal:2`\n\nAn existing email gets the same error as an invalid email."));
  assert.ok((await hovers("backend/app/auth/register.py", 8, 4)).includes("**`pal-anchor: create_user`**\n\n- stage of `register` (`pal/backend/auth/register.pal:6`) · implemented"));
  await open("frontend/src/api/client.ts");
  assert.ok((await hovers("frontend/src/api/client.ts", 5, 4)).some((text) => text.startsWith("**`pal-anchor: handleUnauthorized`**")));
  await reset();
});

test("go to definition from PAL to code and from code to PAL, in Python and TypeScript", async () => {
  await open("pal/backend/auth/register.pal");
  assert.deepEqual(await until(async () => { const found = await definitions("pal/backend/auth/register.pal", 5, 35); return found.length > 0 && found; }, "a definition"), ["backend/app/auth/register.py:8:0"]);
  assert.deepEqual(await definitions("pal/backend/auth/register.pal", 0, 9), ["backend/app/auth/register.py:6:0"]);
  assert.deepEqual(await definitions("pal/backend/auth/register.pal", 3, 8), ["backend/tests/auth/test_register.py:0:0"]);
  await open("backend/app/auth/register.py");
  assert.deepEqual(await definitions("backend/app/auth/register.py", 8, 4), ["pal/backend/auth/register.pal:5:31"]);
  assert.deepEqual(await definitions("backend/app/auth/register.py", 7, 12), ["pal/backend/auth/register.pal:5:15"]);
  await open("pal/web/api/client.pal");
  assert.deepEqual(await definitions("pal/web/api/client.pal", 9, 8), ["frontend/src/api/client.ts:5:0"]);
  await open("frontend/src/api/client.ts");
  assert.ok((await definitions("frontend/src/api/client.ts", 5, 4)).includes("pal/web/api/client.pal:9:6"));
  await reset();
});

/** The document an open row's place is shown in, with its highlight; `undefined` when it is not shown or not marked. */
function marked(place: { path: string } | undefined) {
  if (!place) return undefined;
  const editor = vscode.window.visibleTextEditors.find((item) => item.document.uri.fsPath === place.path);
  const mark = api.highlights().find((item) => item.path === place.path);
  return editor && mark ? { editor, mark, text: editor.document.getText(mark.range), first: editor.document.lineAt(mark.range.start.line).text } : undefined;
}

test("a Worklist row highlights the lines it is about, the rule's whole block, and selects nothing", async () => {
  await reset();
  const tree = await api.worklist.refresh();
  const intent = ruleRowOf(tree, "same_error");
  assert.ok(intent?.code && intent.pal);
  assert.equal(intent.rowKind, "rule");
  assert.equal(intent.label, "same_error", "the rule by its slug");
  assert.equal(intent.description, "pal/backend/auth/register.pal:2");
  assert.deepEqual(intent.tooltip!.split("\n\n").slice(0, 2), ["**An existing email gets the same error as an invalid email.** `[same_error]`", "The rule and the code it governs"]);
  assert.equal(intent.children?.[0]?.label, "Marker");
  assert.equal(intent.children?.[0]?.active, false);
  assert.ok(intent.code.endLine && intent.code.endLine > intent.code.line);
  await api.worklist.open(intent);
  const code = marked(intent.code)!;
  assert.ok(code, "the code side is shown and highlighted");
  assert.deepEqual([code.mark.range.start.line + 1, code.mark.range.end.line + 1], [intent.code.line, intent.code.endLine]);
  assert.ok(code.editor.selection.isEmpty, "nothing is selected");
  assert.equal(code.editor.selection.active.line + 1, intent.code.line, "the cursor is on the marker");
  assert.equal(code.editor.selection.active.character, code.first.search(/\S/), "at its first non-blank column");
  assert.match(code.first, /pal-intent: same_error/);
  // The rule is written over several lines: its head, its wording and its cases are all highlighted.
  const pal = marked(intent.pal)!;
  assert.ok(pal.mark.range.end.line > pal.mark.range.start.line, "more than the head line");
  assert.match(pal.first, /!! \[same_error\]/);
  assert.match(pal.text, /\?\? \[/);
  assert.ok(pal.editor.selection.isEmpty);
  // PAL in the first group, code in the second; both preview tabs.
  assert.equal(pal.editor.viewColumn, vscode.ViewColumn.One);
  assert.equal(code.editor.viewColumn, vscode.ViewColumn.Two);
  assert.ok(vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs).every(({ isPreview }) => isPreview));
  assert.equal(api.notice(), null);
  // A group header has no place: a click expands it. A row with a place opens, and only its twistie expands it.
  assert.equal(api.worklist.getTreeItem(tree[0]!).command, undefined);
  assert.equal(api.worklist.getTreeItem(intent).command?.command, "pal.worklist.open");
  // Typing in the document clears its highlight.
  await setText(code.editor, `\n${code.editor.document.getText()}`);
  assert.equal(marked(intent.code), undefined, "an edit clears the highlight");
  assert.ok(marked(intent.pal), "the other side keeps its own");
  await reset();
});

test("every Worklist row opens what its label names, at most two preview tabs in all", async () => {
  await reset();
  const rows = reviewRows(await api.worklist.refresh()).filter((node) => node.pal || node.code);
  const seen = new Set<string>();
  const unique = rows.filter((node) => {
    const key = JSON.stringify([node.rowKind, node.pal, node.code, node.focus, node.expect]);
    return !seen.has(key) && seen.add(key);
  });
  assert.ok(unique.length >= 20, `${unique.length} rows`);
  const kinds = new Set<string>();
  for (const node of unique) {
    await api.worklist.open(node);
    const why = `${node.label} · ${node.description}`;
    assert.equal(api.notice(), null, why);
    kinds.add(node.rowKind ?? "none");
    const code = node.code && marked(node.code);
    const pal = node.pal && marked(node.pal);
    if (node.code) assert.ok(code, `code shown: ${why}`);
    if (node.pal) assert.ok(pal, `PAL shown: ${why}`);
    for (const side of [code, pal]) if (side) assert.ok(side.editor.selections.every((selection) => selection.isEmpty), why);
    const slug = /`\[([\w-]+)\]`/.exec(node.tooltip ?? "")?.[1];
    if (pal && slug && ["rule", "marker", "wording", "governed", "dependency"].includes(node.rowKind ?? "")) assert.match(pal.first, new RegExp(`!! \\[${slug}[\\]:]`), why);
    if (!code) continue;
    if (node.rowKind === "rule" || node.rowKind === "marker" || node.rowKind === "wording") assert.match(code.first, /pal-intent: /, why);
    if (node.rowKind === "governed" && node.focus) {
      assert.ok(code.mark.focus, why);
      assert.match(code.editor.document.lineAt(code.mark.focus.start.line).text, /pal-intent: /, why);
      assert.equal(code.editor.selection.active.line, code.mark.focus.start.line, `the cursor on the marker: ${why}`);
    }
    if (node.rowKind === "dependency") {
      const name = /(?:\S+\.)?(\w+)$/.exec(node.routine ?? "")?.[1];
      assert.ok(name && code.text.includes(name), `the routine ${name}: ${why}`);
    }
    if (node.rowKind === "test") assert.match(code.first, /pal-proof: /, why);
  }
  assert.ok(["rule", "marker", "governed", "dependency"].every((kind) => kinds.has(kind)), [...kinds].join(", "));
  const tabs = vscode.window.tabGroups.all.flatMap(({ tabs: open }) => open);
  assert.ok(tabs.length <= 2, `${unique.length} opens leave ${tabs.length} tabs`);
  assert.ok(tabs.every(({ isPreview }) => isPreview), "none pinned");
  await reset();
});

test("a row says when its lines are from the last save, follows a marker typed down, and says when it moved", async () => {
  await reset();
  const intent = ruleRowOf(await api.worklist.refresh(), "same_error")!;
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(intent.code!.path));
  const editor = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Two, preview: false });
  const original = document.getText();
  await setText(editor, `\n\n\n${original}`);
  await api.worklist.open(intent);
  assert.equal(api.notice(), "PAL: lines are from the last save; save to refresh.");
  const moved = marked(intent.code)!;
  assert.equal(moved.mark.range.start.line + 1, intent.code!.line + 3, "the highlight follows the marker three lines down");
  assert.match(moved.first, /pal-intent: same_error/);
  await setText(editor, original.replace("pal-intent: same_error", "pal-intent: other_rule"));
  await api.worklist.open(intent);
  assert.equal(api.notice(), "PAL: this place moved since the last save.");
  assert.equal(marked(intent.code)!.mark.range.start.line + 1, intent.code!.line, "the recorded line");
  await reset();
});

test("the highlight goes when another row opens or the cursor has left it for four seconds; Enter moves focus to the code", async () => {
  await reset();
  const rows = reviewRows(await api.worklist.refresh());
  const [first, second] = rows.filter((node) => node.rowKind === "rule" && node.code && node.pal && !node.code.path.endsWith(".ts"));
  assert.ok(first && second && first.code!.path !== second.code!.path);
  await api.worklist.open(first);
  assert.ok(marked(first.code));
  await api.worklist.open(second);
  assert.equal(api.highlights().some(({ path }) => path === first.code!.path), false, "another row clears it");
  const code = marked(second.code)!;
  const outside = new vscode.Position(code.mark.range.end.line + 1 < code.editor.document.lineCount ? code.mark.range.end.line + 1 : 0, 0);
  code.editor.selection = new vscode.Selection(outside, outside);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.ok(marked(second.code), "kept while four seconds have not passed");
  await until(() => !marked(second.code), "the highlight gone four seconds after it was drawn", 8000);
  // Enter: the extension's keybinding opens the focused row as a click does, then moves focus to its code.
  const keys = vscode.extensions.getExtension("pal-lang.pal")!.packageJSON.contributes.keybindings as { command: string; key: string; when: string }[];
  assert.ok(keys.some(({ command, key, when }) => command === "pal.worklist.enter" && key === "enter" && when.includes("focusedView == pal.worklist")));
  // The harness window has no keyboard focus, so the key cannot be pressed here: the test sets what its command sets, then opens.
  await reset();
  const root = rows.find((node) => node.rowKind === "rule" && node.code && node.pal)!;
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  await api.worklist.open(root);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.One, "a click leaves focus where it was");
  await reset();
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  api.worklist.focusCodeNext();
  await api.worklist.open(root);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.Two, "Enter moves focus to the code");
  assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, root.code!.path);
  await reset();
});

/** Each visible editor in an editor group (not the Output panel's) as `path@column`, sorted. */
const inSight = () => vscode.window.visibleTextEditors.filter(({ viewColumn }) => viewColumn !== undefined).map((editor) => `${relative(root, editor.document.uri.fsPath)}@${editor.viewColumn}`).sort();
/** A group's tabs in order: a file by its path, `(preview)` after a preview tab, anything else by its label. */
const tabsOf = (column: vscode.ViewColumn) => (vscode.window.tabGroups.all.find((group) => group.viewColumn === column)?.tabs ?? [])
  .map(({ input, isPreview, label }) => `${input instanceof vscode.TabInputText ? relative(root, input.uri.fsPath) : label}${isPreview ? " (preview)" : ""}`);
/** What was in sight at each change of the visible editors while `run` ran: the number of groups and each editor's place. */
async function watched(run: () => Promise<void>): Promise<{ groups: number; editors: string[] }[]> {
  const seen: { groups: number; editors: string[] }[] = [];
  const subscription = vscode.window.onDidChangeVisibleTextEditors(() => seen.push({ groups: vscode.window.tabGroups.all.length, editors: inSight() }));
  try { await run(); } finally { subscription.dispose(); }
  return seen;
}
const editorLayout = () => vscode.commands.executeCommand<unknown>("vscode.getEditorLayout");

test("a row with PAL and code opens both side by side in one step: from one group, two; the file that was showing keeps its tab; focus as a click or Enter says", async () => {
  const intent = ruleRowOf(await api.worklist.refresh(), "same_error")!;
  assert.ok(intent.pal && intent.code);
  const [pal, code] = [relative(root, intent.pal.path), relative(root, intent.code.path)];
  const other = "backend/app/checkout/pricing.py";
  const both = [`${code}@2`, `${pal}@1`];
  const palAlone = (seen: { groups: number; editors: string[] }[]) => seen.some(({ groups, editors }) => groups === 1 && editors.join() === `${pal}@1`);

  // One empty group.
  await reset();
  assert.equal(vscode.window.tabGroups.all.length, 1);
  let seen = await watched(() => api.worklist.open(intent));
  assert.equal(vscode.window.tabGroups.all.length, 2, "two groups");
  assert.deepEqual(inSight(), both, "both in sight when the open resolves");
  assert.ok(marked(intent.pal) && marked(intent.code), "both highlighted");
  assert.deepEqual([tabsOf(vscode.ViewColumn.One), tabsOf(vscode.ViewColumn.Two)], [[`${pal} (preview)`], [`${code} (preview)`]]);
  assert.ok(!palAlone(seen), `never the PAL file alone in one group: ${JSON.stringify(seen)}`);

  // One group with a file open: its tab stays, the PAL preview beside it; a click leaves the first group active.
  await reset();
  await open(other);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  seen = await watched(() => api.worklist.open(intent));
  assert.equal(vscode.window.tabGroups.all.length, 2, "two groups");
  assert.deepEqual(inSight(), both, "both in sight when the open resolves");
  assert.ok(marked(intent.pal) && marked(intent.code), "both highlighted");
  assert.deepEqual(tabsOf(vscode.ViewColumn.One), [other, `${pal} (preview)`], "the file's tab kept");
  assert.deepEqual(tabsOf(vscode.ViewColumn.Two), [`${code} (preview)`]);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.One, "a click moves no focus");
  assert.ok(!palAlone(seen), `never the PAL file alone in one group: ${JSON.stringify(seen)}`);

  // The same file in a preview tab: the PAL preview takes its place, as VS Code's preview does.
  await reset();
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriOf(other)), { preview: true });
  await api.worklist.open(intent);
  assert.deepEqual([tabsOf(vscode.ViewColumn.One), tabsOf(vscode.ViewColumn.Two)], [[`${pal} (preview)`], [`${code} (preview)`]]);

  // Enter: focus goes to the code.
  await reset();
  await open(other);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  api.worklist.focusCodeNext();
  seen = await watched(() => api.worklist.open(intent));
  assert.deepEqual(inSight(), both);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.Two, "Enter moves focus to the code");
  assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, intent.code.path);
  assert.ok(!palAlone(seen), `never the PAL file alone in one group: ${JSON.stringify(seen)}`);
  await reset();
});

test("from two groups a row uses them as they are; from three it leaves the third alone; a row with one place opens in the active group", async () => {
  const intent = ruleRowOf(await api.worklist.refresh(), "same_error")!;
  assert.ok(intent.pal && intent.code);
  const [pal, code] = [relative(root, intent.pal.path), relative(root, intent.code.path)];
  const [first, second, third] = ["backend/app/checkout/pricing.py", "pal/backend/checkout/pricing.pal", "backend/app/checkout/service.py"];

  await reset();
  await open(first, vscode.ViewColumn.One);
  await open(second, vscode.ViewColumn.Two);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  let layout = await editorLayout();
  await api.worklist.open(intent);
  assert.deepEqual(await editorLayout(), layout, "the layout as it was");
  assert.deepEqual(inSight(), [`${code}@2`, `${pal}@1`]);
  assert.deepEqual([tabsOf(vscode.ViewColumn.One), tabsOf(vscode.ViewColumn.Two)], [[first, `${pal} (preview)`], [second, `${code} (preview)`]]);
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.One);

  await reset();
  await open(first, vscode.ViewColumn.One);
  await open(second, vscode.ViewColumn.Two);
  await open(third, vscode.ViewColumn.Three);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  layout = await editorLayout();
  await api.worklist.open(intent);
  assert.deepEqual(await editorLayout(), layout, "the layout as it was");
  assert.equal(vscode.window.tabGroups.all.length, 3);
  assert.deepEqual(inSight(), [`${code}@2`, `${third}@3`, `${pal}@1`].sort());
  assert.deepEqual(tabsOf(vscode.ViewColumn.Three), [third], "the third group untouched");

  // One place: the active group, no second group.
  for (const [row, path] of [[{ label: "code only", code: intent.code }, code], [{ label: "PAL only", pal: intent.pal }, pal]] as const) {
    await reset();
    await open(first);
    await api.worklist.open(row);
    assert.equal(vscode.window.tabGroups.all.length, 1, row.label);
    assert.deepEqual(inSight(), [`${path}@1`], row.label);
    assert.deepEqual(tabsOf(vscode.ViewColumn.One), [first, `${path} (preview)`], row.label);
  }
  await reset();
});

test("a group that holds only the editor's own tabs gets no file by its column: PAL goes to the group that takes files and the code opens to its side", async () => {
  const intent = ruleRowOf(await api.worklist.refresh(), "same_error")!;
  assert.ok(intent.pal && intent.code);
  const [pal, code] = [relative(root, intent.pal.path), relative(root, intent.code.path)];
  const first = "backend/app/checkout/pricing.py";
  const own = () => vscode.window.tabGroups.all.filter(({ tabs }) => tabs.length > 0 && tabs.every(({ input }) => input === undefined));

  // The file's group first, the editor's own tab (its settings page, which it describes to no extension) in the second, active.
  await reset();
  await open(first);
  await vscode.commands.executeCommand("vscode.setEditorLayout", { orientation: 0, groups: [{}, {}] });
  await vscode.commands.executeCommand("workbench.action.focusSecondEditorGroup");
  await vscode.commands.executeCommand("workbench.action.openSettings2");
  await until(() => own().length === 1 && own()[0]!.viewColumn === vscode.ViewColumn.Two, "the settings page alone in the second group");
  await api.worklist.open(intent);
  assert.deepEqual(tabsOf(vscode.ViewColumn.One), [first, `${pal} (preview)`], "PAL beside the file, in the group that takes files");
  assert.deepEqual(inSight(), [`${code}@2`, `${pal}@1`], "both in sight");
  assert.ok(marked(intent.pal) && marked(intent.code), "both highlighted");
  assert.equal(vscode.window.tabGroups.all.length, 2, "the group to its side is used, no third");

  // The editor's own tab in the first group and the file's in the second: the columns are the groups', not one and two.
  await reset();
  await vscode.commands.executeCommand("workbench.action.openSettings2");
  await until(() => own().length === 1, "the settings page");
  await open(first, vscode.ViewColumn.Two);
  await vscode.commands.executeCommand("workbench.action.focusFirstEditorGroup");
  await api.worklist.open(intent);
  assert.deepEqual(tabsOf(vscode.ViewColumn.Two), [first, `${pal} (preview)`], "PAL in the group that takes files");
  assert.ok(inSight().includes(`${pal}@2`) && inSight().some((place) => place.startsWith(`${code}@`) && place !== `${code}@1`), `the code to its side, not over the editor's own tab: ${inSight()}`);
  assert.equal(tabsOf(vscode.ViewColumn.One).length, 1, "the editor's own group untouched");
  await reset();
});

test("the Worklist view lists status's items, follows a file an agent writes, and opens both sides", async () => {
  assert.equal(spawnSync(cli, ["audit", "--base", "HEAD"], { cwd: root }).status, 2);
  const status = () => JSON.parse(spawnSync(cli, ["status", "--json"], { cwd: root, encoding: "utf8" }).stdout) as StatusJson;
  const withoutBrief = (nodes: readonly WorkNode[]): WorkNode[] => nodes.map(({ brief: _brief, ...node }) => ({ ...node, ...(node.children ? { children: withoutBrief(node.children) } : {}) }));
  const expected = () => withoutBrief(worklistTree(status(), readSourcePaths(root)));
  const relativeTree = (nodes: readonly ViewNode[]): unknown => nodes.map(({ root: _root, brief: _brief, ...node }) => ({ ...node, ...(node.pal ? { pal: { ...node.pal, path: relative(root, node.pal.path) } } : {}), ...(node.code ? { code: { ...node.code, path: relative(root, node.code.path) } } : {}), ...(node.previousPal ? { previousPal: { ...node.previousPal, path: relative(root, node.previousPal.path) } } : {}),
    ...(node.previousCode ? { previousCode: { ...node.previousCode, path: relative(root, node.previousCode.path) } } : {}),
    ...(node.children ? { children: relativeTree(node.children) } : {}) }));
  assert.deepEqual(relativeTree(await api.worklist.refresh()), expected());

  const original = disk(PRICING);
  writeFileSync(join(root, PRICING), ROUND_CENTS(original));
  try {
    const groups = await until(() => implementing(api.worklist.nodes) && api.worklist.nodes, "the item after the file changed on disk");
    assert.deepEqual(relativeTree(groups), expected());
    const implementation = implementing(groups)!;
    assert.equal(implementation.label, "To implement (1)");
    const item = implementation.children![0]!.children!.find(({ active }) => active)!;
    assert.match(item.label, /round_cents/);
    assert.doesNotMatch(item.label, /^unresolved/, "the CLI's kind word is not the label");
    await api.worklist.open(item);
    const shown = vscode.window.visibleTextEditors.map((editor) => `${relative(root, editor.document.uri.fsPath)}:${editor.selection.start.line}`).sort();
    assert.deepEqual(shown, ["backend/app/checkout/pricing.py:3", "pal/backend/checkout/pricing.pal:2"]);
  } finally {
    writeFileSync(join(root, PRICING), original);
  }
  await until(() => !implementing(api.worklist.nodes), "the implementation item cleared");
  await reset();
});

test("a Worklist row hands work to the agent and runs its next step in a PAL terminal", async () => {
  await reset();
  const nodes = await api.worklist.refresh();
  assert.match(nodes[0]!.label, /^(For you|The agent closes|To implement|Blocked until the code and PAL agree) \(\d+\)$/);
  const agentGroup = nodes.find(({ label }) => label.startsWith("The agent closes"));
  if (agentGroup) assert.equal(agentGroup.collapsed, true);
  const row = nodes.flatMap(({ children }) => children ?? []).find((node) => node.brief && node.next)!;
  assert.ok(row, "a root row with a brief and a next step");
  await vscode.commands.executeCommand("pal.worklist.copyForAgent", row);
  const brief = await vscode.env.clipboard.readText();
  assert.match(brief, /^PAL: /);
  assert.match(brief, /What changed: /);
  if (row.rowKind === "rule") assert.match(brief, /\nDecision: \S/);
  assert.match(brief, /Continue with: pal-cli /);
  await vscode.commands.executeCommand("pal.worklist.runNext", row);
  assert.ok(vscode.window.terminals.some(({ name }) => name === "PAL"));
  for (const terminal of vscode.window.terminals) if (terminal.name === "PAL") terminal.dispose();
});

test("PAL: Verify Scope reports the saved verify preview", async () => {
  await open("pal/backend/auth/register.pal");
  const result = await vscode.commands.executeCommand<CheckResult>("pal.runCheck");
  const command = spawnSync(cli, ["verify"], { cwd: root, encoding: "utf8" });
  assert.equal(result.code, command.status);
  assert.equal(result.summary, command.stdout.trim().split("\n").map((line) => line.trim()).find((line) => /^Map\b/.test(line)));
  await reset();
});

test("PAL: Capture PAL from Markers shows the drafted PAL, and writes it only when asked", async () => {
  const code = "backend/app/checkout/pricing.py";
  const [codeText, palText] = [disk(code), disk(PRICING)];
  writeFileSync(join(root, code), codeText.replace("    return result\n", "    # pal-intent: rounded_total the total is rounded to whole cents\n    return result\n"));
  try {
    await open(code);
    const shown = await vscode.commands.executeCommand<DraftResult>("pal.draftFromMarkers", { write: false });
    assert.deepEqual(shown.files.map((file) => file.pal), [PRICING]);
    assert.equal(shown.diff, `--- a/${PRICING}\n+++ b/${PRICING}\n@@ -2,0 +3 @@\n+  !! [rounded_total] the total is rounded to whole cents\n`);
    assert.equal(shown.written, false);
    assert.equal(disk(PRICING), palText);
    const diff = vscode.window.activeTextEditor!.document;
    assert.deepEqual([diff.languageId, diff.getText()], ["diff", shown.diff], "the diff is shown");

    await open(code);
    const written = await vscode.commands.executeCommand<DraftResult>("pal.draftFromMarkers", { write: true });
    assert.equal(written.written, true);
    assert.match(disk(PRICING), /\n {2}!! \[rounded_total\] the total is rounded to whole cents\n/);
  } finally {
    writeFileSync(join(root, code), codeText);
    writeFileSync(join(root, PRICING), palText);
  }
  await reset();
});

test("checkpoint commands are retired and capture refuses an unsaved buffer", async () => {
  await reset();
  const commands = await vscode.commands.getCommands();
  for (const id of ["pal.checkpoint", "pal.clearCheckpoint", "pal.worklist.accept"]) assert.ok(!commands.includes(id));
  const editor = await open("backend/app/auth/login.py");
  await setText(editor, editor.document.getText() + "\n");
  const result = await vscode.commands.executeCommand("pal.draftFromMarkers", { write: true });
  assert.equal(result, null);
  assert.equal(editor.document.isDirty, true);
  await reset();
});

function reviewRows(nodes: readonly ViewNode[]): ViewNode[] {
  return nodes.flatMap((node) => [node, ...reviewRows(node.children ?? [])]);
}

/** A rule's row, by its slug: the first of its copies (the developer's, when it has rows for them). */
function ruleRowOf(nodes: readonly ViewNode[], slug: string): ViewNode | undefined {
  return reviewRows(nodes).find((node) => node.rowKind === "rule" && node.slug === slug && node.label.replace(/^\(\d+\) /, "") === slug);
}

/** The group a stage to implement is in, when there is one. */
const implementing = (nodes: readonly ViewNode[]) => nodes.find(({ group }) => group === "implementation" || group === "blocked");

test("portable Worklist follows external agreement and keeps code evidence separate", async () => {
  await reset();
  const prepare = spawnSync(cli, ["approve", "preview", ".", "--name", "editor-fixture"], { cwd: root, encoding: "utf8" });
  assert.equal(prepare.status, 0, prepare.stderr);
  try {
    const record = spawnSync(cli, ["approve", "record", "editor-fixture"], { cwd: root, encoding: "utf8" });
    assert.equal(record.status, 0, record.stderr);
    await until(() => !reviewRows(api.worklist.nodes).some((item) => item.decisionKey), "portable record refresh");
    // The first agreement records the existing stages too: rows that remain are code evidence, never wording.
    assert.ok(!reviewRows(api.worklist.nodes).some((item) => item.decisionKey));
    const editor = await open("pal/backend/auth/register.pal");
    await setText(editor, editor.document.getText() + "\n!! [unsaved] unsaved wording\n");
    const nodes = await api.worklist.refresh();
    assert.ok(!reviewRows(nodes).some((item) => item.decisionKey));
    removeRecord();
    await until(() => reviewRows(api.worklist.nodes).some((item) => item.decisionKey), "external record deletion");
  } finally {
    removeRecord();
    await reset();
    await api.worklist.refresh();
  }
});


test("PAL: Approve Decision Wording displays the exact wording and records only after confirmation", async () => {
  await reset();
  const path = "pal/backend/auth/register.pal";
  const editor = await open(path);
  const nodes = await api.worklist.refresh();
  const decision = reviewRows(nodes).find((node) => node.decisionKey?.includes('"same_error"'));
  assert.ok(decision?.pal && decision.code);
  await api.worklist.open(decision);
  assert.ok(vscode.window.visibleTextEditors.some(({ document }) => document.uri.fsPath.endsWith("register.py")));
  const pending = vscode.commands.executeCommand("pal.worklist.approve", decision);
  try {
    await until(() => {
      const document = vscode.window.activeTextEditor?.document;
      return document?.uri.scheme === "pal-draft" && document.getText().includes("Proposed") && document.getText().includes("same_error");
    }, "the exact decision preview");
    assert.deepEqual(recordFiles(), []);
    await until(async () => {
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      return recordFiles().length > 0;
    }, "record after Quick Pick confirmation");
    await pending;
    assert.match(recordText(), /same_error/);
    assert.equal(recordText().split("\n").filter((line) => line.startsWith("rule ")).length, 1);
    assert.equal(editor.document.isDirty, false);
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    removeRecord();
    await reset();
  }
});

test("PAL: Approve Decision Wording rejects a saved edit after preview", async () => {
  const path = "pal/backend/auth/register.pal";
  const original = disk(path);
  await open(path);
  let finished = false;
  const pending = vscode.commands.executeCommand("pal.approveDecisions", path).then(() => { finished = true; });
  try {
    await until(() => vscode.window.activeTextEditor?.document.uri.scheme === "pal-draft", "the saved decision preview");
    writeFileSync(join(root, path), original.replace("An existing email gets the same error", "An existing email gets a different error"));
    assert.notEqual(disk(path), original);
    await until(async () => {
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      return finished;
    }, "the stale write refusal");
    await pending;
    assert.deepEqual(recordFiles(), []);
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    writeFileSync(join(root, path), original);
    await reset();
  }
});

test("PAL: Capture PAL from Markers refuses stale saved capture", async () => {
  const path = "backend/app/checkout/pricing.py";
  const original = disk(path);
  const savedPal = disk(PRICING);
  const proposal = original.replace("    return result\n", "    # pal-intent: rounded_total the total is rounded to whole cents\n    return result\n");
  writeFileSync(join(root, path), proposal);
  await open(path);
  let finished = false;
  const capture = vscode.commands.executeCommand<DraftResult>("pal.draftFromMarkers").then((result) => { finished = true; return result; });
  try {
    await until(() => vscode.window.activeTextEditor?.document.getText().includes("[rounded_total]"), "the capture diff");
    writeFileSync(join(root, path), proposal.replace("whole cents", "two decimals"));
    await until(async () => {
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      return finished;
    }, "the stale capture refusal");
    assert.equal((await capture).written, false);
    assert.equal(disk(PRICING), savedPal);
  } finally {
    await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    writeFileSync(join(root, path), original);
    await reset();
  }
});

test("the Worklist puts a renamed intent above the saved marker and diagnostics", async () => {
  const file = "pal/backend/auth/register.pal";
  const before = disk(file);
  await api.worklist.refresh();
  try {
    writeFileSync(join(root, file), before.replace("[same_error]", "[same_error_renamed]"));
    const tree = await api.worklist.refresh();
    // The renamed rule by its words; a diagnostic's code in its description; its marker that still uses the old name.
    const copies = reviewRows(tree).filter(({ slug, rowKind }) => slug === "same_error_renamed" && rowKind === "rule");
    const group = copies[0];
    assert.ok(group?.pal && group.code);
    assert.equal(group.label, "same_error_renamed");
    assert.ok(copies.some(({ children }) => children?.some(({ description }) => description?.includes("E402"))));
    const marker = copies.flatMap(({ children }) => children ?? []).find(({ label }) => label.includes("still uses same_error"));
    assert.ok(marker?.pal && marker.code);
    await api.worklist.open(marker);
    const code = vscode.window.visibleTextEditors.find((editor) => editor.document.uri.fsPath === marker.code?.path);
    assert.ok(code);
    assert.equal(code.selection.start.line + 1, marker.code.line);
    assert.match(code.document.lineAt(code.selection.start.line).text, /pal-intent: same_error/);
    const activeIds = reviewRows(tree).filter(({ active, itemId }) => active && itemId).map(({ itemId }) => itemId);
    assert.equal(new Set(activeIds).size, activeIds.length);
  } finally {
    writeFileSync(join(root, file), before);
    await api.worklist.refresh();
  }
});


test("the saved Worklist ignores stale local mapping state", async () => {
  await reset();
  const file = ".pal/bindings.json";
  const before = await api.worklist.refresh();
  try {
    writeFileSync(join(root, file), "{invalid history");
    const view = await api.worklist.refresh();
    assert.deepEqual(view.map(({ label }) => label), before.map(({ label }) => label));
    assert.equal(disk(file), "{invalid history");
  } finally {
    rmSync(join(root, file), { force: true });
    await api.worklist.refresh();
  }
});

test("failed saved refresh retains the last findings and recovers", async () => {
  await reset();
  const record = join(root, "pal", ".pal-record");
  const saved = existsSync(record) ? disk("pal/.pal-record") : null;
  try {
    const before = (await api.worklist.refresh()).map(({ label }) => label);
    writeFileSync(record, "{invalid record\n");
    const stale = await api.worklist.refresh();
    assert.equal(stale[0]?.label, "Showing the last results: PAL could not refresh");
    assert.deepEqual(stale.slice(1).map(({ label }) => label), before);
  } finally {
    if (saved === null) rmSync(record, { force: true });
    else writeFileSync(record, saved);
    const current = await api.worklist.refresh();
    assert.ok(!current.some(({ label }) => label === "Showing the last results: PAL could not refresh"));
  }
});

test("an agent cannot assess wording: it stays in Worklist and remains approvable", async () => {
  await reset();
  const intent = "!same_error";
  const cliJson = (args: string[]) => {
    const result = spawnSync(cli, [...args, "--json"], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const review = cliJson(["review", intent, "--details"]);
    const select = review.wordingAssessments[0]?.select;
    assert.ok(select);
    // --disposition assessed is retired: only the human agrees to wording.
    const refused = spawnSync(cli, ["review", "resolve", intent, "--select", select, "--disposition", "assessed",
      "--rationale", "The two registration failures still expose the same wording."], { cwd: root, encoding: "utf8" });
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    const nodes = await api.worklist.refresh();
    assert.ok(reviewRows(nodes).some(({ decisionKey }) => decisionKey?.includes('"same_error"')));
    const editor = await open("pal/backend/auth/register.pal");
    await setText(editor, editor.document.getText() + "\n");
    await vscode.commands.executeCommand("pal.approveDecisions", intent);
    // Nothing agreed: no record yet, or one without agreements.
    assert.doesNotMatch(recordText(), /^rule /m);
    assert.notEqual(vscode.window.activeTextEditor?.document.uri.scheme, "pal-draft");
    await reset();
    const extension = vscode.extensions.getExtension("pal-lang.pal")!;
    assert.ok(extension.packageJSON.contributes.menus["view/title"].some(
      (entry: { command: string; when: string }) =>
        entry.command === "pal.approveDecisions" && entry.when === "view == pal.worklist",
    ));
    const preview = vscode.commands.executeCommand("pal.approveDecisions");
    await until(async () => {
      if (vscode.window.activeTextEditor?.document.uri.scheme === "pal-draft") return true;
      await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
      return vscode.window.activeTextEditor?.document.uri.scheme === "pal-draft";
    }, "the toolbar scope prompt and preview");
    try {
      await until(() => vscode.window.activeTextEditor?.document.uri.scheme === "pal-draft" &&
        vscode.window.activeTextEditor.document.getText().includes("An existing email gets the same error"), "the wording preview");
      await until(async () => {
        await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
        // A rule's line names its slug last in its key.
        return /^rule \S*\|same_error /m.test(recordText());
      }, "explicit human record");
      await preview;
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
    }
  } finally {
    removeRecord();
    await reset();
    await api.worklist.refresh();
  }
});

const REGISTER = "backend/app/auth/register.py";
/** A condition added to a helper agreed rules' code calls: the human's item under each rule that reaches it. */
const GUARDED = (text: string, guard = "not email") => text.replace("    return email.strip().lower()\n", `    if ${guard}:\n        return ""\n    return email.strip().lower()\n`);
const humanRows = (nodes: readonly ViewNode[]) => reviewRows(nodes).filter((node) => node.humanItem);
const rowOf = (nodes: readonly ViewNode[], slug: string) => humanRows(nodes).find((node) => node.humanItem!.slug === slug);
const openHuman = () => {
  const report = JSON.parse(spawnSync(cli, ["status", "--json"], { cwd: root, encoding: "utf8" }).stdout) as { report: { items: { active: boolean; closableBy: string | null; selectionId: string | null }[] } };
  return report.report.items.filter(({ active, closableBy }) => active && closableBy === "human").map(({ selectionId }) => selectionId);
};
const keep = (node: ViewNode, confirm: boolean | (() => Promise<boolean>)) => vscode.commands.executeCommand<KeepResult>("pal.worklist.keep", node, { confirm });
/** Every open item of a fresh status, by its full id, with who closes it. */
const openItems = () => {
  const report = JSON.parse(spawnSync(cli, ["status", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as { report: { items: { active: boolean; closableBy: string | null; selectionId: string | null }[] } };
  return new Map(report.report.items.filter(({ active, selectionId }) => active && selectionId).map(({ selectionId, closableBy }) => [selectionId!, closableBy]));
};
/**
 * Record on `node`, confirmed: what the confirmation listed is exactly what then left the developer's rows (the
 * items it closes and those it leaves to the agent), what left the open list is exactly what it said closes, and what
 * it left to the agent is the agent's now.
 */
async function recordAgrees(node: ViewNode): Promise<KeepResult> {
  const [mine, open] = [new Set(humanRows(api.worklist.nodes).map(({ humanItem }) => humanItem!.selectionId)), openItems()];
  const result = await keep(node, true);
  assert.equal(result.recorded, true, result.message);
  const { closes, toAgent } = result.asked!;
  const [left, after] = [new Set(humanRows(api.worklist.nodes).map(({ humanItem }) => humanItem!.selectionId)), openItems()];
  assert.deepEqual([...mine].filter((id) => !left.has(id)).sort(), [...closes, ...toAgent].filter((id) => mine.has(id)).sort(), "the rows that left For you");
  assert.deepEqual([...open.keys()].filter((id) => !after.has(id)).sort(), [...closes].sort(), "the items that left the open list");
  for (const id of toAgent) assert.equal(after.get(id), "agent", id);
  // The CLI's closing text named the same items, and said its first line.
  assert.match(result.message, new RegExp(`^PAL: Closed ${closes.length} (code evidence )?item\\(s\\)[.:]$`));
  return result;
}
const said = ({ recorded, message }: KeepResult) => ({ recorded, message });

/** The numbers a developer sees agree: each group header, the badge, the status bar and the file marks, with a fresh status. */
async function countsAgree(): Promise<void> {
  const report = (JSON.parse(spawnSync(cli, ["status", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as { report: { activeCounts: { humanReview: number; review: number; implementation: number } } }).report;
  const { humanReview, review, implementation } = report.activeCounts;
  const nodes = api.worklist.nodes;
  const count = (kinds: string[]) => nodes.filter(({ group }) => group && kinds.includes(group)).reduce((sum, node) => sum + (node.count ?? 0), 0);
  assert.deepEqual([count(["human-decision"]), count(["agent"]), count(["implementation", "blocked"])], [humanReview, review, implementation], "the group headers");
  for (const node of nodes) if (node.group) assert.match(node.label, new RegExp(`\\(${node.count}\\)$`));
  assert.deepEqual(api.worklist.badge, humanReview ? { value: humanReview, tooltip: `${humanReview} waiting for you` } : undefined, "the badge");
  const bar = api.statusBar();
  if (humanReview || review || implementation) assert.equal(bar.text, [`$(account) ${humanReview}`, `$(hubot) ${review}`, ...(implementation ? [`$(error) ${implementation}`] : [])].join("  "), "the status bar");
  const marked = new Set(reviewRows(nodes.filter(({ group }) => group === "human-decision")).filter(({ active, itemId }) => active && itemId).map(({ itemId }) => itemId));
  assert.equal(marked.size, humanReview, "the rows behind the file marks");
  assert.ok([...api.worklist.marks.counts.values()].every((n) => n > 0 && n <= humanReview));
}

const ERRORS = "backend/app/core/errors.py";
/** A condition added to `to_envelope`, which three rules call and none of them has a test: one Record closes it for all. */
const ENVELOPED = (text: string) => text.replace('    return {"data": value', '    if error is None:\n        error = ""\n    return {"data": value');

/** Runs `fn` on the fixture with every rule agreed and a condition then added to a helper (`normalize_email` by default). */
async function withHumanItems(fn: (nodes: ViewNode[]) => Promise<void>, path = REGISTER, change = (text: string) => GUARDED(text), rows = 5): Promise<void> {
  await reset();
  const original = disk(path);
  const name = `keep-${Date.now()}`;
  try {
    assert.equal(spawnSync(cli, ["approve", "preview", ".", "--name", name], { cwd: root, encoding: "utf8" }).status, 0);
    assert.equal(spawnSync(cli, ["approve", "record", name], { cwd: root, encoding: "utf8" }).status, 0);
    writeFileSync(join(root, path), change(original));
    const nodes = await until(async () => {
      const tree = await api.worklist.refresh();
      return humanRows(tree).length >= rows && tree;
    }, "the human's code items after a helper's condition changed");
    await countsAgree();
    await fn(nodes);
  } finally {
    writeFileSync(join(root, path), original);
    removeRecord();
    await reset();
    await until(async () => humanRows(await api.worklist.refresh()).length === 0, "no human code items once the record is gone");
  }
}

test("the human's code items offer Record and Put It Back; the wording approval only where wording waits", async () => {
  const menus = vscode.extensions.getExtension("pal-lang.pal")!.packageJSON.contributes.menus as Record<string, { command: string; when: string; group?: string }[]>;
  const inline = (command: string) => menus["view/item/context"]!.filter((entry) => entry.command === command && entry.group?.startsWith("inline")).map(({ when }) => when);
  assert.deepEqual(inline("pal.worklist.keep"), ["view == pal.worklist && viewItem == pal.humanItem", "view == pal.worklist && viewItem =~ /^pal\\.root\\b.*\\.human\\b/",
    "view == pal.worklist && viewItem == pal.changedPlace"]);
  assert.deepEqual(inline("pal.worklist.putBack"), ["view == pal.worklist && viewItem == pal.humanItem"]);
  assert.deepEqual(inline("pal.worklist.approve"), ["view == pal.worklist && viewItem == pal.decisionProposal"]);
  assert.ok(menus["view/item/context"]!.some(({ command, when }) => command === "pal.worklist.approve" && when.includes("\\.wording\\b")));
  await withHumanItems(async (nodes) => {
    const row = rowOf(nodes, "use_supabase")!;
    assert.ok(row, "a Dependency impact row under [use_supabase]");
    assert.equal(api.worklist.getTreeItem(row).contextValue, "pal.humanItem");
    assert.equal(row.label, "Helper changed · normalize_email · now `not email`");
    const rule = nodes.flatMap(({ children }) => children ?? []).find((node) => node.humanItems?.some(({ select }) => select === row.humanItem!.select))!;
    assert.match(api.worklist.getTreeItem(rule).contextValue as string, /^pal\.root\b.*\.human\b/);
    assert.doesNotMatch(api.worklist.getTreeItem(rule).contextValue as string, /\.wording\b/, "no wording waits: no approval on the rule");
    assert.equal(nodes.flatMap(({ children }) => children ?? []).filter((node) => contextValue(node)?.includes(".wording")).length, 0);
    // Put It Back: a brief for the agent with the rule's words; nothing recorded.
    const before = recordText();
    const brief = await vscode.commands.executeCommand<string>("pal.worklist.putBack", row);
    assert.equal(await vscode.env.clipboard.readText(), brief);
    assert.match(brief, /\nRule: Supabase is the only user store and identity provider\n/);
    assert.match(brief, /\nChanged place: backend\/app\/auth\/register\.py:\d+-\d+\n/);
    assert.match(brief, /The owner says this no longer does what the rule says\. Restore the behaviour the rule states, then run pal-cli verify '!use_supabase'\.$/);
    assert.equal(recordText(), before);
    // Wording approval on a scope where nothing waits says so in the CLI's words, as information, and shows no preview.
    const said = await vscode.commands.executeCommand<string>("pal.approveDecisions", "!use_supabase");
    assert.equal(said, "PAL: Nothing to prepare: every intent in this scope is agreed as worded.");
    assert.notEqual(vscode.window.activeTextEditor?.document.uri.scheme, "pal-draft");
    assert.equal(recordText(), before);
  });
});

test("Record opens the row and, once confirmed, closes the item: a fresh status no longer lists it and one record line changed", async () => {
  await withHumanItems(async (nodes) => {
    const row = rowOf(nodes, "use_supabase")!;
    const before = recordText().split("\n");
    assert.ok(openHuman().includes(row.humanItem!.selectionId));
    const result = await recordAgrees(row);
    assert.equal(result.message, "PAL: Closed 4 item(s):");
    // The confirmation named the item, the three other rules' rows of the same helper, and the rule marked inside it,
    // which the answer leaves to the agent; and nothing else.
    assert.equal(result.asked?.message, "Rule: Supabase is the only user store and identity provider");
    assert.match(result.asked!.detail, /\nThis answer closes 4 items:\n- Supabase is the only user store and identity provider \[use_supabase\] · backend\/app\/auth\/register\.py:22-26\nAlso closed, because the same routine is recorded once:\n(- .+ \[(same_error|register_route|login_route)\] · backend\/app\/auth\/register\.py:22-26\n){3}Then the agent's to check, [^\n]+\n- .+ \[email_normalized\] · backend\/app\/auth\/register\.py:22-26\n\n/);
    assert.doesNotMatch(result.asked!.detail, /every rule that calls it/);
    assert.equal(result.asked!.toAgent.length, 1);
    // ... and nothing of the developer's is left.
    assert.equal(humanRows(api.worklist.nodes).length, 0);
    await countsAgree();
    assert.ok(api.highlights().some(({ path }) => path === row.code!.path), "the row was opened on its code");
    // The item is gone from a fresh status in a terminal, and from the tree.
    assert.ok(!openHuman().includes(row.humanItem!.selectionId));
    assert.ok(!humanRows(api.worklist.nodes).some(({ humanItem }) => humanItem!.selectionId === row.humanItem!.selectionId));
    // Only the helper's line of the record changed: the same helper, now with its new condition.
    const after = recordText().split("\n");
    const gone = before.filter((line) => !after.includes(line));
    const added = after.filter((line) => !before.includes(line));
    assert.equal(gone.length, 1, gone.join("\n"));
    assert.deepEqual([gone[0]!.split(" ").slice(0, 3), added.length], [["fn", "./register.py", "normalize_email"], 1]);
    // The CLI writes each condition as <shape 8 hex>.<text 4 hex> (conds=#<8 hex> is only read, from older records).
    assert.match(added[0]!, /^fn \.\/register\.py normalize_email [0-9a-f]{16} conds=\[[0-9a-f]{8}\.[0-9a-f]{4}(\*\d+)?(,[0-9a-f]{8}\.[0-9a-f]{4}(\*\d+)?)*\]$/);
  });
});

test("Record on a rule's row records every item of it that is the human's", async () => {
  await withHumanItems(async (nodes) => {
    const rule = nodes.flatMap(({ children }) => children ?? []).find((node) => node.humanItems?.some(({ slug }) => slug === "email_normalized"))!;
    assert.ok(rule, "the rule whose own routine changed");
    // Its own routine's row: the answer closes it alone, and the confirmation says so.
    const result = await recordAgrees(rule);
    assert.equal(result.message, "PAL: Closed 1 code evidence item(s).");
    assert.match(result.asked!.detail, /\nThis answer closes 1 item:\n- .+ \[email_normalized\] · backend\/app\/auth\/register\.py:\d+-\d+\n\n/);
    for (const { selectionId } of rule.humanItems!) assert.ok(!openHuman().includes(selectionId));
  });
});

test("Record records nothing on Cancel, with unsaved files, for an item that changed, or when the CLI refuses, and says why", async () => {
  await withHumanItems(async (nodes) => {
    const row = rowOf(nodes, "use_supabase")!;
    const before = recordText();
    // Cancel.
    assert.deepEqual(said(await keep(row, false)), { recorded: false, message: "" });
    assert.equal(recordText(), before);
    // Unsaved project files, before the confirmation and after it.
    const editor = await open("pal/backend/auth/login.pal");
    await setText(editor, `${editor.document.getText()}\n`);
    assert.deepEqual(await keep(row, true), { recorded: false, message: SAVE_FIRST });
    await reset();
    const late = await keep(row, async () => {
      const other = await open("backend/app/auth/login.py");
      await setText(other, `${other.document.getText()}\n`);
      return true;
    });
    assert.deepEqual(said(late), { recorded: false, message: SAVE_FIRST });
    assert.equal(recordText(), before);
    await reset();
    // The CLI's refusal, in its words, and the run it asks for: [same_error]'s tests have no current pass here.
    const tested = rowOf(api.worklist.nodes, "same_error")!;
    const refused = await keep(tested, true);
    assert.equal(refused.recorded, false);
    assert.match(refused.message, /^PAL: Current passing evidence is required for the selected tagged proof cases\. Not current: same_error\/existing_email: /);
    assert.equal(refused.run, "pal-cli verify '!same_error/existing_email' '!same_error/invalid_email' --run");
    assert.equal(recordText(), before);
    assert.ok(rowOf(await api.worklist.refresh(), "same_error"), "the row stays");
    // The item changed after it was shown: the code changed again before Record was pressed.
    const shown = rowOf(api.worklist.nodes, "use_supabase")!;
    const stale = await keep(shown, async () => {
      writeFileSync(join(root, REGISTER), disk(REGISTER).replace("    if not email:\n", "    if not email or email.isspace():\n"));
      await until(async () => !humanRows(await api.worklist.refresh()).some(({ humanItem }) => humanItem!.selectionId === shown.humanItem!.selectionId), "the item's new id");
      return true;
    });
    assert.deepEqual(said(stale), { recorded: false, message: CHANGED });
    assert.equal(recordText(), before);
  });
});

test("the Worklist at a glance: rules by their words, whose a row is by its icon and colour, a badge, and marks on files waiting for you", async () => {
  await reset();
  const tree = await api.worklist.refresh();
  await countsAgree();
  // Every rule for the developer by its words, as pal-cli decisions words it.
  const decisions = (JSON.parse(spawnSync(cli, ["decisions", ".", "--json"], { cwd: root, encoding: "utf8" }).stdout) as { decisions: { key: string; wording: string }[] }).decisions;
  const words = new Map(decisions.map(({ key, wording }) => [(JSON.parse(key) as string[]).at(-1), (JSON.parse(wording) as { text: string }).text]));
  const forYou = tree.find(({ group }) => group === "human-decision")!;
  assert.match(forYou.label, /^For you \(\d+\)$/);
  for (const rule of forYou.children!) {
    const slug = rule.slug;
    assert.ok(slug, rule.label);
    assert.equal(rule.label, slug, slug);
    assert.ok(rule.tooltip!.replace(/\\/g, "").includes(words.get(slug)!), `${slug}: its words in the tooltip`);
  }
  assert.deepEqual(tree.map(({ label }) => label.replace(/ \(\d+\)$/, "")), ["For you", "The agent closes"]);
  // Whose a row is: its icon and the theme's colour, and its menus by its context value.
  const item = (node: ViewNode) => api.worklist.getTreeItem(node);
  const icon = (node: ViewNode) => { const shown = item(node).iconPath as vscode.ThemeIcon; return [shown.id, shown.color?.id]; };
  const human = reviewRows([forYou]).find((node) => node.active && node.itemId)!;
  const agent = reviewRows(tree.filter(({ group }) => group === "agent")).find((node) => node.active && node.itemId)!;
  const shown = reviewRows(tree).find((node) => !node.active && node.rowKind === "marker")!;
  assert.deepEqual([icon(human), item(human).contextValue], [["account", "list.warningForeground"], "pal.decisionProposal"]);
  assert.deepEqual([icon(agent), item(agent).contextValue], [["hubot", "descriptionForeground"], undefined]);
  assert.deepEqual([icon(shown), item(shown).contextValue], [["tag", "descriptionForeground"], undefined]);
  assert.deepEqual(tree.map(icon), [["account", "list.warningForeground"], ["hubot", "descriptionForeground"]]);
  assert.ok(item(human).tooltip instanceof vscode.MarkdownString);
  // A mark on each file with something for the developer; none on a file with only the agent's rows.
  const marked = api.worklist.marks.provideFileDecoration(uriOf("pal/backend/auth/register.pal"))!;
  const here = reviewRows([forYou]).filter(({ active, pal, code }) => active && [pal, code].some((place) => place?.path === join(root, "pal/backend/auth/register.pal"))).length;
  assert.deepEqual([marked.badge, marked.tooltip, (marked.color as vscode.ThemeColor).id, marked.propagate], ["P", `PAL: ${here} waiting for you`, "charts.purple", false]);
  const gateway = "frontend/src/payments/gateway.ts";
  assert.ok(reviewRows(tree).some(({ active, owner, code }) => active && owner === "agent" && code?.path === join(root, gateway)), "the agent has a row there");
  assert.equal(api.worklist.marks.provideFileDecoration(uriOf(gateway)), undefined);
  assert.equal(api.worklist.marks.provideFileDecoration(vscode.Uri.file(join(root, "backend"))), undefined, "folders stay clean");
});

test("by changed code, a helper three rules call is one row, the count stays, and one Record closes it for every rule", async () => {
  await withHumanItems(async (nodes) => {
    const byRule = humanRows(nodes).map(({ humanItem }) => humanItem!.selectionId).sort();
    const before = nodes.find(({ group }) => group === "human-decision")!.count;
    const menus = vscode.extensions.getExtension("pal-lang.pal")!.packageJSON.contributes.menus as Record<string, { command: string; when: string }[]>;
    assert.ok(menus["view/title"]!.some(({ command, when }) => command === "pal.worklist.groupByCode" && when.includes("pal.worklist.grouping != code")));
    assert.ok(menus["view/title"]!.some(({ command, when }) => command === "pal.worklist.groupByRule" && when.includes("pal.worklist.grouping == code")));
    try {
      const tree = await vscode.commands.executeCommand<ViewNode[]>("pal.worklist.groupByCode");
      assert.equal(api.worklist.grouping, "code");
      const forYou = tree.find(({ group }) => group === "human-decision")!;
      assert.equal(forYou.count, before, "the same count");
      assert.deepEqual(humanRows(tree).map(({ humanItem }) => humanItem!.selectionId).sort(), byRule, "the same rows for the developer");
      await countsAgree();
      // The routine once, with the rules that reach it under it.
      const place = forYou.children!.find(({ label }) => label === "to_envelope")!;
      assert.ok(place, forYou.children!.map(({ label }) => label).join(", "));
      assert.match(place.description!, /^backend\/app\/core\/errors\.py:19-23 · 3 rules reach it$/);
      assert.equal(api.worklist.getTreeItem(place).contextValue, "pal.changedPlace");
      assert.deepEqual(place.children!.map(({ humanItem }) => humanItem!.slug).sort(), ["generic_5xx", "login_route", "register_route"]);
      // Remembered: a refresh keeps the grouping.
      assert.ok((await api.worklist.refresh()).find(({ group }) => group === "human-decision")!.children!.some(({ changedPlace }) => changedPlace));
      // One Record: every rule's item at once, and the rule whose marker is inside the routine goes to the agent with it.
      const result = await recordAgrees(place);
      assert.equal(result.message, "PAL: Closed 3 item(s):");
      assert.equal(result.asked?.message, "Changed: to_envelope (backend/app/core/errors.py:19-23)");
      assert.match(result.asked!.detail, /\nThis answer closes 3 items:\n(- .+ \[(generic_5xx|login_route|register_route)\] · backend\/app\/core\/errors\.py:19-23\n){3}Then the agent's to check, [^\n]+\n- every API response body is \{data, error, trace_id\} \[api_envelope\] · backend\/app\/core\/errors\.py:20-22\n\n/);
      assert.doesNotMatch(result.asked!.detail, /Also closed/);
      assert.deepEqual(openHuman(), []);
      await countsAgree();
    } finally {
      await vscode.commands.executeCommand("pal.worklist.groupByRule");
    }
    assert.equal(api.worklist.grouping, "rule");
  }, ERRORS, ENVELOPED, 4);
});

test("a row opened right after its file changed on disk highlights the lines as they are now", async () => {
  await reset();
  // The file is loaded in the editor, then closed, then changed on disk: the editor still holds the old text a moment.
  await open(REGISTER);
  await reset();
  const original = disk(REGISTER);
  try {
    writeFileSync(join(root, REGISTER), GUARDED(original));
    const helper = await until(async () => reviewRows(await api.worklist.refresh()).find((node) => node.rowKind === "dependency" && node.routine === "normalize_email" &&
      node.code?.endLine === 26), "the helper's row with its new lines");
    await api.worklist.open(helper);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const code = marked(helper.code);
    assert.ok(code, "the code side is still highlighted");
    assert.match(code.text, /if not email:/);
    assert.equal(code.mark.range.end.line + 1, 26);
  } finally {
    writeFileSync(join(root, REGISTER), original);
    await reset();
  }
});

const decisionRows = (nodes: readonly DecisionViewNode[]): DecisionViewNode[] => nodes.flatMap((node) => [node, ...decisionRows(node.children ?? [])]);
const decisionsJson = () => JSON.parse(spawnSync(cli, ["decisions", "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as DecisionsJson & { rules: RuleJson[] };
/** The fixture with two decisions other rules exist because of: `[api_envelope]` (three rules) and `[no_secret_logs]` (one). */
const REASONS: [string, string, string][] = [
  ["pal/backend/core/errors.pal", "never the exception text\n", "never the exception text\n     ^^ [api_envelope, no_secret_logs]\n"],
  ["pal/backend/auth/routes.pal", "POST /auth/register\n", "POST /auth/register\n     ^^ [api_envelope]\n"],
  ["pal/backend/auth/routes.pal", "POST /auth/login\n", "POST /auth/login\n     ^^ [api_envelope]\n"],
];
/** Edits a file in the editor and saves it, as a developer does. */
async function saveEdit(path: string, change: (text: string) => string): Promise<void> {
  const editor = await open(path);
  await setText(editor, change(editor.document.getText()));
  assert.ok(await editor.document.save());
}

test("the Decisions view lists every rule decisions --json lists, by its words, loads only when shown and never per expansion", async () => {
  await api.decisions.followCursor(false);
  await reset();
  // Hidden: a save marks it stale and makes no request.
  await vscode.commands.executeCommand("workbench.view.explorer");
  await until(() => !api.decisions.visible, "the Decisions view hidden");
  const hidden = api.decisions.requests;
  await saveEdit(PRICING, (text) => `${text}\n`);
  await saveEdit(PRICING, (text) => text.replace(/\n$/, ""));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(api.decisions.requests, hidden, "no request while hidden");
  // Shown: one request, and the tree as the model builds it from the command's JSON.
  await vscode.commands.executeCommand("pal.decisions.focus");
  await until(() => api.decisions.requests > hidden && api.decisions.nodes.length > 0, "the Decisions view loaded when shown");
  await until(async () => (await api.decisions.refresh()).length > 0, "the tree");
  const loaded = api.decisions.requests;
  const json = decisionsJson();
  const expected = decisionsTree(json, "file");
  const relativeTree = (nodes: readonly DecisionViewNode[]): unknown => nodes.map(({ root: _root, children, pal, code, ...node }) => ({ ...node, id: node.id.slice(root.length + 1),
    ...(pal ? { pal: { ...pal, path: relative(root, pal.path) } } : {}), ...(code ? { code: { ...code, path: relative(root, code.path) } } : {}),
    ...(children ? { children: relativeTree(children) } : {}) }));
  assert.deepEqual(relativeTree(api.decisions.nodes), expected.nodes);
  assert.equal(api.decisions.message, null);
  assert.equal(api.decisions.description, `${json.rules.length} intents`);
  const found = ruleNodes(api.decisions.nodes);
  for (const rule of json.rules) assert.deepEqual(found.get(rule.slug)?.map(({ label }) => label), [rule.slug], rule.slug);
  // Expanding every row asks nothing: the whole model was built on load.
  const all = decisionRows(api.decisions.nodes);
  for (const node of all) { api.decisions.getTreeItem(node); api.decisions.getChildren(node); assert.equal(api.decisions.getParent(node)?.children?.includes(node) ?? true, true); }
  const sameError = found.get("same_error")![0]!;
  await vscode.commands.executeCommand("pal.showInDecisions", ruleRowOf(await api.worklist.refresh(), "same_error"));
  assert.deepEqual(api.decisions.selection.map(({ id }) => id), [sameError.id], "Show in Decisions from a Worklist rule");
  assert.equal(api.decisions.requests, loaded, "none per expansion or reveal");
  // A rule's row: its words, slug and states, its icon; a click opens its block and its marker.
  const item = api.decisions.getTreeItem(sameError);
  assert.deepEqual([item.label, item.description, (item.iconPath as vscode.ThemeIcon).id, ((item.iconPath as vscode.ThemeIcon).color as vscode.ThemeColor).id, item.command?.command],
    ["same_error", "proposed", "question", "charts.blue", "pal.decisions.open"]);
  assert.deepEqual(sameError.children!.map(({ label }) => label), ["Marked at", "Tests", `Open: 1 for you, ${json.rules.find(({ slug }) => slug === "same_error")!.open.agent} for the agent`]);
  await vscode.commands.executeCommand("pal.decisions.open", sameError);
  assert.match(marked(sameError.code)!.first, /pal-intent: same_error/);
  assert.match(marked(sameError.pal)!.first, /!! \[same_error\]/);
  await reset();
});

test("following the cursor, the Decisions view turns to the rule the cursor is on, in PAL and in code, stays on it off a rule, and Show Whole Project lists every rule again", async () => {
  await reset();
  await vscode.commands.executeCommand("pal.decisions.focus");
  await until(async () => (await api.decisions.refresh()).length > 0, "the tree");
  const json = decisionsJson();
  const first = json.rules.find((rule) => rule.places.length > 0)!;
  const second = json.rules.find((rule) => rule.slug !== first.slug && rule.pal.path !== first.pal.path)!;
  const everyRule = () => [...ruleNodes(api.decisions.nodes).keys()].sort();
  const all = everyRule();
  assert.equal(all.length, json.rules.length);
  const requests = api.decisions.requests;
  // The developer's own move: the cursor put there, then what a mouse or keyboard move tells the view.
  const put = async (path: string, line: number) => {
    const editor = await open(path);
    const at = new vscode.Position(line - 1, 0);
    editor.selection = new vscode.Selection(at, at);
    api.decisions.cursorMoved(editor);
  };

  assert.ok(!api.decisions.following);
  await vscode.commands.executeCommand("pal.decisions.followCursor");
  assert.ok(api.decisions.following);
  // In PAL: a line inside the rule's block.
  await put(second.pal.path, second.pal.endLine);
  await until(() => api.decisions.focus === second.slug, "turned to the rule whose block holds the cursor");
  assert.deepEqual(everyRule(), [second.slug]);
  assert.ok(api.decisions.message?.startsWith(`Following the cursor: [${second.slug}]`), api.decisions.message ?? "");
  // In code: a line the rule's marker governs.
  await put(first.places[0]!.path, first.places[0]!.line);
  await until(() => api.decisions.focus === first.slug, "turned to the rule marked there");
  assert.deepEqual(everyRule(), [first.slug]);
  // Off a rule: it stays.
  await put("pal.toml", 1);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(api.decisions.focus, first.slug);
  // A row that opens a place moves the cursor there: the tree stays on the rule the developer chose.
  await api.decisions.open(ruleNodes(api.decisions.nodes).get(first.slug)![0]!);
  const moved = await open(second.pal.path);
  moved.selection = new vscode.Selection(second.pal.line - 1, 0, second.pal.line - 1, 0);
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(api.decisions.focus, first.slug, "a cursor moved by a row or a command changes nothing");
  // First the way back to the line the cursor was on, then the intent and its two sections.
  const [back, ...rest] = api.decisions.nodes;
  assert.deepEqual([back!.kind, back!.label, back!.code], ["from", `${basename(first.places[0]!.path)}:${first.places[0]!.line}`, { path: join(root, first.places[0]!.path), line: first.places[0]!.line }]);
  assert.deepEqual(rest.map(({ kind, label }) => kind === "rule" ? "rule" : label.replace(/ \(\d+\)$/, "")), ["rule", "Serves", "Served by"]);
  // Show in Decisions on another rule turns the tree to it.
  assert.equal(((await api.decisions.reveal(second.slug)) as DecisionViewNode).slug, second.slug);
  assert.deepEqual(everyRule(), [second.slug]);
  assert.equal(api.decisions.requests, requests, "no request per move of the cursor");

  await vscode.commands.executeCommand("pal.decisions.wholeProject");
  assert.deepEqual([api.decisions.following, api.decisions.focus, everyRule()], [false, null, all]);
  await reset();
});

test("names in PAL and in code markers are coloured by kind and by whether the project holds them, as the saved rules say; pal.slugColors turns them off", async () => {
  await reset();
  await api.worklist.refresh();
  const json = decisionsJson();
  const rule = json.rules.find(({ places, cases }) => places.length > 0 && cases.some(({ tests }) => tests.length > 0))!;
  const linesOf = (document: vscode.TextDocument) => Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line).text);
  for (const [path, pal] of [[rule.pal.path, true], [rule.places[0]!.path, false]] as const) {
    const editor = await open(path);
    const expected = slugMarks(linesOf(editor.document), pal, json.rules);
    assert.ok(expected.some(({ kind, state }) => kind === "intent" && state === "held"), `${path}: an intent the code holds`);
    await until(() => api.slugs.marks(editor.document.uri).length === expected.length, `${path}: its names coloured`);
    assert.deepEqual(api.slugs.marks(editor.document.uri), expected, path);
  }
  const editor = await open(rule.pal.path);
  const settings = vscode.workspace.getConfiguration("pal");
  await settings.update("slugColors", false, vscode.ConfigurationTarget.Workspace);
  try {
    await until(() => api.slugs.marks(editor.document.uri).length === 0, "no colour when turned off");
  } finally {
    await settings.update("slugColors", undefined, vscode.ConfigurationTarget.Workspace);
  }
  await until(() => api.slugs.marks(editor.document.uri).length > 0, "coloured again");
  await reset();
});

test("Expand All and Collapse All are one toggle in the Worklist and in Decisions: every row with rows under it open, or collapsed, as rows of their own, and kept", async () => {
  await reset();
  await api.worklist.refresh();
  await vscode.commands.executeCommand("pal.decisions.focus");
  await until(async () => (await api.decisions.refresh()).length > 0, "the tree");
  interface Row { children?: Row[] }
  interface Tree { nodes: readonly Row[]; getTreeItem(node: Row): vscode.TreeItem; expansion: string | undefined }
  const walk = (nodes: readonly Row[]): Row[] => nodes.flatMap((node) => [node, ...walk(node.children ?? [])]);
  for (const [view, name] of [[api.worklist as unknown as Tree, "worklist"], [api.decisions as unknown as Tree, "decisions"]] as const) {
    const items = () => walk(view.nodes).filter((node) => node.children?.length).map((node) => view.getTreeItem(node));
    assert.ok(items().length > 0, name);
    await vscode.commands.executeCommand(`pal.${name}.expandAll`);
    assert.equal(view.expansion, "expanded");
    const opened = items();
    assert.ok(opened.every(({ collapsibleState }) => collapsibleState === vscode.TreeItemCollapsibleState.Expanded), `${name}: every row open`);
    await vscode.commands.executeCommand(`pal.${name}.collapseAll`);
    assert.equal(view.expansion, "collapsed");
    const closed = items();
    assert.ok(closed.every(({ collapsibleState }) => collapsibleState === vscode.TreeItemCollapsibleState.Collapsed), `${name}: every row collapsed`);
    const ids = new Set(opened.map(({ id }) => id));
    assert.ok(closed.every(({ id }) => id && !ids.has(id)) && new Set(closed.map(({ id }) => id)).size === closed.length, `${name}: rows of their own, each id once`);
    await vscode.commands.executeCommand(`pal.${name}.expandAll`);
    assert.ok(items().every(({ id }) => id && !ids.has(id)), `${name}: a second Expand All is drawn again`);
  }
  await reset();
});

test("a grouping that lists the same rows as the other says so; one that differs says nothing", async () => {
  await reset();
  await api.worklist.refresh();
  const before = api.worklist.grouping;
  const shape = (nodes: readonly ViewNode[]): unknown => nodes.map(({ label, children }) => [label, shape(children ?? [])]);
  const byRule = JSON.stringify(shape(await api.worklist.groupBy("rule")));
  const byCode = JSON.stringify(shape(await api.worklist.groupBy("code")));
  assert.equal(api.worklist.groupingNote !== null, byRule === byCode, "said exactly when the two list the same rows");
  if (api.worklist.groupingNote) assert.match(api.worklist.groupingNote, /list the same rows/);
  await api.worklist.groupBy(before);
});

test("with two reasons saved: the whole project lists each intent once by file, by its slug; turned to one, Serves and Served by list slugs by file, collapsed unless the setting opens them; a saved rewording updates the tooltip", async () => {
  await reset();
  await vscode.commands.executeCommand("pal.decisions.focus");
  const originals = new Map(REASONS.map(([path]) => [path, disk(path)]));
  const settings = vscode.workspace.getConfiguration("pal");
  try {
    for (const [path, from, to] of REASONS) await saveEdit(path, (text) => text.replace(from, to));
    await until(async () => decisionsJson().rules.some(({ reasons }) => reasons.length > 0) && (await api.decisions.refresh()).length > 0, "the reasons saved");
    // The whole project: sources at the top, each intent once, named by its slug.
    const whole = api.decisions.nodes;
    assert.deepEqual(whole.map(({ label }) => label), ["backend", "web"]);
    assert.ok([...ruleNodes(whole)].every(([slug, nodes]) => nodes.length === 1 && nodes[0]!.label === slug));
    assert.equal(api.decisions.message, null);
    assert.match(api.decisions.description, /^\d+ intents · 2 served by others$/);
    // Only open: every rule of the fixture is proposed, so all stay.
    const everything = decisionRows(whole).length;
    assert.equal(decisionRows(await vscode.commands.executeCommand<DecisionViewNode[]>("pal.decisions.onlyOpen")).length, everything);
    assert.match(api.decisions.description, /^(\d+) of \1 intents · 2 served by others$/);
    await vscode.commands.executeCommand("pal.decisions.showAll");
    // Turned to a decision three intents serve.
    await api.decisions.followCursor(true);
    const own = (await api.decisions.reveal("api_envelope")) as DecisionViewNode;
    assert.deepEqual([own.slug, own.label.replace(/^\(\d+\) /, "")], ["api_envelope", "api_envelope"]);
    const sections = () => api.decisions.nodes.slice(1);
    assert.deepEqual(sections().map(({ label, expanded }) => [label, expanded]), [["Serves (0)", false], ["Served by (3)", false]]);
    assert.match(api.decisions.description, /^\[api_envelope\] · serves 0 · served by 3( · \d+ waits? for you)?$/, "the summary is the intent's own");
    const files = sections()[1]!.children!;
    assert.ok(files.every(({ kind, expanded }) => kind === "file" && expanded === false));
    assert.deepEqual(files.flatMap(({ children }) => children!.map(({ label, slug }) => [label, slug])).sort(),
      [["generic_5xx", "generic_5xx"], ["login_route", "login_route"], ["register_route", "register_route"]]);
    // From one of them: both decisions it serves, by file.
    await api.decisions.reveal("generic_5xx");
    assert.deepEqual(sections().map(({ label }) => label), ["Serves (2)", "Served by (0)"]);
    assert.deepEqual(sections()[0]!.children!.flatMap(({ children }) => children!.map(({ slug }) => slug)).sort(), ["api_envelope", "no_secret_logs"]);
    // The setting opens the sections and their files, as rows of their own so the editor redraws their state; and back.
    const collapsedIds = sections().map(({ id }) => id);
    await settings.update("intents.openSections", true, vscode.ConfigurationTarget.Workspace);
    await until(() => sections().every(({ expanded, children }) => expanded === true && children!.every((file) => file.expanded === true)), "the sections open");
    assert.ok(sections().every(({ id }) => !collapsedIds.includes(id)));
    await settings.update("intents.openSections", undefined, vscode.ConfigurationTarget.Workspace);
    await until(() => sections().every(({ expanded }) => expanded === false), "collapsed again");
    await api.decisions.followCursor(false);
    // A saved rewording of a rule: its node keeps its slug and its tooltip says the new words.
    await saveEdit("pal/backend/auth/routes.pal", (text) => text.replace("served at POST /auth/login", "served at POST /auth/sign-in"));
    await until(() => ruleNodes(api.decisions.nodes).get("login_route")?.[0]?.tooltip?.includes("served at POST /auth/sign-in"), "the reworded rule");
    assert.equal(ruleNodes(api.decisions.nodes).get("login_route")![0]!.label, "login_route");
  } finally {
    for (const [path, text] of originals) writeFileSync(join(root, path), text);
    await settings.update("intents.openSections", undefined, vscode.ConfigurationTarget.Workspace);
    await vscode.commands.executeCommand("pal.decisions.showAll");
    await api.decisions.followCursor(false);
    await reset();
    await until(async () => !decisionsJson().rules.some(({ reasons }) => reasons.length > 0) && (await api.decisions.refresh()).length > 0, "the fixture without reasons");
  }
});

test("Show in Decisions from a marker line selects that rule in under a second, warm; a Marked at row highlights the marker; Open shows the rule in the Worklist", async () => {
  await reset();
  await vscode.commands.executeCommand("pal.decisions.focus");
  await api.decisions.refresh();
  const menus = vscode.extensions.getExtension("pal-lang.pal")!.packageJSON.contributes.menus as Record<string, { command: string; when: string }[]>;
  assert.deepEqual(menus["editor/context"]!.filter(({ command }) => command === "pal.showInDecisions").map(({ command, when }) => [command, when]),
    [["pal.showInDecisions", "pal.onRule && resourceScheme == file"]]);
  assert.ok(menus["view/item/context"]!.some(({ command, when }) => command === "pal.showInDecisions" && when.includes("\\.rule\\b")));
  const json = decisionsJson();
  // Every marker of the fixture's code: the cursor on its line, the command, its rule's node selected.
  const times: number[] = [];
  for (const rule of json.rules) for (const place of rule.places) {
    const editor = await open(place.path);
    const at = new vscode.Position(place.line - 1, editor.document.lineAt(place.line - 1).firstNonWhitespaceCharacterIndex);
    editor.selection = new vscode.Selection(at, at);
    const started = Date.now();
    const shown = await vscode.commands.executeCommand<DecisionViewNode | string>("pal.showInDecisions");
    times.push(Date.now() - started);
    assert.ok(typeof shown === "object" && shown.slug === rule.slug, `${place.path}:${place.line} ${JSON.stringify(shown)}`);
    assert.deepEqual(api.decisions.selection.map(({ slug }) => slug), [rule.slug]);
  }
  assert.ok(times.length >= 20, `${times.length} markers`);
  assert.ok(Math.max(...times) < 1000, `slowest ${Math.max(...times)} ms`);
  // A proof tag's line and a rule's line in PAL.
  for (const [path, line, slug] of [["backend/tests/auth/test_register.py", 0, "same_error"], ["pal/backend/auth/register.pal", 1, "same_error"]] as const) {
    const editor = await open(path);
    editor.selection = new vscode.Selection(line, 4, line, 4);
    assert.equal((await vscode.commands.executeCommand<DecisionViewNode>("pal.showInDecisions")).slug, slug, path);
  }
  // A marker naming no rule, typed and not saved.
  const editor = await open("backend/app/auth/register.py");
  await setText(editor, editor.document.getText().replace("pal-intent: same_error", "pal-intent: no_such_rule"));
  const line = editor.document.getText().split("\n").findIndex((text) => text.includes("no_such_rule"));
  editor.selection = new vscode.Selection(line, 6, line, 6);
  assert.equal(await vscode.commands.executeCommand("pal.showInDecisions"), "PAL: no rule [no_such_rule] in this project.");
  editor.selection = new vscode.Selection(0, 0, 0, 0);
  assert.equal(await vscode.commands.executeCommand("pal.showInDecisions"), "PAL: this line holds no marker, proof tag or rule.");
  await reset();
  // A Marked at row opens the marker's lines, highlighted, the cursor on the marker.
  const sameError = ruleNodes(api.decisions.nodes).get("same_error")![0]!;
  const place = sameError.children!.find(({ kind }) => kind === "marked")!.children![0]!;
  await vscode.commands.executeCommand("pal.decisions.open", place);
  const code = marked(place.code)!;
  assert.ok(code, "the marker highlighted");
  assert.deepEqual([code.mark.range.start.line + 1, code.mark.range.end.line + 1], [place.code!.line, place.code!.endLine]);
  assert.match(code.first, /pal-intent: same_error/);
  assert.ok(code.editor.selection.isEmpty);
  // A test row opens its case and the test it tags.
  const test = sameError.children!.find(({ kind }) => kind === "tests")!.children![0]!;
  await vscode.commands.executeCommand("pal.decisions.open", test);
  assert.match(marked(test.code)!.first, /pal-proof: same_error\/existing_email/);
  assert.match(marked(test.pal)!.first, /\?\? \[existing_email\]/);
  // Open: n for you, n for the agent shows the rule in the Worklist.
  const openRow = sameError.children!.find(({ kind }) => kind === "open")!;
  const row = await vscode.commands.executeCommand<ViewNode>("pal.decisions.showInWorklist", openRow);
  assert.equal(row.slug, "same_error");
  assert.equal(row.owner, "human", "the developer's listing first");
  await reset();
});

const hereRowsOf = (nodes: readonly HereViewNode[]): HereViewNode[] => nodes.flatMap((node) => [node, ...hereRowsOf(node.children ?? [])]);
const section = (id: string) => api.here.nodes.find((node) => node.id === id);
/** Puts the cursor on a line (1-based) of an open editor, as a click does. */
function cursorTo(editor: vscode.TextEditor, line: number): void {
  const at = new vscode.Position(line - 1, editor.document.lineAt(line - 1).firstNonWhitespaceCharacterIndex);
  editor.selection = new vscode.Selection(at, at);
}
const contextJson = (target: string) => JSON.parse(spawnSync(cli, ["context", target, "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 }).stdout) as ContextJson;
const REGISTER_PY = "backend/app/auth/register.py";
/** Waits for the view to have answered the cursor's last move: the selection's event comes a moment after it is set. */
const rested = async () => { await new Promise((resolve) => setTimeout(resolve, 150)); await api.here.settled(); };
/** PAL Here shown in the Explorer, and the view's own opens of the test before it over. */
async function showHere(): Promise<void> {
  // The view is there once PAL has read the project (`pal.status == ok`).
  await until(() => api.worklist.state.kind === "ok", "PAL read the project");
  await until(async () => { await vscode.commands.executeCommand("pal.here.focus"); return api.here.visible; }, "PAL Here shown in the Explorer");
  await new Promise((resolve) => setTimeout(resolve, 400));
}

test("PAL Here follows the cursor: a marker's line names its rule first, its tests and the routine's callers, and each line opens its place", async () => {
  await reset();
  await showHere();
  const editor = await open(REGISTER_PY);
  cursorTo(editor, 13);
  await rested();
  await until(() => api.here.description === "register" && section("rules"), "PAL Here on register");
  const rules = hereRowsOf(section("rules")!.children!).filter(({ kind }) => kind === "rule");
  const json = decisionsJson();
  const words = (slug: string) => json.rules.find((rule) => rule.slug === slug)!.text;
  assert.deepEqual([rules[0]!.slug, rules[0]!.label, rules[0]!.description], ["same_error", words("same_error"), "[same_error] · on this line · proposed"]);
  assert.equal(rules[1]!.slug, "use_supabase", "the routine's other rule next");
  assert.match(rules[1]!.description!, /in this routine/);
  // Every rule context names is there, once per place listed; the wide ones under their level's row.
  assert.deepEqual(new Set(rules.map(({ slug }) => slug)), new Set(contextJson(`${REGISTER_PY}:13`).intents!.map(({ slug }) => slug)));
  assert.deepEqual(section("rules")!.children!.filter(({ kind }) => kind === "group").map(({ label }) => label), ["Whole project (3)", "Whole backend (3)"]);
  const tests = rules[0]!.children!.find(({ kind }) => kind === "tests")!.children!;
  assert.deepEqual(tests.map(({ label }) => label), json.rules.find((rule) => rule.slug === "same_error")!.cases.map(({ text }) => text));
  assert.deepEqual(section("used")!.children!.map(({ label, description }) => [label, description]), [["post_register", "routes.py:8"]]);
  assert.deepEqual(section("where")!.children!.map(({ label }) => label), ["register", "PAL: routine register(email, password) -> Session"]);
  assert.ok(section("work")?.children?.some(({ description }) => description === "for you"), "the developer's row on this routine");
  // Each line with a place opens it: the marker a rule or a relied-on rule promises, else the line named.
  const rows = hereRowsOf(api.here.nodes).filter(({ code, pal }) => code || pal);
  assert.ok(rows.length >= 20, `${rows.length} rows`);
  for (const row of rows) {
    await vscode.commands.executeCommand("pal.here.open", row);
    const place = row.code ?? row.pal!;
    const shown = marked(place);
    assert.ok(shown, `${row.id} highlighted`);
    if (row.expect && "marker" in row.expect) assert.match(shown.first, new RegExp(`pal-intent: ${row.expect.marker}`), row.id);
    else if (row.expect && "proof" in row.expect) assert.match(shown.first, new RegExp(`pal-proof: ${row.expect.proof}`), row.id);
    else assert.equal(shown.mark.range.start.line + 1, place.line, row.id);
  }
  // Open here shows its row in the Worklist.
  const work = section("work")!.children![0]!;
  await vscode.commands.executeCommand("pal.here.showRow", work);
  assert.equal(api.worklist.nodes.length > 0 && (await until(() => vscode.window.activeTextEditor, "an editor")) !== undefined, true);
  await reset();
});

test("PAL Here asks once per pause and per marker span: a move inside the span asks nothing, past it once; hidden, it asks nothing", async () => {
  await reset();
  await showHere();
  const editor = await open(REGISTER_PY);
  cursorTo(editor, 14);
  await rested();
  await until(() => api.here.description === "register" && section("rules"), "PAL Here on register");
  const asked = api.here.requests;
  const gap = () => section("where")!.children!.some(({ kind }) => kind === "gap");
  assert.ok(!gap(), "a governed line");
  // Inside [same_error]'s span: drawn again from the answer it has.
  cursorTo(editor, 15);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await rested();
  assert.equal(api.here.requests, asked, "no request inside the marker's span");
  // An unmarked line of the same routine: the CLI's word for that line is asked once, and said.
  cursorTo(editor, 8);
  await until(() => api.here.requests === asked + 1 && gap(), "no marker covers line 8, asked once");
  const first = () => hereRowsOf(section("rules")!.children!).find(({ kind }) => kind === "rule")!;
  assert.match(first().description!, /^\[(same_error|use_supabase)\] · in this routine/);
  // Another routine: one request, after the pause.
  const moved = Date.now();
  cursorTo(editor, 24);
  await until(() => api.here.requests === asked + 2 && api.here.description === "normalize_email", "the next routine");
  assert.ok(Date.now() - moved >= 400, `asked after ${Date.now() - moved} ms`);
  // Three quick moves: one request, for where the cursor rests.
  const before = api.here.requests;
  cursorTo(editor, 13);
  cursorTo(editor, 23);
  cursorTo(editor, 9);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await rested();
  await until(() => api.here.description === "register", "back on register");
  assert.equal(api.here.requests, before + 1, "one request for three moves");
  // Hidden: moves ask nothing.
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  await until(() => !api.here.visible, "PAL Here hidden");
  const hidden = api.here.requests;
  for (const line of [24, 13, 24]) {
    cursorTo(editor, line);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(api.here.requests, hidden, "no request while hidden");
  await showHere();
  await until(() => api.here.description === "normalize_email", "shown again, it follows the cursor where it is");
  await reset();
});

test("PAL Here: a file PAL does not map is one line; unsaved, it says so; pinned, it stops following; a refusal no rule covers and a PAL line", async () => {
  await reset();
  await showHere();
  await open("pal.toml");
  await until(() => api.here.nodes.length === 1 && api.here.nodes[0]!.label === NOT_MAPPED && api.here.nodes[0], "one line for pal.toml");
  // Unsaved: the answer is from the last save, and the view says so.
  const editor = await open(REGISTER_PY);
  cursorTo(editor, 13);
  await until(() => api.here.description === "register", "PAL Here on register");
  await setText(editor, `${editor.document.getText()}\n`);
  await until(() => api.here.message === FROM_SAVE, "From the last save.");
  await reset();
  // Pinned: another routine asks nothing until unpinned.
  const again = await open(REGISTER_PY);
  cursorTo(again, 13);
  await until(() => api.here.description === "register" && api.here.message === null, "PAL Here on register, saved");
  await vscode.commands.executeCommand("pal.here.pin");
  const asked = api.here.requests;
  cursorTo(again, 24);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual([api.here.requests, api.here.description, api.here.pinned], [asked, "register", true]);
  await vscode.commands.executeCommand("pal.here.unpin");
  await until(() => api.here.description === "normalize_email", "following again");
  // A refusal no rule's marker covers, saved: listed with its line, opening it.
  const login = "backend/app/auth/login.py";
  const original = disk(login);
  try {
    await saveEdit(login, (text) => text.replace("    email = normalize_email(email)\n    check_lockout", "    email = normalize_email(email)\n    if not password:\n        raise MissingPassword()\n    check_lockout"));
    const code = await open(login);
    cursorTo(code, 8);
    const raises = await until(() => api.here.description === "login" && section("raises"), "the refusal listed");
    assert.deepEqual(raises.children!.map(({ label }) => label), ["line 8: raise MissingPassword()"]);
    assert.equal(raises.tooltip, RAISES_TOOLTIP);
    await vscode.commands.executeCommand("pal.here.open", raises.children![0]);
    assert.match(marked(raises.children![0]!.code)!.first, /raise MissingPassword/);
  } finally {
    writeFileSync(join(root, login), original);
  }
  // The moves an open of the view's own row makes are not followed; the developer's next ones are.
  await new Promise((resolve) => setTimeout(resolve, 400));
  // A PAL file's line: the rule written there, on this line, and the routine it is in.
  const pal = await open("pal/backend/auth/register.pal");
  cursorTo(pal, 3);
  await until(() => api.here.description === "[same_error]", "the rule on a PAL line");
  assert.deepEqual(section("where")!.children!.map(({ label }) => label), ["PAL: routine register(email, password) -> Session"]);
  assert.match(hereRowsOf(section("rules")!.children!).find(({ kind }) => kind === "rule")!.description!, /^\[same_error\] · on this line/);
  cursorTo(pal, 6);
  await until(() => api.here.description === "register", "a routine's flow line: the routine and its code");
  assert.deepEqual(section("where")!.children!.map(({ label, code }) => [label, code && relative(root, code.path)]), [["register", REGISTER_PY], ["PAL: routine register(email, password) -> Session", undefined]]);
  await reset();
});

test("a PAL file's Outline names its routines, its rules by their words and their cases; code files keep their own", async () => {
  await reset();
  const symbols = await until(async () => await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", uriOf("pal/backend/auth/register.pal")), "the Outline");
  const shape = (list: readonly vscode.DocumentSymbol[]): unknown => list.map(({ name, detail, kind, children }) => [name, detail, vscode.SymbolKind[kind], ...(children.length ? [shape(children)] : [])]);
  assert.deepEqual(shape(symbols), [
    ["register", "routine", "Function", [
      ["An existing email gets the same error as an invalid email.", "[same_error]", "Key", [
        ["registering a taken email fails with RegistrationError \"registration failed\"", "[existing_email]", "Boolean"],
        ["registering a malformed email fails with the same RegistrationError", "[invalid_email]", "Boolean"]]],
      ["email|normalize_email|&create_user(password)|&send_verification|...", "", "Array", [["normalize_email", "", "Function"], ["&create_user", "", "Function"], ["&send_verification", "", "Function"]]]]],
    ["normalize_email", "routine", "Function", [["lower-case and trimmed; plus-addressing is kept", "[email_normalized]", "Key"]]],
  ]);
  const code = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>("vscode.executeDocumentSymbolProvider", uriOf(REGISTER_PY));
  assert.ok(!(code ?? []).some((symbol) => symbol.name.includes("An existing email")), "no rule pushed into a code file's Outline");
});

test("the code lens above a marker adds its rule's tests and state to the words its comment carries and shows it in Decisions; above a rule, where it is marked; pal.codeLens turns them off", async () => {
  await reset();
  const lenses = (path: string) => vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uriOf(path));
  const json = decisionsJson();
  const sameError = json.rules.find(({ slug }) => slug === "same_error")!;
  const above = await until(async () => (await lenses(REGISTER_PY)).find(({ range }) => range.start.line === sameError.places[0]!.line - 1), "the lens above [same_error]'s marker");
  // The marker's comment carries the rule's words on the next line: the lens adds the tests and the state only.
  assert.equal(above.command?.title, `${sameError.tests} tests · proposed`);
  await vscode.commands.executeCommand(above.command!.command, ...(above.command!.arguments ?? []));
  await until(() => api.decisions.selection[0]?.slug === "same_error", "the rule shown in Decisions");
  const pal = await lenses("pal/backend/auth/register.pal");
  assert.deepEqual(pal.map(({ range, command }) => [range.start.line, command?.title]), [[0, "covers backend/app/auth/register.py · 2 intents"], [1, "marked at 1 place · 2/2 tests · proposed"], [8, "marked at 1 place · proposed · no test"]]);
  await vscode.commands.executeCommand(pal[1]!.command!.command, ...(pal[1]!.command!.arguments ?? []));
  assert.match(marked({ path: join(root, REGISTER_PY) })!.first, /pal-intent: same_error/);
  const proof = (await lenses("backend/tests/auth/test_register.py"))[0]!;
  assert.match(proof.command!.title, /^proves An existing email gets the same error as an invalid email\. \/ registering a taken email/);
  await vscode.commands.executeCommand(proof.command!.command, ...(proof.command!.arguments ?? []));
  assert.match(marked({ path: join(root, "pal/backend/auth/register.pal") })!.first, /\?\? \[existing_email\]/);
  const settings = vscode.workspace.getConfiguration("pal");
  try {
    await settings.update("codeLens", false, vscode.ConfigurationTarget.Workspace);
    await until(async () => (await lenses(REGISTER_PY)).length === 0, "no lens with pal.codeLens off");
  } finally {
    await settings.update("codeLens", undefined, vscode.ConfigurationTarget.Workspace);
  }
  await until(async () => (await lenses(REGISTER_PY)).length > 0, "the lenses back");
  await reset();
});

/** register.py with a doubt above [same_error]'s marker and a security note in normalize_email, sharing the tag errors. */
const NOTED = (text: string) => text
  .replace("    # pal-intent: same_error", "    # pal-note: [doubt, errors] Is a timeout the same error too?\n    # pal-intent: same_error")
  .replace("    return email.strip().lower()", "    # pal-note: [errors] {category:security} Emails are compared after trimming.\n    return email.strip().lower()");
const noteRows = (nodes: readonly NoteViewNode[]): NoteViewNode[] => nodes.flatMap((node) => [node, ...noteRows(node.children ?? [])]);
const listedNotes = (category: string) => (JSON.parse(spawnSync(cli, ["note", "--category", category, "--limit", "100", "--json"], { cwd: root, encoding: "utf8" }).stdout) as { total: number }).total;

test("the Notes view lists every note of the three categories, security first, and loads only when shown; PAL Here and Decisions use its list; a click highlights the note", async () => {
  await reset();
  const original = disk(REGISTER_PY);
  try {
    // Hidden: the notes saved make no request (PAL Here, Decisions and Notes all hidden).
    await vscode.commands.executeCommand("workbench.view.search");
    await until(() => !api.notes.visible && !api.here.visible && !api.decisions.visible, "every PAL view hidden");
    const hidden = api.notes.requests;
    await saveEdit(REGISTER_PY, NOTED);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(api.notes.requests, hidden, "no request while hidden");
    // Shown: one request; every note each category lists, the security note at the top with nothing to expand.
    await vscode.commands.executeCommand("pal.notes.focus");
    await until(() => api.notes.requests === hidden + 1 && api.notes.nodes.length > 0, "the Notes view loaded when shown");
    assert.deepEqual(api.notes.nodes.map(({ label }) => label), [`Security (${listedNotes("security")})`, "Doubts (1)", "By tag"]);
    assert.equal(listedNotes("vulnerability"), 0);
    assert.equal(api.notes.description, `${listedNotes("note") + listedNotes("security")} notes`);
    const top = api.notes.getTreeItem(api.notes.nodes[0]!);
    assert.equal(top.collapsibleState, vscode.TreeItemCollapsibleState.Expanded);
    const security = api.notes.nodes[0]!.children![0]!;
    const item = api.notes.getTreeItem(security);
    assert.deepEqual([item.label, item.description, (item.iconPath as vscode.ThemeIcon).id, ((item.iconPath as vscode.ThemeIcon).color as vscode.ThemeColor).id, item.command?.command],
      ["Emails are compared after trimming.", "register.py:25", "shield", "list.warningForeground", "pal.notes.open"]);
    assert.equal(api.notes.nodes[1]!.children![0]!.description, "An existing email gets the same error as an invalid email. · register.py:13");
    const tags = api.notes.nodes[2]!.children!;
    assert.deepEqual(tags.map(({ label }) => label), ["doubt (1)", "errors (2)"]);
    // A click opens the note's line, the comment and the statement below it highlighted, the note's line its subject.
    await vscode.commands.executeCommand("pal.notes.open", security);
    const shown = marked(security.code)!;
    assert.match(shown.first, /pal-note: \[errors\] \{category:security\}/);
    assert.deepEqual([shown.mark.range.start.line + 1, shown.mark.range.end.line + 1], [25, 26]);
    assert.equal(shown.editor.selection.active.line + 1, 25);
    const doubt = api.notes.nodes[1]!.children![0]!;
    await vscode.commands.executeCommand("pal.notes.open", doubt);
    assert.deepEqual([marked(doubt.code)!.mark.range.start.line + 1, marked(doubt.code)!.mark.range.end.line + 1], [13, 15], "past the marker, to the statement below it");
    // Decisions: a rule with a doubt names it in its tooltip, from the same list: no request.
    await vscode.commands.executeCommand("pal.decisions.focus");
    await until(() => decisionRows(api.decisions.nodes).find(({ slug, kind, tooltip }) => slug === "same_error" && kind === "rule" && /Doubt noted/.test(tooltip ?? "")), "the doubt in the rule's tooltip");
    const rule = decisionRows(api.decisions.nodes).find(({ slug, kind }) => slug === "same_error" && kind === "rule")!;
    assert.match(rule.tooltip!, /Doubt noted: Is a timeout the same error too\? \(backend\/app\/auth\/register.py:13\)/);
    assert.match(rule.description!, /doubt/);
    assert.equal(api.notes.requests, hidden + 1, "Decisions asked nothing");
    // PAL Here: the routine's notes from the same list; no request per move.
    await showHere();
    const editor = await open(REGISTER_PY);
    cursorTo(editor, 14);
    await rested();
    await until(() => api.here.description === "register" && section("notes"), "PAL Here's notes on register");
    assert.deepEqual(section("notes")!.children!.map(({ label, description }) => [label, description]), [["Is a timeout the same error too?", "note · register.py:13 · #doubt · #errors"]]);
    cursorTo(editor, 26);
    await until(() => api.here.description === "normalize_email" && section("notes"), "PAL Here's notes on normalize_email");
    assert.deepEqual(section("notes")!.children!.map(({ label }) => label), ["Emails are compared after trimming."]);
    cursorTo(editor, 9);
    await until(() => api.here.description === "register", "back on register");
    assert.equal(api.notes.requests, hidden + 1, "no request per cursor move");
    const row = section("notes")!.children![0]!;
    await vscode.commands.executeCommand("pal.here.open", row);
    assert.match(marked(row.code)!.first, /pal-note: \[doubt, errors\]/);
    // A note added and saved: PAL Here loads the list once and shows it in its routine; the Notes view lists it under its tag.
    await reset();
    await saveEdit(REGISTER_PY, (text) => text.replace("    send_verification_email(user)", "    # pal-note: [cleanup] Verification mail is sent before the session exists.\n    send_verification_email(user)"));
    cursorTo(vscode.window.activeTextEditor!, 19);
    await rested();
    await until(() => section("notes")?.children?.some(({ label }) => label === "Verification mail is sent before the session exists."), "the new note in PAL Here");
    assert.equal(api.notes.requests, hidden + 2, "one request after the save");
    await vscode.commands.executeCommand("pal.notes.focus");
    await until(() => api.notes.visible, "the Notes view shown");
    const cleanup = await until(() => api.notes.nodes.find(({ id }) => id.endsWith(":tags"))?.children?.find(({ label }) => label === "cleanup (1)"), "the new tag");
    assert.deepEqual(cleanup.children!.map(({ label }) => label), ["Verification mail is sent before the session exists."]);
    assert.equal(api.notes.description, `${listedNotes("note") + listedNotes("security")} notes`);
    assert.equal(api.notes.requests, hidden + 2, "shown, the list PAL Here loaded is used");
  } finally {
    await reset();
    if (disk(REGISTER_PY) !== original) await saveEdit(REGISTER_PY, () => original);
    await reset();
  }
});

/* ---- Plan 056 (survey views), 007: the views beside the code ---- */

const SERVICE_PY = "backend/app/checkout/service.py";
/** The page `pal-cli survey --view …  --format html` prints in the fixture, as the panel must show it. */
const viewPage = (...args: string[]) => spawnSync(cli, ["survey", "--view", ...args, "--format", "html"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout;
const panelOf = (shown: Shown | undefined): ViewPanel => {
  assert.ok(shown && "panel" in shown, `a panel, not: ${JSON.stringify(shown)}`);
  return shown.panel;
};
const menusOf = () => vscode.extensions.getExtension("pal-lang.pal")!.packageJSON.contributes.menus as Record<string, { command: string; when: string; group?: string }[]>;

test("PAL: Open View… shows the page pal-cli prints in a panel beside the code; its script runs under the nonce policy; asked again, the same panel", async () => {
  await reset();
  const menus = menusOf();
  for (const view of ["pal.worklist", "pal.decisions"]) assert.ok(menus["view/title"]!.some(({ command, when }) => command === "pal.openView" && when === `view == ${view}`), `${view}'s title bar`);
  assert.ok(!menus.commandPalette!.some(({ command }) => command === "pal.openView"), "in the palette always, so an older pal-cli is said there too");
  await open(SERVICE_PY);
  const view = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", ""));
  assert.deepEqual([view.name, view.target, view.root], ["intents", undefined, root]);
  await until(() => view.panel.viewColumn === vscode.ViewColumn.Two, "the panel beside the code");
  assert.equal(view.page, viewPage("intents"), "the CLI's page, byte for byte: one page, one renderer");
  assert.equal(view.panel.title, "intents: the whole workspace");
  const html = view.panel.webview.html;
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-([A-Za-z0-9+/=]{16,})'; script-src 'nonce-\1'">/);
  assert.doesNotMatch(html, /unsafe-inline|https?:\/\//);
  // The page's script ran under that policy (a blocked script posts nothing) and found the editor's API.
  await until(() => view.readies >= 1, "the page's ready message");
  const again = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", ""));
  assert.equal(again.key, view.key);
  assert.equal(api.views.panels.length, 1, "one panel per view and target");
  const one = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", "!idempotent_charge"));
  assert.notEqual(one.key, view.key);
  assert.equal(api.views.panels.length, 2);
  assert.equal(one.panel.title, "intents: !idempotent_charge");
  assert.deepEqual(await vscode.commands.executeCommand("pal.openView", "nope", ""),
    { told: "PAL: this pal-cli lists no view named 'nope'. Its views: codebase, intents, flow, access, impact, coverage.", commands: [] });
  await reset();
  await until(() => api.views.panels.length === 0, "closed with the editors");
});

test("a place the page posts opens at its line beside the panel; an intent it posts is selected in Decisions; a path outside the project opens nothing", async () => {
  await reset();
  await open(SERVICE_PY);
  const view = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", ""));
  await until(() => view.readies >= 1, "the page up");
  // The intent's own place, its PAL line, as the details' "open in the editor" posts it.
  await api.views.receive(view, { open: "pal/backend/checkout/service.pal:2" });
  let editor = await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === join(root, "pal/backend/checkout/service.pal") && vscode.window.activeTextEditor, "the PAL file");
  assert.deepEqual([editor.selection.active.line, editor.selection.active.character, editor.viewColumn], [1, 2, vscode.ViewColumn.One]);
  assert.ok(view.panel.visible, "the panel stays in sight");
  // A marker's line in code.
  await api.views.receive(view, { open: `${SERVICE_PY}:6` });
  editor = await until(() => vscode.window.activeTextEditor?.document.uri.fsPath === join(root, SERVICE_PY) && vscode.window.activeTextEditor, "the code file");
  assert.equal(editor.selection.active.line, 5);
  for (const outside of ["../outside.py:1", "/etc/hosts:1"]) {
    await api.views.receive(view, { open: outside });
    assert.equal(vscode.window.activeTextEditor?.document.uri.fsPath, join(root, SERVICE_PY), outside);
  }
  await api.views.receive(view, { intent: "idempotent_charge" });
  await until(() => api.decisions.selection.map(({ slug }) => slug).join() === "idempotent_charge", "the intent's row selected in Decisions");
  await reset();
});

test("with a views panel open, a row opens PAL and code in groups one and two; the panel keeps its tab, alone in one group too", async () => {
  const intent = ruleRowOf(await api.worklist.refresh(), "same_error")!;
  assert.ok(intent.pal && intent.code);
  const [pal, code] = [relative(root, intent.pal.path), relative(root, intent.code.path)];
  await reset();
  await open(SERVICE_PY);
  const view = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", ""));
  await until(() => view.panel.viewColumn === vscode.ViewColumn.Two, "the panel beside the code");
  const layout = await editorLayout();
  await api.worklist.open(intent);
  assert.deepEqual(await editorLayout(), layout, "the layout as it was");
  assert.deepEqual(inSight(), [`${code}@2`, `${pal}@1`]);
  assert.deepEqual([tabsOf(vscode.ViewColumn.One), tabsOf(vscode.ViewColumn.Two)], [[SERVICE_PY, `${pal} (preview)`], [view.panel.title, `${code} (preview)`]]);
  assert.equal(api.views.panels.length, 1, "the panel is not closed");

  // The panel alone in the only group: a second group is made; the panel keeps its tab in the first.
  await vscode.window.tabGroups.close(vscode.window.tabGroups.all.find((group) => group.viewColumn === vscode.ViewColumn.One)!);
  await until(() => vscode.window.tabGroups.all.length === 1, "the panel's group alone");
  await api.worklist.open(intent);
  assert.equal(vscode.window.tabGroups.all.length, 2);
  assert.deepEqual(inSight(), [`${code}@2`, `${pal}@1`]);
  assert.deepEqual(tabsOf(vscode.ViewColumn.One), [view.panel.title, `${pal} (preview)`]);
  assert.equal(api.views.panels.length, 1, "the panel is not closed");
  await reset();
  await until(() => api.views.panels.length === 0, "closed with the editors");
});

test("a save re-runs the panel's command; the page loads again and comes back on the node it was on; Show What Changing It Reopens turns on the what-if", async () => {
  await reset();
  await open(SERVICE_PY);
  const view = panelOf(await vscode.commands.executeCommand<Shown>("pal.openView", "intents", ""));
  await until(() => view.readies === 1, "the page up");
  // The page is moved to an intent, as a click would, and says where it is.
  await view.panel.webview.postMessage({ restore: { focus: "intent:idempotent_charge" } });
  await until(() => view.state?.focus === "intent:idempotent_charge", "the page focused on the intent and said so");
  const original = disk(SERVICE_PY);
  try {
    // Every line of the file moves down one: the marker's place in the page changes, so the page does.
    await saveEdit(SERVICE_PY, (text) => `\n${text}`);
    await until(() => view.loads === 2 && view.readies === 2, "the panel's page loaded again after the save", 30_000);
    assert.equal(view.page, viewPage("intents"), "the page the CLI prints now");
    await until(() => view.state?.focus === "intent:idempotent_charge", "the same intent in focus after the reload");
  } finally {
    await reset();
    if (disk(SERVICE_PY) !== original) await saveEdit(SERVICE_PY, () => original);
    await reset();
  }
  // From an intent's row in Decisions: its own level, with what a change to its words would reopen shown.
  const menus = menusOf();
  assert.ok(menus["view/item/context"]!.some(({ command, when }) => command === "pal.showReopens" && when === "view == pal.decisions && viewItem == pal.decision"));
  await vscode.commands.executeCommand("pal.decisions.focus");
  await api.decisions.refresh();
  const node = ruleNodes(api.decisions.nodes).get("idempotent_charge")![0]! as DecisionViewNode;
  assert.equal(api.decisions.getTreeItem(node).contextValue, "pal.decision");
  const reopens = panelOf(await vscode.commands.executeCommand<Shown>("pal.showReopens", node));
  assert.deepEqual([reopens.name, reopens.target], ["intents", "!idempotent_charge"]);
  await until(() => reopens.state?.whatIf, "the page showing what a change to its words would reopen");
  assert.match(reopens.state!.whatIf!, /--view intents '!idempotent_charge'$/);
  assert.equal(reopens.state!.focus, "intent:idempotent_charge");
  await reset();
});

test("Show Flow From Here and Show Impact Of This open the view of the cursor's routine; a line in no routine gives the CLI's words and its command to copy", async () => {
  await reset();
  const menus = menusOf();
  for (const command of ["pal.showFlow", "pal.showImpact"]) {
    assert.ok(menus["editor/context"]!.some((one) => one.command === command && one.when.startsWith("pal.status == ok && resourceScheme == file && editorLangId =~")), command);
    assert.ok(menus.commandPalette!.some((one) => one.command === command && one.when.includes("editorLangId =~")), command);
  }
  const at = async (line: number) => {
    const editor = await open(SERVICE_PY);
    editor.selection = new vscode.Selection(line - 1, 4, line - 1, 4);
  };
  await at(3);
  const flow = panelOf(await vscode.commands.executeCommand<Shown>("pal.showFlow"));
  assert.deepEqual([flow.name, flow.target], ["flow", `${SERVICE_PY}:3`]);
  assert.equal(flow.page, viewPage("flow", `${SERVICE_PY}:3`));
  await until(() => flow.readies >= 1, "the flow page up");
  await at(3);
  const impact = panelOf(await vscode.commands.executeCommand<Shown>("pal.showImpact"));
  assert.deepEqual([impact.name, impact.target], ["impact", `${SERVICE_PY}:3`]);
  assert.equal(impact.page, viewPage("impact", `${SERVICE_PY}:3`));
  const panels = api.views.panels.length;
  await at(8);
  assert.deepEqual(await vscode.commands.executeCommand("pal.showFlow"), {
    told: `PAL: ${SERVICE_PY}:8 is in no routine and on no entry: give an entry's line, a routine as path::name, or the route itself (/x or GET /x).`,
    commands: [{ label: "List (every entry, with its place)", command: "pal-cli survey --section entry-points" }],
  });
  assert.equal(api.views.panels.length, panels, "no panel for a refusal");
  await reset();
});

test("an older pal-cli without --view, or one from another build, gives the build-mismatch message and opens nothing", async () => {
  await reset();
  const fake = join(root, "older-pal-cli");
  writeFileSync(fake, "#!/bin/sh\necho \"error: unknown option '--view'\" >&2\nexit 2\n", { mode: 0o755 });
  const config = vscode.workspace.getConfiguration("pal");
  await config.update("cliPath", fake, vscode.ConfigurationTarget.Workspace);
  const version = api.server()?.serverInfo?.version;
  try {
    await until(() => api.cli() === fake, "the older pal-cli set");
    const said = { told: `PAL: This PAL extension is newer than the pal-cli it started (${fake}, ${version}). Update pal-cli, or set pal.cliPath.`, commands: [], older: true };
    assert.deepEqual(await vscode.commands.executeCommand("pal.openView", "intents", ""), said);
    const editor = await open(SERVICE_PY);
    editor.selection = new vscode.Selection(2, 4, 2, 4);
    assert.deepEqual(await vscode.commands.executeCommand("pal.showFlow"), said);
    assert.equal(api.views.panels.length, 0);
  } finally {
    await config.update("cliPath", cli, vscode.ConfigurationTarget.Workspace);
    rmSync(fake, { force: true });
  }
  await until(() => api.cli() === cli, "pal-cli back");
  const fitting = api.server()!;
  try {
    const older = await api.testOnly.applyServer({ experimental: { pal: { protocol: 0 } } }, { name: "pal-cli", version: "0.0.0 0123456789ab" });
    assert.deepEqual(await vscode.commands.executeCommand("pal.openView", "intents", ""), { told: `PAL: ${older.message}`, commands: [], older: true });
    assert.equal(api.views.panels.length, 0);
  } finally {
    await api.testOnly.applyServer(fitting.capabilities, fitting.serverInfo);
  }
  await reset();
});
