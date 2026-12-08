/**
 * The Decisions view: every rule of the project under the decision it exists because of, or by code file, from
 * `pal/decisions` (`pal-cli decisions --json`). It loads when first shown, after a save and when the record changes,
 * never while hidden and never per expansion. A click opens a rule, a marker or a test as a Worklist row does; Show in
 * Decisions selects the rule a marker, a tag or a rule's line names.
 */
import { basename, dirname, join, relative, sep } from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { type DecisionNode, type DecisionsJson, decisionsTree, holdsRule, nodeOf, perspective, ruleAt, slugOnLine } from "./decisions.js";
import { doubtsByRule } from "./notes.js";
import type { NotesView } from "./notes-view.js";
import { CONFIG_FILE, findRoot, readSourcePaths } from "./project.js";
import type { Place } from "./worklist.js";
import { projectRoots, type ViewNode, type WorklistView } from "./view.js";

/** A node with its places made absolute and the project it belongs to. */
export interface DecisionViewNode extends DecisionNode {
  children?: DecisionViewNode[];
  root?: string;
}

const OPEN_KEY = "pal.decisions.onlyOpen";
const ON_RULE_KEY = "pal.onRule";
const FOLLOW_KEY = "pal.decisions.follow";
const EXPANSION_KEY = "pal.decisions.expansion";
const OPEN_SECTIONS_KEY = "pal.intents.openSections";
const sectionsOpen = () => vscode.workspace.getConfiguration("pal").get<boolean>("intents.openSections", false);
/** How long the cursor rests on a rule before the view turns to it. */
const FOLLOW_MS = 200;
export const FOLLOWING = "Following the cursor";

interface Project { root: string; json: DecisionsJson | null; problem?: string }

export class DecisionsView implements vscode.TreeDataProvider<DecisionViewNode>, vscode.Disposable {
  readonly #client: LanguageClient;
  readonly #worklist: WorklistView;
  readonly #memory: vscode.Memento;
  readonly #notes: NotesView;
  readonly #changed = new vscode.EventEmitter<DecisionViewNode | undefined>();
  readonly onDidChangeTreeData = this.#changed.event;
  readonly #view: vscode.TreeView<DecisionViewNode>;
  readonly #disposables: vscode.Disposable[] = [];
  #onlyOpen: boolean;
  #projects: Project[] = [];
  #nodes: DecisionViewNode[] = [];
  #parents = new Map<DecisionViewNode, DecisionViewNode>();
  #loading: Promise<DecisionViewNode[]> | null = null;
  #reload = false;
  /** Something changed since the last load: the next time the view is shown, it loads. */
  #stale = true;
  #timer: NodeJS.Timeout | undefined;
  #requests = 0;
  #message: string | null = null;
  /** Whether the last load showed data: a fit that changes either way loads again. */
  #fitted: boolean | undefined;
  #onRuleShown: boolean | undefined;
  /** Whether the tree turns to the rule the cursor is on, or shows the whole project. */
  #follow: boolean;
  /** The rule the tree is turned to while following: the last one the cursor was on. */
  #focus: { slug: string; root: string; from?: Place } | null = null;
  #followTimer: NodeJS.Timeout | undefined;
  /** Every row open or every row collapsed, as last chosen from the toolbar; unset, each row as the view builds it. */
  #expansion: "expanded" | "collapsed" | undefined;
  /** Counts the toggles: a row's id carries it, so the editor draws the chosen state instead of the one it remembers. */
  #turn = 0;

