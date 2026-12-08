/**
 * The PAL extension: a language client for `pal-cli lsp serve`, the stage
 * looks the theme cannot draw, the Worklist, Decisions and Notes views, PAL Here in the Explorer,
 * code lenses (setting `pal.codeLens`), a status bar item, panels of `pal-cli survey --view` pages and their commands. It shows nothing when the CLI it started is from another build. Everything
 * it shows comes from the server or from `pal-cli`; it maps nothing itself.
 */
import * as vscode from "vscode";
import { LanguageClient, type LanguageClientOptions, type ServerOptions } from "vscode-languageclient/node";
import { cliCommand } from "./cli.js";
import { registerCommands } from "./commands.js";
import { fit, identities, mismatchMessage } from "./protocol.js";
import { PalStatusBar, type StatusBarState } from "./statusbar.js";
import { decodeTokens, type Legend, type Look, LOOKS, looksOf, type Token } from "./tokens.js";
import type { Highlight } from "./highlight.js";
import { type Fitting, WorklistView } from "./view.js";
import { DecisionsView, registerDecisionCommands } from "./decisions-view.js";
import { SlugColours } from "./slug-colours.js";
import { HereView, registerHereCommands } from "./here-view.js";
import { NotesView, registerNoteCommands } from "./notes-view.js";
import { registerViewCommands, SurveyViews } from "./views-panel.js";

/** What the extension's tests read; not a public API. */
export interface PalApi {
  /** Resolves once the server has started, or rejects with why it could not. */
  ready: Promise<void>;
  /** The ranges drawn with each look in a document, from its latest semantic tokens. */
  looks(uri: vscode.Uri): Record<Look, vscode.Range[]>;
  worklist: WorklistView;
  decisions: DecisionsView;
  notes: NotesView;
  here: HereView;
  /** The names coloured in PAL files and code markers. */
  slugs: SlugColours;
  /** The panels of survey views. */
  views: SurveyViews;
  cli(): string;
  /** What the server answered to `initialize`. */
  server(): { capabilities: unknown; serverInfo?: { name: string; version?: string } } | undefined;
  /** The status bar item as it is drawn now. */
  statusBar(): StatusBarState;
  /** The lines the last opened Worklist row highlights, per document. */
  highlights(): Highlight[];
  /** What the status bar last said about the lines a row opened (stale or moved), or `null`. */
  notice(): string | null;
  /** Test-only: applies a server's `initialize` capabilities and serverInfo as if it had just started. */
  testOnly: {
    applyServer(capabilities: unknown, serverInfo?: { name?: string; version?: string }): Promise<{ status: string; message: string | null }>;
  };
}

const DOCUMENTS = ["pal", "python", "typescript", "typescriptreact", "javascript", "javascriptreact"].map((language) => ({ scheme: "file", language }));

let client: LanguageClient | undefined;

