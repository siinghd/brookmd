import { chromium } from "playwright";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Launch Playwright's own browser, or any chromium already in its cache. */
export function launchChromium() {
  return chromium.launch({ executablePath: chromiumPath() });
}

function chromiumPath() {
  if (existsSync(chromium.executablePath())) return undefined;
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  for (const dir of existsSync(cache) ? readdirSync(cache).sort().reverse() : []) {
    for (const bin of ["chrome-linux/chrome", "chrome-linux64/chrome", "chrome-linux/headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      if (dir.startsWith("chromium") && existsSync(path.join(cache, dir, bin))) return path.join(cache, dir, bin);
    }
  }
  throw new Error("no chromium found; run `npx playwright install chromium`");
}
