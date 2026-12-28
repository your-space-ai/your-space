// Knowledge bases (journey 014) are volumes Your Space owns. These tests cover creating one, and
// that an app's file can't name one and that deleting an app's data never deletes one. The engine is
// a fake that applies the label filters it is sent, as Docker does.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adapt, KNOWLEDGE_PREFIX, knowledgeLabels, knowledgeVolume, type AppSpec } from "../src/adapter.ts";
import { anonymousVolumes, createKnowledge, deleteVolumes, INSTALLATION, isKnowledge, knowledgeInit, SpecError, validateKnowledgeName } from "../src/apps.ts";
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

const NOTES = knowledgeVolume(INSTALLATION, "notes");

describe("a knowledge base's volume", () => {
  it("is Your Space's and knowledge, never an app's or a Compose project's", async () => {
    expect(await createKnowledge("notes")).toEqual({ created: true });
    expect(NOTES.startsWith(KNOWLEDGE_PREFIX)).toBe(true);
    const labels = volumes.get(NOTES)!;
    expect(labels).toEqual(knowledgeLabels(INSTALLATION, "notes"));
    expect(labels).toEqual({ "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge", "ai.your-space.knowledge": "notes" });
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
    volumes.set(NOTES, knowledgeLabels(INSTALLATION, "notes"));
    expect(await createKnowledge("notes")).toEqual({ created: false });
    expect(calls).not.toContain("POST /volumes/create");
    // Its folder is set up again, which only gives it its owner and mode, so its files stay as they are.
    expect(engineModule.listContainers).toHaveBeenCalledWith(expect.arrayContaining(["com.docker.compose.service=runtime"]), expect.any(AbortSignal));
    expect(created).toEqual([knowledgeInit("sha256:runtime", NOTES)]);
    expect((created[0] as { Cmd: string[] }).Cmd).toEqual(["chown 1000:1000 /knowledge && chmod 2777 /knowledge"]);
    volumes.set(NOTES, { "ai.your-space.installation": "someone-else" });
    await expect(createKnowledge("notes")).rejects.toMatchObject({ status: 409, message: expect.stringContaining("Your Space didn't make it") });
  });

  it("leaves a foreign volume returned by concurrent Docker creation untouched", async () => {
    vi.mocked(engineModule.engineJson).mockImplementationOnce(async () => {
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
    expect(volumes.get(NOTES)).toEqual(knowledgeLabels(INSTALLATION, "notes"));
    initExit = 0;
    volumeDeleteFails = false;
    expect(await createKnowledge("notes")).toEqual({ created: false });
    expect(created).toEqual([knowledgeInit("sha256:runtime", NOTES), knowledgeInit("sha256:runtime", NOTES)]);
    expect(volumes.has(NOTES)).toBe(true);
  });

  it("is created once at a time per name, so a failed try never deletes the volume another made", async () => {
    // Two creates run at once. The first sets up the folder, and the second's setup fails.
    initExits = [0, 1];
    const [first, second] = await Promise.allSettled([createKnowledge("notes"), createKnowledge("notes")]);
    expect(first).toEqual({ status: "fulfilled", value: { created: true } });
    expect(second.status).toBe("rejected");
    // The second found the first's volume, so it kept it.
    expect(volumes.get(NOTES)).toEqual(knowledgeLabels(INSTALLATION, "notes"));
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
    expect(await createKnowledge("notes")).toEqual({ created: true });
  });

  it("keeps a kept one, with its files, when its folder can't be set up again", async () => {
    volumes.set(NOTES, knowledgeLabels(INSTALLATION, "notes"));
    initExit = 1;
    await expect(createKnowledge("notes")).rejects.toThrow(/exit code 1/);
    expect(volumes.has(NOTES)).toBe(true);
    expect(calls).not.toContain("DELETE /volumes/" + NOTES);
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

