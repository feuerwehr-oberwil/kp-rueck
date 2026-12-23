// Playwright config of a matrix run: the frontend's own config, unchanged, plus
//   - the browser's time zone (P01_TZ), and
//   - the cell clock (P01_CLOCK_OFFSET_MS) through the Playwright clock API: every browser
//     context gets `context.clock.install({ time: real now + offset })` before its first page.
//     After `install` the page clock runs at the real pace, so it ticks across the edge.
// The spec files stay as they are: the clock is installed where a context is made. The config
// file is loaded in every worker process, so the wrapper below is in place before the worker's
// `browser` fixture launches Chromium.
//
// Not controlled: a spec that installs or pins its own clock afterwards (its own business),
// the browser's network stack (cookie expiry, HTTP cache: real clock), and the clock of the
// Playwright runner process itself (API helpers that call `Date.now()` in Node: real clock).
import { resolve } from "node:path";
import { chromium, defineConfig } from "@playwright/test";
import type { Browser, BrowserContextOptions, LaunchOptions } from "@playwright/test";
import base from "../../frontend/playwright.config";

const offsetMs = Number(process.env.P01_CLOCK_OFFSET_MS ?? "0");

if (offsetMs !== 0) {
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (options?: LaunchOptions): Promise<Browser> => {
    const browser = await launch(options);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (contextOptions?: BrowserContextOptions) => {
      const context = await newContext(contextOptions);
      await context.clock.install({ time: Date.now() + offsetMs });
      return context;
    };
    return browser;
  };
}

export default defineConfig({
  ...base,
  testDir: resolve(__dirname, "../../frontend/tests"),
  use: {
    ...base.use,
    ...(process.env.P01_TZ ? { timezoneId: process.env.P01_TZ } : {}),
  },
});
