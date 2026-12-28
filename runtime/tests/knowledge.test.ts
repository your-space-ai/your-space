// Knowledge bases (journey 014) are volumes Your Space owns. These tests cover creating one, and
// that an app's file can't name one and that deleting an app's data never deletes one. The engine is
// a fake that applies the label filters it is sent, as Docker does.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adapt, KNOWLEDGE_PREFIX, knowledgeLabels, knowledgeVolume, type AppSpec } from "../src/adapter.ts";
import { anonymousVolumes, createKnowledge, deleteKnowledge, deleteVolumes, INSTALLATION, isKnowledge, knowledgeInit, SpecError, validateKnowledgeName, validateSpec } from "../src/apps.ts";
import { ensureSyncService, removeSyncState, syncProject, syncStateVolume, syncWorker } from "../src/sync.ts";
import * as engineModule from "../src/engine.ts";
import type { ContainerSummary } from "../src/engine.ts";

vi.mock("../src/engine.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/engine.ts")>()),
  engine: vi.fn(),
  engineJson: vi.fn(),
  listContainers: vi.fn(),
  docker: vi.fn(),
  engineInfo: vi.fn(),
  inspectImage: vi.fn(),
  connectNetwork: vi.fn(),
}));


const spec: AppSpec = {
  project: "ys-reader",
  app: "reader",
  installation: "your-space",
  compose: "",
  env: {},
  pins: { "ubuntu/squid:latest": "sha256:ddd" },
  interface: { service: "web", port: 3000 },
};

type Json = Record<string, unknown>;

describe("an app's file", () => {
  it("can't name a knowledge base's volume, as a name, a key, an external volume or a mount's source", () => {
    const volume = knowledgeVolume("your-space", "notes");
    const cases: Json[] = [
      // The file names it as a volume's name, so Compose would use the existing one.
      { services: { web: { image: "busybox", volumes: [{ type: "volume", source: "data", target: "/data" }] } }, volumes: { data: { name: volume } } },
      // The file names it as a volume's key.
      { services: { web: { image: "busybox", volumes: [{ type: "volume", source: volume, target: "/data" }] } }, volumes: { [volume]: {} } },
      // The file names it as an external volume.
      { services: { web: { image: "busybox", volumes: [{ type: "volume", source: "data", target: "/data" }] } }, volumes: { data: { external: true, name: volume } } },
    ];
    for (const file of cases) {
      const result = adapt(spec, file);
      expect(result.adapted, JSON.stringify(file)).toBeNull();
      expect(result.refusals.some((r) => r.reason.includes("knowledge base")), JSON.stringify(file)).toBe(true);
    }
  });
});


const FILE: Json = {
  services: {
    web: { image: "busybox", volumes: [{ type: "volume", source: "data", target: "/data" }] },
    worker: { image: "busybox" },
    other: { image: "busybox" },
  },
  volumes: { data: {} },
};
const WEB = { service: "web", path: "/knowledge" };
const WORKER = { service: "worker", path: "/data/knowledge" };
const mountsOf = (adapted: Json | null, service: string) => (((adapted!.services as Record<string, Json>)[service]!.volumes as Json[] | undefined) ?? []).filter((v) => String(v.source).startsWith(KNOWLEDGE_PREFIX));

