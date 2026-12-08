#!/usr/bin/env node
// The extension host loads CommonJS, and the .vsix carries no node_modules
// (npm workspaces hoist them out of this package), so the extension and its
// end-to-end suite are each bundled into one .cjs file, with `vscode` left to
// the host.
import { build } from "esbuild";
import { resolve } from "node:path";

const pkg = resolve(import.meta.dirname, "..");
const common = { bundle: true, platform: "node", format: "cjs", target: "node20", external: ["vscode"], sourcemap: true, logLevel: "warning" };
await build({ ...common, entryPoints: [resolve(pkg, "src/extension.ts")], outfile: resolve(pkg, "dist/extension.cjs") });
for (const suite of ["suite", "scenes", "walk"]) await build({ ...common, entryPoints: [resolve(pkg, `test/e2e/${suite}.ts`)], outfile: resolve(pkg, `dist/test/e2e/${suite}.cjs`) });
