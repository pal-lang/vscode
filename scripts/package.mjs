#!/usr/bin/env node
// Builds the local .vsix. The bundle carries every dependency, so vsce skips
// npm's dependency detection, which cannot see the workspace's hoisted
// node_modules. The repository's LICENSE is copied in first; the copy is
// git-ignored.
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const pkg = resolve(import.meta.dirname, "..");
const { name, version } = JSON.parse(readFileSync(resolve(pkg, "package.json"), "utf8"));
copyFileSync(resolve(pkg, "..", "..", "LICENSE"), resolve(pkg, "LICENSE"));
const vsce = resolve(pkg, "..", "..", "node_modules", ".bin", process.platform === "win32" ? "vsce.cmd" : "vsce");
execFileSync(vsce, ["package", "--no-dependencies", "--allow-missing-repository", "--no-rewrite-relative-links", "--out", resolve(pkg, `${name}-${version}.vsix`)], { cwd: pkg, stdio: "inherit", shell: process.platform === "win32" });
