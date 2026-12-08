import { existsSync, readFileSync } from "node:fs";
/** The Worklist view: `pal/status` for each PAL root of the workspace, refreshed as the server republishes. */
import { basename, dirname, join } from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { type Highlight, Highlighter } from "./highlight.js";
import { lastLine, nearestHolding } from "./places.js";
import { CONFIG_FILE, findRoot, readSourcePaths } from "./project.js";
import type { Side } from "./protocol.js";
import { type BarState, contextValue, type Grouping, header, look, MARK_BADGE, MARK_COLOR, markTooltip, type OpenCounts, openCounts, type Place, type StatusJson,
  needsRules, type RuleLink, waitingFiles, type WorkNode, worklistTree } from "./worklist.js";

/** A node with its places made absolute. */
export interface ViewNode extends WorkNode {
  children?: ViewNode[];
  root?: string;
}

/** What the status bar says when the lines a row opens may be off. */
export const STALE = "PAL: lines are from the last save; save to refresh.";
export const MOVED = "PAL: this place moved since the last save.";
const NOTICE_MS = 5000;
/** How soon after the keyboard's Enter the row it opens moves focus to the code. */
const ENTER_MS = 2000;

export interface WorklistProject { root: string; status: StatusJson; problem?: string; counts?: OpenCounts; rules?: RuleLink[] }

const GROUPING_KEY = "pal.worklist.grouping";
const EXPANSION_KEY = "pal.worklist.expansion";
/** Every row open or every row collapsed, as last chosen from the toolbar; unset, each row as the view builds it. */
export type Expansion = "expanded" | "collapsed" | undefined;
/** Said when Group by Changed Code and Group by Rule list the same rows. */
export const SAME_GROUPING = "PAL: nothing waiting for you is about changed code (wording only), so Group by Changed Code and Group by Rule list the same rows.";

/** Whether the server fits this extension; when it does not, the side that is older and what to tell the developer. */
export type Fitting = { ok: true } | { ok: false; side: Side; message: string };

/**
 * Marks in the Explorer on each file that holds something for the developer: the letter P in the theme's purple, with
 * the number of their open rows there in its tooltip. Folders stay clean; files with only the agent's rows get no mark.
 */
export class WaitingMarks implements vscode.FileDecorationProvider, vscode.Disposable {
  readonly #changed = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this.#changed.event;
  #counts = new Map<string, number>();

