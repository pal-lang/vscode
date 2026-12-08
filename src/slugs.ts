/**
 * The names a PAL file and its code write in brackets and markers, each with what it is and whether the project holds
 * what it promises: an intent (`!! [slug]`, `pal-intent: slug`), an intent it serves (`^^ [slug]`), a proof case
 * (`?? [case]`, `pal-proof: slug/case`). From `decisions --json`; no `vscode` here, so it is tested under plain Node.
 */
import type { RuleJson } from "./decisions.js";

/** What a name is: an intent, an intent another one serves, or a proof case. */
export type SlugKind = "intent" | "serves" | "case";
export const SLUG_KINDS: readonly SlugKind[] = ["intent", "serves", "case"];
/** Held: the project has what the name promises. Missing: it does not yet. */
export type SlugState = "held" | "missing";
export const SLUG_STATES: readonly SlugState[] = ["held", "missing"];

export interface SlugMark {
  /** 0-based line and character range of the name. */
  line: number;
  start: number;
  end: number;
  kind: SlugKind;
  state: SlugState;
  /** What the state means for this name, in words: shown on hover. */
  why: string;
}

const SLUG = "[a-z][a-z0-9_]*";
const RULE = new RegExp(`^(\\s*!!\\s*\\[)(${SLUG})(?=[\\]:])`);
const SERVES = /^(\s*\^\^\s*\[)([^\]]*)\]/;
const CASE = new RegExp(`^(\\s*\\?\\?\\s*\\[)(${SLUG})(?=[\\]:])`);
const MARKER = new RegExp(`((?:^|[^\\w/-])/?pal-intent:\\s+)(${SLUG})(?![a-z0-9_])`);
const PROOF = new RegExp(`((?:^|[^\\w/-])pal-proof:\\s+)(${SLUG}/${SLUG}(?:\\s*,\\s*${SLUG}/${SLUG})*)`);

/**
 * The names on a file's lines as of the saved project's rules. In PAL: a rule's name is held once a marker places it
 * in code or other rules serve it; a served name once a rule has it; a case once a test is tagged for it. In code: a
 * marker's or a tag's name is held once PAL has that rule, or that case. A rule PAL has not read yet (typed, not
 * saved) gets no mark, nor do its cases.
 */
export function slugMarks(lines: readonly string[], pal: boolean, rules: readonly RuleJson[]): SlugMark[] {
  const bySlug = new Map(rules.map((rule) => [rule.slug, rule]));
  const served = new Set(rules.flatMap((rule) => rule.reasons));
  const marks: SlugMark[] = [];
  const add = (line: number, start: number, name: string, kind: SlugKind, held: boolean, why: string) =>
    marks.push({ line, start, end: start + name.length, kind, state: held ? "held" : "missing", why });
  let current: RuleJson | undefined;
  lines.forEach((text, line) => {
    if (!pal) {
      if (!text.includes("pal-")) return;
      const marker = MARKER.exec(text);
      if (marker) {
        const known = bySlug.has(marker[2]!);
        add(line, marker.index + marker[1]!.length, marker[2]!, "intent", known, known ? `Marker of the intent [${marker[2]}].` : `No intent in PAL is named [${marker[2]}].`);
      }
      const proof = PROOF.exec(text);
      if (proof) {
        const from = proof.index + proof[1]!.length;
        for (const tag of proof[2]!.matchAll(new RegExp(`${SLUG}/${SLUG}`, "g"))) {
          const [slug, name] = tag[0].split("/") as [string, string];
          const rule = bySlug.get(slug);
          const known = !!rule?.cases.some((one) => one.name === name);
          add(line, from + tag.index, tag[0], "case", known, known ? `Test of the case [${name}] of [${slug}].`
            : rule ? `The intent [${slug}] has no case named [${name}].` : `No intent in PAL is named [${slug}].`);
        }
      }
      return;
    }
    const rule = RULE.exec(text);
    if (rule) {
      current = bySlug.get(rule[2]!);
      if (!current) return;
      const placed = current.places.length > 0;
      const reason = served.has(current.slug) || !!current.under;
      add(line, rule[1]!.length, rule[2]!, "intent", placed || reason,
        placed ? `Intent, marked in code at ${current.places.length} ${current.places.length === 1 ? "place" : "places"}.`
          : reason ? "Intent other intents serve: it needs no marker of its own." : `Intent with no \`pal-intent: ${current.slug}\` marker in code yet.`);
      return;
    }
    const serves = SERVES.exec(text);
    if (serves) {
      for (const name of serves[2]!.matchAll(new RegExp(SLUG, "g"))) {
        const known = bySlug.has(name[0]);
        add(line, serves[1]!.length + name.index, name[0], "serves", known, known ? `The intent this one serves.` : `No intent is named [${name[0]}].`);
      }
      return;
    }
    const proof = CASE.exec(text);
    if (proof && current) {
      const found = current.cases.find((one) => one.name === proof[2]);
      if (!found) return;
      const n = found.tests.length;
      add(line, proof[1]!.length, proof[2]!, "case", n > 0, n ? `Proof case with ${n} tagged ${n === 1 ? "test" : "tests"}.`
        : `Proof case with no test tagged \`pal-proof: ${current.slug}/${found.name}\` yet.`);
    }
  });
  return marks;
}
