// Where the tests' setup builds the library that Chromium loads (README.md), per user, so two
// people on one machine don't share a file.
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

export const NO_ROUTE_NETLINK = join(tmpdir(), `ys-e2e-no-route-netlink-${userInfo().uid}.so`);
