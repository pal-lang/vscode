/**
 * PAL Here, in the Explorer: what `pal-cli context <file>:<line>` knows about the line under the cursor, each line a
 * link. It asks only while it is shown, once per pause of 400 ms, and only when the cursor has left the routine it last
 * asked about or the file was saved since; one request in flight, a newer position replaces a waiting one, and a late
 * answer for an old position is dropped. A pin stops it following the cursor.
 */
import { dirname, join, relative, sep } from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { RuleJson } from "./decisions.js";
import type { NoteJson } from "./notes.js";
import { type ContextJson, hereTree, type HereNode, NOT_MAPPED, type OpenRow } from "./here.js";
import { noteOpens, type NotesView } from "./notes-view.js";
import { CONFIG_FILE, findRoot, readSourcePaths } from "./project.js";
import type { Place } from "./worklist.js";
import type { ViewNode, WorklistView } from "./view.js";

/** A row with its places made absolute and the project it belongs to. */
export interface HereViewNode extends HereNode<ViewNode> {
  children?: HereViewNode[];
  root?: string;
}

/** How long the cursor rests before the view asks. */
export const PAUSE_MS = 400;
/** What the view says while the file under the cursor has unsaved changes. */
export const FROM_SAVE = "From the last save.";
const PINNED_KEY = "pal.here.pinned";
/** A click in the view moves the cursor to what it opens; the moves until this long after it are not followed. */
const OWN_OPEN_MS = 300;

interface Answer { uri: string; root: string; path: string; context: ContextJson | null; range: [number, number] | null; generation: number }

export class HereView implements vscode.TreeDataProvider<HereViewNode>, vscode.Disposable {
  readonly #client: LanguageClient;
  readonly #worklist: WorklistView;
  readonly #notes: NotesView;
  readonly #changed = new vscode.EventEmitter<HereViewNode | undefined>();
  readonly onDidChangeTreeData = this.#changed.event;
  readonly #view: vscode.TreeView<HereViewNode>;
  readonly #disposables: vscode.Disposable[] = [];
  #nodes: HereViewNode[] = [];
  #parents = new Map<HereViewNode, HereViewNode>();
  #timer: NodeJS.Timeout | undefined;
  #pinned = false;
  /** Bumped by every save and record change: an answer from before it is asked again. */
  #generation = 0;
  #last: Answer | null = null;
  #rules = new Map<string, { generation: number; rules: Promise<RuleJson[]> }>();
  /** The position waiting for the request in flight to end; a newer one replaces it. */
  #waiting: vscode.TextEditor | null = null;
  #flight: Promise<void> | null = null;
  #requests = 0;
  #decisionRequests = 0;
  /** Opens of the view's own rows in progress, or less than a moment ago. */
  #opening = 0;
  #message: string | null = null;
  #settled: Promise<void> = Promise.resolve();
  #done: (() => void) | null = null;
  #ticket = 0;
  /** Draws waiting for the notes: a load they start is not answered by drawing again. */
  #drawing = 0;

