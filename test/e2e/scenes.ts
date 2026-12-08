/**
 * Screenshots for the record, not tests: `node dist/test/e2e/run.js --scenes <dir>`
 * sets up each scene on chapter 12's project and captures the editor's window
 * into `<dir>` with macOS's `screencapture`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { PalApi } from "../../src/extension.js";
import type { ViewNode } from "../../src/view.js";
import { capture as shot, settle } from "./capture.js";
import { until } from "./harness.js";

const root = process.env.PAL_FIXTURE!;
const cli = process.env.PAL_CLI!;
const dir = process.env.PAL_SCENES!;
const uriOf = (path: string) => vscode.Uri.file(join(root, path));

const capture = (name: string) => shot(dir, name);

async function show(path: string, column: vscode.ViewColumn, line: number, character: number): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriOf(path)), { viewColumn: column, preview: false });
  const at = new vscode.Position(line, character);
  editor.selection = new vscode.Selection(at, at);
  editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenter);
  return editor;
}

export async function run(): Promise<void> {
  const api = (await vscode.extensions.getExtension<PalApi>("pal-lang.pal")!.activate()) as PalApi;
  await api.ready;
  if ((await vscode.commands.getCommands(true)).includes("workbench.action.closeAuxiliaryBar")) await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  const pricing = "pal/backend/checkout/pricing.pal";
  const committed = readFileSync(join(root, pricing), "utf8");
  writeFileSync(join(root, pricing), committed.replace("&clamp_total|...", "&clamp_total|&round_cents"));
  const code = await vscode.workspace.openTextDocument(uriOf("backend/app/auth/register.py"));
  const edit = new vscode.WorkspaceEdit();
  edit.delete(code.uri, new vscode.Range(7, 0, 8, 0));
  await vscode.workspace.applyEdit(edit);
  const register = await show("pal/backend/auth/register.pal", vscode.ViewColumn.One, 2, 0);
  await show(pricing, vscode.ViewColumn.Two, 2, 70);
  await until(() => api.looks(uriOf(pricing)).unresolved.length > 0 && api.looks(register.document.uri).pending.length > 0, "the looks");
  await until(() => api.worklist.nodes.length > 0, "the worklist");
  await capture("1-colours-and-worklist");

  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  for (const document of vscode.workspace.textDocuments) if (document.isDirty) {
    await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand("workbench.action.files.revert");
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  writeFileSync(join(root, pricing), committed);
  // The fixture keeps its decisions for the human; only the stage to implement goes.
  await until(() => !api.worklist.nodes.some(({ label }) => label.startsWith("To implement")), "the stage to implement gone");
  const scene = async (path: string, line: number, character: number, name: string, command: string) => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await show(path, vscode.ViewColumn.One, line, character);
    await settle(1000);
    await vscode.commands.executeCommand(command);
    await capture(name);
  };
  await scene("pal/backend/auth/register.pal", 5, 36, "2-stage-hover", "editor.action.showHover");
  await scene("pal/backend/auth/register.pal", 5, 36, "3-definition-pal-to-code", "editor.action.peekDefinition");
  await scene("backend/app/auth/register.py", 12, 8, "4-marker-hover-in-code", "editor.action.showHover");
  await scene("backend/app/auth/register.py", 12, 8, "5-definition-code-to-pal", "editor.action.peekDefinition");

  // The status bar item with open items, beside the Worklist it counts.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  await api.worklist.refresh();
  await until(() => /\$\(account\)/.test(api.statusBar().text), "the status bar counts");
  await show("backend/app/auth/register.py", vscode.ViewColumn.One, 12, 8);
  await capture("status-bar");

  // A pal-cli from an older build: nothing shown, the older side and the fix said.
  const fitting = api.server()!;
  await api.testOnly.applyServer({ experimental: { pal: { protocol: 0 } } }, { name: "pal-cli", version: "0.0.0 0123456789ab" });
  await capture("mismatch");
  await api.testOnly.applyServer(fitting.capabilities, fitting.serverInfo);

  // A Dependency impact row opened: the rule's block in PAL on the left, the helper routine on the right, highlighted.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  const rows = (nodes: readonly ViewNode[]): ViewNode[] => nodes.flatMap((node) => [node, ...rows(node.children ?? [])]);
  const helpers = rows(await api.worklist.refresh()).filter((node) => node.rowKind === "dependency" && node.pal && node.code);
  const span = (node: ViewNode) => (node.code!.endLine ?? node.code!.line) - node.code!.line;
  const helper = helpers.find((node) => span(node) >= 2) ?? helpers[0];
  if (!helper) throw new Error("no Dependency impact row on the fixture");
  await vscode.commands.executeCommand("pal.worklist.focus");
  await api.worklist.open(helper);
  await until(() => api.highlights().length === 2, "both sides highlighted");
  await capture("open-row");

  // Record on the human's code items. VS Code refuses modal dialogs while it runs extension tests, so the scenes pass
  // the confirmation's answer and show what follows it: a refusal in PAL's words with Run the Tests, then a record.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  spawnSync(cli, ["approve", "preview", ".", "--name", "scene"], { cwd: root });
  spawnSync(cli, ["approve", "record", "scene"], { cwd: root });
  const guarded = "backend/app/auth/register.py";
  writeFileSync(join(root, guarded), readFileSync(join(root, guarded), "utf8").replace("    return email.strip().lower()\n", "    if not email:\n        return \"\"\n    return email.strip().lower()\n"));
  const human = (slug: string) => until(async () => rows(await api.worklist.refresh()).find((node) => node.humanItem?.slug === slug), `the human's code item under [${slug}]`);
  // The Worklist at a glance, with a second helper three rules call changed too: by rule, by changed code, the Explorer.
  const errors = "backend/app/core/errors.py";
  const enveloped = readFileSync(join(root, errors), "utf8");
  writeFileSync(join(root, errors), enveloped.replace('    return {"data": value', '    if error is None:\n        error = ""\n    return {"data": value'));
  await human("generic_5xx");
  await human("same_error");
  await vscode.commands.executeCommand("pal.worklist.focus");
  const forYou = () => api.worklist.nodes.find(({ group }) => group === "human-decision")!;
  for (const rule of forYou().children!.slice(0, 2)) await api.worklist.reveal(rule);
  await capture("worklist-by-rule");
  await vscode.commands.executeCommand("pal.worklist.groupByCode");
  for (const place of forYou().children!.slice(0, 2)) await api.worklist.reveal(place);
  await capture("worklist-by-code");
  await vscode.commands.executeCommand("pal.worklist.groupByRule");
  await vscode.commands.executeCommand("workbench.view.explorer");
  for (const path of ["pal/backend/auth/register.pal", "pal/backend/core/errors.pal", "backend/app/auth/register.py", errors]) {
    await vscode.commands.executeCommand("revealInExplorer", uriOf(path));
  }
  await show("backend/app/auth/register.py", vscode.ViewColumn.One, 21, 0);
  await capture("explorer-marks");
  writeFileSync(join(root, errors), enveloped);
  await until(async () => !rows(await api.worklist.refresh()).some((node) => node.humanItem?.slug === "generic_5xx"), "the second helper back");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  const tested = await human("same_error");
  await vscode.commands.executeCommand("pal.worklist.focus");
  await vscode.commands.executeCommand("pal.worklist.keep", tested, { confirm: true });
  await capture("record-refused");
  await vscode.commands.executeCommand("notifications.clearAll");
  const untested = await human("use_supabase");
  await vscode.commands.executeCommand("pal.worklist.keep", untested, { confirm: true });
  await capture("record-decision");
  // The PAL output after it: the confirmation's whole list, written before it opened, then the command's closing text.
  await vscode.commands.executeCommand("pal.showOutput");
  await capture("record-output");
  await vscode.commands.executeCommand("workbench.action.closePanel");

  // The Decisions view on the fixture with two reasons: by reason, by file, and Show in Decisions from a marker.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  const reasons: [string, string, string][] = [
    ["pal/backend/core/errors.pal", "never the exception text\n", "never the exception text\n     ^^ [api_envelope, no_secret_logs]\n"],
    ["pal/backend/auth/routes.pal", "POST /auth/register\n", "POST /auth/register\n     ^^ [api_envelope]\n"],
    ["pal/backend/auth/routes.pal", "POST /auth/login\n", "POST /auth/login\n     ^^ [api_envelope]\n"],
  ];
  for (const [path, from, to] of reasons) writeFileSync(join(root, path), readFileSync(join(root, path), "utf8").replace(from, to));
  await vscode.commands.executeCommand("pal.worklist.focus");
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.worklist.collapseAll").then(undefined, () => undefined);
  await vscode.commands.executeCommand("pal.decisions.focus");
  const decided = await until(async () => {
    const nodes = await api.decisions.refresh();
    return nodes.some(({ slug }) => slug === "api_envelope") && nodes;
  }, "the reasons in the Decisions view");
  const envelope = decided.find(({ slug }) => slug === "api_envelope")!;
  await vscode.commands.executeCommand("pal.decisions.reveal", envelope);
  const generic = envelope.children!.find(({ slug }) => slug === "generic_5xx")!;
  await vscode.commands.executeCommand("pal.decisions.reveal", { ...generic, kind: "link" });
  await capture("decisions-by-reason");
  await vscode.commands.executeCommand("pal.decisions.groupByFile");
  await vscode.commands.executeCommand("pal.decisions.reveal", { slug: "same_error", kind: "link" });
  await capture("decisions-by-file");
  await vscode.commands.executeCommand("pal.decisions.groupByReason");
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.decisions.collapseAll").then(undefined, () => undefined);
  const marker = await show("backend/app/auth/register.py", vscode.ViewColumn.One, 12, 8);
  marker.selection = new vscode.Selection(12, 8, 12, 8);
  await vscode.commands.executeCommand("pal.showInDecisions");
  await capture("show-in-decisions");

  // PAL Here in the Explorer: the cursor on a marker, then in a routine with a refusal no rule covers.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
  await vscode.commands.executeCommand("workbench.view.explorer");
  await vscode.commands.executeCommand("pal.here.focus");
  await until(() => api.here.visible, "PAL Here shown");
  await settle(500);
  await show("backend/app/auth/register.py", vscode.ViewColumn.One, 12, 8);
  const rules = await until(() => api.here.description === "register" && api.here.nodes.find(({ id }) => id === "rules"), "PAL Here on the marker");
  await api.here.reveal(rules.children![0]!, { expand: 1 });
  await capture("here-marked-line");
  const login = "backend/app/auth/login.py";
  const written = readFileSync(join(root, login), "utf8");
  writeFileSync(join(root, login), written.replace("    email = normalize_email(email)\n    check_lockout", "    email = normalize_email(email)\n    if not password:\n        raise MissingPassword()\n    check_lockout"));
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await settle(500);
  await show(login, vscode.ViewColumn.One, 7, 8);
  await until(() => api.here.description === "login" && api.here.nodes.some(({ id }) => id === "raises"), "the refusal in PAL Here");
  const raises = api.here.nodes.find(({ id }) => id === "raises")!;
  await api.here.reveal(raises, { expand: 1 });
  await capture("here-unmarked");
  writeFileSync(join(root, login), written);

  // Code lenses: above the rules in PAL and above the markers in code.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("pal.here.pin");
  await show("pal/backend/auth/register.pal", vscode.ViewColumn.One, 1, 0);
  await show("backend/app/auth/register.py", vscode.ViewColumn.Two, 12, 8);
  await until(async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uriOf("backend/app/auth/register.py"))).length > 0, "the lenses");
  await settle(1500);
  await capture("codelens");

  // The Outline of a PAL file: its routines, its rules by their words and their cases.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("pal.here.unpin");
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.here.collapseAll").then(undefined, () => undefined);
  await show("pal/backend/auth/register.pal", vscode.ViewColumn.One, 2, 6);
  await vscode.commands.executeCommand("outline.focus");
  await vscode.commands.executeCommand("outline.expand").then(undefined, () => undefined);
  await settle(1000);
  await capture("pal-outline");

  // The Notes view: a security note, a doubt beside a rule and a note with two tags; the security note opened.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  const registerPy = "backend/app/auth/register.py";
  const plain = readFileSync(join(root, registerPy), "utf8");
  writeFileSync(join(root, registerPy), plain
    .replace("    # pal-intent: same_error", "    # pal-note: [doubt, errors] Is a timeout the same error too?\n    # pal-intent: same_error")
    .replace("    send_verification_email(user)", "    # pal-note: [email, cleanup] Verification mail is sent before the session exists.\n    send_verification_email(user)")
    .replace("    return email.strip().lower()", "    # pal-note: [errors] {category:security} Emails are compared after trimming.\n    return email.strip().lower()"));
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.worklist.collapseAll").then(undefined, () => undefined);
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.decisions.collapseAll").then(undefined, () => undefined);
  await vscode.commands.executeCommand("pal.notes.focus");
  const notes = await until(async () => {
    const nodes = await api.notes.refresh();
    return nodes.some(({ label }) => label.startsWith("Security")) && nodes;
  }, "the notes");
  const securityNote = notes[0]!.children![0]!;
  await vscode.commands.executeCommand("pal.notes.open", securityNote);
  await settle(500);
  // The top of the view in sight: the security note selected, the tags below it collapsed.
  await api.notes.reveal(securityNote, { select: true, focus: true, expand: 0 });
  await capture("notes");
  writeFileSync(join(root, registerPy), plain);
}
