/**
 * The Notes view: every `pal-note:` comment of the project from `pal/notes` (`pal-cli note --category <c> --json` for
 * the three categories), vulnerabilities, security and doubts first, then by tag. It loads when first shown, after a
 * save and on Refresh, never while hidden. Its list is also what PAL Here shows for the routine under the cursor and
 * what the Decisions view names beside a rule with a doubt: they ask it here, so one list serves all three.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { type NoteJson, type NoteNode, type NotesJson, noteEnd, notesTree } from "./notes.js";
import { CONFIG_FILE, readSourcePaths } from "./project.js";
import type { Place } from "./worklist.js";
import { projectRoots, type WorklistView } from "./view.js";

/** A node with its place made absolute and the project it belongs to. */
export interface NoteViewNode extends NoteNode {
  children?: NoteViewNode[];
  root?: string;
}

interface Project { root: string; notes: NoteJson[] | null; problem?: string }

export class NotesView implements vscode.TreeDataProvider<NoteViewNode>, vscode.Disposable {
  readonly #client: LanguageClient;
  readonly #worklist: WorklistView;
  readonly #changed = new vscode.EventEmitter<NoteViewNode | undefined>();
  readonly onDidChangeTreeData = this.#changed.event;
  readonly #loaded = new vscode.EventEmitter<void>();
  /** Fires after each load: the views that show notes from this list draw them again. */
  readonly onDidLoad = this.#loaded.event;
  readonly #view: vscode.TreeView<NoteViewNode>;
  readonly #disposables: vscode.Disposable[] = [];
  #projects: Project[] = [];
  #nodes: NoteViewNode[] = [];
  #parents = new Map<NoteViewNode, NoteViewNode>();
  #loading: Promise<NoteViewNode[]> | null = null;
  #reload = false;
  /** A save since the last load (or none yet): the next time the list is wanted, it loads. */
  #stale = true;
  #timer: NodeJS.Timeout | undefined;
  #requests = 0;
  #fitted: boolean | undefined;