describe("mounting knowledge bases", () => {
  it("leaves the file as it was for an app given none", () => {
    const plain = adapt(spec, FILE);
    expect(adapt({ ...spec, knowledge: null }, FILE)).toEqual(plain);
    // An app whose kit asks for knowledge and has none yet is checked this way in the review.
    expect(adapt({ ...spec, knowledge: { mounts: [WEB, WORKER], bases: [] } }, FILE)).toEqual(plain);
  });

  it("mounts each one at <path>/<name> in every listed service and in no other, from Your Space's own volumes", () => {
    const result = adapt({ ...spec, knowledge: { mounts: [WEB, WORKER], bases: ["course-notes", "recipes"] } }, FILE);
    expect(result.refusals).toEqual([]);
    const volume = (name: string) => knowledgeVolume("your-space", name);
    expect(mountsOf(result.adapted, "web")).toEqual([
      { type: "volume", source: volume("course-notes"), target: "/knowledge/course-notes", volume: { nocopy: true } },
      { type: "volume", source: volume("recipes"), target: "/knowledge/recipes", volume: { nocopy: true } },
    ]);
    expect(mountsOf(result.adapted, "worker").map((m) => m.target)).toEqual(["/data/knowledge/course-notes", "/data/knowledge/recipes"]);
    expect(mountsOf(result.adapted, "other")).toEqual([]);
    // Compose uses the volumes as they are and never makes or removes them.
    const volumes = result.adapted!.volumes as Record<string, Json>;
    expect(volumes[volume("recipes")]).toEqual({ external: true, name: volume("recipes") });
    expect(result.adaptations.filter((a) => a.detail.includes("knowledge bases")).map((a) => a.service)).toEqual(["web", "worker"]);
  });

  it("refuses a listed service the file doesn't have, and one of Your Space's own", () => {
    for (const service of ["missing", "ys-egress", "ys-publish", "ys-dns"]) {
      const result = adapt({ ...spec, knowledge: { mounts: [{ service, path: "/knowledge" }], bases: [] } }, FILE);
      expect(result.adapted, service).toBeNull();
      expect(result.refusals.map((r) => [r.service, r.setting]), service).toEqual([[service, "knowledge"]]);
    }
  });

  it("refuses a file that mounts anything of its own at or inside a listed service's path", () => {
    const own = (volumes: Json[], tmpfs?: unknown): Json => ({ services: { web: { image: "busybox", volumes, ...(tmpfs ? { tmpfs } : {}) }, worker: { image: "busybox" } }, volumes: { data: {} } });
    const inside = [
      own([{ type: "volume", source: "data", target: "/knowledge" }]),
      own([{ type: "volume", source: "data", target: "/knowledge/notes/deep" }]),
      own([], ["//knowledge"]),
      own([], "/x/../knowledge/notes:size=1m"),
    ];
    for (const file of inside) expect(adapt({ ...spec, knowledge: { mounts: [WEB], bases: [] } }, file).adapted, JSON.stringify(file)).toBeNull();
    // A mount beside the path, or in a service that isn't listed, is fine.
    expect(adapt({ ...spec, knowledge: { mounts: [WEB], bases: [] } }, own([{ type: "volume", source: "data", target: "/knowledge-old" }])).adapted).not.toBeNull();
    expect(adapt({ ...spec, knowledge: { mounts: [WORKER], bases: [] } }, own([{ type: "volume", source: "data", target: "/data/knowledge" }])).adapted).not.toBeNull();
  });

  it("refuses a knowledge base whose folder would be one of the files Docker mounts", () => {
    const result = adapt({ ...spec, knowledge: { mounts: [{ service: "web", path: "/etc" }], bases: ["hosts", "notes"] } }, FILE);
    expect(result.adapted).toBeNull();
    expect(result.refusals.map((r) => r.reason).join(" ")).toContain("/etc/hosts");
  });
});

