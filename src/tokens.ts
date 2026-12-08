/**
 * Semantic tokens from `pal-cli lsp serve`, decoded into the look the extension gives each
 * stage state. Kind colours come from the theme; the states a theme cannot draw
 * (opacity) are decorations.
 */
export interface Legend {
  tokenTypes: readonly string[];
  tokenModifiers: readonly string[];
}

export interface Token {
  line: number;
  character: number;
  length: number;
  type: string;
  modifiers: string[];
}

export type Look = "pending" | "declared" | "unresolved";
export const LOOKS: readonly Look[] = ["pending", "declared", "unresolved"];

export function decodeTokens(data: ArrayLike<number>, legend: Legend): Token[] {
  const tokens: Token[] = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const deltaLine = data[i]!;
    line += deltaLine;
    character = deltaLine === 0 ? character + data[i + 1]! : data[i + 1]!;
    const bits = data[i + 4]!;
    tokens.push({
      line,
      character,
      length: data[i + 2]!,
      type: legend.tokenTypes[data[i + 3]!] ?? "unknown",
      modifiers: legend.tokenModifiers.filter((_, index) => (bits & (1 << index)) !== 0),
    });
  }
  return tokens;
}

/** The tokens drawn as each look: pending dim, declared dim italic, unresolved underlined. */
export function looksOf(tokens: readonly Token[]): Record<Look, Token[]> {
  const looks: Record<Look, Token[]> = { pending: [], declared: [], unresolved: [] };
  for (const token of tokens) for (const look of LOOKS) if (token.modifiers.includes(look)) looks[look].push(token);
  return looks;
}
