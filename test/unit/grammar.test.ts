import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import oniguruma from "vscode-oniguruma";
import textmate from "vscode-textmate";

const pkg = resolve(import.meta.dirname, "..", "..", "..");
const require = createRequire(import.meta.url);
const grammarFile = (name: string) => resolve(pkg, "syntaxes", name);
/** A stand-in host language, so the marker injection has comments to go into; begin and end, as VS Code's Python and TypeScript grammars write them. */
const HOST = JSON.stringify({ scopeName: "source.python", patterns: [{ begin: "#", end: "$", name: "comment.line.number-sign.python" }] });

async function registry(): Promise<textmate.Registry> {
  await oniguruma.loadWASM(readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer as ArrayBuffer);
  return new textmate.Registry({
    onigLib: Promise.resolve({ createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns), createOnigString: (text) => new oniguruma.OnigString(text) }),
    loadGrammar: async (scope) => {
      if (scope === "source.pal") return textmate.parseRawGrammar(readFileSync(grammarFile("pal.tmLanguage.json"), "utf8"), grammarFile("pal.tmLanguage.json"));
      if (scope === "pal.markers.injection") return textmate.parseRawGrammar(readFileSync(grammarFile("pal-markers.injection.json"), "utf8"), grammarFile("pal-markers.injection.json"));
      if (scope === "source.python") return textmate.parseRawGrammar(HOST, "python.json");
      return null;
    },
    getInjections: (scope) => (scope === "source.python" ? ["pal.markers.injection"] : undefined),
  });
}
const loaded = registry();

/** Each token of the text as `line:text scope`, with the innermost scope only; whitespace left out. */
async function tokens(scope: string, text: string): Promise<string[]> {
  const grammar = (await (await loaded).loadGrammar(scope))!;
  const out: string[] = [];
  let stack = textmate.INITIAL;
  text.split("\n").forEach((line, index) => {
    const result = grammar.tokenizeLine(line, stack);
    for (const token of result.tokens) {
      const piece = line.slice(token.startIndex, token.endIndex);
      if (piece.trim()) out.push(`${index}:${piece.trim()} ${token.scopes.at(-1)}`);
    }
    stack = result.ruleStack;
  });
  return out;
}

const scopeOf = (found: string[], line: number, piece: string) => found.find((token) => token.startsWith(`${line}:${piece} `))?.split(" ").pop();

test("the PAL grammar colours keywords, declaration names, kind marks, pipes, omissions and comments", async () => {
  const found = await tokens("source.pal", "routine register(email, password) -> Session\n  return email|normalize_email|&create_user(password)|::send|...  # the flow\n\nasync routine fetch(url: ?) -> str\nclass CheckoutService(Base)\n  limit: int = 10\n  name = \"x\"");
  assert.equal(scopeOf(found, 0, "routine"), "storage.type.routine.pal");
  assert.equal(scopeOf(found, 0, "register"), "entity.name.function.pal");
  assert.equal(scopeOf(found, 0, "->"), "punctuation.separator.return-type.pal");
  assert.equal(scopeOf(found, 1, "return"), "keyword.control.return.pal");
  assert.equal(scopeOf(found, 1, "|"), "keyword.operator.pipe.pal");
  assert.equal(scopeOf(found, 1, "&"), "keyword.operator.kind.anchored.pal");
  assert.equal(scopeOf(found, 1, "::"), "keyword.operator.kind.shared.pal");
  assert.equal(scopeOf(found, 1, "..."), "constant.language.omission.pal");
  assert.equal(scopeOf(found, 1, "the flow"), "comment.line.number-sign.pal");
  assert.equal(scopeOf(found, 3, "async"), "storage.modifier.async.pal");
  assert.equal(scopeOf(found, 3, "?"), "keyword.operator.runtime-type.pal");
  assert.equal(scopeOf(found, 4, "class"), "storage.type.class.pal");
  assert.equal(scopeOf(found, 4, "CheckoutService"), "entity.name.type.pal");
  assert.equal(scopeOf(found, 5, "limit"), "variable.other.field.pal");
  assert.equal(scopeOf(found, 5, "10"), "constant.numeric.pal");
  assert.equal(scopeOf(found, 6, "x"), "string.quoted.double.pal");
});