describe("the app spec's knowledge", () => {
  const base = { project: "ys-reader", app: "reader", compose: "services: {}", env: {}, pins: {} };
  it("takes 1 to 20 services, each once with a normalised path, and distinct knowledge base names", () => {
    expect(validateSpec({ ...base, knowledge: { mounts: [WEB, WORKER], bases: ["a", "b-2"] } }).knowledge).toEqual({ mounts: [WEB, WORKER], bases: ["a", "b-2"] });
    expect(validateSpec({ ...base, knowledge: null }).knowledge).toBeNull();
  });

  it("refuses anything else", () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ service: `s${i}`, path: "/knowledge" }));
    const bad: unknown[] = [
      { mounts: [], bases: [] },
      { mounts: many, bases: [] },
      { mounts: [WEB, WEB], bases: [] },
      { mounts: [{ service: "web", path: "knowledge" }], bases: [] },
      { mounts: [{ service: "web", path: "/" }], bases: [] },
      { mounts: [{ service: "web", path: "/a/../b" }], bases: [] },
      { mounts: [{ service: "web", path: "/proc/x" }], bases: [] },
      { mounts: [{ service: "", path: "/knowledge" }], bases: [] },
      { mounts: [WEB], bases: ["Notes"] },
      { mounts: [WEB], bases: ["a", "a"] },
      { mounts: [WEB], bases: "a" },
      { path: "/knowledge", bases: [] },
      "yes",
    ];
    for (const knowledge of bad) expect(() => validateSpec({ ...base, knowledge }), JSON.stringify(knowledge)).toThrow(SpecError);
  });
});

describe("a knowledge base's name, as the server sends it", () => {
  it("is only a string, never a value that reads as one", () => {
    expect(validateKnowledgeName("course-notes")).toBe("course-notes");
    for (const bad of [["notes"], 7, { toString: () => "notes" }, null, undefined, "Notes"]) expect(() => validateKnowledgeName(bad), String(JSON.stringify(bad))).toThrow(SpecError);
  });
});

/** The fake engine's volumes and containers, and what was asked of it. */
let volumes: Map<string, Record<string, string>>;
let containers: (ContainerSummary & { volumes?: string[] })[];
let created: Json[];
let calls: string[];
let initExit: number;
/** Exit codes for the next setups, in order, before initExit. */
let initExits: number[];
/** Whether the engine fails to delete a volume, as when it stopped answering. */
let volumeDeleteFails: boolean;
/** Whether the engine fails to remove the setup container. */
let initDeleteFails: boolean;

function matches(labels: Record<string, string>, filters: string[]): boolean {
  return filters.every((filter) => {
    const [key, value] = filter.split("=");
    return value === undefined ? key! in labels : labels[key!] === value;
  });
}

