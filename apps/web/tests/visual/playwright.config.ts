import { defineConfig } from "@playwright/test";

export default defineConfig({
  testMatch: "reader.spec.ts",
  outputDir: "../../.cache/visual-regression",
  snapshotPathTemplate: "{testDir}/baselines/{arg}{ext}",
  updateSnapshots: "none",
  workers: 1,
  use: {
    browserName: "chromium", deviceScaleFactor: 1, contextOptions: { reducedMotion: "reduce" },
    // Keep glyph edges independent of the host's RGB subpixel settings.
    launchOptions: { args: ["--disable-lcd-text"] },
    colorScheme: "light", locale: "zh-CN", timezoneId: "Asia/Shanghai",
    screenshot: "only-on-failure",
  },
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", threshold: 0.1, maxDiffPixels: 60 },
  },
});
