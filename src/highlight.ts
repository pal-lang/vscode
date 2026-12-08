/**
 * The marks a Worklist row leaves in the editor: the lines it is about, highlighted whole, with a mark in the overview
 * ruler, and its narrower subject (the marker line inside a routine) a shade stronger. Nothing is selected. A mark is
 * cleared when another row is opened, when its document changes or closes, or once the cursor has left it and four
 * seconds have passed since it was drawn. Colours are the theme's own.
 */
import * as vscode from "vscode";

const LINGER_MS = 4000;

interface Mark { uri: string; range: vscode.Range; focus: vscode.Range | null; at: number }

/** A mark as it is drawn now: the document's path, the highlighted range and the stronger line inside it. */
export interface Highlight { path: string; range: vscode.Range; focus: vscode.Range | null }

export class Highlighter implements vscode.Disposable {
  // The hover highlight, not the range highlight: in the default dark theme the range highlight is #ffffff0b, too
  // faint to find four lines by. High contrast themes draw no background; their range border carries it there.
  readonly #range = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.hoverHighlightBackground"),
    border: "1px solid",
    borderColor: new vscode.ThemeColor("editor.rangeHighlightBorder"),
    overviewRulerColor: new vscode.ThemeColor("editorOverviewRuler.rangeHighlightForeground"),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  readonly #focus = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor("editor.findMatchHighlightBackground"),
    border: "1px solid",
    borderColor: new vscode.ThemeColor("editor.findMatchHighlightBorder"),
  });
  readonly #disposables: vscode.Disposable[];
  #marks: Mark[] = [];
  #timer: NodeJS.Timeout | undefined;

  constructor() {
    this.#disposables = [
      this.#range,
      this.#focus,
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => { if (contentChanges.length) this.#drop(document.uri.toString()); }),
      vscode.workspace.onDidCloseTextDocument((document) => this.#drop(document.uri.toString())),
      vscode.window.onDidChangeTextEditorSelection(() => this.#check()),
      // A mark lasts while its document is shown; an editor shown again by the same open is a new editor: draw again.
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        const shown = new Set(editors.map(({ document }) => document.uri.toString()));
        this.#marks = this.#marks.filter(({ uri }) => shown.has(uri));
        this.#draw();
      }),
    ];
  }

  /** The marks as drawn now. */
  get shown(): Highlight[] {
    return this.#marks.map(({ uri, range, focus }) => ({ path: vscode.Uri.parse(uri).fsPath, range, focus }));
  }

  /** Marks `range` in `editor`'s document, and `focus` inside it a shade stronger. */
  mark(editor: vscode.TextEditor, range: vscode.Range, focus: vscode.Range | null): void {
    const uri = editor.document.uri.toString();
    this.#marks = [...this.#marks.filter((mark) => mark.uri !== uri), { uri, range, focus, at: Date.now() }];
    this.#draw();
  }

  clear(): void {
    this.#marks = [];
    clearTimeout(this.#timer);
    this.#draw();
  }

  dispose(): void {
    clearTimeout(this.#timer);
    for (const disposable of this.#disposables) disposable.dispose();
  }

  #drop(uri: string): void {
    if (!this.#marks.some((mark) => mark.uri === uri)) return;
    this.#marks = this.#marks.filter((mark) => mark.uri !== uri);
    this.#draw();
  }

  /** Drops the marks whose editors' cursors have left them for good: four seconds after they were drawn. */
  #check(): void {
    const now = Date.now();
    let wait = Infinity;
    const kept = this.#marks.filter((mark) => {
      const editors = vscode.window.visibleTextEditors.filter((editor) => editor.document.uri.toString() === mark.uri);
      const left = editors.length > 0 && editors.every((editor) => editor.selections.every((selection) => !mark.range.contains(selection)));
      if (!left) return true;
      if (now - mark.at >= LINGER_MS) return false;
      wait = Math.min(wait, LINGER_MS - (now - mark.at));
      return true;
    });
    if (kept.length !== this.#marks.length) {
      this.#marks = kept;
      this.#draw();
    }
    clearTimeout(this.#timer);
    if (wait !== Infinity) this.#timer = setTimeout(() => this.#check(), wait + 10);
  }

  #draw(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const mark = this.#marks.find(({ uri }) => uri === editor.document.uri.toString());
      editor.setDecorations(this.#range, mark ? [mark.range] : []);
      editor.setDecorations(this.#focus, mark?.focus ? [mark.focus] : []);
    }
  }
}