beforeEach(() => {
  volumes = new Map();
  containers = [{ Id: "runtime-id", Names: ["/your-space-runtime-1"], State: "running", Status: "Up", Labels: {} }];
  created = [];
  calls = [];
  initExit = 0;
  initExits = [];
  volumeDeleteFails = false;
  initDeleteFails = false;
  vi.mocked(engineModule.engineJson).mockImplementation(async (method, path, body) => {
    calls.push(`${method} ${path.split("?")[0]}`);
    if (path === "/containers/runtime-id/json") return { Image: "sha256:runtime" } as never;
    if (method === "POST" && path === "/volumes/create") {
      const { Name, Labels } = body as { Name: string; Labels: Record<string, string> };
      volumes.set(Name, Labels);
      return { Name, Labels } as never;
    }
    if (method === "POST" && path === "/containers/create") {
      const helper = body as ReturnType<typeof knowledgeInit>;
      const config = helper.HostConfig as { Mounts: { Source: string }[] };
      const id = `init-id-${created.length + 1}`;
      containers.push({ Id: id, Names: [], State: "created", Status: "Created", Labels: helper.Labels as Record<string, string>, volumes: config.Mounts.map(m => m.Source) });
      created.push(body as Json);
      return { Id: id } as never;
    }
    if (method === "POST" && /^\/containers\/init-id-\d+\/start$/.test(path)) return {} as never;
    if (method === "POST" && /^\/containers\/init-id-\d+\/wait$/.test(path)) return { StatusCode: initExits.shift() ?? initExit } as never;
    if (method === "GET" && path.startsWith("/volumes?")) {
      const filters = JSON.parse(decodeURIComponent(path.split("filters=")[1]!)) as { label: string[] };
      return { Volumes: [...volumes].filter(([, labels]) => matches(labels, filters.label)).map(([Name, Labels]) => ({ Name, Labels })) } as never;
    }
    if (method === "GET" && path.startsWith("/containers/json?")) {
      const filters = JSON.parse(decodeURIComponent(path.split("filters=")[1]!)) as { volume?: string[]; label?: string[] };
      expect(path).toContain("all=1");
      return containers.filter((c) => (filters.volume ?? []).every((v) => c.volumes?.includes(v)) && matches(c.Labels, filters.label ?? [])) as never;
    }
    throw new Error(`unexpected ${method} ${path}`);
  });
  vi.mocked(engineModule.listContainers).mockImplementation(async (labels) => {
    if (labels.includes("com.docker.compose.service=runtime")) return containers.filter((c) => c.Id === "runtime-id");
    return containers.filter((c) => matches(c.Labels, labels));
  });
  vi.mocked(engineModule.engine).mockImplementation(async (method, path) => {
    calls.push(`${method} ${path.split("?")[0]}`);
    if (path.startsWith("/volumes/")) {
      const name = decodeURIComponent(path.slice("/volumes/".length));
      if (method === "GET") return volumes.has(name) ? { status: 200, body: JSON.stringify({ Name: name, Labels: volumes.get(name) }) } : { status: 404, body: "" };
      if (method === "DELETE") {
        if (volumeDeleteFails) return { status: 500, body: "the engine failed" };
        if (containers.some((c) => c.volumes?.includes(name))) return { status: 409, body: "volume is in use" };
        return volumes.delete(name) ? { status: 204, body: "" } : { status: 404, body: "" };
      }
    }
    if (method === "DELETE" && path.startsWith("/containers/init-id") && initDeleteFails) return { status: 500, body: "the engine failed" };
    if (method === "DELETE" && path.startsWith("/containers/")) {
      const id = path.slice("/containers/".length).split("?")[0];
      containers = containers.filter((c) => c.Id !== id);
      return { status: 204, body: "" };
    }
    // Every image is on the engine already, so an apply pulls nothing.
    if (method === "GET" && path.startsWith("/images/")) return { status: 200, body: "{}" };
    throw new Error(`unexpected ${method} ${path}`);
  });
});

const GENERATION = "5163c4ca-e751-45b5-8f6b-c3ed1f9a2836";
const REQUEST = "9f2f091b-7beb-45d5-aa74-187be4d6eb4d";
const LEGACY = knowledgeVolume(INSTALLATION, "notes");
const NOTES = `${LEGACY}.${GENERATION}`;
vi.mock("node:crypto", async (original) => ({ ...(await original<typeof import("node:crypto")>()), randomUUID: () => "5163c4ca-e751-45b5-8f6b-c3ed1f9a2836" }));

