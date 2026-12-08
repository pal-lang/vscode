/**
 * Starts VS Code on a disposable copy of chapter 12's project with this package
 * as the extension under development, and runs `suite.ts` in it. The first run
 * downloads a VS Code build into `.vscode-test/`.
 *
 * `--editor <executable>` runs the suite in another build of VS Code, such as
 * Cursor's (`/Applications/Cursor.app/Contents/MacOS/Cursor`); `--scenes <dir>`
 * runs `scenes.ts` instead, which captures screenshots into `<dir>`.
 *
 * `--project <dir> --walk <walk.json> --scenes <dir>` runs `walk.ts` on that
 * project instead of the fixture: it opens `<dir>` itself, so pass a disposable
 * copy (the walk writes in it). `--theme light` captures in the light theme,
 * and `--cli <path>` starts another pal-cli (`pal.cliPath`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runTests } from "@vscode/test-electron";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const workspace = resolve(pkg, "..", "..");
const { ACME } = (await import(pathToFileURL(resolve(workspace, "packages/cli/dist/test/acme.js")).href)) as { ACME: Record<string, string> };
const { values: flags } = parseArgs({ options: { editor: { type: "string" }, scenes: { type: "string" }, project: { type: "string" }, walk: { type: "string" }, theme: { type: "string" }, cli: { type: "string" } } });
const cli = flags.cli ? resolve(flags.cli) : resolve(workspace, "node_modules/.bin/pal-cli");
if (flags.walk && !(flags.project && flags.scenes)) throw new Error("--walk needs --project <dir> and --scenes <dir>");

const project = flags.project ? resolve(flags.project) : undefined;
const root = project ?? mkdtempSync(join(tmpdir(), "pal-extension-"));
const home = mkdtempSync(join(tmpdir(), "pal-extension-home-"));
try {
  if (!project) for (const [path, text] of Object.entries(ACME)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, ".vscode"), { recursive: true });
  const settingsFile = join(root, ".vscode/settings.json");
  const own = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>) : {};
  writeFileSync(settingsFile, JSON.stringify({ ...own, "pal.cliPath": cli, "git.enabled": false, "workbench.startupEditor": "none" }, null, 2));
  mkdirSync(join(home, "user", "User"), { recursive: true });
  const scenes = flags.scenes ? resolve(flags.scenes) : undefined;
  if (scenes) mkdirSync(scenes, { recursive: true });
  const theme = flags.theme === "light" ? "Default Light Modern" : "Default Dark Modern";
  const user = { "window.newWindowDimensions": "maximized", "workbench.colorTheme": theme, "chat.disableAIFeatures": true, "workbench.tips.enabled": false };
  writeFileSync(join(home, "user", "User", "settings.json"), JSON.stringify(scenes ? { ...user, "window.zoomLevel": flags.walk ? 0 : 1, "editor.minimap.enabled": false } : user, null, 2));

  const tests = flags.walk ? "dist/test/e2e/walk.cjs" : scenes ? "dist/test/e2e/scenes.cjs" : "dist/test/e2e/suite.cjs";
  await runTests({
    ...(flags.editor ? { vscodeExecutablePath: flags.editor } : {}),
    extensionDevelopmentPath: pkg,
    extensionTestsPath: resolve(pkg, tests),
    launchArgs: [root, ...(scenes ? [] : ["--disable-extensions"]), "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", `--user-data-dir=${join(home, "user")}`, `--extensions-dir=${join(home, "extensions")}`],
    extensionTestsEnv: { PAL_FIXTURE: root, PAL_CLI: cli, ...(scenes ? { PAL_SCENES: scenes } : {}), ...(flags.walk ? { PAL_WALK: resolve(flags.walk) } : {}), ...(process.env.PAL_TESTS ? { PAL_TESTS: process.env.PAL_TESTS } : {}) },
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  if (!project) rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}
