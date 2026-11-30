// Where the tests' setup builds the library that Chromium loads (README.md): in this checkout, which
// only its owner writes to, not in a folder that other accounts on the machine share.
import { fileURLToPath } from "node:url";

export const NO_ROUTE_NETLINK = fileURLToPath(new URL(".build/no-route-netlink.so", import.meta.url));
