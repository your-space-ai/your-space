import { defineConfig, devices } from "@playwright/test";
import { createArgosReporterOptions } from "@argos-ci/playwright/reporter";
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { NO_ROUTE_NETLINK } from "./chromium/library.ts";

// The stack runs this machine's setup at http://space.localhost; YS_PORT moves it when port 80 is
// taken. Browsers resolve *.localhost themselves (RFC 6761).
const baseURL = process.env.YS_PORT ? `http://space.localhost:${process.env.YS_PORT}` : "http://space.localhost";
const evidence = process.env.YS_E2E_EVIDENCE === "1";

/**
 * The environment that makes the loader load a library into a program. LD_PRELOAD takes names
 * separated by spaces or colons, with no way to quote one, so a path with a space in it would be
 * read as two. The library is named alone and its folder goes on the loader's search path, which
 * is separated by colons only.
 */
function preload(library: string): Record<string, string> {
  const folder = dirname(library);
  const others = process.env.LD_LIBRARY_PATH;
  return { LD_PRELOAD: basename(library), LD_LIBRARY_PATH: others ? `${folder}:${others}` : folder };
}

// The journeys run one at a time against a single Compose stack, which each spec resets. CI runs
// several machines at once, each with its own stack and its share of the spec files.
export default defineConfig({
  testDir: "./tests",
  // Shared reports need test results and screenshots, not private commit metadata or diffs.
  captureGitInfo: { commit: false, diff: false },
  globalSetup: "./global-setup.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [
    ["list"],
    ["html", { open: "never" }],
    // On CircleCI, each test's name, result and duration, from which it shares the spec files out
    // among its machines by how long they take.
    ...(process.env.CIRCLECI ? [["junit", { outputFile: "test-results/junit.xml" }] as const] : []),
    // Uploads each story screenshot to Argos only from the Browser tests workflow's Chromium
    // runners on x86_64, which set YS_ARGOS_UPLOAD, so Argos compares one environment's renderings.
    // GitHub's OIDC token authenticates it.
    ["@argos-ci/playwright/reporter", createArgosReporterOptions({ uploadToArgos: process.env.YS_ARGOS_UPLOAD === "1" })],
  ],
  use: {
    baseURL,
    viewport: { width: 1280, height: 720 },
    // Off: recording a trace adds work around every action and can hide timing races in the app.
    // A failed test's screenshot and error context (error-context.md) are kept, and CI
    // stores them.
    trace: "off",
    screenshot: "only-on-failure",
    // A local evidence run can record video. Hosted checks report results in the job log.
    video: evidence ? { mode: "on", size: { width: 1280, height: 720 } } : "off",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 720 },
        // Same text rendering on every machine, so screenshots don't differ by font smoothing.
        launchOptions: {
          args: ["--disable-lcd-text", "--font-render-hinting=none"],
          // Docker changes the machine's network interfaces all through the journeys, and Chromium
          // fails waiting requests when one changes. The library the setup built keeps Chromium
          // from hearing of it (chromium/README.md). The tests read this once the setup has run.
          ...(existsSync(NO_ROUTE_NETLINK) ? { env: { ...(process.env as Record<string, string>), ...preload(NO_ROUTE_NETLINK) } } : {}),
        },
      },
    },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1280, height: 720 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 720 } } },
  ],
});