  constructor(client: LanguageClient, worklist: WorklistView, notes: NotesView) {
    this.#client = client;
    this.#worklist = worklist;
    this.#notes = notes;
    void vscode.commands.executeCommand("setContext", PINNED_KEY, false);
    this.#view = vscode.window.createTreeView("pal.here", { treeDataProvider: this, showCollapseAll: true });
    const records = vscode.workspace.createFileSystemWatcher("**/{.pal-record,pal-record.json}");
    const saved = () => {
      this.#generation++;
      this.#soon(vscode.window.activeTextEditor, 300);
    };
    this.#disposables.push(
      this.#view,
      this.#changed,
      records,
      records.onDidCreate(saved), records.onDidChange(saved), records.onDidDelete(saved),
      vscode.workspace.onDidSaveTextDocument(saved),
      vscode.window.onDidChangeActiveTextEditor((editor) => this.#moved(editor)),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => this.#moved(textEditor)),
      vscode.workspace.onDidChangeTextDocument(({ document }) => { if (document.uri.toString() === this.#last?.uri) this.#say(); }),
      this.#view.onDidChangeVisibility(({ visible }) => { if (visible) this.#soon(vscode.window.activeTextEditor, 0); }),
      // The Worklist holds whether the server fits and the rows open here: the view is drawn again from its answer.
      worklist.onDidLoad(() => { if (this.#view.visible) void this.#draw(vscode.window.activeTextEditor); }),
      // The notes are the Notes view's list: loaded again, the Notes section is drawn again from it, with no request.
      notes.onDidLoad(() => { if (this.#view.visible && !this.#drawing) void this.#draw(vscode.window.activeTextEditor); }),
    );
  }

  /** The tree as last drawn. */
  get nodes(): readonly HereViewNode[] { return this.#nodes; }

  /** How many `pal/context` requests the view has made: none while hidden, none for a move inside the routine. */
  get requests(): number { return this.#requests; }

  /** How many `pal/decisions` requests it has made for the rules' words: one per project after each save. */
  get decisionRequests(): number { return this.#decisionRequests; }

  get visible(): boolean { return this.#view.visible; }

  get pinned(): boolean { return this.#pinned; }

  /** What the view says above its tree, or `null`. */
  get message(): string | null { return this.#message; }

  /** The routine's name, the rule's slug or the file's name. */
  get description(): string { return this.#view.description ?? ""; }

  /** Resolves once the view has answered the last move it was told of (after its pause). */
  settled(): Promise<void> { return this.#settled; }

  /** Stops or starts following the cursor; unpinned, it follows the cursor where it is now. */
  async pin(pinned: boolean): Promise<void> {
    this.#pinned = pinned;
    await vscode.commands.executeCommand("setContext", PINNED_KEY, pinned);
    // Pinned, a move waiting for its pause is dropped too; unpinned, the view follows the cursor where it is.
    this.#soon(vscode.window.activeTextEditor, 0);
  }

  /** Asks again for the cursor's line, now. */
  refresh(): Promise<void> {
    this.#generation++;
    this.#soon(vscode.window.activeTextEditor, 0);
    return this.#settled;
  }

  getTreeItem(node: HereViewNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, node.children?.length
      ? node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    if (node.description) item.description = node.description;
    if (node.tooltip) item.tooltip = new vscode.MarkdownString(node.tooltip);
    if (node.look) item.iconPath = new vscode.ThemeIcon(node.look.icon, node.look.color ? new vscode.ThemeColor(node.look.color) : undefined);
    if (node.kind === "rule" || node.kind === "relied") item.contextValue = "pal.hereRule";
    if (node.kind === "link" && node.slug) item.command = { command: "pal.decisions.reveal", title: "Show in Decisions", arguments: [{ slug: node.slug, root: node.root }] };
    else if (node.kind === "open" && node.slug) item.command = { command: "pal.decisions.showInWorklist", title: "Show in Worklist", arguments: [node] };
    else if (node.kind === "work" && node.row) item.command = { command: "pal.here.showRow", title: "Show in Worklist", arguments: [node] };
    else if (node.pal || node.code) item.command = { command: "pal.here.open", title: "Open", arguments: [node] };
    return item;
  }

  getChildren(node?: HereViewNode): HereViewNode[] {
    return node ? node.children ?? [] : this.#nodes;
  }

  getParent(node: HereViewNode): HereViewNode | undefined {
    return this.#parents.get(node);
  }

  /** Opens what a row is about, as a Worklist row does; the cursor moves that open makes are not followed. */
  async open(node: HereViewNode): Promise<void> {
    this.#opening++;
    try {
      // A note opens as in the Notes view: the comment and the statement below it.
      await this.#worklist.open(node.kind === "note" ? noteOpens(node) : { label: node.label, ...(node.pal ? { pal: node.pal } : {}), ...(node.code ? { code: node.code } : {}),
        ...(node.expect && node.code ? { expect: node.expect } : {}), ...(node.root ? { root: node.root } : {}) });
    } finally {
      setTimeout(() => this.#opening--, OWN_OPEN_MS);
    }
  }

  /** Shows a row of the view, expanded, as the tree's own reveal does. */
  async reveal(node: HereViewNode, options: { select?: boolean; focus?: boolean; expand?: number } = {}): Promise<void> {
    await this.#view.reveal(node, { select: options.select ?? false, focus: options.focus ?? false, expand: options.expand ?? 1 });
  }

  /** An "Open here" row: its row in the Worklist, selected. */
  async showRow(node: HereViewNode): Promise<void> {
    if (!node.row) return;
    await vscode.commands.executeCommand("pal.worklist.focus");
    await this.#worklist.reveal(node.row, { select: true, focus: true });
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #moved(editor: vscode.TextEditor | undefined): void {
    if (!this.#view.visible || this.#pinned || this.#opening > 0) return;
    this.#soon(editor, PAUSE_MS);
  }

  /** After `wait` ms of rest, answers for the editor's cursor; a later move restarts the wait. */
  #soon(editor: vscode.TextEditor | undefined, wait: number): void {
    clearTimeout(this.#timer);
    const ticket = ++this.#ticket;
    if (!this.#view.visible || this.#pinned) {
      this.#done?.();
      return;
    }
    if (!this.#done) this.#settled = new Promise((resolve) => (this.#done = () => { this.#done = null; resolve(); }));
    this.#timer = setTimeout(() => void this.#follow(editor).finally(() => { if (ticket === this.#ticket) this.#done?.(); }), wait);
  }

  /** The cursor's line: drawn from the last answer while it holds the line, else asked; one request in flight. */
  async #follow(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!editor || this.#pinned || !this.#view.visible) return;
    const last = this.#last;
    const line = editor.selection.active.line + 1;
    if (last && last.uri === editor.document.uri.toString() && last.generation === this.#generation && last.range && last.range[0] <= line && line <= last.range[1]) {
      await this.#draw(editor);
      return;
    }
    this.#waiting = editor;
    if (this.#flight) return this.#flight;
    this.#flight = (async () => {
      while (this.#waiting) {
        const asked = this.#waiting;
        this.#waiting = null;
        const answer = await this.#ask(asked);
        // A newer position came in while this one was asked: this answer is late, and dropped.
        if (this.#waiting) continue;
        if (answer) this.#last = answer;
        await this.#draw(asked);
      }
    })().finally(() => (this.#flight = null));
    return this.#flight;
  }

  async #ask(editor: vscode.TextEditor): Promise<Answer | null> {
    const document = editor.document;
    const uri = document.uri.toString();
    if (document.uri.scheme !== "file") return null;
    const root = findRoot(dirname(document.uri.fsPath));
    const generation = this.#generation;
    const path = root ? relative(root, document.uri.fsPath).split(sep).join("/") : "";
    if (!root || this.#worklist.fit?.ok === false) return { uri, root: root ?? "", path, context: null, range: null, generation };
    this.#requests++;
    let context: ContextJson | null;
    try {
      context = await this.#client.sendRequest<ContextJson | null>("pal/context", { uri, line: editor.selection.active.line + 1 });
    } catch (error) {
      context = { problems: [error instanceof Error ? error.message : String(error)] };
    }
    // A rule's lines in PAL come from its block in the Decisions JSON.
    const rules = await this.#rulesOf(root);
    const range = context ? hereTree({ context, rules, path, line: editor.selection.active.line + 1, text: "", pal: false, sources: readSourcePaths(root) }).range : null;
    return { uri, root, path, context, range, generation };
  }

  /** The project's rules as `decisions --json` gives them: once per project after each save or record change. */
  #rulesOf(root: string): Promise<RuleJson[]> {
    const cached = this.#rules.get(root);
    if (cached && cached.generation === this.#generation) return cached.rules;
    this.#decisionRequests++;
    const rules = this.#client.sendRequest<{ rules?: RuleJson[] } | null>("pal/decisions", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() })
      .then((json) => json?.rules ?? [], () => []);
    this.#rules.set(root, { generation: this.#generation, rules });
    return rules;
  }

  /** Draws the last answer for the editor's cursor line: the rules on this line first. */
  async #draw(editor: vscode.TextEditor | undefined): Promise<void> {
    const answer = this.#last;
    if (!editor || !answer || answer.uri !== editor.document.uri.toString()) return;
    const fitted = this.#worklist.fit?.ok !== false;
    // The project's notes: the Notes view's list, loaded once if nothing has loaded it since the last save.
    this.#drawing++;
    let notes: readonly NoteJson[];
    try { notes = answer.root && fitted ? await this.#notes.notesOf(answer.root) : []; } finally { this.#drawing--; }
    await (answer.root ? this.#rulesOf(answer.root) : Promise.resolve([])).then((rules) => {
      if (this.#last !== answer) return;
      const line = editor.selection.active.line + 1;
      const document = editor.document;
      const tree = answer.root && fitted ? hereTree({ context: answer.context, rules, path: answer.path, line, text: document.lineAt(Math.min(line, document.lineCount) - 1).text,
        pal: document.languageId === "pal" || answer.path.endsWith(".pal"), sources: readSourcePaths(answer.root), open: this.#openRows(answer.root), notes })
        : { nodes: fitted ? [{ id: "none", kind: "none", label: NOT_MAPPED, tooltip: "No pal.toml at or above this file." }] : [], description: "", range: null };
      this.#nodes = absolute(tree.nodes, answer.root);
      this.#parents = new Map();
      const parent = (nodes: readonly HereViewNode[], above?: HereViewNode) => {
        for (const node of nodes) {
          if (above) this.#parents.set(node, above);
          parent(node.children ?? [], node);
        }
      };
      parent(this.#nodes);
      this.#view.description = tree.description;
      this.#say();
      this.#changed.fire(undefined);
    });
  }

  /** "From the last save." while the file under the cursor has unsaved changes. */
  #say(): void {
    const document = vscode.workspace.textDocuments.find((one) => one.uri.toString() === this.#last?.uri);
    this.#message = document?.isDirty && this.#last?.context ? FROM_SAVE : null;
    this.#view.message = this.#message ?? "";
  }

  /** The Worklist's open rows, once each, with who closes them and their place by repository path. */
  #openRows(root: string): OpenRow<ViewNode>[] {
    const found = new Map<string, OpenRow<ViewNode>>();
    const walk = (nodes: readonly ViewNode[]) => {
      for (const node of nodes) {
        const place = node.code ?? node.pal;
        if (node.active && node.itemId && node.owner && place && node.root === root && !found.has(node.itemId)) {
          found.set(node.itemId, { row: node, label: node.label, owner: node.owner, place: { ...place, path: relative(root, place.path).split(sep).join("/") } });
        }
        walk(node.children ?? []);
      }
    };
    walk(this.#worklist.nodes);
    return [...found.values()];
  }
}

/** The rows with their repository paths made absolute under `root`. */
function absolute(nodes: readonly HereNode<ViewNode>[], root: string): HereViewNode[] {
  const at = (place: Place): Place => ({ ...place, path: join(root, place.path) });
  return nodes.map((node) => ({
    ...node, root,
    ...(node.pal ? { pal: at(node.pal) } : {}), ...(node.code ? { code: at(node.code) } : {}),
    ...(node.children ? { children: absolute(node.children, root) } : {}),
  }));
}

/** The view's commands: its toolbar, its rows' clicks, and the open a code lens asks for. */
export function registerHereCommands(here: HereView, worklist: WorklistView): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("pal.here.refresh", () => here.refresh()),
    vscode.commands.registerCommand("pal.here.pin", () => here.pin(true)),
    vscode.commands.registerCommand("pal.here.unpin", () => here.pin(false)),
    vscode.commands.registerCommand("pal.here.open", (node: HereViewNode) => here.open(node)),
    vscode.commands.registerCommand("pal.here.showRow", (node: HereViewNode) => here.showRow(node)),
    // A code lens's click: the PAL and code places it names, opened as a Worklist row opens them.
    vscode.commands.registerCommand("pal.open", (row: ViewNode) => worklist.open(row)),
  ];
}
