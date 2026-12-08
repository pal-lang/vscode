/**
 * A walk through every view on a real project, for the record, not a test:
 * `node dist/test/e2e/run.js --project <copy> --walk <walk.json> --scenes <dir>`.
 * The walk file names the places to show (lines from 1); what it leaves out is
 * skipped. It writes in the project (reasons, notes, records), so the project
 * must be a disposable copy. Timings and records go to the walk file's `log`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { PalApi } from "../../src/extension.js";
import type { ViewNode } from "../../src/view.js";
import { capture as shot, settle } from "./capture.js";
import { until } from "./harness.js";

interface At { file: string; line: number; character?: number }
type Replace = [file: string, from: string, to: string];
interface Walk {
  /** The only scene: the views and the notice when the pal-cli started does not fit. */
  mismatch?: boolean;
  /** The For you row to open: the first row of the rule whose label holds `label`. */
  open?: { slug: string; label?: string };
  /** Explorer marks and PAL Here on a marked line. */
  marked?: At;
  unmarked?: At;
  vue?: At;
  reasons?: Replace[];
  showInDecisions?: At;
  lens?: { pal: At; code: At };
  outline?: At;
  notes?: Replace[];
  /** Recorded with Record, in order; `run` is a pal-cli command run first (the refusal's Run the Tests). */
  records?: { slug: string; label?: string; rule?: boolean; run?: string[] }[];
  timing?: { lens: string; save: At; runs?: number };
  /** The real pal-cli, for `run` and the status around the records (PAL_CLI may be a stub). */
  cli?: string;
  log: string;
}

const root = process.env.PAL_FIXTURE!;
const dir = process.env.PAL_SCENES!;
const walk = JSON.parse(readFileSync(process.env.PAL_WALK!, "utf8")) as Walk;
const cli = walk.cli ?? process.env.PAL_CLI!;
const uriOf = (path: string) => vscode.Uri.file(join(root, path));
const capture = (name: string) => shot(dir, name);
const log: Record<string, unknown> = {};
const rows = (nodes: readonly ViewNode[]): ViewNode[] => nodes.flatMap((node) => [node, ...rows(node.children ?? [])]);
const replace = ([file, from, to]: Replace) => {
  const text = readFileSync(join(root, file), "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not hold ${JSON.stringify(from)}`);
  writeFileSync(join(root, file), text.replace(from, to));
};
const pal = (...args: string[]) => spawnSync(cli, args, { cwd: root, encoding: "utf8" });

async function show(at: At, column = vscode.ViewColumn.One): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uriOf(at.file)), { viewColumn: column, preview: false });
  const position = new vscode.Position(at.line - 1, at.character ?? 0);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  return editor;
}

async function clean(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await vscode.commands.executeCommand("notifications.clearAll");
}

async function timed<T>(runs: number, what: () => Promise<T>): Promise<number[]> {
  const times: number[] = [];
  for (let at = 0; at < runs; at++) {
    const started = performance.now();
    await what();
    times.push(Math.round(performance.now() - started));
  }
  return times;
}

