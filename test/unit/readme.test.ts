import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
interface Contributes {
  commands: { command: string; title: string; category?: string }[];
  menus: Record<string, { command: string; when?: string }[]>;
  views: Record<string, { id: string; name: string }[]>;
  configuration: { properties: Record<string, unknown> };
}
const { contributes } = JSON.parse(readFileSync(resolve(pkg, "package.json"), "utf8")) as { contributes: Contributes };
const readme = readFileSync(resolve(pkg, "README.md"), "utf8");

test("the README names every command a developer can reach (palette or menu), every view and every setting", () => {
  const hidden = new Set(contributes.menus.commandPalette!.filter(({ when }) => when === "false").map(({ command }) => command));
  const inMenu = new Set(Object.entries(contributes.menus).filter(([where]) => where !== "commandPalette").flatMap(([, entries]) => entries.map(({ command }) => command)));
  const reachable = contributes.commands.filter(({ command }) => !hidden.has(command) || inMenu.has(command));
  assert.ok(reachable.length > 15);
  const missing = reachable.filter(({ title, category }) => !readme.includes(`**${title}**`) && !readme.includes(`**${category ?? "PAL"}: ${title}**`));
  assert.deepEqual(missing.map(({ command, title }) => `${command}: ${title}`), [], "each in bold, as the README writes actions");
  for (const view of Object.values(contributes.views).flat()) assert.ok(readme.includes(`**${view.name}**`) || readme.includes(`**The ${view.name}**`), view.name);
  for (const setting of Object.keys(contributes.configuration.properties)) assert.ok(readme.includes(`\`${setting}\``), setting);
});
