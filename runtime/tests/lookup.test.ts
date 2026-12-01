// Approved host lookups (journey 020): the range of an app's lookup network, where the lookup
// service sits in it, and what the service answers.
import { describe, expect, it } from "vitest";
import { adapt, DNS_IMAGE, withLookups, type AppSpec } from "../src/adapter.ts";
import { DEFAULT_LOOKUP_POOL, inPool, lookupConfig, lookupLayout, lookupPool, mergeDenials, parseLookupDenials, pickRange } from "../src/lookup.ts";

describe("the pool lookup ranges come from", () => {
  it("is 10.201.0.0/16 unless the owner names another", () => {
    expect(lookupPool(undefined)).toBe(DEFAULT_LOOKUP_POOL);
    expect(lookupPool("  ")).toBe("10.201.0.0/16");
    expect(lookupPool("10.77.3.9/16")).toBe("10.77.0.0/16");
    expect(lookupPool("192.168.40.0/24")).toBe("192.168.40.0/24");
  });

  it("is refused, with what to set, when it isn't a range a /24 fits in", () => {
    for (const pool of ["10.201.0.0/25", "10.201.0.0", "fd00::/64", "300.1.1.0/16", "10.0.0.0/4", "lan"]) {
      expect(() => lookupPool(pool)).toThrow("Set it to a private range such as 10.201.0.0/16.");
    }
  });

  it("holds a range that lies wholly inside it", () => {
    expect(inPool("10.201.0.0/16", "10.201.7.0/24")).toBe(true);
    expect(inPool("10.201.0.0/16", "10.202.7.0/24")).toBe(false);
    expect(inPool("10.201.0.0/24", "10.201.0.0/16")).toBe(false);
    expect(inPool("10.201.0.0/16", "nonsense")).toBe(false);
  });
});

describe("the range an app's lookup network gets", () => {
  it("is the lowest /24 of the pool that overlaps nothing taken", () => {
    expect(pickRange("10.201.0.0/16", [])).toBe("10.201.0.0/24");
    expect(pickRange("10.201.0.0/16", ["10.201.0.0/24", "10.201.1.0/24", "172.17.0.0/16"])).toBe("10.201.2.0/24");
    // A smaller network inside a /24 takes all of it, and a larger one takes every /24 it covers.
    expect(pickRange("10.201.0.0/16", ["10.201.0.64/26"])).toBe("10.201.1.0/24");
    expect(pickRange("10.201.0.0/16", ["10.201.0.0/22"])).toBe("10.201.4.0/24");
    expect(pickRange("10.201.0.0/16", ["not a range", "fd00::/64"])).toBe("10.201.0.0/24");
  });

  it("is none when the pool is used up", () => {
    expect(pickRange("10.201.0.0/24", ["10.201.0.0/24"])).toBeUndefined();
    expect(pickRange("10.201.0.0/16", ["10.0.0.0/8"])).toBeUndefined();
  });

  it("gives the lookup service the last usable address and Docker the lower half", () => {
    expect(lookupLayout("10.201.7.0/24")).toEqual({ subnet: "10.201.7.0/24", handedOut: "10.201.7.0/25", resolver: "10.201.7.254", capacity: 127 });
    expect(lookupLayout("10.201.7.0/27")).toEqual({ subnet: "10.201.7.0/27", handedOut: "10.201.7.0/28", resolver: "10.201.7.30", capacity: 15 });
  });
});