export function activate(context: vscode.ExtensionContext): PalApi {
  const output = vscode.window.createOutputChannel("PAL", { log: true });
  const cli = () => cliCommand(vscode.workspace.getConfiguration("pal").get<string>("cliPath", "pal-cli"), (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath));

  const styles: Record<Look, vscode.TextEditorDecorationType> = {
    pending: vscode.window.createTextEditorDecorationType({ opacity: "0.6" }),
    declared: vscode.window.createTextEditorDecorationType({ opacity: "0.6", fontStyle: "italic" }),
    unresolved: vscode.window.createTextEditorDecorationType({ textDecoration: "underline" }),
  };
  const drawn = new Map<string, Record<Look, vscode.Range[]>>();
  const draw = (editor: vscode.TextEditor) => {
    const looks = drawn.get(editor.document.uri.toString());
    for (const look of LOOKS) editor.setDecorations(styles[look], looks?.[look] ?? []);
  };
  const remember = (document: vscode.TextDocument, tokens: Token[]) => {
    const looks = looksOf(tokens);
    const ranges = Object.fromEntries(LOOKS.map((look) => [look, looks[look].map((token) => new vscode.Range(token.line, token.character, token.line, token.character + token.length))])) as Record<Look, vscode.Range[]>;
    drawn.set(document.uri.toString(), ranges);
    for (const editor of vscode.window.visibleTextEditors) if (editor.document === document) draw(editor);
  };

  const lensesOn = () => vscode.workspace.getConfiguration("pal").get<boolean>("codeLens", true);
  const command = cli();
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const serverOptions: ServerOptions = { command, args: ["lsp", "serve", "--stdio"], options: { ...(folder ? { cwd: folder } : {}), shell: process.platform === "win32" } };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [...DOCUMENTS, { scheme: "file", pattern: "**/*.vue" }],
    outputChannel: output,
    // A record change tells the server too: the states its code lenses show are the saved ones.
    synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher("**/{*.pal,*.py,*.ts,*.tsx,*.js,*.jsx,*.vue,*.mjs,*.cjs,pal.toml,.pal-record,pal-record.json}") },
    middleware: {
      provideCodeLenses: (document, token, next) => lensesOn() ? next(document, token) : [],
      provideDocumentSemanticTokens: async (document, token, next) => {
        const result = await next(document, token);
        const legend = client?.initializeResult?.capabilities.semanticTokensProvider?.legend as Legend | undefined;
        if (result && legend) remember(document, decodeTokens(result.data, legend));
        return result;
      },
    },
  };
  client = new LanguageClient("pal", "PAL", serverOptions, clientOptions);
  const started = client.start();
  const ready = started.catch((error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    void vscode.window.showErrorMessage(`PAL: could not start \`${command} lsp serve\` (${why}). Install pal-cli or set pal.cliPath.`);
    throw error;
  });
  ready.catch(() => undefined);

  // Whether this pal-cli fits this extension; when it does not, no view shows data and the developer is told once.
  let warned = false;
  const extensionVersion = String((context.extension.packageJSON as { version?: unknown }).version ?? "unknown");
  const fitting = (capabilities: unknown, serverInfo: { version?: string } | undefined): Fitting => {
    for (const line of identities(extensionVersion, command, serverInfo?.version, capabilities)) output.appendLine(line);
    const result = fit(capabilities);
    if (result.ok) return result;
    const message = mismatchMessage(result.side, command, serverInfo?.version);
    output.appendLine(`Mismatch: ${message}`);
    if (!warned) {
      warned = true;
      void vscode.window.showWarningMessage(`PAL: ${message}`, "Show output").then((choice) => { if (choice) output.show(); });
    }
    return { ...result, message };
  };
  const fitted = ready.then(() => fitting(client?.initializeResult?.capabilities, client?.initializeResult?.serverInfo));
  fitted.catch(() => undefined);

  const worklist = new WorklistView(client, fitted, output, context.workspaceState);
  const statusBar = new PalStatusBar(worklist);
  const notes = new NotesView(client, worklist);
  const decisions = new DecisionsView(client, worklist, context.workspaceState, notes);
  const here = new HereView(client, worklist, notes);
  const slugs = new SlugColours(client, worklist);
  const views = new SurveyViews(cli, () => client?.initializeResult?.serverInfo?.version, output, worklist, decisions, vscode.Uri.joinPath(context.extensionUri, "media", "pal.svg"));
  // `pal.codeLens` turned on or off: the lenses are asked again for every shown file.
  const relens = vscode.workspace.onDidChangeConfiguration((event) => {
    if (!event.affectsConfiguration("pal.codeLens")) return;
    const feature = client?.getFeature("textDocument/codeLens");
    for (const editor of vscode.window.visibleTextEditors) feature?.getProvider(editor.document)?.onDidChangeCodeLensEmitter.fire();
  });
  context.subscriptions.push(
    output,
    ...Object.values(styles),
    vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(draw)),
    vscode.workspace.onDidCloseTextDocument((document) => drawn.delete(document.uri.toString())),
    worklist,
    statusBar,
    ...registerCommands(cli, output, worklist),
    decisions,
    ...registerDecisionCommands(decisions),
    notes,
    ...registerNoteCommands(notes),
    here,
    slugs,
    ...registerHereCommands(here, worklist),
    ...registerViewCommands(views),
    relens,
  );

  return {
    ready,
    looks: (uri) => drawn.get(uri.toString()) ?? { pending: [], declared: [], unresolved: [] },
    worklist,
    decisions,
    notes,
    here,
    slugs,
    views,
    cli,
    server: () => client?.initializeResult,
    statusBar: () => statusBar.shown,
    highlights: () => worklist.highlights,
    notice: () => worklist.notice,
    testOnly: {
      async applyServer(capabilities, serverInfo) {
        const applied = fitting(capabilities, serverInfo);
        await worklist.fitWith(applied);
        return { status: worklist.state.kind, message: applied.ok ? null : applied.message };
      },
    },
  };
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}