export async function run(): Promise<void> {
  const api = (await vscode.extensions.getExtension<PalApi>("pal-lang.pal")!.activate()) as PalApi;
  if ((await vscode.commands.getCommands(true)).includes("workbench.action.closeAuxiliaryBar")) await vscode.commands.executeCommand("workbench.action.closeAuxiliaryBar");
  await api.ready;
  await vscode.commands.executeCommand("workbench.view.extension.pal");

  if (walk.mismatch) {
    await until(() => api.worklist.state.kind === "mismatch", "the mismatch");
    await vscode.commands.executeCommand("pal.notes.focus");
    await vscode.commands.executeCommand("pal.worklist.focus");
    await capture("9-mismatch");
    log.mismatch = api.worklist.state;
    writeFileSync(walk.log, JSON.stringify(log, null, 2));
    return;
  }

  await until(() => api.worklist.nodes.length > 0, "the worklist");
  const forYou = () => api.worklist.nodes.find(({ group }) => group === "human-decision");

  // 1. The Worklist by rule and by changed code, with the status bar.
  await clean();
  await vscode.commands.executeCommand("pal.worklist.focus");
  const first = forYou();
  if (first) for (const rule of first.children!.slice(0, 2)) await api.worklist.reveal(rule);
  await capture("1-worklist-by-rule");
  await vscode.commands.executeCommand("pal.worklist.groupByCode");
  const byCode = forYou();
  if (byCode) for (const place of byCode.children!.slice(0, 2)) await api.worklist.reveal(place);
  await capture("1-worklist-by-code");
  await vscode.commands.executeCommand("pal.worklist.groupByRule");
  await vscode.commands.executeCommand("workbench.actions.treeView.pal.worklist.collapseAll").then(undefined, () => undefined);

  // 2. A For you row opened: the rule on the left, the code on the right, highlighted.
  if (walk.open) {
    const { slug, label } = walk.open;
    const row = rows(forYou()?.children ?? []).find((node) => node.humanItem?.slug === slug && (!label || node.label.includes(label)));
    if (!row) throw new Error(`no For you row of [${slug}]`);
    await api.worklist.reveal(row, { select: true });
    await api.worklist.open(row);
    await until(() => api.highlights().length === 2, "both sides highlighted");
    await capture("2-row-opened");
  }

  // 4. The Explorer with its marks, PAL Here on a marked line.
  const here = async (at: At, name: string, expand: string[]) => {
    await clean();
    await vscode.commands.executeCommand("workbench.view.explorer");
    await vscode.commands.executeCommand("revealInExplorer", uriOf(at.file));
    await vscode.commands.executeCommand("pal.here.focus");
    await until(() => api.here.visible, "PAL Here shown");
    await show(at);
    await settle(700);
    await api.here.settled();
    await until(() => api.here.nodes.length > 0 && api.here.nodes, `PAL Here on ${at.file}:${at.line}`);
    for (const id of expand) {
      const node = api.here.nodes.find((one) => one.id === id);
      if (node) await api.here.reveal(node, { expand: 1 });
    }
    await capture(name);
    return api.here.nodes.map((node) => `${node.label} | ${node.description ?? ""}`);
  };
  if (walk.marked) log.hereMarked = await here(walk.marked, "4-explorer-here-marked", ["rules"]);
  // 5. PAL Here on an unmarked line of a governed routine, and in a Vue file.
  if (walk.unmarked) log.hereUnmarked = await here(walk.unmarked, "5-here-unmarked", ["where", "rules"]);
  if (walk.vue) log.hereVue = await here(walk.vue, "5-here-vue", ["rules"]);

  // 6. Decisions by file, then by reason once two rules name one; Show in Decisions from a marker.
  await clean();
  await vscode.commands.executeCommand("workbench.view.extension.pal");
  await vscode.commands.executeCommand("pal.decisions.focus");
  const files = await until(async () => { const nodes = await api.decisions.refresh(); return nodes.length > 0 && nodes; }, "the Decisions view");
  if (files[0]) await vscode.commands.executeCommand("pal.decisions.reveal", files[0]);
  await capture("6-decisions-by-file");
  if (walk.reasons?.length) {
    walk.reasons.forEach(replace);
    await vscode.commands.executeCommand("pal.decisions.groupByReason");
    const reasons = await until(async () => { const nodes = await api.decisions.refresh(); return nodes.some((node) => node.kind === "reason") && nodes; }, "the reasons");
    const reason = reasons.find((node) => node.kind === "reason")!;
    await vscode.commands.executeCommand("pal.decisions.reveal", reason);
    await capture("6-decisions-by-reason");
    await vscode.commands.executeCommand("workbench.actions.treeView.pal.decisions.collapseAll").then(undefined, () => undefined);
  }
  if (walk.showInDecisions) {
    await show(walk.showInDecisions);
    await vscode.commands.executeCommand("pal.showInDecisions");
    await settle(500);
    await capture("6-show-in-decisions");
  }

  // 7. Code lenses above a marker and above a rule; the Outline of a PAL file.
  if (walk.lens) {
    await clean();
    await show(walk.lens.pal, vscode.ViewColumn.One);
    await show(walk.lens.code, vscode.ViewColumn.Two);
    await until(async () => (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uriOf(walk.lens!.code.file))).length > 0, "the lenses");
    await settle(1500);
    await capture("7-codelens");
    log.lenses = (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uriOf(walk.lens.code.file), 50))
      .map((lens) => `${lens.range.start.line + 1}: ${lens.command?.title ?? ""}`);
  }
  if (walk.outline) {
    await clean();
    await vscode.commands.executeCommand("workbench.view.explorer");
    await show(walk.outline);
    await vscode.commands.executeCommand("outline.focus");
    await vscode.commands.executeCommand("outline.expand").then(undefined, () => undefined);
    await settle(1000);
    await capture("7-pal-outline");
  }

  // 8. Notes, after three are added.
  if (walk.notes?.length) {
    await clean();
    walk.notes.forEach(replace);
    await vscode.commands.executeCommand("workbench.view.extension.pal");
    await vscode.commands.executeCommand("workbench.actions.treeView.pal.decisions.collapseAll").then(undefined, () => undefined);
    await vscode.commands.executeCommand("pal.notes.focus");
    const notes = await until(async () => { const nodes = await api.notes.refresh(); return nodes.length >= 2 && nodes; }, "the notes");
    const top = notes[0]!.children![0]!;
    await vscode.commands.executeCommand("pal.notes.open", top);
    await settle(500);
    await api.notes.reveal(top, { select: true, focus: true, expand: 0 });
    await capture("8-notes");
  }

  // Timing, warm: each view's load (its pal/* request and the tree), the lenses of a file, a save to the Worklist's redraw.
  if (walk.timing) {
    const runs = walk.timing.runs ?? 3;
    await clean();
    await api.worklist.refresh();
    log.worklistLoad = await timed(runs, () => api.worklist.refresh());
    log.decisionsLoad = await timed(runs, () => api.decisions.refresh());
    log.notesLoad = await timed(runs, () => api.notes.refresh());
    const lensFile = uriOf(walk.timing.lens);
    await vscode.workspace.openTextDocument(lensFile);
    await vscode.commands.executeCommand("vscode.executeCodeLensProvider", lensFile);
    log.lensAnswer = await timed(runs, async () => { await vscode.commands.executeCommand("vscode.executeCodeLensProvider", lensFile); });
    const editor = await show(walk.timing.save);
    const saved = editor.document.getText();
    const reloaded = () => new Promise<void>((resolve) => { const once = api.worklist.onDidLoad(() => { once.dispose(); resolve(); }); });
    const times: number[] = [];
    for (let at = 0; at < runs; at++) {
      await editor.edit((builder) => builder.insert(new vscode.Position(walk.timing!.save.line - 1, 0), "\n"));
      // The loads the edit itself starts (diagnostics while typing) are over before the save is timed.
      await settle(1500);
      const loaded = reloaded();
      const started = performance.now();
      await editor.document.save();
      await loaded;
      times.push(Math.round(performance.now() - started));
    }
    log.saveToRedraw = times;
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), saved));
    const back = reloaded();
    await editor.document.save();
    await back;
  }

  // 3. Record on the human's items. VS Code refuses its modal dialog while it runs extension tests, so the walk passes the
  // confirmation's answer; the status before and after is the CLI's.
  if (walk.records?.length) {
    await clean();
    await vscode.commands.executeCommand("workbench.view.extension.pal");
    await vscode.commands.executeCommand("pal.worklist.focus");
    const done: unknown[] = [];
    for (const [index, record] of walk.records.entries()) {
      const ran = record.run ? pal(...record.run) : undefined;
      const before = pal("status", ".", "--json").stdout;
      const node = await until(async () => {
        const all = rows(await api.worklist.refresh());
        return record.rule
          ? all.find((one) => !one.changedPlace && one.slug === record.slug && (one.humanItems?.length ?? 0) > 0)
          : all.find((one) => one.humanItem?.slug === record.slug && (!record.label || one.label.includes(record.label)));
      }, `the row of [${record.slug}] to record`);
      const result = await vscode.commands.executeCommand<{ recorded: boolean; message: string; asked?: unknown }>("pal.worklist.keep", node, { confirm: true });
      await capture(`3-record-${index + 1}`);
      await vscode.commands.executeCommand("notifications.clearAll");
      done.push({ record, ran: ran ? { status: ran.status, out: ran.stdout.split("\n").slice(-4) } : null, result, before: JSON.parse(before), after: JSON.parse(pal("status", ".", "--json").stdout) });
    }
    log.records = done;
  }
  writeFileSync(walk.log, JSON.stringify(log, null, 2));
}