test("a ^^ line: the sign and each reason's slug", async () => {
  const found = await tokens("source.pal", ["!! [blood_relative_witness] A user cannot bring a blood relative.", "   ^^ [witness_legitimacy, family_law]", "   ?? [first_cousin] a first cousin is refused"].join("\n"));
  assert.equal(scopeOf(found, 1, "^^"), "keyword.other.reason.pal");
  assert.equal(scopeOf(found, 1, "witness_legitimacy"), "entity.name.label.reason.pal");
  assert.equal(scopeOf(found, 1, "family_law"), "entity.name.label.reason.pal");
  assert.equal(scopeOf(found, 1, ","), "punctuation.separator.reason.pal");
  assert.equal(scopeOf(found, 2, "??"), "keyword.other.proof.pal");
});

test("an intent and its block: the slug in bold, the count, the text on following lines, and proof cases", async () => {
  const found = await tokens(
    "source.pal",
    [
      "routine total(cart) -> Decimal",
      "  !! [total_floor:prove{2,4}] a discount never pushes",
      "     the total below zero  # why",
      "     ?? [exact_zero] a discount equal to the total gives zero",
      "  !! store_result [result_shape] the stored result carries the job id",
      "  return cart|&sum_lines",
    ].join("\n"),
  );
  assert.equal(scopeOf(found, 1, "!!"), "keyword.other.intent.pal");
  assert.equal(scopeOf(found, 1, "total_floor"), "markup.bold.pal");
  assert.equal(scopeOf(found, 1, ":prove"), "storage.modifier.prove.pal");
  assert.equal(scopeOf(found, 1, "{2,4}"), "constant.numeric.count.pal");
  assert.equal(scopeOf(found, 1, "a discount never pushes"), "string.unquoted.intent.pal");
  assert.equal(scopeOf(found, 2, "the total below zero"), "string.unquoted.intent.pal");
  assert.equal(scopeOf(found, 2, "why"), "comment.line.number-sign.pal");
  assert.equal(scopeOf(found, 3, "??"), "keyword.other.proof.pal");
  assert.equal(scopeOf(found, 3, "exact_zero"), "constant.other.case.pal");
  assert.equal(scopeOf(found, 4, "store_result"), "variable.other.target.pal");
  assert.equal(scopeOf(found, 4, "result_shape"), "markup.bold.pal");
  assert.equal(scopeOf(found, 5, "return"), "keyword.control.return.pal", "the block ends at a line no deeper than !!");
  assert.equal(scopeOf(found, 5, "|"), "keyword.operator.pipe.pal");
});

test("markers in code comments are highlighted by the injection", async () => {
  const found = await tokens("source.python", "# pal-intent: total_floor:prove{2,4} @total a discount never pushes the total below zero\n# pal-anchor: clamp_total\n# /pal-anchor: clamp_total\n# pal-proof: same_error/existing_email registering a taken email fails\nx = 1  # pal-anchor: in_code");
  assert.equal(scopeOf(found, 0, "pal-intent:"), "keyword.other.marker.intent.pal");
  assert.equal(scopeOf(found, 0, "total_floor"), "markup.bold.pal");
  assert.equal(scopeOf(found, 1, "pal-anchor:"), "keyword.other.marker.anchor.pal");
  assert.equal(scopeOf(found, 1, "clamp_total"), "entity.name.tag.anchor.pal");
  assert.equal(scopeOf(found, 2, "/pal-anchor:"), "keyword.other.marker.anchor.pal");
  assert.equal(scopeOf(found, 3, "pal-proof:"), "keyword.other.marker.proof.pal");
  assert.equal(scopeOf(found, 3, "existing_email"), "constant.other.case.pal");
});

