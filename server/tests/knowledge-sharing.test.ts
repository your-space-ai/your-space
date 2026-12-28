// Journey 014: the owner gives knowledge bases to an installed app on its page. A kit says which
// services get them, an install gives none, and each change is recorded against the owner.
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { KitError, parseKit } from "../src/apps/kits.ts";
import { actor, app, appKnowledgeBase, event, eventKnowledgeBase, knowledgeBase } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { COMMIT, fakeGithub, FakeRuntime, kitLink, plainKit } from "./helpers/runtime.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

const COMPOSE = `services:
  web:
    image: traefik/whoami:latest
`;
const SOURCE = `source: { repo: a/b, path: compose.yaml, commit: ${COMMIT} }`;
const kit = (more: string) => parseKit(`kit: 1\n${SOURCE}\n${more}`);

describe("a kit's knowledge", () => {
  it("gives the folders to the interface service at /knowledge, or at the kit's own normalised path", () => {
    expect(kit("interface: { service: web, port: 80 }\nknowledge: {}\n").knowledge).toEqual({ mounts: [{ service: "web", path: "/knowledge" }] });
    expect(kit("interface: { service: web, port: 80 }\nknowledge: { path: /config/vault/ }\n").knowledge).toEqual({ mounts: [{ service: "web", path: "/config/vault" }] });
    expect(kit("interface: { service: web, port: 80 }\n").knowledge).toBeUndefined();
  });

  it("gives them to the services it lists, each at its own path or the kit's", () => {
    const listed = kit("interface: { service: web, port: 80 }\nknowledge:\n  path: /files\n  services:\n    web: /knowledge\n    worker: /data/knowledge/\n    indexer:\n");
    expect(listed.knowledge).toEqual({
      mounts: [
        { service: "web", path: "/knowledge" },
        { service: "worker", path: "/data/knowledge" },
        { service: "indexer", path: "/files" },
      ],
    });
    // With services, only the listed ones get the folders, and no interface is needed.
    expect(kit("knowledge: { services: { worker: } }\n").knowledge).toEqual({ mounts: [{ service: "worker", path: "/knowledge" }] });
  });

  it("refuses an unknown field, a bad path, and services that aren't a mapping of 1 to 20 names", () => {
    const withInterface = (knowledge: string) => () => kit(`interface: { service: web, port: 80 }\nknowledge: ${knowledge}\n`);
    for (const bad of ["{ mode: rw }", "{ readOnly: true }", "{ path: knowledge }", "{ path: / }", "{ path: /a/../b }", "{ path: /proc/x }", "{ path: /etc/hosts }", "{ path: /-vault }", "{ path: /a/b/c/d/e/f/g/h/i }", "[]", "yes"]) {
      expect(withInterface(bad), bad).toThrow(KitError);
    }
    for (const bad of ["{ services: [] }", "{ services: {} }", "{ services: { web: knowledge } }", "{ services: { web: / } }", '{ services: { "bad name": /knowledge } }']) {
      expect(withInterface(bad), bad).toThrow(KitError);
    }
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`s${i}`, "/knowledge"]));
    expect(withInterface(JSON.stringify({ services: many }))).toThrow(KitError);
    // Without services, the folders go to the interface service, so the kit needs one.
    expect(() => kit("knowledge: {}\n")).toThrow(/needs an interface/);
  });
});

let runtime: FakeRuntime;
let fetchKit: ReturnType<typeof fakeGithub>;
let t: TestDatabase;
let server: TestServer;
let cookie: string;
let owner: string;

