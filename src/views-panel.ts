/**
 * PAL's survey views beside the code: PAL: Open View… (the views the installed `pal-cli` lists, then the target),
 * PAL: Show Flow From Here and PAL: Show Impact Of This on a routine in the editor, and PAL: Show What Changing It
 * Reopens on an intent in Decisions. Each opens a panel that shows the page `pal-cli survey --view <name> [target]
 * --format html` prints, unchanged but for its content security policy (a nonce for its own inline style and script,
 * nothing from anywhere). The page asks the editor, by a message, to open a place at its line or show an intent in
 * Decisions. One panel per project, view and target; it runs its command again when the saved state changes (the
 * Worklist's signal, no watcher of its own) and the page comes back where it was when it still holds that node.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, relative, sep } from "node:path";
import * as vscode from "vscode";
import { type CliRun, runCli } from "./cli.js";
import { slugOnLine } from "./decisions.js";
import type { DecisionsView, DecisionViewNode } from "./decisions-view.js";
import { findRoot } from "./project.js";
import { mismatchMessage } from "./protocol.js";
import { type CliProblem, cliProblem, defaultTarget, type EditorSpot, type NamedCommand, olderCli, pageMessage, type PageState, pageTitle, panelKey,
  targetPrompt, type ViewEntry, viewArgs, viewItems, viewLabel, viewList, webviewHtml } from "./survey-views.js";
import { projectRoots, type WorklistView } from "./view.js";

/** What the page is asked to take back: where it was, or (Show What Changing It Reopens) its intent's what-if. */
export interface Restore {
  trail?: string[];
  focus?: string | null;
  /** A level's command, or `true` for the page's first level. */
  whatIf?: string | boolean | null;
  scroll?: [number, number][];
}

/** One view of one target in one project, shown in its own panel. */
export class ViewPanel {
  readonly key: string;
  readonly root: string;
  readonly name: string;
  readonly target: string | undefined;
  readonly panel: vscode.WebviewPanel;
  /** The page the CLI printed last, as it printed it. */
  page = "";
  /** Where the page said it is, last. */
  state: PageState | null = null;
  /** What to send when the page next says it is ready. */
  pending: Restore | null = null;
  /** The page has started since its HTML was last set. */
  ready = false;
  /** How many times its HTML was set; how many times the page said it had started. */
  loads = 0;
  readies = 0;
  /** The saved state changed while it was hidden: it runs its command when shown. */
  stale = false;
  /** What the last refresh that failed said, so one failure is said once. */
  failed: string | null = null;

  constructor(key: string, root: string, name: string, target: string | undefined, panel: vscode.WebviewPanel) {
    this.key = key;
    this.root = root;
    this.name = name;
    this.target = target;
    this.panel = panel;
  }

  get label(): string { return viewLabel(this.name, this.target); }
}

/** What showing a view came to: its panel, or what the developer was told instead. */
export type Shown = { panel: ViewPanel } | { told: string; commands: NamedCommand[]; older?: true };

export interface ViewRequest {
  name: string;
  target?: string;
  /** The project; else the active file's, else the workspace's first. */
  root?: string;
  /** Show the what-if of the page's intent (Show What Changing It Reopens). */
  whatIf?: boolean;
}

const REFRESH_MS = 300;
/** At most this many of the CLI's commands are offered on its message as Copy buttons. */
const COPY_BUTTONS = 2;

export class SurveyViews implements vscode.Disposable {
  readonly #cli: () => string;
  readonly #serverVersion: () => string | undefined;
  readonly #output: vscode.OutputChannel;
  readonly #worklist: WorklistView;
  readonly #decisions: DecisionsView;
  readonly #icon: vscode.Uri;
  readonly #panels = new Map<string, ViewPanel>();
  readonly #disposables: vscode.Disposable[] = [];
  readonly #changed = new vscode.EventEmitter<ViewPanel>();
  /** Fires when a panel's page started or said where it is: the tests wait on it. */
  readonly onDidChange = this.#changed.event;
  #timer: NodeJS.Timeout | undefined;

