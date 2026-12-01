// Approved host lookups (journey 020): the address range of an app's lookup network and what the
// app's lookup service answers. Pure functions, so the rules are tested without Docker.
//
// Why a second network. An app looks names up through `ys-dns`, and Docker takes a DNS server as an
// address and not a name, so `ys-dns` needs an address that survives its own recreation and a restart
// of the engine. Each app therefore gets a second sealed network, `lookup`, whose range Your Space
// sets in the app's Compose file, with `ys-dns` at a fixed address in it. Two other ways were set
// aside. A fixed address inside the range Docker picked for the app's existing network is allowed only
// from Docker Engine 29.0.4 and refused on 28.3.3, which Your Space supports, and the Compose
// specification asks for a range in the file. Setting the range on the existing network makes Compose
// replace that network, which stops the app and can't be done while Your Space's Caddy is attached.
// The decision and its alternatives are recorded under "Approved host lookups" in
// docs/architecture/decisions.md.

/**
 * The pool Your Space takes lookup ranges from unless the owner names another (`YS_LOOKUP_POOL`).
 * It is private address space outside Docker's own default pools, and it holds 256 apps.
 */
export const DEFAULT_LOOKUP_POOL = "10.201.0.0/16";

/**
 * Each app's lookup network is a /24. One size for every app keeps the choice of a range simple, and
 * every container of the app needs an address there, so a smaller range would turn away apps with
 * many services.
 */
const RANGE_PREFIX = 24;

/** An IPv4 range: its first address as a number, and its prefix length. */
interface Range {
  base: number;
  prefix: number;
}

function parse(cidr: string): Range | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!match) return undefined;
  const octets = match.slice(1, 5).map(Number);
  const prefix = Number(match[5]);
  if (octets.some((o) => o > 255) || prefix > 32) return undefined;
  const address = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
  const size = 2 ** (32 - prefix);
  // A range starts on its own boundary, so 10.201.0.5/24 is read as 10.201.0.0/24.
  return { base: Math.floor(address / size) * size, prefix };
}

function format(address: number): string {
  return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join(".");
}

const size = (range: Range) => 2 ** (32 - range.prefix);
const overlap = (a: Range, b: Range) => a.base < b.base + size(b) && b.base < a.base + size(a);

/** Thrown for a pool the owner set that Your Space can't use, with words for the owner. */
export class LookupPoolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LookupPoolError";
  }
}

/** The pool to take ranges from: the owner's setting, or the default when it is empty. */
export function lookupPool(setting: string | undefined): string {
  const pool = setting?.trim() ? setting.trim() : DEFAULT_LOOKUP_POOL;
  const range = parse(pool);
  if (!range || range.prefix > RANGE_PREFIX || range.prefix < 8) {
    throw new LookupPoolError(`YS_LOOKUP_POOL is ${pool}, which isn't an IPv4 range Your Space can take a /${RANGE_PREFIX} from. Set it to a private range such as ${DEFAULT_LOOKUP_POOL}.`);
  }
  return `${format(range.base)}/${range.prefix}`;
}

/** Whether a range lies inside the pool, so an app keeps it. */
export function inPool(pool: string, range: string): boolean {
  const outer = parse(pool);
  const inner = parse(range);
  if (!outer || !inner) return false;
  return inner.prefix >= outer.prefix && inner.base >= outer.base && inner.base + size(inner) <= outer.base + size(outer);
}

/**
 * The lowest /24 of the pool that overlaps none of the ranges already taken, or undefined when the
 * pool has none left. `taken` holds the range of every network Docker has, so a new app never shares
 * a range with another app or with any other network on the engine. It can't hold the machine's own
 * LAN or VPN, which the runtime has no network to see. That overlap doesn't disturb the machine,
 * because a sealed network in Docker's isolated gateway mode puts no address and no route on it.
 */
export function pickRange(pool: string, taken: string[]): string | undefined {
  const outer = parse(pool);
  if (!outer) return undefined;
  const used = taken.map(parse).filter((r): r is Range => r !== undefined);
  const step = 2 ** (32 - RANGE_PREFIX);
  for (let base = outer.base; base + step <= outer.base + size(outer); base += step) {
    const candidate = { base, prefix: RANGE_PREFIX };
    if (!used.some((r) => overlap(r, candidate))) return `${format(base)}/${RANGE_PREFIX}`;
  }
  return undefined;
}

/**
 * Where everything sits inside an app's lookup range. `ys-dns` takes the last usable address, and
 * Docker hands the app's own containers addresses from the lower half only, so no container can take
 * the lookup service's address before it starts. Home Assistant Supervisor reserves half of its
 * network for its own services in the same way.
 */
export interface LookupLayout {
  /** The whole range, written into the Compose file as the network's subnet. */
  subnet: string;
  /** The half Docker hands out to the app's containers (`ip_range`). */
  handedOut: string;
  /** The lookup service's fixed address, which every app service uses as its DNS server. */
  resolver: string;
  /** How many of the app's containers the handed-out half holds. */
  capacity: number;
}

export function lookupLayout(range: string): LookupLayout {
  const parsed = parse(range);
  if (!parsed || parsed.prefix > 29) throw new LookupPoolError(`${range} is too small a range for an app's lookups.`);
  const half = size(parsed) / 2;
  return {
    subnet: `${format(parsed.base)}/${parsed.prefix}`,
    handedOut: `${format(parsed.base)}/${parsed.prefix + 1}`,
    // The last address of a range is its broadcast address, so the one before it is the last usable.
    resolver: format(parsed.base + size(parsed) - 2),
    // Docker keeps the first address of the half back, as it does on any network.
    capacity: half - 1,
  };
}

/** A host name of letters, digits, hyphens and dots, which is all an approved host can be. */
const HOST_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * The lookup service's configuration, a CoreDNS Corefile, for an app's approved hosts. It has three
 * server blocks for every name. The first forwards address lookups of the approved names to the
 * machine's resolver and returns the answer unchanged. The second answers any other kind of lookup
 * of those names with nothing, so the name carries no data upstream. The third answers every other
 * name "no such name" itself and never forwards it, which is what stops an app from carrying data
 * out through lookups. Names are matched exactly, in any letter case, and each has passed the
 * server's host name check, so none can change the file's meaning.
 */
export function lookupConfig(approved: string[]): string {
  // The server checks each host before it approves it. This check is the file's own guard, so a name
  // with a quote or a space can never reach the Corefile whatever the runtime is sent.
  const hosts = approved.filter((host) => HOST_NAME.test(host));
  const names = hosts.map((host) => `'${host}.'`).join(", ");
  const blocks: string[] = [];
  if (hosts.length > 0) {
    blocks.push(
      [". {", "    view approved-addresses {", `        expr type() in ['A', 'AAAA'] && name() in [${names}]`, "    }", "    forward . /etc/resolv.conf", "}"].join("\n"),
      [". {", "    view approved-other {", `        expr name() in [${names}]`, "    }", "    template ANY ANY {", "        rcode NOERROR", "    }", "}"].join("\n"),
    );
  }
  blocks.push([". {", "    template ANY ANY {", "        rcode NXDOMAIN", "    }", "}"].join("\n"));
  return `${blocks.join("\n")}\n`;
}
