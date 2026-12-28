// A one-time service, such as Plane's migration, runs again only when it should (2026-11-20): not on
// every apply, such as a change to the app's Caddy, while the app runs.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apply, finishedOnce, INSTALLATION, ownRole, type ServiceRun } from "../src/apps.ts";
import * as engineModule from "../src/engine.ts";
import type { CliResult, ContainerSummary } from "../src/engine.ts";

vi.mock("../src/engine.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/engine.ts")>()),
  engine: vi.fn(),
  engineJson: vi.fn(),
  engineInfo: vi.fn(),
  inspectImage: vi.fn(),
  pullImage: vi.fn(),
  docker: vi.fn(),
  listContainers: vi.fn(),
  connectNetwork: vi.fn(),
  disconnectNetwork: vi.fn(),
}));

describe("the one-time services an apply leaves as they are", () => {
  const restarts = { migrator: "on-failure", seed: "no", api: "unless-stopped", "ys-egress": "unless-stopped" };
  const hashes = { migrator: "h1", seed: "h2" };
  const api: ServiceRun = { service: "api", state: "running", hash: "h3" };
  const migrator: ServiceRun = { service: "migrator", state: "exited", exitCode: 0, hash: "h1" };

  it("are those that finished with exit code 0 and are unchanged, while the app runs", () => {
    expect(finishedOnce(restarts, [api, migrator, { service: "seed", state: "exited", exitCode: 0, hash: "h2" }], hashes)).toEqual(["migrator", "seed"]);
    expect(finishedOnce(restarts, [{ ...api, state: "restarting" }, migrator], hashes)).toEqual(["migrator"]);
  });

  it("count the running proxy as the app running, as before lookups, when the app's own service restarts only on failure", () => {
    const web: ServiceRun = { service: "web", state: "running", hash: "h5" };
    const egress: ServiceRun = { service: "ys-egress", state: "running", hash: "h6" };
    expect(finishedOnce({ migrator: "no", web: "on-failure:3", "ys-egress": "unless-stopped" }, [web, egress, migrator], hashes)).toEqual(["migrator"]);
  });

  it("leave out one whose image, command or settings changed, so Compose recreates and runs it", () => {
    expect(finishedOnce(restarts, [api, migrator], { migrator: "h9" })).toEqual([]);
    expect(finishedOnce(restarts, [api, { ...migrator, hash: undefined }], hashes)).toEqual([]);
  });

  it("leave out one that failed, is still running, or never ran", () => {
    expect(finishedOnce(restarts, [api, { ...migrator, exitCode: 1 }], hashes)).toEqual([]);
    expect(finishedOnce(restarts, [api, { ...migrator, exitCode: undefined }], hashes)).toEqual([]);
    expect(finishedOnce(restarts, [api, { ...migrator, state: "running", exitCode: undefined }], hashes)).toEqual([]);
    expect(finishedOnce(restarts, [api, { ...migrator, state: "created", exitCode: undefined }], hashes)).toEqual([]);
    expect(finishedOnce(restarts, [api], hashes)).toEqual([]);
  });

  it("are none when the app is stopped, since a service stopped with it looks finished too", () => {
    // A long-running service the file restarts only on failure exits 0 when it is stopped.
    expect(finishedOnce(restarts, [{ ...api, state: "exited", exitCode: 0 }, migrator], hashes)).toEqual([]);
    expect(finishedOnce(restarts, [migrator, { service: "seed", state: "exited", exitCode: 0, hash: "h2" }], hashes)).toEqual([]);
    // Only the file's own services count: a container of a service it no longer has doesn't.
    expect(finishedOnce(restarts, [{ service: "old", state: "running" }, migrator], hashes)).toEqual([]);
  });
});