  constructor(cli: () => string, serverVersion: () => string | undefined, output: vscode.OutputChannel, worklist: WorklistView, decisions: DecisionsView, icon: vscode.Uri) {
    this.#cli = cli;
    this.#serverVersion = serverVersion;
    this.#output = output;
    this.#worklist = worklist;
    this.#decisions = decisions;
    this.#icon = icon;
    this.#disposables.push(this.#changed, worklist.onDidChangeSaved(() => this.#soon()));
  }

  /** The panels open now. */
  get panels(): readonly ViewPanel[] { return [...this.#panels.values()]; }

  /**
   * PAL: Open View…: the views `pal-cli survey --view --json` lists, then the target (offered from the cursor). The
   * tests pass the view and the target; `undefined` from either pick is a cancel.
   */
  async pick(name?: string, target?: string): Promise<Shown | undefined> {
    const fit = this.#worklist.fit;
    if (fit && !fit.ok) return this.#mismatch(fit.message);
    const spot = this.#spot();
    const root = spot?.root ?? await this.#firstRoot();
    if (!root) return this.#told({ words: "open a folder with pal.toml first.", commands: [] });
    const listed = viewList(await this.#run(["survey", "--view", "--json"], root, true));
    if ("older" in listed) return this.#olderCli();
    if ("problem" in listed) return this.#told(listed.problem);
    let view: ViewEntry | undefined;
    if (name !== undefined) {
      view = listed.views.find((one) => one.name === name);
      if (!view) return this.#told({ words: `this pal-cli lists no view named '${name}'. Its views: ${listed.views.map((one) => one.name).join(", ")}.`, commands: [] });
    } else {
      const chosen = await vscode.window.showQuickPick(viewItems(listed.views), { title: "PAL: Open View", placeHolder: "Which view of what PAL holds?", matchOnDescription: true });
      if (!chosen) return undefined;
      view = chosen.view;
    }
    const offered = defaultTarget(view, spot && spot.root === root ? spot : null);
    const given = target ?? await vscode.window.showInputBox({
      title: `PAL: the ${view.name} view`,
      prompt: targetPrompt(view),
      value: offered,
      valueSelection: [0, offered.length],
    });
    if (given === undefined) return undefined;
    return this.show({ name: view.name, root, ...(given.trim() ? { target: given.trim() } : {}) });
  }

  /** Opens one view of one target, or shows the panel already open on it. */
  async show(request: ViewRequest): Promise<Shown> {
    const fit = this.#worklist.fit;
    if (fit && !fit.ok) return this.#mismatch(fit.message);
    const root = request.root ?? this.#spot()?.root ?? await this.#firstRoot();
    if (!root) return this.#told({ words: "open a folder with pal.toml first.", commands: [] });
    const key = panelKey(root, request.name, request.target);
    const open = this.#panels.get(key);
    if (open) {
      open.panel.reveal(undefined, false);
      if (request.whatIf) this.#send(open, { whatIf: true });
      if (open.stale) await this.refresh(open);
      return { panel: open };
    }
    const run = await this.#run(viewArgs(request.name, request.target), root);
    if (olderCli(run)) return this.#olderCli();
    if (run.code !== 0 || !run.stdout.trimStart().toLowerCase().startsWith("<!doctype html>")) {
      // A refusal (exit 2) or what a view needs (exit 0, as text): said in the CLI's words, its commands to copy.
      return this.#told(cliProblem(run), run.code === 0 ? "info" : "error");
    }
    const panel = vscode.window.createWebviewPanel("pal.view", pageTitle(run.stdout) ?? `PAL ${viewLabel(request.name, request.target)}`,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false }, { enableScripts: true, enableFindWidget: true, localResourceRoots: [] });
    panel.iconPath = this.#icon;
    const view = new ViewPanel(key, root, request.name, request.target, panel);
    if (request.whatIf) view.pending = { whatIf: true };
    this.#panels.set(key, view);
    panel.onDidDispose(() => this.#panels.delete(key));
    panel.webview.onDidReceiveMessage((message: unknown) => void this.receive(view, message));
    panel.onDidChangeViewState(({ webviewPanel }) => { if (webviewPanel.visible && view.stale) void this.refresh(view); });
    this.#setPage(view, run.stdout);
    return { panel: view };
  }

  /**
   * Runs the panel's command again. The same page (the views are deterministic): nothing reloads. A new one: the page
   * loads and is given where it was. A refusal keeps the page it has and says the CLI's words once.
   */
  async refresh(view: ViewPanel): Promise<boolean> {
    view.stale = false;
    const run = await this.#run(viewArgs(view.name, view.target), view.root);
    if (!this.#panels.has(view.key)) return false;
    if (run.code !== 0 || !run.stdout.trimStart().toLowerCase().startsWith("<!doctype html>")) {
      const problem = olderCli(run) ? { words: mismatchMessage("cli-older", this.#cli(), this.#serverVersion()), commands: [] } : cliProblem(run);
      if (view.failed !== problem.words) {
        view.failed = problem.words;
        this.#told({ ...problem, words: `the ${view.label} view could not refresh, so it shows the last page: ${problem.words}` }, "warning");
      }
      return false;
    }
    view.failed = null;
    if (run.stdout === view.page) return true;
    view.pending = { ...(view.state ?? {}), ...(view.pending ?? {}) };
    this.#setPage(view, run.stdout);
    return true;
  }

  /** A message from a panel's page (the tests send one as the page would). */
  async receive(view: ViewPanel, raw: unknown): Promise<void> {
    const message = pageMessage(raw, view.root);
    if (!message) return;
    if ("ready" in message) {
      view.ready = true;
      view.readies++;
      // A page loaded again (a refresh, or the panel shown again): it is given where it was.
      const back = view.pending ?? view.state;
      view.pending = null;
      if (back) void view.panel.webview.postMessage({ restore: back });
      this.#changed.fire(view);
      return;
    }
    if ("state" in message) {
      view.state = message.state;
      this.#changed.fire(view);
      return;
    }
    if ("intent" in message) {
      await this.#decisions.reveal(message.intent, view.root);
      return;
    }
    await this.#open(view, message.open, message.place);
  }

  /** PAL: Show Flow From Here / Show Impact Of This: the view from the cursor's file and line. */
  async fromEditor(name: "flow" | "impact"): Promise<Shown> {
    const spot = this.#spot();
    if (!spot) return this.#told({ words: "put the cursor in a routine of a code file in a PAL project.", commands: [] }, "info");
    return this.show({ name, target: `${spot.path}:${spot.line}`, root: spot.root });
  }

  /** PAL: Show What Changing It Reopens: the intent's own level of the intents view, with its what-if shown. */
  async reopens(node?: DecisionViewNode): Promise<Shown> {
    const spot = node?.slug ? null : this.#spot();
    const slug = node?.slug ?? spot?.slug;
    if (!slug) return this.#told({ words: "choose an intent in Decisions, or put the cursor on a marker or a rule's line.", commands: [] }, "info");
    return this.show({ name: "intents", target: `!${slug}`, whatIf: true, ...(node?.root ? { root: node.root } : spot ? { root: spot.root } : {}) });
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const view of this.#panels.values()) view.panel.dispose();
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #setPage(view: ViewPanel, page: string): void {
    const html = webviewHtml(page, randomBytes(18).toString("base64"));
    view.page = page;
    // Where the page was is in `pending` now (a refresh put it there): the new page says where it is once it is up.
    view.state = null;
    view.ready = false;
    view.loads++;
    view.panel.title = pageTitle(page) ?? `PAL ${view.label}`;
    view.panel.webview.html = html ?? "";
  }

  /** Sends a restore now when the page is up, else when it next says it is ready. */
  #send(view: ViewPanel, restore: Restore): void {
    if (view.ready) void view.panel.webview.postMessage({ restore });
    else view.pending = { ...(view.pending ?? {}), ...restore };
  }

  /** Opens a place the page names: the file at its line, in another column than the panel's. */
  async #open(view: ViewPanel, place: { path: string; line: number; endLine: number }, said: string): Promise<void> {
    if (!existsSync(place.path)) {
      void vscode.window.showWarningMessage(`PAL: ${said} is not in this project now; the view is from the last save.`);
      return;
    }
    const column = vscode.window.visibleTextEditors.map((editor) => editor.viewColumn).find((one) => one !== undefined && one !== view.panel.viewColumn)
      ?? (view.panel.viewColumn === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(place.path));
    const clamp = (line: number) => Math.min(document.lineCount, Math.max(1, line)) - 1;
    const first = document.lineAt(clamp(place.line));
    const cursor = new vscode.Position(first.lineNumber, first.firstNonWhitespaceCharacterIndex);
    const editor = await vscode.window.showTextDocument(document, { viewColumn: column, preview: true, selection: new vscode.Selection(cursor, cursor) });
    editor.revealRange(new vscode.Range(first.lineNumber, 0, clamp(place.endLine), 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  /** The cursor's project, file, line and the intent its line names; `null` without a file of a PAL project. */
  #spot(): (EditorSpot & { root: string }) | null {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== "file") return null;
    const root = findRoot(dirname(editor.document.uri.fsPath));
    if (!root) return null;
    const at = editor.selection.active;
    const slug = slugOnLine(editor.document.lineAt(at.line).text, editor.document.languageId === "pal", at.character);
    return { root, path: relative(root, editor.document.uri.fsPath).split(sep).join("/"), line: at.line + 1, slug };
  }

  async #firstRoot(): Promise<string | undefined> {
    return this.#worklist.roots[0] ?? (await projectRoots())[0];
  }

  /** Runs pal-cli and logs the command; a page is logged by its size, not its text. */
  async #run(args: string[], cwd: string, logOutput = false): Promise<CliRun> {
    const command = this.#cli();
    this.#output.appendLine(`$ ${command} ${args.join(" ")}   (in ${cwd})`);
    const result = await runCli(command, args, cwd);
    if (result.error) this.#output.appendLine(result.error);
    if (result.stderr) this.#output.append(result.stderr.endsWith("\n") ? result.stderr : `${result.stderr}\n`);
    if (logOutput || result.code !== 0) { if (result.stdout) this.#output.append(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`); }
    else this.#output.appendLine(`(a page of ${Buffer.byteLength(result.stdout)} bytes)`);
    return result;
  }

  #soon(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      for (const view of this.#panels.values()) {
        if (view.panel.visible) void this.refresh(view);
        else view.stale = true;
      }
    }, REFRESH_MS);
  }

  /** The build mismatch, said as everywhere else (plan 048's words), with the output to show; nothing else is done. */
  #mismatch(message: string): Shown {
    const told = `PAL: ${message}`;
    this.#output.appendLine(`Mismatch: ${message}`);
    void vscode.window.showWarningMessage(told, "Show output").then((choice) => { if (choice) this.#output.show(); });
    return { told, commands: [], older: true };
  }

  #olderCli(): Shown {
    return this.#mismatch(mismatchMessage("cli-older", this.#cli(), this.#serverVersion()));
  }

  /** The CLI's words as a message, each command it names offered as a button that copies it. */
  #told(problem: CliProblem, level: "error" | "warning" | "info" = "error"): Shown {
    const told = `PAL: ${problem.words}`;
    const offered = problem.commands.slice(0, COPY_BUTTONS);
    const buttons = offered.map(({ label }) => `Copy: ${label}`);
    const show = level === "error" ? vscode.window.showErrorMessage : level === "warning" ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    void show(told, ...buttons).then(async (choice) => {
      const chosen = offered[buttons.indexOf(choice ?? "")];
      if (!chosen) return;
      await vscode.env.clipboard.writeText(chosen.command);
      void vscode.window.showInformationMessage(`PAL: copied ${chosen.command}`);
    });
    return { told, commands: problem.commands };
  }
}

/** The views' commands: Open View…, the two from the editor and the one from Decisions. */
export function registerViewCommands(views: SurveyViews): vscode.Disposable[] {
  return [
    views,
    // The palette and the title bars pass nothing; the tests pass the view and its target.
    vscode.commands.registerCommand("pal.openView", (name?: unknown, target?: unknown) =>
      views.pick(typeof name === "string" ? name : undefined, typeof target === "string" ? target : undefined)),
    vscode.commands.registerCommand("pal.showFlow", () => views.fromEditor("flow")),
    vscode.commands.registerCommand("pal.showImpact", () => views.fromEditor("impact")),
    vscode.commands.registerCommand("pal.showReopens", (node?: DecisionViewNode) => views.reopens(node && typeof node === "object" ? node : undefined)),
  ];
}
