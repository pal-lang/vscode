/**
 * The extension's editor commands: PAL: Verify Scope, PAL: Capture PAL from Markers, PAL: Approve Decision Wording,
 * and the Worklist's row actions, among them Record: Still as the Rule Says, the human's answer on their code items.
 */
import { basename, dirname, isAbsolute, relative } from "node:path";
import * as vscode from "vscode";
import { type CliRun, runCli } from "./cli.js";
import type { ViewNode, WorklistView } from "./view.js";
import { findRoot } from "./project.js";
import { placeText as rangeText } from "./places.js";
import { closingLine, firstSentence, keepArgs, keepPrompt, putBackBrief, refusal, runLine } from "./record.js";

export interface CheckResult {
  /** `verify`'s exit code: 0 ok, 1 failed, 2 could not run; `null` when `pal-cli` did not start. */
  code: number | null;
  summary: string;
}

export interface DraftOptions {
  /** `true` writes without asking, `false` only shows the diff; unset asks. */
  write?: boolean;
}

export interface DraftResult {
  /** As `capture --json` gives them. */
  files: { pal: string; created: boolean; pal_diff: string }[];
  written: boolean;
  /** The diff shown before writing. */
  diff: string;
}

export interface KeepOptions {
  /** Test-only: the confirmation's answer, `true` for Record; a function answers after doing what it does. Unset asks. */
  confirm?: boolean | (() => Promise<boolean>);
}

export interface KeepResult {
  recorded: boolean;
  /** The confirmation as it was shown, when it was: its list in full, and the ids of what it said closes. */
  asked?: { message: string; detail: string; lines: string[]; closes: string[]; toAgent: string[] };
  /** What the developer was told; empty when they cancelled. */
  message: string;
  /** The command the refusal said to run first, offered as Run the Tests. */
  run?: string;
}

const DRAFT_SCHEME = "pal-draft";
export const SAVE_FIRST = "PAL: save project files before recording.";
export const CHANGED = "PAL: this item changed since the Worklist loaded.";
const RUN_TESTS = "Run the Tests";