  /** Sets the counts by absolute path; fires only for the files whose count changed. */
  set(counts: ReadonlyMap<string, number>): void {
    const changed = [...new Set([...this.#counts.keys(), ...counts.keys()])].filter((path) => this.#counts.get(path) !== counts.get(path));
    this.#counts = new Map(counts);
    if (changed.length) this.#changed.fire(changed.map((path) => vscode.Uri.file(path)));
  }

  /** The open rows for the developer in each file, as marked now. */
  get counts(): ReadonlyMap<string, number> { return this.#counts; }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    const count = uri.scheme === "file" ? this.#counts.get(uri.fsPath) : undefined;
    if (!count) return undefined;
    const mark = new vscode.FileDecoration(MARK_BADGE, markTooltip(count), new vscode.ThemeColor(MARK_COLOR));
    mark.propagate = false;
    return mark;
  }

  dispose(): void { this.#changed.dispose(); }
}

export class WorklistView implements vscode.TreeDataProvider<ViewNode>, vscode.Disposable {
  readonly #client: LanguageClient;
  readonly #ready: Promise<void>;
  readonly #output: vscode.OutputChannel;
  readonly #changed = new vscode.EventEmitter<ViewNode | undefined>();
  readonly onDidChangeTreeData = this.#changed.event;
  readonly #view: vscode.TreeView<ViewNode>;
  #groupingNote: string | null = null;
  #expansion: Expansion;
  /** Counts the toggles: a row's id carries it, so the editor draws the chosen state instead of the one it remembers. */
  #turn = 0;
  #ids = new Map<ViewNode, string>();
  readonly #disposables: vscode.Disposable[] = [];
  #nodes: ViewNode[] = [];
  #loading: Promise<ViewNode[]> | null = null;
  #reload = false;
  #timer: NodeJS.Timeout | undefined;
  #projects: WorklistProject[] = [];
  #roots: string[] = [];
  #fit: Fitting | undefined;
  #state: BarState = { kind: "loading" };
  readonly #highlighter = new Highlighter();
  #enter = 0;
  #notice: string | null = null;
  readonly #memory: vscode.Memento;
  #grouping: Grouping;
  readonly #marks = new WaitingMarks();
  #parents = new Map<ViewNode, ViewNode>();
  readonly #loaded = new vscode.EventEmitter<void>();
  /** Fires after each load of `pal/status`, and after a mismatch has emptied the view: other views follow the fit from here. */
  readonly onDidLoad = this.#loaded.event;
  readonly #saved = new vscode.EventEmitter<void>();
  /**
   * Fires when the saved state changed: a file was saved or the PAL record changed on disk (what the Worklist reloads on,
   * apart from diagnostics, which follow typing). The views panel re-runs its command on it; it has no watcher of its own.
   */
  readonly onDidChangeSaved = this.#saved.event;

  /** `fitted` resolves once the server has started and been compared with this extension, or rejects when it could not start. */
  constructor(client: LanguageClient, fitted: Promise<Fitting>, output: vscode.OutputChannel, memory: vscode.Memento) {
    this.#client = client;
    this.#ready = fitted.then((fit) => { this.#fit ??= fit; });
    this.#output = output;
    this.#memory = memory;
    this.#grouping = memory.get<Grouping>(GROUPING_KEY) === "code" ? "code" : "rule";
    void vscode.commands.executeCommand("setContext", GROUPING_KEY, this.#grouping);
    this.#expansion = memory.get<Expansion>(EXPANSION_KEY);
    void vscode.commands.executeCommand("setContext", EXPANSION_KEY, this.#expansion);
    // The toolbar's own toggle (Expand All / Collapse All) replaces the editor's one-way Collapse All.
    this.#view = vscode.window.createTreeView("pal.worklist", { treeDataProvider: this });
    this.#disposables.push(
      this.#view,
      this.#changed,
      this.#loaded,
      this.#highlighter,
      this.#marks,
      vscode.window.registerFileDecorationProvider(this.#marks),
      vscode.languages.onDidChangeDiagnostics(() => this.#soon()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.#soon()),
      this.#saved,
      vscode.workspace.onDidSaveTextDocument(() => { this.#soon(); this.#saved.fire(); }),
    );
    const records = vscode.workspace.createFileSystemWatcher("**/{.pal-record,pal-record.json}");
    const recorded = () => { this.#soon(); this.#saved.fire(); };
    this.#disposables.push(records, records.onDidCreate(recorded), records.onDidChange(recorded), records.onDidDelete(recorded));
    this.#ready.then(() => this.refresh(), async () => {
      this.#roots = await projectRoots();
      this.#state = { kind: "failed", why: "PAL could not start pal-cli. Install pal-cli or set pal.cliPath; the PAL output says why." };
      void vscode.commands.executeCommand("setContext", "pal.status", "failed");
      this.#changed.fire(undefined);
    });
  }

  /** Resolves once the server has started and been compared with this extension; rejects when it could not start. */
  get ready(): Promise<void> { return this.#ready; }

  /** Whether the server fits this extension, once known: every view shows no data while it does not. */
  get fit(): Fitting | undefined { return this.#fit; }

  /** The PAL projects of the workspace, as last found: empty when it has no `pal.toml`. */
  get roots(): readonly string[] { return this.#roots; }

  /** What the status bar shows, as of the last load. */
  get state(): BarState { return this.#state; }

  /** Applies whether the server fits, then loads again: when it does not, the view shows no data. */
  fitWith(fit: Fitting): Promise<ViewNode[]> {
    this.#fit = fit;
    return this.refresh();
  }

  /** The tree as last loaded. */
  get nodes(): readonly ViewNode[] {
    return this.#nodes;
  }

  get projects(): readonly WorklistProject[] { return this.#projects; }

  /** The lines the last opened row marks, per document. */
  get highlights(): Highlight[] { return this.#highlighter.shown; }

  /** What the status bar last said about the lines a row opened, or `null`. */
  get notice(): string | null { return this.#notice; }

  /** How "For you" is grouped: by rule, or by the changed code the rules reach. */
  get grouping(): Grouping { return this.#grouping; }

  /** Groups "For you" by rule or by changed code, remembered for this workspace; redraws from the last load. */
  async groupBy(grouping: Grouping): Promise<ViewNode[]> {
    this.#grouping = grouping;
    await this.#memory.update(GROUPING_KEY, grouping);
    await vscode.commands.executeCommand("setContext", GROUPING_KEY, grouping);
    this.#build();
    this.#changed.fire(undefined);
    // The same rows either way: said, so the button is not taken for broken.
    const same = this.#projects.length > 0 && this.#projects.every(({ root, status, rules }) => !status.counts ||
      JSON.stringify(worklistTree(status, readSourcePaths(root), "rule", rules)) === JSON.stringify(worklistTree(status, readSourcePaths(root), "code", rules)));
    this.#groupingNote = same ? SAME_GROUPING : null;
    if (same) void vscode.window.showInformationMessage(SAME_GROUPING);
    return this.#nodes;
  }

  /** Every row open, or every row collapsed, from now on (kept for this workspace); the toolbar's toggle. */
  async expandAll(expand: boolean): Promise<void> {
    this.#expansion = expand ? "expanded" : "collapsed";
    this.#turn++;
    await this.#memory.update(EXPANSION_KEY, this.#expansion);
    await vscode.commands.executeCommand("setContext", EXPANSION_KEY, this.#expansion);
    this.#changed.fire(undefined);
  }

  /** Whether the toolbar last opened or collapsed every row; unset before any choice. */
  get expansion(): Expansion { return this.#expansion; }

  /** What was said when the grouping last chosen lists the same rows as the other, or `null`. */
  get groupingNote(): string | null { return this.#groupingNote; }

  /** The view's badge: the number of rows waiting for the developer, none at zero. */
  get badge(): vscode.ViewBadge | undefined { return this.#view.badge; }

  /** The Explorer's marks: the developer's open rows per file, by absolute path. */
  get marks(): WaitingMarks { return this.#marks; }

  /** The next row opened (by the keyboard's Enter, within two seconds) moves focus to its code side. */
  focusCodeNext(): void {
    this.#enter = Date.now();
  }

  /** Loads `pal/status` again and redraws; resolves with the new tree. */
  refresh(): Promise<ViewNode[]> {
    this.#reload = true;
    this.#loading ??= (async () => {
      do { this.#reload = false; await this.#load(); } while (this.#reload);
      return this.#nodes;
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  getTreeItem(node: ViewNode): vscode.TreeItem {
    const open = this.#expansion ? this.#expansion === "expanded" : !node.collapsed;
    const item = new vscode.TreeItem(node.label, node.children?.length ? open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    if (this.#expansion) item.id = `${this.#expansion}${this.#turn}:${this.#ids.get(node) ?? node.label}`;
    const context = contextValue(node);
    if (context) item.contextValue = context;
    if (node.description) item.description = node.description;
    if (node.tooltip) item.tooltip = new vscode.MarkdownString(node.tooltip);
    const shown = look(node);
    // Whose a row is, by an icon and the theme's colour; the group and the tooltip say it in words too.
    if (shown) item.iconPath = new vscode.ThemeIcon(shown.icon, new vscode.ThemeColor(shown.color));
    // Only a row with a place of its own opens; a click on it does not also expand it (its twistie does).
    if (node.pal || node.code || node.previousPal || node.previousCode) item.command = { command: "pal.worklist.open", title: "Open", arguments: [node] };
    return item;
  }

  getChildren(node?: ViewNode): ViewNode[] {
    return node ? (node.children ?? []) : this.#nodes;
  }

  getParent(node: ViewNode): ViewNode | undefined {
    return this.#parents.get(node);
  }

  /** Shows a row in the Worklist, expanded, as the tree's own reveal does; selected and focused when asked. */
  async reveal(node: ViewNode, options: { select?: boolean; focus?: boolean } = {}): Promise<void> {
    await this.#view.reveal(node, { expand: true, select: options.select ?? false, focus: options.focus ?? false });
  }

  /**
   * Opens what a row is about: PAL in the first editor group, code in the second, each as a preview tab and with
   * its lines highlighted, not selected. Both appear in one step: a window with one group gets its second first, both
   * files are read, then both are shown together, and only then are their lines found and marked. A row with one place
   * opens it in the active group. Focus stays in the tree, unless the row was opened with the keyboard.
   */
  async open(node: ViewNode): Promise<void> {
    const toCode = Date.now() - this.#enter < ENTER_MS;
    this.#enter = 0;
    this.#highlighter.clear();
    this.#notice = null;
    const existing = (place?: Place) => place && existsSync(place.path) ? place : undefined;
    const pal = existing(node.pal) ?? existing(node.previousPal);
    const code = existing(node.code) ?? existing(node.previousCode);
    const codeRow = code === node.code ? { ...(node.focus ? { focus: node.focus } : {}), ...(node.expect ? { expect: node.expect } : {}) } : {};
    const read = (place: Place) => vscode.workspace.openTextDocument(vscode.Uri.file(place.path));
    let notices: string[] = [];
    if (pal && code) {
      const columns = await twoGroups();
      const [palDocument, codeDocument] = await Promise.all([read(pal), read(code)]);
      let palEditor: vscode.TextEditor;
      let codeEditor: vscode.TextEditor;
      if (columns.length === 2) {
        // Both requests leave together, with nothing awaited between them: the reader never sees one side alone.
        [palEditor, codeEditor] = await Promise.all([
          vscode.window.showTextDocument(palDocument, { viewColumn: columns[0]!, preserveFocus: true, preview: true }),
          vscode.window.showTextDocument(codeDocument, { viewColumn: columns[1]!, preserveFocus: !toCode, preview: true }),
        ]);
      } else {
        // Fewer than two groups are known to take a file (the others belong to the editor, as an agent chat's does).
        // PAL goes to the one that does, or where the editor puts a file, and takes the focus, so that the code opens
        // to its side and never among the editor's own tabs. A click then gives the focus back to the row.
        palEditor = await vscode.window.showTextDocument(palDocument, { viewColumn: columns[0] ?? vscode.ViewColumn.Active, preserveFocus: false, preview: true });
        codeEditor = await vscode.window.showTextDocument(codeDocument, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: !toCode, preview: true });
        if (!toCode) await this.#view.reveal(node, { select: false, focus: true }).then(undefined, () => undefined);
      }
      notices = (await Promise.all([this.#mark(palEditor, pal, {}), this.#mark(codeEditor, code, codeRow)])).flat();
    } else if (pal || code) {
      const place = (pal ?? code)!;
      const editor = await vscode.window.showTextDocument(await read(place), { viewColumn: vscode.ViewColumn.Active, preserveFocus: !toCode, preview: true });
      notices = await this.#mark(editor, place, place === code ? codeRow : {});
    }
    const notice = notices.includes(MOVED) ? MOVED : notices[0];
    if (notice) {
      this.#notice = notice;
      vscode.window.setStatusBarMessage(notice, NOTICE_MS);
    }
  }

  /** Puts the cursor on a shown place's subject, reveals and highlights it; returns what the status bar should say. */
  async #mark(editor: vscode.TextEditor, place: Place, row: Pick<ViewNode, "focus" | "expect">): Promise<string[]> {
    const document = editor.document;
    // A file changed on disk can still show its older text a moment: the lines are the saved file's, so wait for it.
    await saved(document);
    const notices = document.isDirty ? [STALE] : [];
    const clamp = (line: number) => Math.min(document.lineCount, Math.max(1, line));
    let first = clamp(place.line);
    let last = clamp(lastLine(place));
    let focus = row.focus ? clamp(row.focus) : undefined;
    if (row.expect) {
      // The places are from the last save: find what the row promises near where it was.
      const subject = focus ?? first;
      const lines = Array.from({ length: document.lineCount }, (_, index) => document.lineAt(index).text);
      const found = nearestHolding(lines, subject, row.expect);
      if (found === null) notices.push(MOVED);
      else if (found !== subject) {
        const shift = found - subject;
        [first, last, focus] = [clamp(first + shift), clamp(last + shift), focus && clamp(focus + shift)];
      }
    }
    const at = document.lineAt((focus ?? first) - 1);
    const cursor = new vscode.Position(at.lineNumber, at.firstNonWhitespaceCharacterIndex);
    editor.selection = new vscode.Selection(cursor, cursor);
    const range = new vscode.Range(first - 1, 0, last - 1, document.lineAt(last - 1).text.length);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    if (focus) editor.revealRange(document.lineAt(focus - 1).range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    this.#highlighter.mark(editor, range, focus ? document.lineAt(focus - 1).range : null);
    return notices;
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #soon(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.refresh(), 300);
  }

  async #load(): Promise<ViewNode[]> {
    await this.#ready;
    const roots = this.#roots = await projectRoots();
    if (this.#fit && !this.#fit.ok) {
      // Another build's report could be read wrongly: show nothing, and say which side is older.
      this.#projects = [];
      this.#nodes = [];
      this.#view.description = "";
      this.#view.badge = undefined;
      this.#marks.set(new Map());
      this.#state = { kind: "mismatch", why: this.#fit.message };
      await vscode.commands.executeCommand("setContext", "pal.mismatch", this.#fit.side);
      await vscode.commands.executeCommand("setContext", "pal.status", "mismatch");
      this.#changed.fire(undefined);
      this.#loaded.fire();
      return this.#nodes;
    }
    void vscode.commands.executeCommand("setContext", "pal.mismatch", undefined);
    const loaded: WorklistProject[] = [];
    for (const root of roots) {
      try {
        const status = await this.#client.sendRequest<StatusJson | null>("pal/status", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() });
        if (status?.implement && status.counts) loaded.push({ root, status, rules: await this.#rules(root, status) });
        else {
          const problem = status?.problems?.join("\n") || JSON.stringify(status?.errors ?? "No status from the server");
          loaded.push({ root, status: { implement: [], errors: status?.errors ?? [], warnings: [] }, problem });
          this.#output.appendLine(`pal/status could not compute for ${root}: ${problem}`);
        }
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        loaded.push({ root, status: { implement: [], errors: [], warnings: [] }, problem });
        this.#output.appendLine(`pal/status failed for ${root}: ${problem}`);
      }
    }
    const previous = new Map(this.#projects.map((project) => [project.root, project.status]));
    const previousRules = new Map(this.#projects.map((project) => [project.root, project.rules]));
    this.#projects = loaded.map((project) => project.problem && previous.get(project.root)?.counts
      ? { ...project, status: previous.get(project.root)!, ...(previousRules.get(project.root) ? { rules: previousRules.get(project.root)! } : {}) } : project);
    this.#build();
    const healthy = this.#projects.length > 0 && this.#projects.every(({ problem }) => !problem);
    this.#state = healthy
      ? { kind: "ok", projects: this.#projects.map(({ root, counts }) => ({ name: basename(root), counts: counts! })) }
      : { kind: "failed", why: this.#projects.length ? "PAL could not read this project; the PAL output says why." : "No pal.toml found in this workspace." };
    void vscode.commands.executeCommand("setContext", "pal.status", healthy ? "ok" : "failed");
    this.#changed.fire(undefined);
    this.#loaded.fire();
    return this.#nodes;
  }

  /**
   * Which rule serves which (`pal/decisions`), asked only when two or more rules wait for the developer: what nests a
   * reworded decision's rows under it. None when it cannot be read: the rows then stay side by side.
   */
  async #rules(root: string, status: StatusJson): Promise<RuleLink[]> {
    if (!needsRules(status)) return [];
    try {
      const json = await this.#client.sendRequest<{ rules?: RuleLink[] } | null>("pal/decisions", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() });
      return json?.rules ?? [];
    } catch (error) {
      this.#output.appendLine(`pal/decisions failed for ${root}: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  /** The tree, its counts, the badge and the file marks, from the statuses last loaded. */
  #build(): void {
    const marks = new Map<string, number>();
    const trees = this.#projects.map((project) => {
      const { root, status, problem } = project;
      const tree = status.counts ? worklistTree(status, readSourcePaths(root), this.#grouping, project.rules) : [];
      project.counts = openCounts(tree);
      for (const [path, rows] of waitingFiles(tree)) marks.set(join(root, path), (marks.get(join(root, path)) ?? 0) + rows.size);
      const nodes: ViewNode[] = absolute(tree, root);
      if (problem) nodes.unshift({ label: nodes.length ? "Showing the last results: PAL could not refresh" : "PAL could not read this project", tooltip: problem });
      return { root, status, nodes };
    });
    this.#nodes = trees.length === 1 ? trees[0]!.nodes : trees.map(({ root, status, nodes }) => ({ label: root, description: header(status), children: nodes }));
    this.#parents = new Map();
    this.#ids = new Map();
    const parent = (nodes: readonly ViewNode[], above?: ViewNode) => {
      nodes.forEach((node, index) => {
        if (above) this.#parents.set(node, above);
        this.#ids.set(node, `${above ? this.#ids.get(above) : ""}/${index}`);
        parent(node.children ?? [], node);
      });
    };
    parent(this.#nodes);
    this.#view.description = trees.length === 1 ? header(trees[0]!.status) : "";
    const waiting = this.#projects.reduce((sum, { counts }) => sum + (counts?.human ?? 0), 0);
    this.#view.badge = waiting ? { value: waiting, tooltip: `${waiting} waiting for you` } : undefined;
    this.#marks.set(marks);
  }
}

/**
 * The columns of the two editor groups a row's PAL and code go to. A window with one group is split first, the way
 * the editor opens to the side (`workbench.editor.openSideBySideDirection`), its tabs kept in the first group. With
 * more, only a group that takes files counts: one whose tabs are all of a kind the editor does not describe to an
 * extension is the editor's own (an agent chat held as editor tabs, say), and a file sent there by column would land
 * among them. Fewer than two such groups returns the one there is, or none, for the caller to open to its side.
 */
async function twoGroups(): Promise<vscode.ViewColumn[]> {
  const groups = vscode.window.tabGroups.all;
  if (groups.length < 2) {
    const down = vscode.workspace.getConfiguration("workbench.editor").get<string>("openSideBySideDirection") === "down";
    await vscode.commands.executeCommand("vscode.setEditorLayout", { orientation: down ? 1 : 0, groups: [{}, {}] });
    return [vscode.ViewColumn.One, vscode.ViewColumn.Two];
  }
  return groups.filter(takesFiles).map((group) => group.viewColumn).sort((left, right) => left - right).slice(0, 2);
}

/** Whether a group is empty or shows at least one tab of a kind the editor describes (a file, a diff, a panel). */
function takesFiles(group: vscode.TabGroup): boolean {
  return group.tabs.length === 0 || group.tabs.some((tab) => tab.input !== undefined && tab.input !== null);
}

/** How long an open waits for the editor to take a file's saved text. */
const RELOAD_MS = 2000;

/**
 * Resolves once a document that is not dirty holds the text of its file on disk: at once when it does, else when the
 * editor has reloaded it, or after two seconds. A row's lines are the saved file's; marked on older text, the reload
 * that follows would clear them.
 */
async function saved(document: vscode.TextDocument): Promise<void> {
  if (document.isDirty || document.uri.scheme !== "file") return;
  let disk: string;
  try { disk = readFileSync(document.uri.fsPath, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"); } catch { return; }
  const same = () => document.isDirty || document.getText().replace(/\r\n/g, "\n") === disk;
  if (same()) return;
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); subscription.dispose(); resolve(); };
    const timer = setTimeout(done, RELOAD_MS);
    const subscription = vscode.workspace.onDidChangeTextDocument(({ document: changed }) => { if (changed === document && same()) done(); });
  });
}

/** Each PAL root of the workspace: a folder's nearest `pal.toml` at or above it, and each `pal.toml` below the folders. */
export async function projectRoots(): Promise<string[]> {
  const nested = (await vscode.workspace.findFiles(`**/${CONFIG_FILE}`, "**/node_modules/**", 20)).map((uri) => dirname(uri.fsPath));
  const folderRoots = (vscode.workspace.workspaceFolders ?? []).map((folder) => findRoot(folder.uri.fsPath)).filter((root): root is string => root !== null);
  return [...new Set([...folderRoots, ...nested])].filter((root) => existsSync(join(root, CONFIG_FILE)));
}

/** The nodes with their repository paths made absolute under `root`. */
function absolute(nodes: readonly WorkNode[], root: string): ViewNode[] {
  return nodes.map((node) => ({
    ...node,
    root,
    ...(node.pal ? { pal: { ...node.pal, path: join(root, node.pal.path) } } : {}),
    ...(node.code ? { code: { ...node.code, path: join(root, node.code.path) } } : {}),
    ...(node.previousPal ? { previousPal: { ...node.previousPal, path: join(root, node.previousPal.path) } } : {}),
    ...(node.previousCode ? { previousCode: { ...node.previousCode, path: join(root, node.previousCode.path) } } : {}),
    ...(node.children ? { children: absolute(node.children, root) } : {}),
  }));
}
