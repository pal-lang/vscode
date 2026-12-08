/** The editor's own window captured with macOS's `screencapture`, for the scenes and the walk. */
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const WINDOW_OF = `ObjC.import("CoreGraphics");
function run(argv) {
  const all = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0)));
  const area = (w) => w.kCGWindowBounds.Width * w.kCGWindowBounds.Height;
  const mine = all.filter((w) => w.kCGWindowOwnerPID === Number(argv[0]) && w.kCGWindowLayer === 0).sort((a, b) => area(b) - area(a));
  return mine.length ? String(mine[0].kCGWindowNumber) : "";
}`;

export const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Only the editor's own window, so whatever else is on the screen stays out of the record.
export async function capture(dir: string, name: string): Promise<void> {
  await settle(1500);
  const window = execFileSync("osascript", ["-l", "JavaScript", "-e", WINDOW_OF, String(process.ppid)], { encoding: "utf8" }).trim();
  if (!window) throw new Error(`no window for the editor process ${process.ppid}`);
  execFileSync("screencapture", ["-x", "-o", `-l${window}`, join(dir, `${name}.png`)]);
}