describe("a sync worker's original volume", () => {
  const labels = { "ai.your-space.role": "knowledge-sync", "ai.your-space.knowledge": "notes", "ai.your-space.installation": INSTALLATION, "com.docker.compose.project": syncProject() };
  const worker: ContainerSummary = { Id: "sync-worker", Labels: labels, Names: [], State: "running", Status: "Up", Mounts: [{ Type: "volume", Name: NOTES, Destination: "/knowledge/notes" }] };
  beforeEach(() => {
    volumes.set(NOTES, { ...knowledgeLabels(INSTALLATION, "notes"), "ai.your-space.knowledge-generation": GENERATION });
    containers.push(structuredClone(worker));
  });

  it("verifies the server's generation against the volume and the actual running mount", async () => {
    expect(await syncWorker("notes", GENERATION)).toEqual({ running: true });
    await expect(syncWorker("notes", REQUEST)).rejects.toThrow("original knowledge volume");
    volumes.set(LEGACY, knowledgeLabels(INSTALLATION, "notes"));
    await expect(syncWorker("notes", GENERATION)).rejects.toThrow("More than one volume");
    expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
  });

  it.each(["wrong source", "wrong destination", "extra mount", "duplicate worker"])("refuses %s before starting, stopping or deleting anything", async (problem) => {
    const found = containers.find((entry) => entry.Id === "sync-worker")!;
    if (problem === "wrong source") found.Mounts![0]!.Name = LEGACY;
    if (problem === "wrong destination") found.Mounts![0]!.Destination = "/knowledge/elsewhere";
    if (problem === "extra mount") found.Mounts!.push({ Type: "bind", Destination: "/knowledge/extra" });
    if (problem === "duplicate worker") containers.push({ ...worker, Id: "other" });
    await expect(syncWorker("notes", GENERATION)).rejects.toThrow("worker's mount");
    await expect(ensureSyncService([{ name: "notes", generation: GENERATION }], true)).rejects.toThrow("worker's mount");
    await expect(removeSyncState("notes", GENERATION)).rejects.toThrow("worker's mount");
    expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
    expect(volumes.has(NOTES)).toBe(true);
  });

  it("keeps working files from an unverified generation and the container that uses them", async () => {
    const state = syncStateVolume("notes");
    volumes.set(state, { ...labels, "ai.your-space.role": "knowledge-sync-state", "ai.your-space.knowledge-generation": REQUEST });
    await expect(removeSyncState("notes", GENERATION)).rejects.toThrow("didn't make it");
    expect(calls.every((call) => call.startsWith("GET "))).toBe(true);
    expect(volumes.has(state)).toBe(true);
  });
});