  constructor(client: LanguageClient, worklist: WorklistView) {
    this.#client = client;
    this.#worklist = worklist;
    this.#view = vscode.window.createTreeView("pal.notes", { treeDataProvider: this, showCollapseAll: true });
    this.#disposables.push(
      this.#view,
      this.#changed,
      this.#loaded,
      vscode.workspace.onDidSaveTextDocument(() => this.#soon()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.#soon()),
      this.#view.onDidChangeVisibility(({ visible }) => { if (visible && this.#stale) void this.refresh(); }),
      // The Worklist holds whether the server fits; when that changes, this view follows.
      worklist.onDidLoad(() => {
        const fitted = worklist.fit?.ok !== false;
        if (fitted === this.#fitted) return;
        this.#stale = true;
        if (this.#view.visible || !fitted) void this.refresh();
      }),
    );
    worklist.ready.then(() => { if (this.#view.visible) void this.refresh(); }, () => undefined);
  }

  /** The tree as last built. */
  get nodes(): readonly NoteViewNode[] { return this.#nodes; }

  /** How many `pal/notes` requests have been made, for this view and for the views that show its list. */
  get requests(): number { return this.#requests; }

  /** "5 notes". */
  get description(): string { return this.#view.description ?? ""; }

  get visible(): boolean { return this.#view.visible; }

  /** The rows selected in the view. */
  get selection(): readonly NoteViewNode[] { return this.#view.selection; }

  /** Loads `pal/notes` again and redraws; resolves with the new tree. A newer call replaces a waiting one. */
  refresh(): Promise<NoteViewNode[]> {
    this.#reload = true;
    this.#loading ??= (async () => {
      do { this.#reload = false; await this.#load(); } while (this.#reload);
      return this.#nodes;
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  /**
   * A project's notes as `pal/notes` gave them, by repository path as the CLI names files: loaded once when nothing has
   * loaded since the last save, else the list as it is. Empty when the project could not be read or does not fit.
   */
  async notesOf(root: string): Promise<readonly NoteJson[]> {
    if (this.#stale) await this.refresh();
    else if (this.#loading) await this.#loading;
    return this.#projects.find((project) => project.root === root)?.notes ?? [];
  }

  /** The list as last loaded, without loading: `undefined` when it has not loaded since the last save. */
  loaded(root: string): readonly NoteJson[] | undefined {
    return this.#stale || this.#loading ? undefined : this.#projects.find((project) => project.root === root)?.notes ?? [];
  }

  getTreeItem(node: NoteViewNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label, node.children?.length
      ? node.expanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    if (node.description) item.description = node.description;
    if (node.tooltip) item.tooltip = new vscode.MarkdownString(node.tooltip);
    if (node.look) item.iconPath = new vscode.ThemeIcon(node.look.icon, node.look.color ? new vscode.ThemeColor(node.look.color) : undefined);
    // A doubt beside a rule offers Show in Decisions.
    if (node.kind === "note") item.contextValue = node.slug ? "pal.note.rule" : "pal.note";
    if (node.code) item.command = { command: "pal.notes.open", title: "Open", arguments: [node] };
    return item;
  }

  getChildren(node?: NoteViewNode): NoteViewNode[] {
    return node ? node.children ?? [] : this.#nodes;
  }

  getParent(node: NoteViewNode): NoteViewNode | undefined {
    return this.#parents.get(node);
  }

  /** Shows a row of the view, expanded, as the tree's own reveal does. */
  async reveal(node: NoteViewNode, options: { select?: boolean; focus?: boolean; expand?: number } = {}): Promise<void> {
    await this.#view.reveal(node, { select: options.select ?? false, focus: options.focus ?? false, expand: options.expand ?? 1 });
  }

  /** Opens a note's line as a Worklist row opens its code: the comment and the statement below it highlighted, the note's line marked. */
  open(node: { label: string; code?: Place; root?: string }): Promise<void> {
    return this.#worklist.open(noteOpens(node));
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  /** A save: load now when shown, else when next wanted. */
  #soon(): void {
    this.#stale = true;
    clearTimeout(this.#timer);
    // Shown: loaded now, unless a view that shows its list has loaded it since.
    this.#timer = setTimeout(() => { if (this.#view.visible && this.#stale) void this.refresh(); }, 300);
  }

  async #load(): Promise<void> {
    this.#stale = false;
    try { await this.#worklist.ready; } catch {
      this.#projects = [];
      this.#build();
      return;
    }
    const fit = this.#worklist.fit;
    this.#fitted = fit?.ok !== false;
    if (fit && !fit.ok) {
      // Another build's JSON could be read wrongly: nothing is shown; the welcome text names the older side.
      this.#projects = [];
      this.#build();
      return;
    }
    const loaded: Project[] = [];
    for (const root of await projectRoots()) {
      this.#requests++;
      try {
        const json = await this.#client.sendRequest<NotesJson | null>("pal/notes", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() });
        if (json?.notes) loaded.push({ root, notes: json.notes });
        else loaded.push({ root, notes: null, problem: json?.problems?.join("\n") || JSON.stringify(json?.errors ?? "No answer from the server") });
      } catch (error) {
        loaded.push({ root, notes: null, problem: error instanceof Error ? error.message : String(error) });
      }
    }
    // A project PAL could not read keeps its last notes, said on top.
    const previous = new Map(this.#projects.map((project) => [project.root, project.notes]));
    this.#projects = loaded.map((project) => project.problem && previous.get(project.root) ? { ...project, notes: previous.get(project.root)! } : project);
    this.#build();
  }

  /** The tree and its description, from the notes last loaded. */
  #build(): void {
    const trees = this.#projects.map(({ root, notes, problem }) => {
      const tree = notes ? notesTree({ notes }, readSourcePaths(root)) : { nodes: [], description: "" };
      const nodes = absolute(tree.nodes, root);
      if (problem) nodes.unshift({ id: `${root}:problem`, kind: "none", label: notes ? "Showing the last notes: PAL could not refresh" : "PAL could not read this project", tooltip: problem, root });
      return { root, tree, nodes };
    });
    this.#nodes = trees.length === 1 ? trees[0]!.nodes
      : trees.filter(({ nodes }) => nodes.length).map(({ root, tree, nodes }) => ({ id: `project:${root}`, kind: "group", label: basename(root), description: tree.description, expanded: true, root, children: nodes }));
    this.#parents = new Map();
    const parent = (nodes: readonly NoteViewNode[], above?: NoteViewNode) => {
      for (const node of nodes) {
        if (above) this.#parents.set(node, above);
        parent(node.children ?? [], node);
      }
    };
    parent(this.#nodes);
    this.#view.description = trees.length === 1 ? trees[0]!.tree.description : "";
    this.#changed.fire(undefined);
    this.#loaded.fire();
  }
}

/** What opening a note's row opens: its line through the statement below it, from the saved file; the note's line is the subject. */
export function noteOpens(node: { label: string; code?: Place; root?: string }): { label: string; code?: Place; focus?: number; expect?: { note: true }; root?: string } {
  if (!node.code) return { label: node.label, ...(node.root ? { root: node.root } : {}) };
  let end = node.code.line;
  try { end = noteEnd(readFileSync(node.code.path, "utf8").split(/\r?\n/), node.code.line); } catch { /* a file gone: its line alone */ }
  return { label: node.label, code: { path: node.code.path, line: node.code.line, endLine: end }, focus: node.code.line, expect: { note: true },
    ...(node.root ? { root: node.root } : {}) };
}

/** The nodes with their places made absolute under `root`, and ids made unique per project. */
function absolute(nodes: readonly NoteNode[], root: string): NoteViewNode[] {
  return nodes.map((node) => ({
    ...node, id: `${root}:${node.id}`, root,
    ...(node.code ? { code: { ...node.code, path: join(root, node.code.path) } } : {}),
    ...(node.children ? { children: absolute(node.children, root) } : {}),
  }));
}

/** The view's commands: Refresh and a row's click. */
export function registerNoteCommands(notes: NotesView): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("pal.notes.refresh", () => notes.refresh()),
    vscode.commands.registerCommand("pal.notes.open", (node: NoteViewNode) => notes.open(node)),
  ];
}