test("slots: after an intent's [slug], on a marker and on a note; a brace in the text stays text", async () => {
  const pal = await tokens("source.pal", "!! [vat] {categories: tax, accounting} {entities: Invoice} VAT is charged {after} discounts\nroutine f()");
  assert.equal(scopeOf(pal, 0, "categories"), "keyword.other.slot.pal");
  assert.equal(scopeOf(pal, 0, "accounting"), "entity.name.label.slot.pal");
  assert.equal(scopeOf(pal, 0, "entities"), "keyword.other.slot.pal");
  assert.equal(scopeOf(pal, 0, "Invoice"), "entity.name.label.slot.pal");
  assert.equal(scopeOf(pal, 0, "}"), "punctuation.definition.slot.end.pal");
  assert.ok(!pal.some((token) => token.startsWith("0:after ") && token.includes("slot")), "a brace in the text is no slot");
  const code = await tokens("source.python", "# pal-intent: vat @module {categories: tax} {entities: Invoice} VAT is charged\n# pal-note: [share] {categories: security} Tax ids leave");
  assert.equal(scopeOf(code, 0, "vat"), "markup.bold.pal");
  assert.equal(scopeOf(code, 0, "categories"), "keyword.other.slot.pal");
  assert.equal(scopeOf(code, 0, "Invoice"), "entity.name.label.slot.pal");
  assert.equal(scopeOf(code, 1, "pal-note:"), "keyword.other.marker.note.pal");
  assert.equal(scopeOf(code, 1, "share"), "entity.name.tag.note.pal");
  assert.equal(scopeOf(code, 1, "security"), "entity.name.label.slot.pal");
});

test("a glossary file: the head's [name] in bold, an entity's = and code symbols, a title, a domain's - name", async () => {
  const found = await tokens("source.pal", ["[Invoice] = @backend/billing/models::Invoice, @sso/schemas/org::OrgOut  # the bill", "   A bill issued to a customer.",
    "[finance] Finance and tax", "   Money the business earns.", "   - tax  # main"].join("\n"));
  assert.equal(scopeOf(found, 0, "["), "punctuation.definition.glossary.begin.pal");
  assert.equal(scopeOf(found, 0, "Invoice]"), undefined);
  assert.equal(scopeOf(found, 0, "Invoice"), "markup.bold.pal");
  assert.equal(scopeOf(found, 0, "="), "keyword.operator.assignment.pal");
  assert.equal(scopeOf(found, 0, "@backend/billing/models"), "entity.name.namespace.source.pal");
  assert.equal(scopeOf(found, 0, ","), "punctuation.separator.glossary.pal");
  assert.equal(scopeOf(found, 0, "OrgOut"), "entity.name.type.pal");
  assert.equal(scopeOf(found, 0, "the bill"), "comment.line.number-sign.pal");
  assert.equal(scopeOf(found, 2, "finance"), "markup.bold.pal");
  assert.equal(scopeOf(found, 2, "Finance and tax"), "string.unquoted.glossary.title.pal");
  assert.equal(scopeOf(found, 4, "-"), "punctuation.definition.list.glossary.pal");
  assert.equal(scopeOf(found, 4, "tax"), "entity.name.label.glossary.pal");
  assert.equal(scopeOf(found, 4, "main"), "comment.line.number-sign.pal");
});

test("a quote in a glossary description, or an unpaired one in a declaration, colours nothing after its line", async () => {
  const found = await tokens("source.pal", "[OrganizationMember] = @sso/models/organization_member::OrganizationMember\n   A person's membership and organization-scoped role.\n\n[Role] = @sso/models/role::Role  # the role\n   A client-facing role.\n\nclass Box\n  label = 'open\n  size: int = 10");
  assert.equal(scopeOf(found, 1, "A person's membership and organization-scoped role."), "string.unquoted.glossary.text.pal");
  assert.equal(scopeOf(found, 3, "["), "punctuation.definition.glossary.begin.pal");
  assert.equal(scopeOf(found, 3, "Role"), "markup.bold.pal");
  assert.equal(scopeOf(found, 3, "="), "keyword.operator.assignment.pal");
  assert.equal(scopeOf(found, 3, "the role"), "comment.line.number-sign.pal");
  assert.equal(scopeOf(found, 4, "A client-facing role."), "string.unquoted.glossary.text.pal");
  assert.equal(scopeOf(found, 6, "class"), "storage.type.class.pal");
  assert.equal(scopeOf(found, 7, "open"), "string.quoted.single.pal");
  assert.equal(scopeOf(found, 8, "size"), "variable.other.field.pal");
  assert.equal(scopeOf(found, 8, "10"), "constant.numeric.pal");
});