describe("a knowledge base's volume", () => {
  it("is Your Space's and knowledge, never an app's or a Compose project's", async () => {
    expect(await createKnowledge("notes")).toEqual({ created: true, generation: GENERATION });
    expect(NOTES.startsWith(KNOWLEDGE_PREFIX)).toBe(true);
    const labels = volumes.get(NOTES)!;
    expect(labels).toMatchObject(knowledgeLabels(INSTALLATION, "notes"));
    expect(labels).toMatchObject({ "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge", "ai.your-space.knowledge": "notes" });
    expect(Object.keys(labels).some((key) => key.startsWith("com.docker.compose."))).toBe(false);
    expect(labels["ai.your-space.app"]).toBeUndefined();
  });

  it("gets its folder set up by a short-lived container of the runtime manager's own image, which is removed", async () => {
    await createKnowledge("notes");
    expect(engineModule.listContainers).toHaveBeenCalledWith(expect.arrayContaining(["com.docker.compose.service=runtime"]), expect.any(AbortSignal));
    expect(created).toEqual([knowledgeInit("sha256:runtime", NOTES)]);
    const init = created[0] as { Cmd: string[]; HostConfig: Json; User: string };
    expect(init.Cmd).toEqual(["chown 1000:1000 /knowledge && chmod 2777 /knowledge"]);
    expect(init.HostConfig).toMatchObject({
      NetworkMode: "none",
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      CapAdd: ["CHOWN", "FOWNER", "FSETID"],
      SecurityOpt: ["no-new-privileges:true"],
      Mounts: [{ Type: "volume", Source: NOTES, Target: "/knowledge", VolumeOptions: { NoCopy: true } }],
    });
    expect(calls).toContain("DELETE /containers/init-id-1");
  });

  it("is kept, with its files, when it is this installation's already, and refused when it isn't", async () => {
    volumes.set(LEGACY, knowledgeLabels(INSTALLATION, "notes"));
    expect(await createKnowledge("notes")).toEqual({ created: false });
    expect(calls).not.toContain("POST /volumes/create");
    // Its folder is set up again, which only gives it its owner and mode, so its files stay as they are.
    expect(engineModule.listContainers).toHaveBeenCalledWith(expect.arrayContaining(["com.docker.compose.service=runtime"]), expect.any(AbortSignal));
    expect(created).toEqual([knowledgeInit("sha256:runtime", LEGACY)]);
    expect((created[0] as { Cmd: string[] }).Cmd).toEqual(["chown 1000:1000 /knowledge && chmod 2777 /knowledge"]);
    volumes.set(LEGACY, { "ai.your-space.installation": "someone-else" });
    await expect(createKnowledge("notes")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Your Space didn't make it") });
  });

  it("leaves a foreign volume returned by concurrent Docker creation untouched", async () => {
    const respond = vi.mocked(engineModule.engineJson).getMockImplementation()!;
    vi.mocked(engineModule.engineJson).mockImplementation(async (method, path, body, signal) => {
      if (path !== "/volumes/create") return respond(method, path, body, signal);
      volumes.set(NOTES, { owner: "another installation" });
      return { Name: NOTES, Labels: volumes.get(NOTES) } as never;
    });
    await expect(createKnowledge("notes")).rejects.toMatchObject({ status: 409 });
    expect(created).toEqual([]);
    expect(volumes.get(NOTES)).toEqual({ owner: "another installation" });
  });

  it("isn't kept when its folder can't be set up", async () => {
    initExit = 1;
    await expect(createKnowledge("notes")).rejects.toThrow(/exit code 1/);
    expect(volumes.has(NOTES)).toBe(false);
  });

  it("gets its folder set up on the next try when a failed try's volume couldn't be deleted", async () => {
    initExit = 1;
    volumeDeleteFails = true;
    await expect(createKnowledge("notes")).rejects.toThrow(/exit code 1/);
    // The engine kept the volume, labelled as this installation's, with its folder not set up.
    expect(volumes.get(NOTES)).toMatchObject(knowledgeLabels(INSTALLATION, "notes"));
    initExit = 0;
    volumeDeleteFails = false;
    expect(await createKnowledge("notes")).toEqual({ created: false, generation: GENERATION });
    expect(created).toEqual([knowledgeInit("sha256:runtime", NOTES), knowledgeInit("sha256:runtime", NOTES)]);
    expect(volumes.has(NOTES)).toBe(true);
  });

  it("is created once at a time per name, so a failed try never deletes the volume another made", async () => {
    // Two creates run at once. The first sets up the folder, and the second's setup fails.
    initExits = [0, 1];
    const [first, second] = await Promise.allSettled([createKnowledge("notes"), createKnowledge("notes")]);
    expect(first).toEqual({ status: "fulfilled", value: { created: true, generation: GENERATION } });
    expect(second.status).toBe("rejected");
    // The second found the first's volume, so it kept it.
    expect(volumes.get(NOTES)).toMatchObject(knowledgeLabels(INSTALLATION, "notes"));
    expect(calls.filter((c) => c === "POST /volumes/create")).toHaveLength(1);
  });

  it.each(["/containers/runtime-id/json", "/containers/create", "/containers/init-id-1/wait"])("recovers after the engine stops answering %s", async (stalled) => {
    const engine = vi.mocked(engineModule.engineJson);
    const respond = engine.getMockImplementation()!;
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const deadline = vi.spyOn(AbortSignal, "timeout").mockImplementation(ms => timeout(ms === 30_000 ? 1 : ms));
    engine.mockImplementation(async (method, path, body, signal) => {
      if (path === stalled) {
        if (!signal) throw new Error("Missing engine deadline");
        signal.throwIfAborted();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      return respond(method, path, body, signal);
    });
    try {
      await expect(createKnowledge("notes")).rejects.toMatchObject({ name: "TimeoutError" });
      expect(containers.some(c => c.Id === "init-id-1")).toBe(false);
      expect(volumes.has(NOTES)).toBe(false);
    } finally {
      deadline.mockRestore();
      engine.mockImplementation(respond);
    }
    expect(await createKnowledge("notes")).toEqual({ created: true, generation: GENERATION });
  });

  it("keeps a kept one, with its files, when its folder can't be set up again", async () => {
    volumes.set(LEGACY, knowledgeLabels(INSTALLATION, "notes"));
    initExit = 1;
    await expect(createKnowledge("notes")).rejects.toThrow(/exit code 1/);
    expect(volumes.has(LEGACY)).toBe(true);
    expect(calls).not.toContain("DELETE /volumes/" + LEGACY);
  });

  it("isn't set up while its setup container can't be removed, and a retry removes the setup container left on it", async () => {
    initDeleteFails = true;
    await expect(createKnowledge("notes")).rejects.toThrow(/couldn't be removed/);
    expect(volumes.has(NOTES)).toBe(true);
    expect(containers.find(c => c.Id === "init-id-1")?.volumes).toEqual([NOTES]);
    containers.push({ Id: "theirs-id", Names: [], State: "exited", Status: "", Labels: { "ai.your-space.installation": "someone-else", "ai.your-space.role": "knowledge-init" }, volumes: [NOTES] });
    initDeleteFails = false;
    const retryStart = calls.length;
    await createKnowledge("notes");
    const retryCalls = calls.slice(retryStart);
    const removedOriginal = retryCalls.indexOf("DELETE /containers/init-id-1");
    expect(removedOriginal).toBeGreaterThanOrEqual(0);
    expect(retryCalls.indexOf("POST /containers/create")).toBeGreaterThan(removedOriginal);
    expect(retryCalls).toContain("DELETE /containers/init-id-2");
    expect(containers.some(c => c.Id === "init-id-1")).toBe(false);
    expect(calls).not.toContain("DELETE /containers/theirs-id");
    expect(volumes.has(NOTES)).toBe(true);
  });

  it("leaves no setup container or volume when the engine makes the container and loses its answer", async () => {
    const answer = vi.mocked(engineModule.engineJson).getMockImplementation()!;
    vi.mocked(engineModule.engineJson).mockImplementation(async (method, path, body, signal) => {
      const made = await answer(method, path, body, signal);
      if (method === "POST" && path === "/containers/create") throw new Error("socket hang up");
      return made;
    });
    await expect(createKnowledge("notes")).rejects.toThrow("socket hang up");
    expect(containers.filter((c) => c.volumes?.includes(NOTES))).toEqual([]);
    expect(volumes.has(NOTES)).toBe(false);
  });

  it("is deleted with its files once nothing mounts it, and an absent volume cannot prove removal", async () => {
    await createKnowledge("notes");
    expect(await deleteKnowledge("notes", GENERATION, REQUEST)).toEqual({ deleted: true, generation: GENERATION, requestId: REQUEST });
    expect(volumes.has(NOTES)).toBe(false);
    await expect(deleteKnowledge("notes", GENERATION, REQUEST)).rejects.toMatchObject({ status: 409 });
  });

  it.each([204, 409, 404, 500])("distinguishes an identified engine refusal from an uncertain result (%i)", async (status) => {
    await createKnowledge("notes");
    const send = vi.mocked(engineModule.engine).getMockImplementation()!;
    vi.mocked(engineModule.engine).mockImplementation(async (...args) =>
      args[0] === "DELETE" && args[1] === "/volumes/" + NOTES ? { status, body: "" } : send(...args));
    const response = deleteKnowledge("notes", GENERATION, REQUEST);
    if (status === 409 || status === 204) {
      expect(await response).toMatchObject({ deleted: status === 204, requestId: REQUEST, generation: GENERATION });
    } else await expect(response).rejects.toMatchObject({ status: 502 });
  });

  it("refuses two volumes claiming the same logical name", async () => {
    await createKnowledge("notes");
    volumes.set(LEGACY, knowledgeLabels(INSTALLATION, "notes"));
    await expect(deleteKnowledge("notes", GENERATION, REQUEST)).rejects.toMatchObject({ status: 409 });
    expect(calls.filter(call => call.startsWith("DELETE /volumes/"))).toEqual([]);
  });

  it("never removes a replacement generation or a legacy volume with the same logical name", async () => {
    await createKnowledge("notes");
    volumes.delete(NOTES);
    const replacement = "2123c4ca-e751-45b5-8f6b-c3ed1f9a7725";
    const newName = `${LEGACY}.${replacement}`;
    volumes.set(newName, { ...knowledgeLabels(INSTALLATION, "notes"), "ai.your-space.knowledge-generation": replacement });
    await expect(deleteKnowledge("notes", GENERATION, REQUEST)).rejects.toMatchObject({ status: 409 });
    expect(volumes.has(newName)).toBe(true);
    volumes.delete(newName);
    volumes.set(LEGACY, knowledgeLabels(INSTALLATION, "notes"));
    await expect(deleteKnowledge("notes", GENERATION, REQUEST)).rejects.toMatchObject({ status: 409 });
    expect(volumes.has(LEGACY)).toBe(true);
    expect(calls.filter((c) => c.startsWith("DELETE /volumes/"))).toEqual([]);
  });

  it("is kept while a container mounts it, running or stopped, and the refusal names the app", async () => {
    await createKnowledge("notes");
    containers.push({ Id: "v", Names: ["/ys-vault-web-1"], State: "exited", Status: "Exited (0)", Labels: { "ai.your-space.installation": INSTALLATION, "ai.your-space.app": "vault" }, volumes: [NOTES] });
    expect(await deleteKnowledge("notes", GENERATION, REQUEST)).toMatchObject({ deleted: false, generation: GENERATION, requestId: REQUEST, message: expect.stringContaining("vault") });
    expect(volumes.has(NOTES)).toBe(true);
    containers = containers.filter((c) => c.Id !== "v");
    expect(await deleteKnowledge("notes", GENERATION, REQUEST)).toEqual({ deleted: true, generation: GENERATION, requestId: REQUEST });
  });

  it("is deleted after a setup container left on it is removed, and never another installation's", async () => {
    await createKnowledge("notes");
    containers.push({ Id: "init-left", Names: [], State: "exited", Status: "Exited (0)", Labels: { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge-init" }, volumes: [NOTES] });
    expect(await deleteKnowledge("notes", GENERATION, REQUEST)).toEqual({ deleted: true, generation: GENERATION, requestId: REQUEST });
    volumes.set(NOTES, { "ai.your-space.installation": "someone-else" });
    await expect(deleteKnowledge("notes", GENERATION, REQUEST)).rejects.toMatchObject({ status: 409 });
    expect(volumes.has(NOTES)).toBe(true);
  });

  it("is never deleted with an app's data", async () => {
    const own = { "ai.your-space.installation": INSTALLATION, "com.docker.compose.project": "ys-notes", "com.docker.compose.volume": "data" };
    volumes.set("ys-notes_data", own);
    volumes.set(NOTES, knowledgeLabels(INSTALLATION, "notes"));
    // A knowledge base's volume is kept even if it somehow had the app's project's labels.
    const spoofed = knowledgeVolume(INSTALLATION, "spoofed");
    volumes.set(spoofed, { ...knowledgeLabels(INSTALLATION, "spoofed"), "com.docker.compose.project": "ys-notes" });
    volumes.set("ys-notes_odd", { ...own, "ai.your-space.role": "knowledge" });
    await deleteVolumes("ys-notes");
    expect([...volumes.keys()].sort()).toEqual([NOTES, spoofed, "ys-notes_odd"].sort());
    expect(isKnowledge({ Name: NOTES, Labels: null })).toBe(true);
  });


  it("is never one of the anonymous volumes an app's removal deletes", () => {
    const app: ContainerSummary = { Id: "a", Names: [], State: "running", Status: "Up", Labels: {}, Mounts: [{ Type: "volume", Name: NOTES }, { Type: "volume", Name: "f".repeat(64) }] };
    expect(anonymousVolumes([app], new Set(["f".repeat(64)]))).toEqual(["f".repeat(64)]);
  });
});

