import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { CliRun } from "../../src/cli.js";
import { mismatchMessage } from "../../src/protocol.js";
import { cliProblem, defaultTarget, olderCli, pageMessage, pageTitle, panelKey, targetPrompt, type ViewEntry, viewArgs, viewItems, viewList, webviewCsp,
  webviewHtml } from "../../src/survey-views.js";

// Plan 056 (survey views), 007 the editor webview: the parts of the panel that need no VS Code.

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const MAIN = resolve(workspace, "packages/cli/dist/src/cli/main.js");

const ran = (stdout: string, code: number | null = 0, stderr = ""): CliRun => ({ stdout, stderr, code });

/** A disposable copy of the CLI's own test project (chapter 12's), and `pal-cli` run in it. */
async function project(): Promise<{ root: string; cli: (...args: string[]) => CliRun; done: () => void }> {
  const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };
  const root = mkdtempSync(join(tmpdir(), "pal-views-"));
  for (const [path, text] of Object.entries(ACME)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const cli = (...args: string[]): CliRun => {
    const result = spawnSync(process.execPath, [MAIN, ...args], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { stdout: result.stdout, stderr: result.stderr, code: result.status };
  };
  return { root, cli, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("the quick pick is the views the installed pal-cli lists, in its order; a newer CLI's view is a row like any", async () => {
  const { cli, done } = await project();
  try {
    const listed = viewList(cli("survey", "--view", "--json"));
    assert.ok("views" in listed);
    assert.deepEqual(listed.views.map((one) => [one.name, one.needsTarget]), [["codebase", false], ["intents", false], ["flow", true], ["access", false], ["impact", true], ["coverage", false]]);
    const items = viewItems(listed.views);
    assert.deepEqual(items.map((item) => item.label), ["codebase", "intents", "flow", "access", "impact", "coverage"]);
    assert.deepEqual(items.map((item) => item.description), listed.views.map((one) => one.question), "each row says the question its view answers, in the CLI's words");
    assert.equal(items[1]!.detail, "Starts from a path or '!slug', or the whole workspace.");
    assert.equal(items[2]!.detail, "Starts from a route (/x or 'GET /x'), an entry's line as path:line, or a routine as path::name.");
  } finally {
    done();
  }
  const newer = viewList(ran(JSON.stringify({ schema: "pal/1", command: "survey", views: [
    { name: "intents", question: "q1", command: "pal-cli survey --view intents", takes: "a path or '!slug'", needsTarget: false },
    { name: "rollout", question: "what ships where", command: "pal-cli survey --view rollout", takes: "a release", needsTarget: true, colour: "new key, ignored" },
    { name: "x; rm -rf /", question: "not a name", command: "" },
  ] })));
  assert.ok("views" in newer);
  assert.deepEqual(viewItems(newer.views).map((item) => [item.label, item.detail]), [["intents", "Starts from a path or '!slug', or the whole workspace."], ["rollout", "Starts from a release."]]);
  // A CLI that lists the views without what each takes (the build before this plan): asked for anyway, the CLI decides.
  const plain = viewList(ran(JSON.stringify({ views: [{ name: "flow", question: "q", command: "pal-cli survey --view flow" }] })));
  assert.ok("views" in plain);
  assert.equal(viewItems(plain.views)[0]!.detail, "As text: pal-cli survey --view flow");
  assert.equal(targetPrompt(plain.views[0]!), "Its target; empty for what the view shows without one.");
  assert.equal(targetPrompt({ name: "intents", question: "", command: "", takes: "a path or '!slug'", needsTarget: false }), "Its target: a path or '!slug'. Empty: the whole workspace.");
});

test("an older pal-cli, without --view, is the build mismatch with plan 048's words; any other refusal is the CLI's own", () => {
  const older = [
    ran(JSON.stringify({ schema: "pal/1", command: "pal-cli", failure: "usage", problems: ["unknown option '--view'"] }), 2, "error: unknown option '--view'\n"),
    ran("", 2, "error: unknown option '--format'\n"),
    ran("", 1, "error: unknown command 'survey'\n"),
  ];
  for (const run of older) {
    assert.equal(olderCli(run), true, run.stderr);
    assert.deepEqual(viewList(run), { older: true });
  }
  assert.equal(olderCli(ran("", 2, "error: no view named 'nope'. The views: codebase.\n")), false);
  assert.equal(olderCli(ran("", null, "")), false, "a CLI that did not start is not a mismatch");
  // The message the command shows is the one the other views show for an older CLI.
  assert.equal(mismatchMessage("cli-older", "/x/pal-cli", "0.0.0 0123456789ab"),
    "This PAL extension is newer than the pal-cli it started (/x/pal-cli, 0.0.0 0123456789ab). Update pal-cli, or set pal.cliPath.");
  const refused = viewList(ran(JSON.stringify({ problems: ["the review could not be computed"] }), 2, "error: the review could not be computed\n"));
  assert.deepEqual(refused, { problem: { words: "the review could not be computed", commands: [] } });
});

test("the webview's policy allows the page's own inline style and script by the nonce, nothing remote and no unsafe-inline; the rest is the CLI's bytes", async () => {
  const { cli, done } = await project();
  try {
    const page = cli(...viewArgs("intents", undefined));
    assert.equal(page.code, 0, page.stderr);
    const nonce = "q7S0bR2vX1yZ9aB3cD5eF7gH";
    const html = webviewHtml(page.stdout, nonce)!;
    const policies = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/gi)].map((match) => match[1]);
    assert.deepEqual(policies, [webviewCsp(nonce)], "one policy: the webview's, in place of the page's own");
    assert.equal(webviewCsp(nonce), `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`);
    for (const policy of policies) {
      assert.doesNotMatch(policy!, /unsafe-inline|unsafe-eval|https?:|\*|data:|blob:|vscode-resource|cspSource/, "no remote source, no unsafe-inline, nothing but the nonce");
      assert.match(policy!, /^default-src 'none';/);
    }
    assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<style"), "the policy stands before the first style");
    // Every style and script element of the page carries the nonce: the inline CSS, the embedded model and the script.
    const tags = [...html.matchAll(/<(style|script)\b[^>]*>/gi)].map((match) => match[0]);
    assert.deepEqual(tags, [`<style nonce="${nonce}">`, `<script nonce="${nonce}" id="pal-view-data" type="application/json">`, `<script nonce="${nonce}">`]);
    // Take the policy and the nonces back out: the page the CLI printed, less its own policy.
    const back = html.replace(`\n<meta http-equiv="Content-Security-Policy" content="${webviewCsp(nonce)}">`, "").split(` nonce="${nonce}"`).join("");
    assert.equal(back, page.stdout.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">\n/, ""));
    assert.equal(pageTitle(page.stdout), "intents: the whole workspace");
  } finally {
    done();
  }
  // A script or style with a source of its own gets no nonce, so the policy blocks it; a nonce must be base64.
  const planted = "<!doctype html>\n<html><head><meta charset=\"utf-8\"><meta http-equiv=\"content-security-policy\" content=\"default-src *\">" +
    "<script src=\"https://example.com/x.js\"></script><link rel=\"stylesheet\" href=\"https://example.com/x.css\"><style>b{}</style></head>" +
    "<body><script>var s = \"<script>not a tag</script>\";</script></body></html>";
  const shown = webviewHtml(planted, "AAAAAAAAAAAAAAAAAAAAAAAA")!;
  assert.match(shown, /<script src="https:\/\/example\.com\/x\.js"><\/script>/, "untouched, so blocked");
  assert.doesNotMatch(shown, /default-src \*/);
  assert.match(shown, /<style nonce="AAAAAAAAAAAAAAAAAAAAAAAA">b\{\}<\/style>/);
  assert.equal([...shown.matchAll(/nonce=/g)].length, 2, "the inline style and the one inline script; the text inside a script is not a tag");
  assert.equal(webviewHtml("survey: --view flow\n\nVIEW    flow: …", "AAAAAAAAAAAAAAAAAAAAAAAA"), null, "text is no page");
  assert.throws(() => webviewHtml(planted, "\"><script>"), /base64/);
});

test("a posted {open} names a file inside the project at its line; {intent} a slug; anything else is ignored", () => {
  const root = "/work/acme";
  assert.deepEqual(pageMessage({ open: "backend/app/checkout/service.py:6" }, root),
    { open: { path: join(root, "backend", "app", "checkout", "service.py"), line: 6, endLine: 6 }, place: "backend/app/checkout/service.py:6" });
  assert.deepEqual(pageMessage({ open: "pal/backend/checkout/service.pal:3-9" }, root),
    { open: { path: join(root, "pal", "backend", "checkout", "service.pal"), line: 3, endLine: 9 }, place: "pal/backend/checkout/service.pal:3-9" });
  assert.deepEqual(pageMessage({ open: "pal.toml" }, root), { open: { path: join(root, "pal.toml"), line: 1, endLine: 1 }, place: "pal.toml" });
  for (const outside of ["../secrets.txt:1", "/etc/passwd:1", "app/../../x.py:2", "C:\\x.py:1", "@backend/app/x.py:1", ""]) {
    assert.equal(pageMessage({ open: outside }, root), null, outside);
  }
  assert.deepEqual(pageMessage({ intent: "idempotent_charge" }, root), { intent: "idempotent_charge" });
  assert.equal(pageMessage({ intent: "x'; rm" }, root), null);
  assert.deepEqual(pageMessage({ ready: true }, root), { ready: true });
  assert.deepEqual(pageMessage({ state: { trail: ["pal-cli survey --view intents", 3], focus: "intent:x", whatIf: null, scroll: [[0, 12], "x"] } }, root),
    { state: { trail: [], focus: "intent:x", whatIf: null, scroll: [[0, 12], [0, 0]] } }, "a trail that is not all commands is dropped, an odd scroll is 0");
  for (const junk of [null, "open", 3, { open: 3 }, { other: true }]) assert.equal(pageMessage(junk, root), null, JSON.stringify(junk));
});

test("the target offered: the intent under the cursor for intents, the file and line for flow and impact, else the file", () => {
  const views = Object.fromEntries((["codebase", "intents", "flow", "access", "impact", "coverage"] as const).map((name) =>
    [name, { name, question: "", command: "", needsTarget: name === "flow" || name === "impact" } satisfies ViewEntry]));
  const marker = { path: "backend/app/checkout/service.py", line: 5, slug: "idempotent_charge" };
  const plain = { path: "backend/app/checkout/service.py", line: 3, slug: null };
  assert.equal(defaultTarget(views.intents!, marker), "!idempotent_charge");
  assert.equal(defaultTarget(views.intents!, plain), "backend/app/checkout/service.py");
  assert.equal(defaultTarget(views.flow!, marker), "backend/app/checkout/service.py:5");
  assert.equal(defaultTarget(views.impact!, plain), "backend/app/checkout/service.py:3");
  for (const name of ["codebase", "access", "coverage"]) assert.equal(defaultTarget(views[name]!, marker), "backend/app/checkout/service.py", name);
  assert.equal(defaultTarget(views.impact!, null), "changed", "no file: your change");
  assert.equal(defaultTarget(views.codebase!, null), "", "no file: the whole workspace");
  assert.equal(defaultTarget({ name: "flow", question: "", command: "" }, plain), "backend/app/checkout/service.py:3", "an older list: flow still starts at a line");
  assert.deepEqual(viewArgs("flow", "app/x.py:3"), ["survey", "--view", "flow", "app/x.py:3", "--format", "html"]);
  assert.deepEqual(viewArgs("intents", undefined), ["survey", "--view", "intents", "--format", "html"]);
  assert.notEqual(panelKey("/a", "flow", "x:1"), panelKey("/a", "flow", "x:2"));
  assert.equal(panelKey("/a", "intents", undefined), panelKey("/a", "intents", ""), "no target and an empty one are the whole workspace");
});

test("the CLI's refusal is shown in its own words, its wrapping and error: taken off, each command it names to copy", async () => {
  const stderr = "error: backend/app/checkout/service.py:8 is in no routine and on no entry: give an entry's line, a\n" +
    "  routine as path::name, or the route itself (/x or GET /x).\n  List (every entry, with its place): pal-cli survey --section entry-points\n";
  assert.deepEqual(cliProblem(ran("", 2, stderr)), {
    words: "backend/app/checkout/service.py:8 is in no routine and on no entry: give an entry's line, a routine as path::name, or the route itself (/x or GET /x).",
    commands: [{ label: "List (every entry, with its place)", command: "pal-cli survey --section entry-points" }],
  });
  assert.match(cliProblem(ran("", null, "")).words, /^could not run pal-cli/);
  // On the real CLI: a line in no routine, and a flow with no target (what it takes, said on stdout with exit 0).
  const { cli, done } = await project();
  try {
    const refused = cli(...viewArgs("flow", "backend/app/checkout/service.py:8"));
    assert.equal(refused.code, 2);
    const said = cliProblem(refused);
    assert.match(said.words, /^backend\/app\/checkout\/service\.py:8 is in no routine and on no entry: give an entry's line, a routine as path::name, or the route itself/);
    assert.deepEqual(said.commands.map((one) => one.command), ["pal-cli survey --section entry-points"]);
    const guide = cli(...viewArgs("flow", undefined));
    assert.equal(guide.code, 0);
    assert.doesNotMatch(guide.stdout, /^<!doctype/i, "a flow with no target prints what it takes, not a page");
    assert.match(cliProblem(guide).words, /flow: how one request travels/);
  } finally {
    done();
  }
});