export function registerCommands(cli: () => string, output: vscode.OutputChannel, worklist: WorklistView): vscode.Disposable[] {
  const drafts = new Map<string, string>();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  /** Runs pal-cli and logs it to the PAL output. */
  const run = async (args: string[], cwd: string): Promise<CliRun> => {
    const command = cli();
    output.appendLine(`$ ${command} ${args.join(" ")}   (in ${cwd})`);
    const result = await runCli(command, args, cwd);
    if (result.error) output.appendLine(result.error);
    if (result.stdout) output.append(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
    if (result.stderr) output.append(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
    return result;
  };

  const runCheck = async (): Promise<CheckResult> => {
    const cwd = workingDirectory();
    if (!cwd) return failed("PAL: open a folder with pal.toml first.");
    const result = await run(["verify"], cwd);
    output.show(true);
    if (result.code === null) return failed(`PAL: could not run ${cli()} (${result.error}). Install pal-cli or set pal.cliPath.`);
    // verify prints its summary indented under its heading (a CLI before it, at column 0): either form.
    const summary = result.stdout.trim().split("\n").map((line) => line.trim()).filter((line) => /^Map\b/.test(line)).pop() ?? result.stderr.trim().split("\n")[0] ?? "";
    const show = result.code === 0 ? vscode.window.showInformationMessage : result.code === 1 ? vscode.window.showWarningMessage : vscode.window.showErrorMessage;
    void show(`PAL: ${summary}`);
    return { code: result.code, summary };
  };

  const draftFromMarkers = async (options: DraftOptions = {}): Promise<DraftResult | null> => {
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== "file" || document.languageId === "pal") {
      void vscode.window.showWarningMessage("PAL: open a real-code file with markers to draft its PAL.");
      return null;
    }
    const cwd = findRoot(dirname(document.uri.fsPath));
    if (!cwd || hasUnsavedFiles(cwd)) {
      failed("PAL: save project files before previewing a capture.");
      return null;
    }
    const path = relative(cwd, document.uri.fsPath);
    const dry = await run(["capture", path, "--json"], cwd);
    const report = parsed<{ files: DraftResult["files"]; snapshot: string | null; skipped: { slug: string; reason: string }[] }>(dry.stdout);
    if (dry.code === null || dry.code === 2 || !report) {
      output.show(true);
      void vscode.window.showErrorMessage(`PAL: draft could not run: ${dry.error ?? dry.stderr.trim().split("\n")[0] ?? "see the PAL output"}`);
      return null;
    }
    const skipped = report.skipped.length ? ` Not drafted: ${report.skipped.map((item) => `${item.slug} (${item.reason})`).join(", ")}.` : "";
    if (!report.files.length) {
      void vscode.window.showInformationMessage(`PAL: nothing to draft from ${path}.${skipped}`);
      return { files: [], written: false, diff: "" };
    }
    const diff = report.files.map((file) => `--- ${file.created ? "/dev/null" : `a/${file.pal}`}\n+++ b/${file.pal}\n${file.pal_diff}\n`).join("");
    const shown = vscode.Uri.from({ scheme: DRAFT_SCHEME, path: `/${basename(path)}.diff` });
    drafts.set(shown.toString(), diff);
    changed.fire(shown);
    await vscode.window.showTextDocument(await vscode.languages.setTextDocumentLanguage(await vscode.workspace.openTextDocument(shown), "diff"), { preview: false });
    const write = options.write ?? (await vscode.window.showQuickPick(["Write"], { title: `Apply the displayed PAL capture?${skipped}`, ignoreFocusOut: true })) === "Write";
    if (!write) return { files: report.files, written: false, diff };
    if (!report.snapshot) {
      void vscode.window.showErrorMessage("PAL: this capture preview cannot be written; preview it again.");
      return { files: report.files, written: false, diff };
    }
    if (hasUnsavedFiles(cwd)) {
      failed("PAL: save project files and preview the capture again.");
      return { files: report.files, written: false, diff };
    }
    const wrote = await run(["capture", path, "--apply", "--snapshot", report.snapshot, "--json"], cwd);
    if (wrote.code !== 0) {
      const applied = parsed<{ written?: string[]; problem?: string | null }>(wrote.stdout);
      const problem = applied?.problem || wrote.error || wrote.stderr.trim().split("\n")[0] || "See the PAL output.";
      const partial = applied?.written?.length ? ` Written before the failure: ${applied.written.join(", ")}.` : "";
      void vscode.window.showErrorMessage(`PAL: capture could not finish. ${problem}${partial}`);
      if (partial) void worklist.refresh();
      return { files: report.files, written: false, diff };
    }
    void vscode.window.showInformationMessage(`PAL: drafted ${report.files.map((file) => file.pal).join(", ")}.`);
    void worklist.refresh();
    return { files: report.files, written: true, diff };
  };

  const hasUnsavedFiles = (root: string): boolean => vscode.workspace.textDocuments.some((document) => {
    const path = relative(root, document.uri.fsPath);
    return document.isDirty && document.uri.scheme === "file" && !isAbsolute(path) && path !== ".." &&
      !path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`);
  });

  /** Resolves with what the developer was told, or `undefined` when they cancelled. */
  const approveDecisions = async (scope?: string, row?: ViewNode): Promise<string | undefined> => {
    const directory = workingDirectory();
    const cwd = row?.root ?? (directory && findRoot(directory));
    if (!cwd) return failed("PAL: open a folder with pal.toml first.").summary;
    if (hasUnsavedFiles(cwd)) return failed("PAL: save project files before reviewing decisions.").summary;
    const target = typeof scope === "string" ? scope : await vscode.window.showInputBox({
      title: "Approve decision wording",
      prompt: "Scope: which decisions to show. A PAL or code file or folder, a symbol, or !intent; . is the whole project.",
      value: row?.scope ?? ".",
    });
    if (!target?.trim()) return undefined;
    const select = row?.decisionKey ? ["--select", row.decisionKey] : [];
    const prepared = await run(["approve", "preview", target, ...select, "--json"], cwd);
    const preview = parsed<{ reviewName: string | null; changes: { key: string; display?: string; before: { wording: string } | null; after: { wording: string } | null }[] }>(prepared.stdout);
    if (prepared.code === null) return failed(`PAL: could not run ${cli()} (${prepared.error}). Install pal-cli or set pal.cliPath.`).summary;
    if (prepared.code !== 0 || !preview) return failed(`PAL: ${refusal(preview ? "" : prepared.stdout, prepared.stderr, prepared.error) || "could not prepare agreement."}`).summary;
    if (!preview.reviewName) {
      // Nothing waits for agreement in this scope (code items are recorded on their rows): say so in the CLI's words.
      const said = await run(["approve", "preview", target, ...select], cwd);
      const message = `PAL: ${firstSentence(said.stdout) || "nothing to prepare in this scope."}`;
      void vscode.window.showInformationMessage(message);
      return message;
    }
    const { reviewName, changes } = preview;
    const uri = vscode.Uri.from({ scheme: DRAFT_SCHEME, path: `/${reviewName}.txt` });
    drafts.set(uri.toString(), [`Review ${reviewName}`, ...changes.map(({ key, display, before, after }) =>
      display ?? `${key}\nPrevious\n${before?.wording ?? "(none)"}\nProposed\n${after?.wording ?? "(remove decision)"}`)].join("\n\n"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    const action = await vscode.window.showQuickPick(["Record agreement"], { title: "Record agreement to the displayed decision wording?", ignoreFocusOut: true });
    if (action !== "Record agreement") return undefined;
    if (hasUnsavedFiles(cwd)) return failed("PAL: save and review the current wording before recording agreement.").summary;
    const result = await run(["approve", "record", reviewName], cwd);
    if (result.code !== 0) return failed(`PAL: ${refusal(result.stdout, result.stderr, result.error) || "could not record agreement."}`).summary;
    await worklist.refresh();
    void vscode.window.showInformationMessage(result.stdout.trim());
    return result.stdout.trim();
  };

  /** A command in the PAL terminal, where the developer sees it run. */
  const inTerminal = (line: string, root?: string) => {
    const terminal = vscode.window.terminals.find(({ name }) => name === "PAL") ??
      vscode.window.createTerminal({ name: "PAL", ...(root ? { cwd: root } : {}) });
    terminal.show();
    terminal.sendText(line.replace(/^pal-cli\b/, cli()));
  };

  /**
   * Record: Still as the Rule Says. The human's answer on their own code items (a row, every such row of a rule, or
   * every rule's row at one changed place): the row is opened, the rule's words, the change and exactly the items the
   * answer closes (and leaves to the agent) are shown, as the report names them, and only Record runs
   * `pal-cli review resolve <scope> --select <id>... --disposition preserved`. Nothing with unsaved project files,
   * nothing for an item that changed since it was shown.
   */
  const keep = async (node?: ViewNode, options: KeepOptions = {}): Promise<KeepResult> => {
    const told = (message: string, show: (text: string) => Thenable<unknown> = vscode.window.showErrorMessage): KeepResult => {
      void show(message);
      return { recorded: false, message };
    };
    const items = node?.humanItem ? [node.humanItem] : node?.humanItems ?? [];
    const cwd = node?.root;
    if (!node || !cwd || !items.length) return told("PAL: nothing on this row is yours to record.", vscode.window.showInformationMessage);
    if (hasUnsavedFiles(cwd)) return told(SAVE_FIRST);
    await worklist.open(node);
    const asked = keepPrompt(items, node.changedPlace && node.code ? { name: node.label, place: placeText(node.code, cwd) } : undefined);
    // The whole list goes to the PAL output first: the modal shows at most ten of its items.
    output.appendLine(`Record: ${asked.message}`);
    for (const line of asked.lines) output.appendLine(`  ${line}`);
    const record = typeof options.confirm === "function" ? await options.confirm()
      : options.confirm ?? (await vscode.window.showInformationMessage(asked.message, { modal: true, detail: asked.detail }, "Record")) === "Record";
    if (!record) return { recorded: false, message: "", asked };
    if (hasUnsavedFiles(cwd)) return { ...told(SAVE_FIRST), asked };
    // The item must still be open as it was shown: a fresh status lists its full id.
    const open = new Set(humanIds(await worklist.refresh()));
    if (items.some(({ selectionId }) => !open.has(selectionId))) return { ...told(CHANGED, vscode.window.showWarningMessage), asked };
    const result = await run(keepArgs(items), cwd);
    await worklist.refresh();
    if (result.code === 0) return { ...told(`PAL: ${closingLine(result.stdout)}`, vscode.window.showInformationMessage), recorded: true, asked };
    if (result.code === null) return { ...told(`PAL: could not run ${cli()} (${result.error}). Install pal-cli or set pal.cliPath.`), asked };
    const why = `PAL: ${refusal(result.stdout, result.stderr) || "could not record."}`;
    const first = runLine(result.stderr);
    void vscode.window.showErrorMessage(why, ...(first ? [RUN_TESTS] : [])).then((choice) => { if (choice === RUN_TESTS && first) inTerminal(first, cwd); });
    return { recorded: false, message: why, asked, ...(first ? { run: first } : {}) };
  };

  /** Copy for Agent: Put It Back. The human says the code no longer does what the rule says; nothing is recorded. */
  const putBack = async (node?: ViewNode): Promise<string | null> => {
    const item = node?.humanItem;
    if (!item || !node.root) {
      void vscode.window.showInformationMessage("PAL: this row has nothing to hand over.");
      return null;
    }
    const brief = putBackBrief(item);
    await vscode.env.clipboard.writeText(brief);
    void vscode.window.showInformationMessage("PAL: copied a brief for the agent to put the code back. Nothing was recorded.");
    return brief;
  };

  return [
    changed,
    vscode.workspace.registerTextDocumentContentProvider(DRAFT_SCHEME, { onDidChange: changed.event, provideTextDocumentContent: (uri) => drafts.get(uri.toString()) ?? "" }),
    vscode.commands.registerCommand("pal.runCheck", runCheck),
    vscode.commands.registerCommand("pal.draftFromMarkers", draftFromMarkers),
    vscode.commands.registerCommand("pal.worklist.refresh", () => worklist.refresh()),
    vscode.commands.registerCommand("pal.worklist.expandAll", () => worklist.expandAll(true)),
    vscode.commands.registerCommand("pal.worklist.collapseAll", () => worklist.expandAll(false)),
    vscode.commands.registerCommand("pal.worklist.groupByRule", () => worklist.groupBy("rule")),
    vscode.commands.registerCommand("pal.worklist.groupByCode", () => worklist.groupBy("code")),
    vscode.commands.registerCommand("pal.worklist.open", (node: ViewNode) => worklist.open(node)),
    vscode.commands.registerCommand("pal.worklist.enter", () => {
      // The keyboard's Enter on a row: the row it opens moves focus to its code side.
      worklist.focusCodeNext();
      return vscode.commands.executeCommand("list.select");
    }),
    vscode.commands.registerCommand("pal.approveDecisions", approveDecisions),
    vscode.commands.registerCommand("pal.worklist.approve", (node?: ViewNode) => {
      if (node?.decisionKey && node.root) return approveDecisions(".", node);
      if (node?.root) return approveDecisions(undefined, node);
      void vscode.window.showInformationMessage("PAL: this row has no wording to agree.");
    }),
    // A tree passes the row, and may pass the selected rows after it; only the tests pass options.
    vscode.commands.registerCommand("pal.worklist.keep", (node?: ViewNode, options?: unknown) =>
      keep(node, options && typeof options === "object" && !Array.isArray(options) ? options as KeepOptions : {})),
    vscode.commands.registerCommand("pal.worklist.putBack", putBack),
    vscode.commands.registerCommand("pal.worklist.runNext", (node?: ViewNode) => {
      if (!node?.next) {
        void vscode.window.showInformationMessage("PAL: this row has no next step.");
        return;
      }
      inTerminal(node.next, node.root);
    }),
    vscode.commands.registerCommand("pal.worklist.copyForAgent", async (node?: ViewNode) => {
      if (!node?.brief) {
        void vscode.window.showInformationMessage("PAL: this row has nothing to hand over.");
        return;
      }
      await vscode.env.clipboard.writeText(node.brief);
      void vscode.window.showInformationMessage("PAL: copied a brief for the agent.");
    }),
    vscode.commands.registerCommand("pal.showOutput", () => output.show()),
  ];
}

/** A place as the developer reads it: the repository path, with its lines. */
function placeText(place: { path: string; line: number; end?: number; endLine?: number }, root: string): string {
  return rangeText({ ...place, path: relative(root, place.path) });
}

/** The full ids of every item a tree offers the human to record. */
function humanIds(nodes: readonly ViewNode[]): string[] {
  return nodes.flatMap((node) => [...(node.humanItem ? [node.humanItem.selectionId] : []), ...humanIds(node.children ?? [])]);
}

/** The active file's directory, so `pal-cli` finds its root from there; else the first folder. */
function workingDirectory(): string | undefined {
  const document = vscode.window.activeTextEditor?.document;
  if (document?.uri.scheme === "file") return dirname(document.uri.fsPath);
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function failed(message: string): CheckResult {
  void vscode.window.showErrorMessage(message);
  return { code: null, summary: message };
}

function parsed<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}
