// Builds the stack's images and the CLI's bundle once before the journeys run (skip with
// YS_E2E_SKIP_BUILD=1), and the library that keeps Chromium from failing requests when Docker
// changes the machine's network interfaces (chromium/README.md).
import { execFileSync } from "node:child_process";
import { mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { NO_ROUTE_NETLINK } from "./chromium/library.ts";
import { compose } from "./tests/helpers/stack.ts";

function buildNoRouteNetlink(): void {
  if (process.platform !== "linux") return;
  // The loader's search path, which finds the library, is separated by colons and semicolons.
  if (/[:;]/.test(NO_ROUTE_NETLINK)) {
    console.warn("Chromium can still fail requests with net::ERR_NETWORK_CHANGED: this checkout's path has a colon or a semicolon in it, so the library that prevents it can't be loaded. See e2e/chromium/README.md.");
    return;
  }
  const source = fileURLToPath(new URL("chromium/no-route-netlink.c", import.meta.url));
  try {
    // Built under a name of this run's own and moved into place, so a browser never loads half a
    // file, even when two runs build at once.
    mkdirSync(dirname(NO_ROUTE_NETLINK), { recursive: true });
    const staging = `${NO_ROUTE_NETLINK}.${process.pid}.new`;
    execFileSync("cc", ["-shared", "-fPIC", "-O2", "-o", staging, source, "-ldl"], { stdio: "pipe" });
    renameSync(staging, NO_ROUTE_NETLINK);
  } catch (error) {
    console.warn(`Chromium can still fail requests with net::ERR_NETWORK_CHANGED: the library that prevents it wasn't built (${(error as Error).message.split("\n")[0]}). See e2e/chromium/README.md.`);
  }
}

export default async function globalSetup(): Promise<void> {
  buildNoRouteNetlink();
  if (process.env.YS_E2E_SKIP_BUILD === "1") return;
  execFileSync("npm", ["run", "build", "--workspace", "cli"], { cwd: new URL("..", import.meta.url), stdio: "inherit" });
  await compose(["build"], { timeout: 900_000 });
}
