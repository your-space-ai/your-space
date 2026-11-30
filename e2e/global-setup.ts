// Builds the stack's images and the CLI's bundle once before the journeys run (skip with
// YS_E2E_SKIP_BUILD=1), and the library that keeps Chromium from failing requests when Docker
// changes the machine's network interfaces (chromium/README.md).
import { execFileSync } from "node:child_process";
import { renameSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NO_ROUTE_NETLINK } from "./chromium/library.ts";
import { compose } from "./tests/helpers/stack.ts";

function buildNoRouteNetlink(): void {
  if (process.platform !== "linux") return;
  const source = fileURLToPath(new URL("chromium/no-route-netlink.c", import.meta.url));
  try {
    // Built beside its final name and moved into place, so a browser never loads half a file.
    execFileSync("cc", ["-shared", "-fPIC", "-O2", "-o", `${NO_ROUTE_NETLINK}.new`, source, "-ldl"], { stdio: "pipe" });
    renameSync(`${NO_ROUTE_NETLINK}.new`, NO_ROUTE_NETLINK);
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
