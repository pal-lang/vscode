/**
 * Whether this extension and the `pal-cli` it started fit. The server names one protocol number in its
 * `initialize` result (`capabilities.experimental.pal.protocol`); this extension holds the number it was built
 * for. Equal: the views load. Different or absent: no view shows data, and the developer is told which side is
 * older and the one thing that fixes it. No `vscode` here, so it is tested under plain Node.
 */

/** The protocol this extension was built for: bump it with the CLI's `PAL_PROTOCOL`. */
export const EXPECTED_PROTOCOL = 7;

export type Side = "cli-older" | "extension-older" | "cli-unknown";
export type Fit = { ok: true } | { ok: false; side: Side };

/** Compares the server's capabilities (the `initialize` result's `capabilities`) with this extension's number. */
export function fit(server: unknown): Fit {
  const experimental = (server as { experimental?: unknown } | null | undefined)?.experimental;
  const protocol = (experimental as { pal?: { protocol?: unknown } } | null | undefined)?.pal?.protocol;
  if (typeof protocol !== "number" || !Number.isFinite(protocol)) return { ok: false, side: "cli-unknown" };
  if (protocol === EXPECTED_PROTOCOL) return { ok: true };
  return { ok: false, side: protocol < EXPECTED_PROTOCOL ? "cli-older" : "extension-older" };
}

/** What the developer is told when the two do not fit: the older side and the fix. */
export function mismatchMessage(side: Side, cli: string, serverVersion: string | undefined): string {
  if (side === "extension-older") return "pal-cli is newer than this PAL extension. Install the extension from the same build.";
  return `This PAL extension is newer than the pal-cli it started (${cli}, ${serverVersion?.trim() || "an older build"}). Update pal-cli, or set pal.cliPath.`;
}

/** The two identities, for the PAL output channel at start. */
export function identities(extensionVersion: string, cli: string, serverVersion: string | undefined, server: unknown): string[] {
  const experimental = (server as { experimental?: { pal?: { protocol?: unknown } } } | null | undefined)?.experimental;
  const protocol = experimental?.pal?.protocol;
  return [
    `PAL extension ${extensionVersion}, protocol ${EXPECTED_PROTOCOL}`,
    `pal-cli ${cli}, ${serverVersion?.trim() || "no version given"}, protocol ${protocol === undefined ? "none" : String(protocol)}`,
  ];
}