describe("applying an app with a one-time service", () => {
  const spec = { project: "ys-tasks", app: "tasks", installation: INSTALLATION, compose: "services: {}", env: {}, interface: null };
  const resolved = {
    name: "ys-tasks",
    services: {
      migrator: { image: "busybox:1.37", deploy: { restart_policy: { condition: "on-failure" } } },
      api: { image: "busybox:1.37" },
    },
  };
  let containers: ContainerSummary[];
  let networks: { Name: string; IPAM: { Config: { Subnet: string }[] } }[];
  let up: string[] | undefined;
  let ups: string[];
  let file: { services: Record<string, { dns?: string[]; labels?: Record<string, string> }>; networks: Record<string, { ipam?: { config: { subnet: string }[] } }> };
  let refuseRange: number;
  let hashed: number;
  let hashedFile: string;

  function container(service: string, state: string, hash: string, exitCode = 0): ContainerSummary {
    return {
      Id: `${service}-id`,
      Names: [`/ys-tasks-${service}-1`],
      State: state,
      Status: state,
      Labels: { "com.docker.compose.project": "ys-tasks", "com.docker.compose.service": service, "com.docker.compose.config-hash": hash, exit: String(exitCode) },
    };
  }

  const inheritedPool = process.env.YS_LOOKUP_POOL;
  afterEach(() => {
    if (inheritedPool === undefined) delete process.env.YS_LOOKUP_POOL;
    else process.env.YS_LOOKUP_POOL = inheritedPool;
  });

  beforeEach(() => {
    delete process.env.YS_LOOKUP_POOL;
    up = undefined;
    ups = [];
    networks = [];
    refuseRange = 0;
    hashed = 0;
    hashedFile = "";
    vi.mocked(engineModule.engineInfo).mockResolvedValue({ reachable: true, arch: "arm64", connection: "unix:///var/run/docker.sock" });
    vi.mocked(engineModule.inspectImage).mockImplementation(async (ref) => ({ ref, registry: "docker.io", digest: "sha256:abc", platforms: [], runsHere: true }));
    vi.mocked(engineModule.engine).mockResolvedValue({ status: 200, body: "{}" });
    vi.mocked(engineModule.listContainers).mockImplementation(async (labels) => (labels.includes("com.docker.compose.project=ys-tasks") ? containers : []));
    vi.mocked(engineModule.engineJson).mockImplementation(async (_method, path) => {
      if (path === "/networks") return networks as never;
      const found = containers.find((c) => path === `/containers/${c.Id}/json`);
      if (!found) throw new Error(`unexpected ${path}`);
      return { State: { ExitCode: Number(found.Labels.exit) } } as never;
    });
    vi.mocked(engineModule.docker).mockImplementation(async (args): Promise<CliResult> => {
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
      if (args.includes("--variables")) return ok("{}");
      if (args.includes("--format")) return ok(JSON.stringify(resolved));
      if (args.includes("--hash")) {
        hashed += 1;
        hashedFile = args[args.indexOf("-f") + 1]!;
        expect(args.at(-1)).toBe("migrator");
        return ok("migrator h1\n");
      }
      if (args.includes("up")) {
        up = args.slice(args.indexOf("up"));
        file = JSON.parse(readFileSync(args[args.indexOf("-f") + 1]!, "utf8")) as typeof file;
        ups.push(file.networks.lookup!.ipam!.config[0]!.subnet);
        if (refuseRange > 0) {
          refuseRange -= 1;
          return { code: 1, stdout: "", stderr: "failed to create network ys-tasks_lookup: Error response from daemon: invalid pool request: Pool overlaps with other one on this address space" };
        }
        return ok("");
      }
      throw new Error(`unexpected docker ${args.join(" ")}`);
    });
  });

  it("doesn't take a running lookup service for a running app, so a stopped app starts every service", async () => {
    containers = [container("api", "exited", "h3"), container("ys-dns", "running", "h5"), container("migrator", "exited", "h1")];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
  });

  it("starts every other service, without the migration, when it finished and is unchanged", async () => {
    containers = [container("api", "running", "h3"), container("ys-egress", "running", "h4"), container("migrator", "exited", "h1")];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never", "--no-deps", "api", "ys-egress", "ys-dns"]);
    // Compose hashes the file without the lookup additions, which is what that container was made from.
    expect(hashedFile.endsWith("own.json")).toBe(true);
  });

  it("leaves a finished migration from before lookups existed finished, though the additions change its definition", async () => {
    // Its container has Compose's hash of the definition `adapt` built, and no label of Your Space's.
    containers = [container("api", "running", "h3"), container("ys-egress", "running", "h4"), container("migrator", "exited", "h1")];
    await apply(spec, () => {});
    expect(file.services.migrator!.dns).toEqual(["10.201.0.254"]);
    expect(up).toContain("--no-deps");
    expect(up).not.toContain("migrator");
  });

  it("goes by Compose's hash for a container from before lookups, even one whose own file set a label of that name", async () => {
    const legacy = container("migrator", "exited", "h1");
    legacy.Labels["ai.your-space.own-definition"] = "set-by-the-apps-own-file";
    containers = [container("api", "running", "h3"), legacy];
    await apply(spec, () => {});
    expect(up).not.toContain("migrator");
  });

  it("leaves a finished migration finished when only the lookup service's address changes, as after a pool change", async () => {
    await apply(spec, () => {});
    const label = file.services.migrator!.labels!["ai.your-space.own-definition"]!;
    // Compose's hash of the container no longer matches anything, because its DNS server changed.
    const labelled = container("migrator", "exited", "h-of-the-old-address");
    labelled.Labels["ai.your-space.own-definition"] = label;
    containers = [container("api", "running", "h3"), labelled];
    networks = [{ Name: "ys-other_lookup", IPAM: { Config: [{ Subnet: "10.201.0.0/24" }] } }];
    await apply(spec, () => {});
    expect(file.services.migrator!.dns).toEqual(["10.201.1.254"]);
    expect(up).not.toContain("migrator");
    // A real change to the migration's own definition still runs it again.
    labelled.Labels["ai.your-space.own-definition"] = "another-definition";
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
  });

  it("runs it again when it changed or failed", async () => {
    containers = [container("api", "running", "h3"), container("migrator", "exited", "h0")];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
    containers = [container("api", "running", "h3"), container("migrator", "exited", "h1", 1)];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
  });

  it("runs it when the app is installed or started again", async () => {
    containers = [];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
    containers = [container("api", "exited", "h3"), container("ys-egress", "exited", "h4"), container("migrator", "exited", "h1")];
    await apply(spec, () => {});
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
  });

  it("asks Compose for no hashes when the app has no finished one-time service", async () => {
    containers = [container("api", "running", "h3"), container("migrator", "running", "h1")];
    await apply(spec, () => {});
    expect(hashed).toBe(0);
    expect(up).toEqual(["up", "-d", "--remove-orphans", "--pull", "never"]);
  });
});