  constructor(client: LanguageClient, worklist: WorklistView, memory: vscode.Memento, notes: NotesView) {
    this.#client = client;
    this.#worklist = worklist;
    this.#memory = memory;
    this.#notes = notes;
    this.#onlyOpen = memory.get<boolean>(OPEN_KEY) === true;
    void vscode.commands.executeCommand("setContext", OPEN_KEY, this.#onlyOpen);
    this.#follow = memory.get<boolean>(FOLLOW_KEY) !== false;
    void vscode.commands.executeCommand("setContext", FOLLOW_KEY, this.#follow);
    this.#expansion = memory.get<"expanded" | "collapsed">(EXPANSION_KEY);
    void vscode.commands.executeCommand("setContext", EXPANSION_KEY, this.#expansion);
    // The toolbar's own toggle (Expand All / Collapse All) replaces the editor's one-way Collapse All.
    this.#view = vscode.window.createTreeView("pal.decisions", { treeDataProvider: this });
    const records = vscode.workspace.createFileSystemWatcher("**/{.pal-record,pal-record.json}");
    this.#disposables.push(
      this.#view,
      this.#changed,
      records,
      records.onDidCreate(() => this.#soon()), records.onDidChange(() => this.#soon()), records.onDidDelete(() => this.#soon()),
      vscode.workspace.onDidSaveTextDocument(() => this.#soon()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.#soon()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration(OPEN_SECTIONS_KEY)) return;
        if (this.#projects.length) this.#build();
      }),
      this.#view.onDidChangeVisibility(({ visible }) => { if (visible && this.#stale) void this.refresh(); }),
      // The Worklist holds whether the server fits; when that changes, this view follows.
      worklist.onDidLoad(() => {
        const fitted = worklist.fit?.ok !== false;
        if (fitted === this.#fitted) return;
        this.#stale = true;
        if (this.#view.visible || !fitted) void this.refresh();
      }),
      // A rule's doubts are named from the Notes view's list: loaded again, the tooltips are built again, with no request.
      notes.onDidLoad(() => { if (this.#projects.length) this.#build(); }),
      // Only a move the developer made (mouse or keyboard) turns the tree: a row of this view or of the
      // Worklist that opens a place moves the cursor too, and that must not change what the view shows.
      vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
        this.#onRule(textEditor);
        if (kind === vscode.TextEditorSelectionChangeKind.Mouse || kind === vscode.TextEditorSelectionChangeKind.Keyboard) this.cursorMoved(textEditor);
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => this.#onRule(editor)),
    );
    this.#onRule(vscode.window.activeTextEditor);
    worklist.ready.then(() => { if (this.#view.visible) void this.refresh(); }, () => undefined);
  }

  /** The tree as last built. */
  get nodes(): readonly DecisionViewNode[] { return this.#nodes; }

  /** How many `pal/decisions` requests this view has made: none while hidden, none per expansion. */
  get requests(): number { return this.#requests; }

  get onlyOpen(): boolean { return this.#onlyOpen; }

  /** Whether the tree follows the cursor's rule. */
  get following(): boolean { return this.#follow; }

  /** The rule the tree is turned to, while following and once the cursor has been on one. */
  get focus(): string | null { return this.#follow ? this.#focus?.slug ?? null : null; }

  /** What the view says above its tree, or `null`. */
  get message(): string | null { return this.#message; }

  /** The view's description: "22 rules · 2 decisions". */
  get description(): string { return this.#view.description ?? ""; }

  get visible(): boolean { return this.#view.visible; }

  /** The rows selected in the view. */
  get selection(): readonly DecisionViewNode[] { return this.#view.selection; }

  /** Loads `pal/decisions` again and redraws; resolves with the new tree. A newer call replaces a waiting one. */
  refresh(): Promise<DecisionViewNode[]> {
    this.#reload = true;
    this.#loading ??= (async () => {
      do { this.#reload = false; await this.#load(); } while (this.#reload);
      return this.#nodes;
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  /** Only the rules with an open item or a state other than agreed, or every rule; remembered; redraws from the last load. */
  async showOnlyOpen(only: boolean): Promise<DecisionViewNode[]> {
    this.#onlyOpen = only;
    await this.#memory.update(OPEN_KEY, only);
    await vscode.commands.executeCommand("setContext", OPEN_KEY, only);
    this.#build();
    return this.#nodes;
  }

  /**
   * Follows the cursor (the tree shows the rule the cursor is on: the decisions it serves above it, everything that
   * serves it below) or shows the whole project; remembered for this workspace; redraws from the last load.
   */
  async followCursor(follow: boolean): Promise<DecisionViewNode[]> {
    this.#follow = follow;
    await this.#memory.update(FOLLOW_KEY, follow);
    await vscode.commands.executeCommand("setContext", FOLLOW_KEY, follow);
    if (follow) this.#focus = this.#ruleUnder(vscode.window.activeTextEditor) ?? this.#focus;
    this.#build();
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
  get expansion(): "expanded" | "collapsed" | undefined { return this.#expansion; }

  getTreeItem(node: DecisionViewNode): vscode.TreeItem {
    const open = this.#expansion ? this.#expansion === "expanded" : !!node.expanded;
    const item = new vscode.TreeItem(node.label, node.children?.length
      ? open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = this.#expansion ? `${this.#expansion}${this.#turn}:${node.id}` : node.id;
    if (node.description) item.description = node.description;
    if (node.tooltip) item.tooltip = new vscode.MarkdownString(node.tooltip);
    if (node.look) item.iconPath = new vscode.ThemeIcon(node.look.icon, node.look.color ? new vscode.ThemeColor(node.look.color) : undefined);
    if (node.kind === "rule" || node.kind === "reason") item.contextValue = "pal.decision";
    if ((node.kind === "link" || node.kind === "cycle") && node.slug) item.command = { command: "pal.decisions.reveal", title: "Show", arguments: [node] };
    else if (node.kind === "open") item.command = { command: "pal.decisions.showInWorklist", title: "Show in Worklist", arguments: [node] };
    else if (node.pal || node.code) item.command = { command: "pal.decisions.open", title: "Open", arguments: [node] };
    return item;
  }

  getChildren(node?: DecisionViewNode): DecisionViewNode[] {
    return node ? node.children ?? [] : this.#nodes;
  }

  getParent(node: DecisionViewNode): DecisionViewNode | undefined {
    return this.#parents.get(node);
  }

  /** Opens what a row is about, as a Worklist row: the rule's block in PAL, the marker or the test in code, highlighted. */
  open(node: DecisionViewNode): Promise<void> {
    const row: ViewNode = { label: node.label, ...(node.pal ? { pal: node.pal } : {}), ...(node.code ? { code: node.code } : {}),
      ...(node.expect && node.code ? { expect: node.expect } : {}), ...(node.root ? { root: node.root } : {}) };
    return this.#worklist.open(row);
  }

  /**
   * Selects the rule (its first node in the current grouping), expanded two levels, and focuses the view. Loads first
   * when the view has not loaded since the last change. Resolves with the node, or with what the developer was told.
   */
  async reveal(slug: string, root?: string): Promise<DecisionViewNode | string> {
    await vscode.commands.executeCommand("pal.decisions.focus");
    if (this.#stale || this.#loading) await this.refresh();
    const project = root ?? this.#projects[0]?.root;
    const known = this.#projects.find((one) => one.root === project)?.json?.rules?.some((rule) => rule.slug === slug);
    if (!known) {
      const said = `PAL: no rule [${slug}] in this project.`;
      void vscode.window.showInformationMessage(said);
      return said;
    }
    // Following: the tree turns to the rule asked for, as it would with the cursor on it.
    if (this.#follow && project && this.#focus?.slug !== slug) {
      this.#focus = { slug, root: project };
      this.#build();
    }
    // Hidden by "Only open": the developer asked for this rule, so every rule is shown again.
    if (!this.#find(slug, project)) await this.showOnlyOpen(false);
    // A view shown just now can rebuild its tree while the reveal resolves its rows (the load its showing started, or the
    // notes'): VS Code then cannot resolve the old row, so the rule's row as the tree holds it now is revealed again.
    for (let attempt = 1; ; attempt++) {
      const node = this.#find(slug, project)!;
      try {
        await this.#view.reveal(node, { select: true, focus: true, expand: 2 });
        return node;
      } catch (error) {
        if (attempt === 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (this.#loading) await this.#loading;
      }
    }
  }

  /** Show in Decisions from the editor: the rule the cursor's line names. */
  async revealAtCursor(): Promise<DecisionViewNode | string> {
    const editor = vscode.window.activeTextEditor;
    const line = editor && editor.document.lineAt(editor.selection.active.line).text;
    const slug = editor && line !== undefined ? slugOnLine(line, editor.document.languageId === "pal", editor.selection.active.character) : null;
    if (!editor || !slug) {
      const said = "PAL: this line holds no marker, proof tag or rule.";
      void vscode.window.showInformationMessage(said);
      return said;
    }
    return this.reveal(slug, editor.document.uri.scheme === "file" ? findRoot(dirname(editor.document.uri.fsPath)) ?? undefined : undefined);
  }

  /** Show in Worklist, from a rule's "Open" row: the rule's row in the Worklist, selected. */
  async showInWorklist(slug: string): Promise<ViewNode | string> {
    await vscode.commands.executeCommand("pal.worklist.focus");
    const find = (nodes: readonly ViewNode[]): ViewNode | undefined => {
      for (const node of nodes) {
        if (node.slug === slug && node.brief) return node;
        const found = find(node.children ?? []);
        if (found) return found;
      }
      return undefined;
    };
    // Grouped by changed code, a rule's item is under the changed place, with no row of the rule's own.
    const item = (nodes: readonly ViewNode[]): ViewNode | undefined => {
      for (const node of nodes) {
        if (node.humanItem?.slug === slug && node.active) return node;
        const found = item(node.children ?? []);
        if (found) return found;
      }
      return undefined;
    };
    const both = (nodes: readonly ViewNode[]) => find(nodes) ?? item(nodes);
    const row = both(this.#worklist.nodes) ?? both(await this.#worklist.refresh());
    if (!row) {
      const said = `PAL: nothing is open on [${slug}] in the Worklist now.`;
      void vscode.window.showInformationMessage(said);
      return said;
    }
    await this.#worklist.reveal(row, { select: true, focus: true });
    return row;
  }

  dispose(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#followTimer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #find(slug: string, root: string | undefined): DecisionViewNode | undefined {
    const top = this.#projects.length > 1 ? this.#nodes.find((node) => node.root === root)?.children ?? [] : this.#nodes;
    return nodeOf(top, slug) as DecisionViewNode | undefined;
  }

  /** The editor's menu shows Show in Decisions only on a line that holds a marker, a tag or a rule. */
  #onRule(editor: vscode.TextEditor | undefined): void {
    const on = !!editor && editor.document.uri.scheme === "file" &&
      holdsRule(editor.document.lineAt(editor.selection.active.line).text, editor.document.languageId === "pal");
    if (on === this.#onRuleShown) return;
    this.#onRuleShown = on;
    void vscode.commands.executeCommand("setContext", ON_RULE_KEY, on);
  }

  /** The rule the editor's cursor is on, of a loaded project: named on its line, or holding it in its block or marked lines. */
  #ruleUnder(editor: vscode.TextEditor | undefined): { slug: string; root: string; from: Place } | null {
    if (!editor || editor.document.uri.scheme !== "file") return null;
    const file = editor.document.uri.fsPath;
    const project = this.#projects.filter(({ root, json }) => json?.rules && (file === root || file.startsWith(root + sep)))
      .sort((left, right) => right.root.length - left.root.length)[0];
    const rules = project?.json?.rules;
    if (!project || !rules) return null;
    const at = editor.selection.active;
    const named = slugOnLine(editor.document.lineAt(at.line).text, editor.document.languageId === "pal", at.character);
    const slug = named && rules.some((rule) => rule.slug === named) ? named : ruleAt(rules, relative(project.root, file).split(sep).join("/"), at.line + 1);
    // Where the cursor was: the way back from the tree to the line the developer came from.
    return slug ? { slug, root: project.root, from: { path: file, line: at.line + 1 } } : null;
  }

  /** While following and shown: once the developer's cursor has rested on another rule, the tree turns to it. Off a rule, it stays. */
  cursorMoved(editor: vscode.TextEditor | undefined): void {
    clearTimeout(this.#followTimer);
    if (!this.#follow || !this.#view.visible) return;
    this.#followTimer = setTimeout(() => {
      const found = this.#ruleUnder(editor);
      if (!found || (found.slug === this.#focus?.slug && found.root === this.#focus.root && found.from.path === this.#focus.from?.path && found.from.line === this.#focus.from.line)) return;
      this.#focus = found;
      this.#build();
    }, FOLLOW_MS);
  }

  /** A save or a record change: load now when shown, else when next shown. */
  #soon(): void {
    this.#stale = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { if (this.#view.visible) void this.refresh(); }, 300);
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
        const json = await this.#client.sendRequest<DecisionsJson | null>("pal/decisions", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() });
        if (json?.rules) loaded.push({ root, json });
        else loaded.push({ root, json: null, problem: json?.problems?.join("\n") || JSON.stringify(json?.errors ?? "No answer from the server") });
      } catch (error) {
        loaded.push({ root, json: null, problem: error instanceof Error ? error.message : String(error) });
      }
    }
    // A project PAL could not read keeps its last rules, said on top.
    const previous = new Map(this.#projects.map((project) => [project.root, project.json]));
    this.#projects = loaded.map((project) => project.problem && previous.get(project.root) ? { ...project, json: previous.get(project.root)! } : project);
    // A rule with a doubt names it in its tooltip: the notes are loaded once for that, if nothing has loaded them since the last save.
    for (const { root, json } of this.#projects) if (json?.rules?.some(({ doubt }) => doubt)) await this.#notes.notesOf(root);
    // The first load has no rule yet: it takes the cursor's. Later loads keep the one the developer chose.
    if (this.#follow && !this.#focus) this.#focus = this.#ruleUnder(vscode.window.activeTextEditor);
    this.#build();
  }

  /** The tree, its message and description, from the JSON last loaded. */
  #build(): void {
    const trees = this.#projects.map(({ root, json, problem }) => {
      const notes = this.#notes.loaded(root);
      // Turned to one rule, the tree shows it whatever "Only open" hides: the developer's cursor asked for it.
      const focus = this.#follow && this.#focus?.root === root && json?.rules?.some((rule) => rule.slug === this.#focus!.slug) ? this.#focus.slug : null;
      const doubts = notes ? doubtsByRule(notes, readSourcePaths(root)) : undefined;
      const whole = json ? decisionsTree(json, "file", focus ? false : this.#onlyOpen, doubts) : { nodes: [], message: null, description: "" };
      const turned = focus && json ? perspective(json, focus, doubts, sectionsOpen()) : [];
      const tree = turned.length ? { nodes: turned, message: `${FOLLOWING}: [${focus}]. Serves: the intents it exists for. Served by: the intents under it. (n): n under it wait for you.`, description: [`[${focus}]`, ...turned.slice(1).flatMap(({ label, description }) => [label.replace(/ \((\d+)\)$/, " $1").toLowerCase(), ...(description && !/^(nothing|no intent)/.test(description) ? [description] : [])])].join(" · ") }
        : this.#follow && json && !whole.message ? { ...whole, message: `${FOLLOWING}: put it on an intent, a marker or a test tag to see what that intent serves and what serves it.` } : whole;
      const nodes = absolute(tree.nodes, root);
      // First, the line the developer was on when the tree turned: a click goes back there, not to the intent's own block.
      const from = turned.length ? this.#focus?.from : undefined;
      if (from) {
        const inPal = from.path.endsWith(".pal");
        nodes.unshift({ id: `${root}:at:${focus}/from`, kind: "from", label: `${basename(from.path)}:${from.line}`,
          description: ["back to where you were", relative(root, dirname(from.path)).split(sep).join("/")].filter(Boolean).join(" · "), look: { icon: "location" },
          tooltip: `Where your cursor was when this view turned to \`[${focus}]\`: ${relative(root, from.path).split(sep).join("/")}:${from.line}. A click goes back there.`,
          root, ...(inPal ? { pal: from } : { code: from }) });
      }
      if (problem) nodes.unshift({ id: `${root}:problem`, kind: "none", label: json ? "Showing the last rules: PAL could not refresh" : "PAL could not read this project", tooltip: problem, root });
      return { root, tree, nodes };
    });
    this.#nodes = trees.length === 1 ? trees[0]!.nodes
      : trees.map(({ root, tree, nodes }) => ({ id: `project:${root}`, kind: "source", label: basename(root), description: tree.description, expanded: true, root, children: nodes }));
    this.#parents = new Map();
    const parent = (nodes: readonly DecisionViewNode[], above?: DecisionViewNode) => {
      for (const node of nodes) {
        if (above) this.#parents.set(node, above);
        parent(node.children ?? [], node);
      }
    };
    parent(this.#nodes);
    this.#message = trees.length === 1 ? trees[0]!.tree.message : null;
    this.#view.message = this.#message ?? "";
    this.#view.description = trees.length === 1 ? trees[0]!.tree.description : "";
    this.#changed.fire(undefined);
  }
}

/** The nodes with their repository paths made absolute under `root`, and ids made unique per project. */
function absolute(nodes: readonly DecisionNode[], root: string): DecisionViewNode[] {
  const at = (place: Place): Place => ({ ...place, path: join(root, place.path) });
  return nodes.map((node) => ({
    ...node, id: `${root}:${node.id}`, root,
    ...(node.pal ? { pal: at(node.pal) } : {}), ...(node.code ? { code: at(node.code) } : {}),
    ...(node.children ? { children: absolute(node.children, root) } : {}),
  }));
}

/** The view's commands: its toolbar, its rows' clicks, and Show in Decisions from the editor or a Worklist rule. */
export function registerDecisionCommands(decisions: DecisionsView): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand("pal.decisions.refresh", () => decisions.refresh()),
    vscode.commands.registerCommand("pal.decisions.onlyOpen", () => decisions.showOnlyOpen(true)),
    vscode.commands.registerCommand("pal.decisions.showAll", () => decisions.showOnlyOpen(false)),
    vscode.commands.registerCommand("pal.decisions.expandAll", () => decisions.expandAll(true)),
    vscode.commands.registerCommand("pal.decisions.collapseAll", () => decisions.expandAll(false)),
    vscode.commands.registerCommand("pal.decisions.followCursor", () => decisions.followCursor(true)),
    vscode.commands.registerCommand("pal.decisions.wholeProject", () => decisions.followCursor(false)),
    vscode.commands.registerCommand("pal.decisions.open", (node: DecisionViewNode) => decisions.open(node)),
    vscode.commands.registerCommand("pal.decisions.reveal", (node: DecisionViewNode) => node.slug ? decisions.reveal(node.slug, node.root) : undefined),
    vscode.commands.registerCommand("pal.decisions.showInWorklist", (node: DecisionViewNode) => node.slug ? decisions.showInWorklist(node.slug) : undefined),
    // From a Worklist rule's menu the row is passed; from the editor, the cursor's line names the rule.
    vscode.commands.registerCommand("pal.showInDecisions", (row?: ViewNode) => row?.slug ? decisions.reveal(row.slug, row.root) : decisions.revealAtCursor()),
  ];
}