describe("what the lookup service answers", () => {
  it("forwards address lookups of the approved hosts, answers their other lookups with nothing, and refuses every other name itself", () => {
    expect(lookupConfig(["api.example.com", "feeds.example.org"])).toBe(
      [
        ". {",
        "    view approved-addresses {",
        "        expr type() in ['A', 'AAAA'] && name() in ['api.example.com.', 'feeds.example.org.']",
        "    }",
        "    forward . /etc/resolv.conf",
        "}",
        ". {",
        "    view approved-other {",
        "        expr name() in ['api.example.com.', 'feeds.example.org.']",
        "    }",
        "    template ANY ANY {",
        "        rcode NOERROR",
        "    }",
        "}",
        ". {",
        '    log . "{type} {name} {rcode}"',
        "    template ANY ANY {",
        "        rcode NXDOMAIN",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("logs only in the block that refuses, so an answered lookup leaves no line", () => {
    const blocks = lookupConfig(["api.example.com"]).split("\n}\n");
    expect(blocks.map((block) => block.includes("log ."))).toEqual([false, false, true, false]);
  });

  it("refuses every name when no host is approved, and forwards nothing", () => {
    const config = lookupConfig([]);
    expect(config).toBe([". {", '    log . "{type} {name} {rcode}"', "    template ANY ANY {", "        rcode NXDOMAIN", "    }", "}", ""].join("\n"));
    expect(config).not.toContain("forward");
  });

  it("keeps a name that could change the file's meaning out of it", () => {
    const config = lookupConfig(["ok.example.com", "bad'] || true || name() in ['x", "space d.example.com", "UPPER.example.com"]);
    expect(config).toContain("name() in ['ok.example.com.']");
    expect(config).not.toContain("true");
    expect(config).not.toContain("space");
  });
});

describe("an app's file with lookups added", () => {
  const spec: AppSpec = { project: "ys-notes", app: "notes", installation: "your-space", compose: "", env: {}, interface: { service: "web", port: 8080 }, egress: ["API.example.com"] };
  const resolved = {
    services: {
      web: { image: "busybox:1.37", depends_on: { migrate: { condition: "service_completed_successfully" } } },
      migrate: { image: "busybox:1.37", restart: "no" },
    },
  };
  const base = adapt(spec, resolved).adapted!;
  const file = withLookups(base, spec, "10.201.7.0/24");
  type Service = { networks: Record<string, unknown>; dns?: string[]; dns_search?: string[]; depends_on: Record<string, unknown>; labels: Record<string, string>; [key: string]: unknown };
  const services = file.services as Record<string, Service>;
  const networks = file.networks as Record<string, Record<string, unknown>>;

  it("leaves the app's existing network exactly as it was", () => {
    expect(networks.app).toEqual((base.networks as Record<string, unknown>).app);
    expect(networks.egress).toEqual((base.networks as Record<string, unknown>).egress);
    expect(services.web!.networks.app).toEqual({ aliases: ["ys-notes-ui"] });
    expect(services["ys-egress"]).toEqual((base.services as Record<string, unknown>)["ys-egress"]);
  });

  it("adds a second network sealed the same way, with its range in the file", () => {
    expect(networks.lookup).toEqual({
      // The name carries the range, so another range is another network beside this one.
      name: "ys-notes_lookup_10.201.7.0-24",
      internal: true,
      driver: "bridge",
      driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" },
      labels: { "ai.your-space.installation": "your-space", "ai.your-space.app": "notes" },
      ipam: { config: [{ subnet: "10.201.7.0/24", ip_range: "10.201.7.0/25" }] },
    });
    expect((networks.app as { internal: boolean }).internal).toBe(true);
    expect((networks.app as { driver_opts: unknown }).driver_opts).toEqual(networks.lookup!.driver_opts);
  });

  it("puts the lookup service at a fixed address on it, and on the egress network, but not on the app's", () => {
    const dns = services["ys-dns"]!;
    expect(dns.image).toBe(DNS_IMAGE);
    expect(dns.networks).toEqual({ lookup: { ipv4_address: "10.201.7.254" }, egress: {} });
    expect(dns.user).toBe("65532:65532");
    expect(dns.cap_drop).toEqual(["ALL"]);
    expect(dns.cap_add).toEqual(["NET_BIND_SERVICE"]);
    expect(dns.security_opt).toEqual(["no-new-privileges:true"]);
    expect(dns.mem_limit).toBe(32 * 1024 * 1024);
    expect(dns.cpus).toBe(0.1);
    expect(dns.restart).toBe("unless-stopped");
    expect(dns.labels["ai.your-space.role"]).toBe("dns");
    // A capped log of at least two files, which Docker's local driver needs.
    expect(dns.logging).toEqual({ driver: "local", options: { "max-size": "1m", "max-file": "2" } });
    expect((file.configs as { dns: { content: string } }).dns.content).toContain("name() in ['api.example.com.']");
  });

  it("gives every service of the app the network, the lookup service as its DNS server and no search domains", () => {
    for (const name of ["web", "migrate"]) {
      expect(services[name]!.networks.lookup).toEqual({});
      expect(services[name]!.dns).toEqual(["10.201.7.254"]);
      expect(services[name]!.dns_search).toEqual(["."]);
      expect(services[name]!.depends_on["ys-dns"]).toEqual({ condition: "service_started", required: true });
      expect(services[name]!.depends_on["ys-egress"]).toEqual({ condition: "service_healthy", required: true });
    }
    expect(services.web!.depends_on.migrate).toEqual({ condition: "service_completed_successfully" });
  });

  it("names the network after its range, so a move to another pool never replaces a network in use", () => {
    const moved = withLookups(base, spec, "10.77.0.0/24").networks as Record<string, { name: string }>;
    expect(moved.lookup!.name).toBe("ys-notes_lookup_10.77.0.0-24");
  });

  it("recreates the lookup service when the approved hosts change, and only then", () => {
    const label = (hosts: string[], range = "10.201.7.0/24") =>
      (withLookups(base, { ...spec, egress: hosts }, range).services as Record<string, Service>)["ys-dns"]!.labels["ai.your-space.dns-config"];
    expect(label(["a.example.com"])).not.toBe(label(["b.example.com"]));
    expect(label(["a.example.com", "A.example.com"])).toBe(label(["a.example.com"]));
  });

  it("labels a one-time service with its definition without the additions, whatever the range", () => {
    const label = services.migrate!.labels["ai.your-space.own-definition"];
    expect(label).toMatch(/^[0-9a-f]{32}$/);
    expect(services.web!.labels["ai.your-space.own-definition"]).toBeUndefined();
    const moved = withLookups(base, spec, "10.77.0.0/24").services as Record<string, Service>;
    expect(moved.migrate!.dns).toEqual(["10.77.0.254"]);
    expect(moved.migrate!.labels["ai.your-space.own-definition"]).toBe(label);
    const changed = withLookups(adapt(spec, { services: { ...resolved.services, migrate: { image: "busybox:1.37", restart: "no", command: ["true"] } } }).adapted!, spec, "10.201.7.0/24");
    expect((changed.services as Record<string, Service>).migrate!.labels["ai.your-space.own-definition"]).not.toBe(label);
  });

  it("reserves the lookup service's name and reports the service in the review", () => {
    expect(adapt(spec, { services: { "ys-dns": { image: "busybox" } } }).refusals.map((r) => r.service)).toContain("ys-dns");
    expect(adapt(spec, resolved).adaptations.map((a) => `${a.service}: ${a.kind}`)).toContain("ys-dns: added");
  });
});

describe("the hosts the lookup service refused", () => {
  const log = [
    "CoreDNS-1.15.0",
    "2026-11-30T19:59:13.000000001Z [INFO] A feeds.example.com. NXDOMAIN",
    "2026-11-30T19:59:13.000000002Z [INFO] AAAA feeds.example.com. NXDOMAIN",
    "2026-11-30T20:05:00.000000000Z [INFO] A Feeds.Example.com. NXDOMAIN",
    "2026-11-30T20:06:00.000000000Z [INFO] AAAA v6only.example.org. NXDOMAIN",
    "2026-11-30T20:06:30.000000000Z [INFO] A mostly6.example.org. NXDOMAIN",
    "2026-11-30T20:06:31.000000000Z [INFO] AAAA mostly6.example.org. NXDOMAIN",
    "2026-11-30T20:06:32.000000000Z [INFO] AAAA mostly6.example.org. NXDOMAIN",
    "2026-11-30T20:07:00.000000000Z [INFO] PTR 1.0.0.127.in-addr.arpa. NXDOMAIN",
    "2026-11-30T20:08:00.000000000Z [INFO] TXT made-up.example.net. NXDOMAIN",
    "2026-11-30T20:09:00.000000000Z [INFO] A bad'name.example.com. NXDOMAIN",
    "not-a-time [INFO] A other.example.com. NXDOMAIN",
    "2026-11-30T20:10:00.000000000Z [INFO] A answered.example.com. NOERROR",
    "",
  ].join("\n");

  it("are the names asked for an address, counted once for each lookup", () => {
    expect(parseLookupDenials(log)).toEqual([
      { host: "feeds.example.com", attempts: 2, lastSeen: "2026-11-30T20:05:00.000Z" },
      { host: "v6only.example.org", attempts: 1, lastSeen: "2026-11-30T20:06:00.000Z" },
      { host: "mostly6.example.org", attempts: 2, lastSeen: "2026-11-30T20:06:32.000Z" },
    ]);
    expect(parseLookupDenials("")).toEqual([]);
  });

  it("join the proxy's refusals, so a host tried both ways is one request", () => {
    const proxied = [
      { host: "feeds.example.com", attempts: 3, lastSeen: "2026-11-30T21:00:00.000Z" },
      { host: "cdn.example.com", attempts: 1, lastSeen: "2026-11-30T19:00:00.000Z" },
    ];
    expect(mergeDenials(proxied, parseLookupDenials(log))).toEqual([
      { host: "feeds.example.com", attempts: 5, lastSeen: "2026-11-30T21:00:00.000Z" },
      { host: "cdn.example.com", attempts: 1, lastSeen: "2026-11-30T19:00:00.000Z" },
      { host: "v6only.example.org", attempts: 1, lastSeen: "2026-11-30T20:06:00.000Z" },
      { host: "mostly6.example.org", attempts: 2, lastSeen: "2026-11-30T20:06:32.000Z" },
    ]);
  });
});
