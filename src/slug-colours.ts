/**
 * Colours the names in PAL files and in code markers by what they are (an intent, an intent it serves, a proof case)
 * and by whether the project holds what they promise; a missing one is underlined with dots too, and the hover says
 * why. From `pal/decisions`, asked once per project after each load of the Worklist; redrawn as the text changes.
 */
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { RuleJson } from "./decisions.js";
import { CONFIG_FILE, findRoot } from "./project.js";
import { SLUG_KINDS, SLUG_STATES, type SlugKind, type SlugMark, slugMarks, type SlugState } from "./slugs.js";
import type { WorklistView } from "./view.js";

const key = (kind: SlugKind, state: SlugState) => `${kind}.${state}`;
/** The theme colour of a name: `pal.slug.intent`, `pal.slug.intentMissing`, ... */
export const slugColour = (kind: SlugKind, state: SlugState) => `pal.slug.${kind}${state === "missing" ? "Missing" : ""}`;
const REDRAW_MS = 150;

export class SlugColours implements vscode.Disposable {
  readonly #client: LanguageClient;
  readonly #worklist: WorklistView;
  readonly #styles = new Map<string, vscode.TextEditorDecorationType>();
  readonly #rules = new Map<string, { generation: number; rules: Promise<RuleJson[]> }>();
  readonly #drawn = new Map<string, SlugMark[]>();
  readonly #disposables: vscode.Disposable[] = [];
  #generation = 0;
  #timer: NodeJS.Timeout | undefined;

  constructor(client: LanguageClient, worklist: WorklistView) {
    this.#client = client;
    this.#worklist = worklist;
    for (const kind of SLUG_KINDS) for (const state of SLUG_STATES) {
      const color = new vscode.ThemeColor(slugColour(kind, state));
      this.#styles.set(key(kind, state), vscode.window.createTextEditorDecorationType({ color, ...(state === "missing" ? { textDecoration: "underline dotted" } : {}) }));
    }
    this.#disposables.push(
      ...this.#styles.values(),
      // The saved project was read again: the rules may have changed.
      worklist.onDidLoad(() => { this.#generation++; void this.redraw(); }),
      vscode.window.onDidChangeVisibleTextEditors(() => void this.redraw()),
      vscode.workspace.onDidChangeTextDocument(({ document }) => {
        if (!vscode.window.visibleTextEditors.some((editor) => editor.document === document)) return;
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => void this.redraw(), REDRAW_MS);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration("pal.slugColors")) void this.redraw(); }),
    );
    worklist.ready.then(() => this.redraw(), () => undefined);
  }

  /** The names coloured in a document as last drawn. */
  marks(uri: vscode.Uri): readonly SlugMark[] { return this.#drawn.get(uri.toString()) ?? []; }

  /** Colours the names in every visible editor of a PAL project; none when turned off or while the server does not fit. */
  async redraw(): Promise<void> {
    const on = vscode.workspace.getConfiguration("pal").get<boolean>("slugColors", true) && this.#worklist.fit?.ok !== false;
    for (const editor of vscode.window.visibleTextEditors) {
      const document = editor.document;
      const root = on && document.uri.scheme === "file" ? findRoot(dirname(document.uri.fsPath)) : null;
      const pal = document.languageId === "pal";
      // A code file without a marker asks nothing.
      const marks = root && (pal || document.getText().includes("pal-"))
        ? slugMarks(Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line).text), pal, await this.#rulesOf(root)) : [];
      this.#drawn.set(document.uri.toString(), marks);
      for (const kind of SLUG_KINDS) for (const state of SLUG_STATES) {
        editor.setDecorations(this.#styles.get(key(kind, state))!, marks.filter((mark) => mark.kind === kind && mark.state === state)
          .map((mark) => ({ range: new vscode.Range(mark.line, mark.start, mark.line, mark.end), hoverMessage: mark.why })));
      }
    }
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #rulesOf(root: string): Promise<RuleJson[]> {
    const cached = this.#rules.get(root);
    if (cached && cached.generation === this.#generation) return cached.rules;
    const rules = this.#client.sendRequest<{ rules?: RuleJson[] } | null>("pal/decisions", { uri: vscode.Uri.file(join(root, CONFIG_FILE)).toString() })
      .then((json) => json?.rules ?? [], () => []);
    this.#rules.set(root, { generation: this.#generation, rules });
    return rules;
  }
}