beforeEach(async () => {
  runtime = new FakeRuntime();
  t = await createTestDatabase();
  fetchKit = fakeGithub({
    "ys-fixtures/notes/compose.yaml": COMPOSE,
    // The vault kit lists two services, so its file has both.
    "ys-fixtures/vault/compose.yaml": `${COMPOSE}  worker:\n    image: traefik/whoami:latest\n`,
    "ys-fixtures/plain/compose.yaml": COMPOSE,
    "ys-fixtures/etc/compose.yaml": COMPOSE,
    ...plainKit("notes", "knowledge: {}\n"),
    ...plainKit("vault", "knowledge: { services: { web: /vault, worker: /data/knowledge } }\n"),
    ...plainKit("plain"),
    ...plainKit("etc", "knowledge: { path: /etc }\n"),
  });
  server = await startServer(t.db, { apps: { runtime, fetch: fetchKit } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  const signedIn = await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) });
  cookie = cookieHeader(signedIn);
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
});

afterEach(async () => {
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });

async function waitForJob(jobId: string): Promise<{ state: string; error: string | null }> {
  for (let i = 0; i < 200; i++) {
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as { state: string; error: string | null };
    if (job.state === "succeeded" || job.state === "failed") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("The job didn't finish.");
}

async function createBases(...names: string[]): Promise<void> {
  for (const name of names) expect((await send("/api/knowledge", { name })).status).toBe(201);
}

async function review(name: string) {
  const response = await send("/api/kits/preview", { kitUrl: kitLink(name) });
  expect(response.status).toBe(200);
  return (await response.json()) as { previewId: string; knowledge: { mounts: { service: string; path: string }[] } | null };
}

async function install(name: string): Promise<void> {
  const { previewId } = await review(name);
  const response = await send("/api/apps", { previewId, reuseData: true });
  expect(response.status).toBe(202);
  expect((await waitForJob(((await response.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
}

/** Gives the app exactly these knowledge bases and waits for the apply, when there is one. */
async function give(name: string, bases: string[]): Promise<{ jobId: string | null }> {
  const change = await send(`/api/apps/${name}/knowledge`, { bases }, "PUT");
  expect(change.status).toBe(202);
  const answer = (await change.json()) as { jobId: string | null };
  if (answer.jobId) expect((await waitForJob(answer.jobId)).state).toBe("succeeded");
  return answer;
}

async function events(type: string) {
  return t.db
    .select({ actorId: event.actorId, subjectAppId: event.subjectAppId, knowledgeBase: eventKnowledgeBase.name })
    .from(event)
    .leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
    .where(eq(event.type, type))
    .orderBy(asc(eventKnowledgeBase.name));
}

const appId = async (name: string) => (await t.db.select({ id: app.id }).from(app).where(eq(app.name, name)))[0]!.id;
const grantsOf = async (name: string) =>
  (await t.db.select({ name: knowledgeBase.name }).from(appKnowledgeBase).innerJoin(knowledgeBase, eq(appKnowledgeBase.knowledgeBaseId, knowledgeBase.id)).where(eq(appKnowledgeBase.appId, await appId(name))))
    .map((grant) => grant.name)
    .sort();
const lastApply = (name: string) => runtime.lastApply(`ys-${name}`)!;
const detail = async (name: string) => (await (await api(`/api/apps/${name}`)).json()) as { knowledge: { mounts: unknown[]; bases: { name: string; title: string }[] } | null };

describe("the review and the install", () => {
  it("show which services would get knowledge bases, and check the file with those mounts", async () => {
    expect((await review("notes")).knowledge).toEqual({ mounts: [{ service: "web", path: "/knowledge" }] });
    expect((await review("plain")).knowledge).toBeNull();
    const checked = runtime.calls.filter((c) => c.method === "check").map((c) => (c as { spec: { app: string; knowledge?: unknown } }).spec);
    expect(checked.find((spec) => spec.app === "notes")!.knowledge).toEqual({ mounts: [{ service: "web", path: "/knowledge" }], bases: [] });
    expect(checked.find((spec) => spec.app === "plain")!.knowledge ?? null).toBeNull();
  });

  it("give an app no knowledge base", async () => {
    await createBases("course-notes");
    await install("notes");
    expect(await grantsOf("notes")).toEqual([]);
    expect(lastApply("notes").knowledge).toEqual({ mounts: [{ service: "web", path: "/knowledge" }], bases: [] });
    expect((await detail("notes")).knowledge).toEqual({ mounts: [{ service: "web", path: "/knowledge" }], bases: [] });
    expect(await events("knowledge.granted")).toEqual([]);
  });
});

describe("giving knowledge bases on the app's page", () => {
  it("applies the app with them in every listed service, and records each against the owner", async () => {
    await createBases("course-notes", "recipes");
    await install("vault");
    const { jobId } = await give("vault", ["recipes", "course-notes"]);
    expect(jobId).not.toBeNull();
    expect(lastApply("vault").knowledge).toEqual({
      mounts: [
        { service: "web", path: "/vault" },
        { service: "worker", path: "/data/knowledge" },
      ],
      bases: ["course-notes", "recipes"],
    });
    const id = await appId("vault");
    expect(await events("knowledge.granted")).toEqual([
      { actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" },
      { actorId: owner, subjectAppId: id, knowledgeBase: "recipes" },
    ]);
    expect((await detail("vault")).knowledge!.bases).toEqual([
      { name: "course-notes", title: "course-notes" },
      { name: "recipes", title: "recipes" },
    ]);
    // The Knowledge page's list names the apps that use each.
    const list = (await (await api("/api/knowledge")).json()) as { knowledgeBases: { name: string; apps: { name: string }[] }[] };
    expect(list.knowledgeBases.map((base) => [base.name, base.apps.map((a) => a.name)])).toEqual([
      ["course-notes", ["vault"]],
      ["recipes", ["vault"]],
    ]);
  });

  it("takes one away, records it, and starts no job when nothing changes", async () => {
    await createBases("course-notes", "recipes");
    await install("notes");
    await give("notes", ["course-notes", "recipes"]);
    await give("notes", ["recipes"]);
    expect(lastApply("notes").knowledge!.bases).toEqual(["recipes"]);
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: await appId("notes"), knowledgeBase: "course-notes" }]);
    const applies = runtime.calls.filter((c) => c.method === "apply").length;
    expect((await give("notes", ["recipes"])).jobId).toBeNull();
    expect(runtime.calls.filter((c) => c.method === "apply").length).toBe(applies);
    expect((await events("knowledge.granted")).length).toBe(2);
  });

  it("refuses what can't be given, and changes nothing", async () => {
    await createBases("course-notes", "hosts");
    await install("notes");
    await install("plain");
    await install("etc");
    const cases: [string, unknown, number, string][] = [
      ["plain", ["course-notes"], 400, "no_knowledge"],
      ["notes", ["missing"], 400, "unknown_knowledge_base"],
      ["notes", ["no\u0000tes"], 400, "unknown_knowledge_base"],
      ["notes", "course-notes", 400, "bad_knowledge"],
      ["notes", [7], 400, "bad_knowledge"],
      // Its folder would be /etc/hosts, a file Docker mounts in every container.
      ["etc", ["hosts"], 400, "reserved_knowledge_path"],
      ["nowhere", ["course-notes"], 404, "not_found"],
    ];
    for (const [name, bases, status, code] of cases) {
      const response = await send(`/api/apps/${name}/knowledge`, { bases }, "PUT");
      expect(response.status, `${name} ${JSON.stringify(bases)}`).toBe(status);
      expect(((await response.json()) as { error: string }).error).toBe(code);
    }
    expect((await send("/api/apps/notes/knowledge", {}, "PUT")).status).toBe(400);
    expect(await t.db.select().from(appKnowledgeBase)).toEqual([]);
    expect(await events("knowledge.granted")).toEqual([]);
  });

  it("refuses everyone but the signed-in owner, and requests from an app's page", async () => {
    await createBases("course-notes");
    await install("notes");
    const signedOut = await server.request("/api/apps/notes/knowledge", { method: "PUT", body: JSON.stringify({ bases: ["course-notes"] }) });
    expect(signedOut.status).toBe(401);
    const host = new URL(server.publicUrl).host;
    const fromApp = await api("/api/apps/notes/knowledge", { method: "PUT", headers: { origin: `http://notes.${host}` }, body: JSON.stringify({ bases: ["course-notes"] }) });
    expect(fromApp.status).toBe(403);
    expect(await grantsOf("notes")).toEqual([]);
  });

  it("saves the choice for a stopped app without starting it", async () => {
    await createBases("course-notes");
    await install("notes");
    // Nothing in the owner's pages stops one app yet, so the test sets what such an app's record holds.
    await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.name, "notes"));
    const applies = runtime.calls.filter((c) => c.method === "apply").length;
    expect((await give("notes", ["course-notes"])).jobId).toBeNull();
    expect(runtime.calls.filter((c) => c.method === "apply").length).toBe(applies);
    expect(await grantsOf("notes")).toEqual(["course-notes"]);
    // It gets the folder when it next starts.
    const started = await send("/api/apps/notes/start", {});
    expect((await waitForJob(((await started.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(lastApply("notes").knowledge!.bases).toEqual(["course-notes"]);
  });

  it("keeps the saved choice when the apply fails, and records the change once, when an apply works", async () => {
    await createBases("course-notes", "recipes");
    await install("notes");
    await give("notes", ["recipes"]);
    const id = await appId("notes");
    const operator = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "operator")))[0]!.id;
    runtime.failApply = "The engine stopped answering.";
    const change = await send("/api/apps/notes/knowledge", { bases: ["course-notes"] }, "PUT");
    expect((await waitForJob(((await change.json()) as { jobId: string }).jobId)).state).toBe("failed");
    expect(await grantsOf("notes")).toEqual(["course-notes"]);
    // The app's containers still have what the last apply that worked gave them, and nothing is recorded yet.
    expect((await events("knowledge.granted")).map((e) => e.knowledgeBase)).toEqual(["recipes"]);
    expect(await events("knowledge.revoked")).toEqual([]);
    runtime.failApply = undefined;
    const started = await send("/api/apps/notes/start", {});
    expect((await waitForJob(((await started.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(lastApply("notes").knowledge!.bases).toEqual(["course-notes"]);
    // The grant is the owner's. The apply that took recipes away wasn't started by the owner's change.
    expect(await events("knowledge.granted")).toEqual([
      { actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" },
      { actorId: owner, subjectAppId: id, knowledgeBase: "recipes" },
    ]);
    expect(await events("knowledge.revoked")).toEqual([{ actorId: operator, subjectAppId: id, knowledgeBase: "recipes" }]);
    // Another apply records nothing again.
    const again = await send("/api/apps/notes/start", {});
    await waitForJob(((await again.json()) as { jobId: string }).jobId);
    expect((await events("knowledge.granted")).length).toBe(2);
    expect((await events("knowledge.revoked")).length).toBe(1);
  });
});

describe("a change while the app is busy", () => {
  it("is refused and saves nothing, so an apply under way never records what it didn't mount", async () => {
    await createBases("course-notes");
    await install("notes");
    // An apply is under way and holds the app.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const apply = runtime.apply.bind(runtime);
    runtime.apply = async (spec, onEvent) => {
      entered();
      await held;
      return apply(spec, onEvent);
    };
    const started = await send("/api/apps/notes/start", {});
    await reached;
    const refused = await send("/api/apps/notes/knowledge", { bases: ["course-notes"] }, "PUT");
    expect(refused.status).toBe(409);
    expect((await send("/api/apps/notes/remove", {})).status).toBe(409);
    const [current] = await t.db.select({ desired: app.desired }).from(app).where(eq(app.name, "notes"));
    expect(current?.desired).toBe("running");
    expect(await grantsOf("notes")).toEqual([]);
    release();
    runtime.apply = apply;
    expect((await waitForJob(((await started.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(await events("knowledge.granted")).toEqual([]);
  });
});

describe("removing an app", () => {
  it("refuses a change to an app whose removal didn't finish, and records nothing", async () => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    // The owner asked to remove the app and the removal failed, so its containers still have the folder.
    await t.db.update(app).set({ desired: "removed", state: "failed" }).where(eq(app.name, "notes"));
    const refused = await send("/api/apps/notes/knowledge", { bases: [] }, "PUT");
    expect(refused.status).toBe(409);
    expect(await grantsOf("notes")).toEqual(["course-notes"]);
    expect(await events("knowledge.revoked")).toEqual([]);
  });

  it("removes a plain app without a knowledge inventory and records completion once", async () => {
    await install("plain");
    const id = await appId("plain");
    const inventory = vi.spyOn(runtime, "apps").mockRejectedValue(new Error("Inventory unavailable"));
    const removal = await send("/api/apps/plain/remove", {});
    expect((await waitForJob(((await removal.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(inventory).not.toHaveBeenCalled();
    expect(await events("app.removed")).toEqual([{ actorId: owner, subjectAppId: id, knowledgeBase: null }]);
    expect(await events("knowledge.revoked")).toEqual([]);
    expect((await t.db.select().from(app).where(eq(app.id, id)))[0]).toMatchObject({ state: "removed", desired: "removed" });
  });

  it("requires inventory for a retained grant even when the kit no longer declares knowledge", async () => {
    await install("plain");
    await createBases("course-notes");
    const id = await appId("plain");
    const [base] = await t.db.select().from(knowledgeBase);
    await t.db.insert(appKnowledgeBase).values({ appId: id, knowledgeBaseId: base!.id, grantedBy: owner });
    vi.spyOn(runtime, "apps").mockRejectedValueOnce(new Error("Inventory unavailable"));
    const remove = await send("/api/apps/plain/remove", {});
    expect((await waitForJob(((await remove.json()) as { jobId: string }).jobId)).state).toBe("failed");
    expect(await grantsOf("plain")).toEqual(["course-notes"]);
    expect(await events("app.removed")).toEqual([]);
    expect(await events("knowledge.revoked")).toEqual([]);
    expect(runtime.calls.some((call) => call.method === "down")).toBe(false);
  });

  it.each([true, false])("records only actual access transitions when a failed revoke is followed by a regrant (detached=%s)", async (detached) => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    const apply = runtime.apply.bind(runtime);
    vi.spyOn(runtime, "apply").mockImplementationOnce(async (...args) => {
      if (detached) await apply(...args);
      throw new Error("Synthetic apply failure");
    });
    const revoke = await send("/api/apps/notes/knowledge", { bases: [] }, "PUT");
    expect((await waitForJob(((await revoke.json()) as { jobId: string }).jobId)).state).toBe("failed");
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fetchKit } });
    await give("notes", ["course-notes"]);
    const history = await t.db.select({ type: event.type, actorId: event.actorId }).from(event)
      .where(eq(event.subjectAppId, await appId("notes"))).orderBy(asc(event.createdAt));
    const actions = history.filter((entry) => entry.type === "knowledge.granted" || entry.type === "knowledge.revoked");
    expect(actions.map((entry) => entry.type)).toEqual(detached ? ["knowledge.granted", "knowledge.revoked", "knowledge.granted"] : ["knowledge.granted"]);
    expect(actions.every((entry) => entry.actorId === owner)).toBe(true);
  });

  it("recovers a detached grant from the audit after a late apply failure", async () => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    const id = await appId("notes");
    const apply = runtime.apply.bind(runtime);
    vi.spyOn(runtime, "apply").mockImplementationOnce(async (...args) => {
      await apply(...args);
      throw new Error("The folder was detached before the network change failed.");
    });
    const revoke = await send("/api/apps/notes/knowledge", { bases: [] }, "PUT");
    expect((await waitForJob(((await revoke.json()) as { jobId: string }).jobId)).state).toBe("failed");
    expect(runtime.running.get("ys-notes")![0]!.knowledge ?? []).toEqual([]);
    expect(await events("knowledge.revoked")).toEqual([]);
    for (let i = 0; i < 2; i++) {
      const retry = await send("/api/apps/notes/start", {});
      expect((await waitForJob(((await retry.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    }
    const [operator] = await t.db.select().from(actor).where(eq(actor.kind, "operator"));
    expect(await events("knowledge.revoked")).toEqual([{ actorId: operator!.id, subjectAppId: id, knowledgeBase: "course-notes" }]);
  });

  it("records each revocation once across stopped saves, restarts and a regrant", async () => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    const id = await appId("notes");
    for (let i = 1; i <= 2; i++) {
      await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.id, id));
      await give("notes", []);
      const retry = await send("/api/apps/notes/start", {});
      expect((await waitForJob(((await retry.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
      expect(await events("knowledge.revoked")).toEqual(Array.from({ length: i }, () => ({ actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" })));
      if (i === 1) await give("notes", ["course-notes"]);
    }
  });

  it("keeps a mounted folder until a retry can record its revocation", async () => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    const id = await appId("notes");
    const inventory = vi.spyOn(runtime, "apps").mockRejectedValueOnce(new Error("Inventory unavailable"));
    const change = await send("/api/apps/notes/knowledge", { bases: [] }, "PUT");
    expect((await waitForJob(((await change.json()) as { jobId: string }).jobId)).state).toBe("failed");
    expect(lastApply("notes").knowledge?.bases).toEqual(["course-notes"]);
    inventory.mockRejectedValueOnce(new Error("Inventory unavailable"));
    const removal = () => send("/api/apps/notes/remove", {});
    expect((await waitForJob(((await (await removal()).json()) as { jobId: string }).jobId)).state).toBe("failed");
    expect(runtime.calls.filter((c) => c.method === "down")).toHaveLength(0);
    expect(await events("app.removed")).toEqual([]);
    expect((await t.db.select().from(app).where(eq(app.id, id)))[0]).toMatchObject({ desired: "removed", state: "failed" });
    expect((await send("/api/apps/notes/start", {})).status).toBe(409);
    expect((await waitForJob(((await (await removal()).json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" }]);
  });

  it("records a knowledge base its containers still mounted without a grant", async () => {
    await createBases("course-notes");
    await install("notes");
    await give("notes", ["course-notes"]);
    const id = await appId("notes");
    // The owner took it away and the apply never ran, so the containers still have the folder.
    await t.db.delete(appKnowledgeBase).where(eq(appKnowledgeBase.appId, id));
    const removed = await send("/api/apps/notes/remove", {});
    expect((await waitForJob(((await removed.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" }]);
  });

  it("ends its grants, records each against the owner, and never deletes a knowledge base", async () => {
    await createBases("course-notes", "recipes");
    await install("notes");
    await give("notes", ["course-notes", "recipes"]);
    const id = await appId("notes");
    const removed = await send("/api/apps/notes/remove", {});
    expect((await waitForJob(((await removed.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(await t.db.select().from(appKnowledgeBase)).toEqual([]);
    expect(await events("knowledge.revoked")).toEqual([
      { actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" },
      { actorId: owner, subjectAppId: id, knowledgeBase: "recipes" },
    ]);
    expect((await send("/api/apps/notes/data", { confirm: "notes" }, "DELETE")).status).toBeLessThan(300);
    expect([...runtime.knowledge].sort()).toEqual(["course-notes", "recipes"]);
    expect((await t.db.select({ name: knowledgeBase.name }).from(knowledgeBase)).map((base) => base.name).sort()).toEqual(["course-notes", "recipes"]);
    // Installed again with its data kept, it starts with no knowledge base.
    await install("notes");
    expect(await grantsOf("notes")).toEqual([]);
  });
});
