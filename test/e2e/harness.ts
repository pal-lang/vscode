/** A minimal sequential test runner for the extension host, where `node --test` cannot run. */
const tests: { name: string; fn: () => Promise<void> }[] = [];

export function test(name: string, fn: () => Promise<void>): void {
  tests.push({ name, fn });
}

/** Runs every registered test in order; rejects when any failed, which fails the VS Code run. */
export async function runAll(timeoutMs = 60_000): Promise<void> {
  const failed: string[] = [];
  // PAL_TESTS=<words>: only the tests whose names hold them (while working on one feature).
  const only = process.env.PAL_TESTS;
  for (const { name, fn } of only ? tests.filter((one) => one.name.includes(only)) : tests) {
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([fn(), new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs)))]);
      console.log(`✔ ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      failed.push(name);
      console.error(`✖ ${name}\n${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  const ran = only ? tests.filter((one) => one.name.includes(only)).length : tests.length;
  console.log(`ℹ tests ${ran}\nℹ pass ${ran - failed.length}\nℹ fail ${failed.length}`);
  if (failed.length) throw new Error(`${failed.length} of ${ran} extension tests failed`);
}

/** Polls `probe` until it returns something other than `undefined`, `null` or `false`. */
export async function until<T>(probe: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== undefined && value !== null && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
