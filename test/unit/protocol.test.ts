import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_PROTOCOL, fit, identities, mismatchMessage } from "../../src/protocol.js";

const server = (protocol: unknown) => ({ hoverProvider: true, experimental: { pal: { protocol } } });

test("the extension and pal-cli fit only on the same protocol number, and say which side is older", () => {
  assert.equal(EXPECTED_PROTOCOL, 7);
  assert.deepEqual(fit(server(EXPECTED_PROTOCOL)), { ok: true });
  assert.deepEqual(fit(server(EXPECTED_PROTOCOL - 1)), { ok: false, side: "cli-older" });
  assert.deepEqual(fit(server(EXPECTED_PROTOCOL + 1)), { ok: false, side: "extension-older" });
  for (const absent of [{ hoverProvider: true }, { experimental: {} }, { experimental: { pal: {} } }, undefined, null]) {
    assert.deepEqual(fit(absent), { ok: false, side: "cli-unknown" }, JSON.stringify(absent));
  }
  for (const odd of ["1", NaN, null, { n: 1 }]) assert.deepEqual(fit(server(odd)), { ok: false, side: "cli-unknown" }, String(odd));
});

test("a mismatch names the older side and its one fix; the output names both identities", () => {
  assert.equal(mismatchMessage("cli-older", "/usr/local/bin/pal-cli", "0.0.0 caade0ad3678"),
    "This PAL extension is newer than the pal-cli it started (/usr/local/bin/pal-cli, 0.0.0 caade0ad3678). Update pal-cli, or set pal.cliPath.");
  assert.equal(mismatchMessage("cli-unknown", "pal-cli", undefined),
    "This PAL extension is newer than the pal-cli it started (pal-cli, an older build). Update pal-cli, or set pal.cliPath.");
  assert.equal(mismatchMessage("extension-older", "pal-cli", "0.0.1 abc"), "pal-cli is newer than this PAL extension. Install the extension from the same build.");
  assert.deepEqual(identities("0.0.0", "pal-cli", "0.0.0 caade0ad3678", server(1)), ["PAL extension 0.0.0, protocol 7", "pal-cli pal-cli, 0.0.0 caade0ad3678, protocol 1"]);
  assert.deepEqual(identities("0.0.0", "/x/pal-cli", undefined, {}), ["PAL extension 0.0.0, protocol 7", "pal-cli /x/pal-cli, no version given, protocol none"]);
});
