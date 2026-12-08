/**
 * PAL's state at a glance: one status bar item, shown only in a workspace with a `pal.toml`. It shows the
 * numbers the Worklist's groups show and opens the Worklist when clicked. The words are `statusBar` in
 * `worklist.ts`; this module only draws them.
 */
import * as vscode from "vscode";
import { findRoot } from "./project.js";
import type { WorklistView } from "./view.js";
import { type Bar, statusBar } from "./worklist.js";

export interface StatusBarState extends Bar {
  visible: boolean;
}

export class PalStatusBar implements vscode.Disposable {
  readonly #item = vscode.window.createStatusBarItem("pal.status", vscode.StatusBarAlignment.Left, -100);
  readonly #worklist: WorklistView;
  readonly #subscription: vscode.Disposable;
  #shown: StatusBarState = { ...statusBar({ kind: "loading" }), visible: false };

  constructor(worklist: WorklistView) {
    this.#worklist = worklist;
    this.#item.name = "PAL";
    this.#item.command = "pal.worklist.focus";
    this.#subscription = worklist.onDidChangeTreeData(() => this.#draw());
    this.#draw();
  }

  /** What the item shows now; read by the extension's tests. */
  get shown(): StatusBarState { return this.#shown; }

  dispose(): void {
    this.#subscription.dispose();
    this.#item.dispose();
  }

  #draw(): void {
    const bar = statusBar(this.#worklist.state);
    // Before the first load only a workspace folder's own pal.toml is known; the load also finds those below.
    const visible = this.#worklist.roots.length > 0 || this.#worklist.state.kind === "loading" &&
      (vscode.workspace.workspaceFolders ?? []).some((folder) => findRoot(folder.uri.fsPath) !== null);
    this.#item.text = bar.text;
    this.#item.tooltip = bar.tooltip;
    this.#item.backgroundColor = bar.warning ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    if (visible) this.#item.show();
    else this.#item.hide();
    this.#shown = { ...bar, visible };
  }
}