/** The labels Compose and Your Space put on this app's lookup network in this installation. */
const OWN_LOOKUP = { "com.docker.compose.project": "ys-tasks", "com.docker.compose.network": "lookup", "ai.your-space.installation": INSTALLATION };

describe("the range of an app's lookup network", () => {
  const spec = { project: "ys-tasks", app: "tasks", installation: INSTALLATION, compose: "services: {}", env: {}, interface: null };
  let networks: { Name: string; Id?: string; Labels?: Record<string, string>; IPAM: { Config: { Subnet: string }[] } | null }[];
  let subnets: string[];
  let names: string[];
  let refuse: number;
  let services: number;

  beforeEach(() => {
    networks = [];
    subnets = [];
    names = [];
    refuse = 0;
    services = 1;
    delete process.env.YS_LOOKUP_POOL;
    vi.mocked(engineModule.engineInfo).mockResolvedValue({ reachable: true, arch: "arm64", connection: "unix:///var/run/docker.sock" });
    vi.mocked(engineModule.inspectImage).mockImplementation(async (ref) => ({ ref, registry: "docker.io", digest: "sha256:abc", platforms: [], runsHere: true }));
    vi.mocked(engineModule.engine).mockResolvedValue({ status: 200, body: "{}" });
    vi.mocked(engineModule.listContainers).mockResolvedValue([]);
    vi.mocked(engineModule.engineJson).mockImplementation(async (_method, path) => {
      if (path === "/networks") return networks as never;
      throw new Error(`unexpected ${path}`);
    });
    vi.mocked(engineModule.docker).mockImplementation(async (args): Promise<CliResult> => {
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
      if (args.includes("--variables")) return ok("{}");
      if (args.includes("--format")) return ok(JSON.stringify({ name: "ys-tasks", services: Object.fromEntries(Array.from({ length: services }, (_, i) => [`s${i}`, { image: "busybox:1.37" }])) }));
      if (args.includes("up")) {
        const file = JSON.parse(readFileSync(args[args.indexOf("-f") + 1]!, "utf8")) as { networks: { lookup: { name: string; ipam: { config: { subnet: string }[] } } } };
        subnets.push(file.networks.lookup.ipam.config[0]!.subnet);
        names.push(file.networks.lookup.name);
        if (refuse > 0) {
          refuse -= 1;
          return { code: 1, stdout: "", stderr: "cannot create network (br-1): conflicts with network (br-2): networks have overlapping IPv4" };
        }
        return ok("");
      }
      throw new Error(`unexpected docker ${args.join(" ")}`);
    });
  });

  it("is the lowest range of the pool that no network Docker has is using", async () => {
    networks = [
      { Name: "bridge", IPAM: { Config: [{ Subnet: "172.17.0.0/16" }] } },
      { Name: "ys-notes_lookup", IPAM: { Config: [{ Subnet: "10.201.0.0/24" }] } },
      { Name: "someone-elses", IPAM: { Config: [{ Subnet: "10.201.1.128/25" }] } },
      { Name: "none", IPAM: null },
    ];
    await apply(spec, () => {});
    expect(subnets).toEqual(["10.201.2.0/24"]);
  });

  it("stays the same while the app's lookup network exists, so Compose never replaces it", async () => {
    networks = [{ Name: "ys-tasks_lookup_10.201.7.0-24", Id: "net-1", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.201.7.0/24" }] } }];
    await apply(spec, () => {});
    expect(subnets).toEqual(["10.201.7.0/24"]);
  });

  it("moves into the pool the owner set as a new network beside the old one, which goes once the app has started", async () => {
    networks = [{ Name: "ys-tasks_lookup_10.201.7.0-24", Id: "net-1", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.201.7.0/24" }] } }];
    process.env.YS_LOOKUP_POOL = "10.77.0.0/16";
    const calls: string[] = [];
    vi.mocked(engineModule.disconnectNetwork).mockImplementation(async (network, container) => void calls.push(`disconnect ${network} ${container}`));
    vi.mocked(engineModule.engine).mockImplementation(async (method, path) => {
      if (method === "DELETE") calls.push(`${method} ${path} after ${subnets.length} start`);
      return { status: 200, body: "{}" };
    });
    await apply(spec, () => {});
    expect(subnets).toEqual(["10.77.0.0/24"]);
    expect(names).toEqual(["ys-tasks_lookup_10.77.0.0-24"]);
    // Nothing is taken off the old network. It is removed by its ID, and only after the start.
    expect(calls).toEqual(["DELETE /networks/net-1 after 1 start"]);
  });

  it("keeps the old network when the start on the new range fails, so the app's running containers keep theirs", async () => {
    networks = [{ Name: "ys-tasks_lookup_10.201.7.0-24", Id: "net-1", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.201.7.0/24" }] } }];
    process.env.YS_LOOKUP_POOL = "10.77.0.0/23";
    const removed = vi.fn();
    vi.mocked(engineModule.engine).mockImplementation(async (method) => {
      if (method === "DELETE") removed();
      return { status: 200, body: "{}" };
    });
    // Another app takes each range of the small pool first, so the pool runs out during the move.
    refuse = 2;
    await expect(apply(spec, () => {})).rejects.toThrow("found no free address range for this app's lookups in 10.77.0.0/23");
    expect(subnets).toEqual(["10.77.0.0/24", "10.77.1.0/24"]);
    expect(removed).not.toHaveBeenCalled();
  });

  it("removes a network an earlier apply left behind, also when this apply keeps its range", async () => {
    const calls: string[] = [];
    vi.mocked(engineModule.engine).mockImplementation(async (method, path) => {
      if (method === "DELETE") calls.push(`${method} ${path}`);
      return { status: 200, body: "{}" };
    });
    networks = [
      { Name: "ys-tasks_lookup_10.201.7.0-24", Id: "net-1", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.201.7.0/24" }] } },
      { Name: "ys-tasks_lookup_10.77.0.0-24", Id: "net-old", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.77.0.0/24" }] } },
    ];
    await apply(spec, () => {});
    expect(subnets).toEqual(["10.201.7.0/24"]);
    expect(calls).toEqual(["DELETE /networks/net-old"]);
  });

  it("removes no network for a new app or one that keeps its range", async () => {
    const removed = vi.fn();
    vi.mocked(engineModule.engine).mockImplementation(async (method) => {
      if (method === "DELETE") removed();
      return { status: 200, body: "{}" };
    });
    await apply(spec, () => {});
    networks = [{ Name: "ys-tasks_lookup_10.201.7.0-24", Id: "net-1", Labels: OWN_LOOKUP, IPAM: { Config: [{ Subnet: "10.201.7.0/24" }] } }];
    await apply(spec, () => {});
    expect(removed).not.toHaveBeenCalled();
  });

  it("never takes another installation's network, or one someone else made, for the app's own", async () => {
    const removed = vi.fn();
    vi.mocked(engineModule.engine).mockImplementation(async (method) => {
      if (method === "DELETE") removed();
      return { status: 200, body: "{}" };
    });
    networks = [
      { Name: "ys-tasks_lookup_10.201.0.0-24", Id: "net-8", Labels: { ...OWN_LOOKUP, "ai.your-space.installation": "another-installation" }, IPAM: { Config: [{ Subnet: "10.201.0.0/24" }] } },
      { Name: "ys-tasks_lookup", Id: "net-9", Labels: { "com.docker.compose.project": "someone-elses" }, IPAM: { Config: [{ Subnet: "10.201.1.0/24" }] } },
    ];
    await apply(spec, () => {});
    // Their ranges are taken, like any network's, and neither is kept or removed.
    expect(subnets).toEqual(["10.201.2.0/24"]);
    expect(removed).not.toHaveBeenCalled();
  });

  it("is chosen again when another network took it first, and the app is told when none is left", async () => {
    refuse = 1;
    await apply(spec, () => {});
    expect(subnets).toEqual(["10.201.0.0/24", "10.201.1.0/24"]);
    subnets = [];
    refuse = 5;
    await expect(apply(spec, () => {})).rejects.toThrow("Starting the app failed");
    expect(subnets).toEqual(["10.201.0.0/24", "10.201.1.0/24", "10.201.2.0/24"]);
  });

  it("removes only an unstarted replacement for the app's Caddy before it starts the app", async () => {
    const container = (name: string, state: string, service: string): ContainerSummary => ({
      Id: `${name}-id`,
      Names: [`/${name}`],
      State: state,
      Status: state,
      Labels: { "com.docker.compose.project": "ys-tasks", "com.docker.compose.service": service },
    });
    vi.mocked(engineModule.listContainers).mockImplementation(async (labels) =>
      labels.includes("com.docker.compose.project=ys-tasks")
        ? [
            container("ys-tasks-ys-publish-1", "created", "ys-publish"),
            container("0123456789ab_ys-tasks-ys-publish-1", "created", "ys-publish"),
            container("ba9876543210_ys-tasks-ys-publish-1", "running", "ys-publish"),
            container("0123456789ab_ys-tasks-s0-1", "created", "s0"),
          ]
        : [],
    );
    const calls: string[] = [];
    vi.mocked(engineModule.engine).mockImplementation(async (method, path) => {
      if (method === "DELETE") calls.push(`${method} ${path} before ${subnets.length} start`);
      return { status: 200, body: "{}" };
    });
    await apply(spec, () => {});
    expect(calls).toEqual(["DELETE /containers/0123456789ab_ys-tasks-ys-publish-1-id before 0 start"]);
  });

  it("stops the apply before anything starts when the pool has no free range, or isn't a range", async () => {
    process.env.YS_LOOKUP_POOL = "10.77.5.0/24";
    networks = [{ Name: "taken", IPAM: { Config: [{ Subnet: "10.77.0.0/16" }] } }];
    await expect(apply(spec, () => {})).rejects.toThrow("found no free address range for this app's lookups in 10.77.5.0/24");
    process.env.YS_LOOKUP_POOL = "not-a-range";
    await expect(apply(spec, () => {})).rejects.toThrow("YS_LOOKUP_POOL is not-a-range");
    expect(subnets).toEqual([]);
  });

  it("stops the apply before anything starts when the app has more services than a range holds", async () => {
    services = 128;
    await expect(apply(spec, () => {})).rejects.toThrow("This app has 128 services, and the address range Your Space gives an app's lookups holds 127.");
    expect(subnets).toEqual([]);
  });
});

describe("the ranges of several apps applied at once", () => {
  type Network = { Name: string; Id: string; Labels: Record<string, string>; IPAM: { Config: { Subnet: string }[] } };
  const projects = Array.from({ length: 8 }, (_, i) => `ys-app${i}`);
  const specOf = (project: string) => ({ project, app: project.slice(3), installation: INSTALLATION, compose: "services: {}", env: {}, interface: null });
  const labelsOf = (project: string) => ({ "com.docker.compose.project": project, "com.docker.compose.network": "lookup", "ai.your-space.installation": INSTALLATION });
  const rangeOf = (project: string) => networks.find((n) => n.Labels["com.docker.compose.project"] === project)?.IPAM.Config[0]!.Subnet;
  let networks: Network[];
  let refusals: string[];
  let failStart: string | undefined;

  beforeEach(() => {
    networks = [];
    refusals = [];
    failStart = undefined;
    delete process.env.YS_LOOKUP_POOL;
    vi.mocked(engineModule.engineInfo).mockResolvedValue({ reachable: true, arch: "arm64", connection: "unix:///var/run/docker.sock" });
    vi.mocked(engineModule.inspectImage).mockImplementation(async (ref) => ({ ref, registry: "docker.io", digest: "sha256:abc", platforms: [], runsHere: true }));
    vi.mocked(engineModule.engine).mockResolvedValue({ status: 200, body: "{}" });
    vi.mocked(engineModule.listContainers).mockResolvedValue([]);
    vi.mocked(engineModule.engineJson).mockImplementation(async (_method, path) => {
      if (path === "/networks") return [...networks] as never;
      throw new Error(`unexpected ${path}`);
    });
    // The fake engine keeps its networks as Docker does. Its `up` creates the app's lookup network
    // unless it exists, and refuses a range another network holds.
    vi.mocked(engineModule.docker).mockImplementation(async (args): Promise<CliResult> => {
      const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
      const project = args[args.indexOf("-p") + 1]!;
      if (args.includes("--variables")) return ok("{}");
      if (args.includes("--format")) return ok(JSON.stringify({ name: project, services: { web: { image: "busybox:1.37" } } }));
      if (args.includes("up")) {
        const file = JSON.parse(readFileSync(args[args.indexOf("-f") + 1]!, "utf8")) as { networks: { lookup: { name: string; ipam: { config: { subnet: string }[] } } } };
        const { name, ipam } = file.networks.lookup;
        const subnet = ipam.config[0]!.subnet;
        // Compose takes a moment between reading the file and creating the network.
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (project === failStart) return { code: 1, stdout: "", stderr: "the image has no such command" };
        if (networks.some((n) => n.Name === name)) return ok("");
        if (networks.some((n) => n.IPAM.Config.some((c) => c.Subnet === subnet))) {
          refusals.push(`${project} ${subnet}`);
          return { code: 1, stdout: "", stderr: `failed to create network ${name}: Error response from daemon: invalid pool request: Pool overlaps with other one on this address space` };
        }
        networks.push({ Name: name, Id: `id-${name}`, Labels: labelsOf(project), IPAM: { Config: [{ Subnet: subnet }] } });
        return ok("");
      }
      throw new Error(`unexpected docker ${args.join(" ")}`);
    });
  });

  it("are all different, and Docker refuses none, as when an update renews every published app together", async () => {
    const results = await Promise.allSettled(projects.map((project) => apply(specOf(project), () => {})));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    // No apply reached Docker with a range another app had, because each got its own on the first try.
    expect(refusals).toEqual([]);
    expect(projects.map(rangeOf).sort()).toEqual(Array.from({ length: 8 }, (_, i) => `10.201.${i}.0/24`));
  });

  it("stay as they are for apps that have one, while the apps that have none take the next free ones", async () => {
    // An installation that already runs eight apps, with a ninth and a tenth that have no range yet.
    networks = projects.map((project, i) => ({ Name: `${project}_lookup_10.201.${i}.0-24`, Id: `net-${i}`, Labels: labelsOf(project), IPAM: { Config: [{ Subnet: `10.201.${i}.0/24` }] } }));
    const before = projects.map(rangeOf);
    const removed = vi.fn();
    vi.mocked(engineModule.engine).mockImplementation(async (method) => {
      if (method === "DELETE") removed();
      return { status: 200, body: "{}" };
    });
    await Promise.all([...projects, "ys-ninth", "ys-tenth"].map((project) => apply(specOf(project), () => {})));
    expect(projects.map(rangeOf)).toEqual(before);
    expect([rangeOf("ys-ninth"), rangeOf("ys-tenth")].sort()).toEqual(["10.201.8.0/24", "10.201.9.0/24"]);
    expect(refusals).toEqual([]);
    expect(removed).not.toHaveBeenCalled();
    expect(networks).toHaveLength(10);
  });

  it("are free again when the start they were chosen for fails", async () => {
    failStart = "ys-app0";
    await expect(apply(specOf("ys-app0"), () => {})).rejects.toThrow("Starting the app failed");
    failStart = undefined;
    await apply(specOf("ys-app1"), () => {});
    expect(rangeOf("ys-app1")).toBe("10.201.0.0/24");
  });

  it("are free again when the apply stops before the start, as when an image can't be downloaded", async () => {
    // The engine has none of the app's images, and the download of the first one fails.
    vi.mocked(engineModule.engine).mockImplementation(async (method, path) => (method === "GET" && path.startsWith("/images/") ? { status: 404, body: "{}" } : { status: 200, body: "{}" }));
    vi.mocked(engineModule.pullImage).mockRejectedValue(new Error("the registry can't be reached"));
    await expect(apply(specOf("ys-app0"), () => {})).rejects.toThrow("the registry can't be reached");
    vi.mocked(engineModule.engine).mockResolvedValue({ status: 200, body: "{}" });
    await apply(specOf("ys-app1"), () => {});
    expect(rangeOf("ys-app1")).toBe("10.201.0.0/24");
  });
});

describe("the role of a container in an app", () => {
  it("is the lookup service only for the service of that name, whatever label an app's file sets", () => {
    expect(ownRole({ "ai.your-space.role": "dns", "com.docker.compose.service": "ys-dns" })).toBe("dns");
    expect(ownRole({ "ai.your-space.role": "dns", "com.docker.compose.service": "web" })).toBe("app");
    expect(ownRole({ "ai.your-space.role": "egress", "com.docker.compose.service": "ys-egress" })).toBe("egress");
    expect(ownRole({ "com.docker.compose.service": "web" })).toBe("app");
    expect(ownRole({ "ai.your-space.role": "something", "com.docker.compose.service": "web" })).toBe("app");
  });
});
