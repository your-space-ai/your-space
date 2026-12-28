// Journey 014, "Finishing after a restart": when Your Space stops before an apply ends, the regular
// check of the apps finishes the change. It compares the knowledge bases each app's containers
// mount, as the runtime manager reports them, with what the owner gave the app.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { actor, app, appKnowledgeBase, event, eventKnowledgeBase, installJob, knowledgeBase } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { fakeGithub, FakeRuntime, kitLink, plainKit } from "./helpers/runtime.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

const COMPOSE = `services:
  web:
    image: traefik/whoami:latest
`;

let runtime: FakeRuntime;
let t: TestDatabase;
let server: TestServer;
let cookie: string;
let owner: string;
let operator: string;

beforeEach(async () => {
  runtime = new FakeRuntime();
  t = await createTestDatabase();
  const fetch = fakeGithub({ "ys-fixtures/notes/compose.yaml": COMPOSE, ...plainKit("notes", "knowledge: {}\n") });
  server = await startServer(t.db, { apps: { runtime, fetch } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  const signedIn = await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) });
  cookie = cookieHeader(signedIn);
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
  for (const name of ["course-notes", "recipes"]) expect((await send("/api/knowledge", { name })).status).toBe(201);
  const preview = (await (await send("/api/kits/preview", { kitUrl: kitLink("notes") })).json()) as { previewId: string };
  await jobOf(await send("/api/apps", { previewId: preview.previewId, reuseData: true }));
  operator = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "operator")))[0]?.id ?? "";
});

afterEach(async () => {
  vi.useRealTimers();
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });

/** Waits until the app has no job running, and answers how its last job ended. */
async function settled(): Promise<string> {
  for (let i = 0; i < 300; i++) {
    const [job] = await t.db.select({ state: installJob.state }).from(installJob).where(eq(installJob.state, "running"));
    if (!job && !server.apps!.isBusy(await appId())) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const jobs = await t.db.select({ state: installJob.state, createdAt: installJob.createdAt }).from(installJob).orderBy(asc(installJob.createdAt));
  return jobs.at(-1)!.state;
}

async function jobOf(response: Response): Promise<void> {
  expect(response.status).toBe(202);
  expect(await settled()).toBe("succeeded");
}

const appId = async () => (await t.db.select({ id: app.id }).from(app).where(eq(app.name, "notes")))[0]!.id;
const baseId = async (name: string) => (await t.db.select({ id: knowledgeBase.id }).from(knowledgeBase).where(eq(knowledgeBase.name, name)))[0]!.id;
const give = async (bases: string[]) => jobOf(await send("/api/apps/notes/knowledge", { bases }, "PUT"));
const applies = () => runtime.calls.filter((c) => c.method === "apply").length;
const mounted = () => runtime.running.get("ys-notes")!.find((service) => service.name === "web")!.knowledge ?? [];

async function events(type: string) {
  return t.db
    .select({ actorId: event.actorId, knowledgeBase: eventKnowledgeBase.name })
    .from(event)
    .leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
    .where(eq(event.type, type))
    .orderBy(asc(eventKnowledgeBase.name));
}

/** The record of a change whose apply never ran, as after a restart of Your Space in the middle of it. */
async function savedWithoutApply(bases: string[]): Promise<void> {
  const id = await appId();
  await t.db.delete(appKnowledgeBase).where(eq(appKnowledgeBase.appId, id));
  for (const name of bases) await t.db.insert(appKnowledgeBase).values({ appId: id, knowledgeBaseId: await baseId(name), grantedBy: owner });
}

async function check(): Promise<void> {
  await server.apps!.reconcile();
  await settled();
}

describe("the regular check of the apps", () => {
  it("leaves an app alone whose containers have what it is given", async () => {
    await give(["course-notes"]);
    const before = applies();
    await check();
    await check();
    expect(applies()).toBe(before);
  });

  it("takes away a knowledge base the app's containers still mount, and records it against Your Space", async () => {
    await give(["course-notes", "recipes"]);
    await savedWithoutApply(["recipes"]);
    expect(mounted()).toEqual(["course-notes", "recipes"]);
    await check();
    expect(mounted()).toEqual(["recipes"]);
    expect(await events("knowledge.revoked")).toEqual([{ actorId: operator || expect.any(String), knowledgeBase: "course-notes" }]);
    expect((await events("knowledge.revoked"))[0]!.actorId).not.toBe(owner);
    // Once the containers match, the check applies nothing more.
    const before = applies();
    await check();
    expect(applies()).toBe(before);
  });

  it("gives a knowledge base the app's containers lack, and records it once against whoever gave it", async () => {
    await savedWithoutApply(["course-notes"]);
    expect(mounted()).toEqual([]);
    await check();
    expect(mounted()).toEqual(["course-notes"]);
    expect(await events("knowledge.granted")).toEqual([{ actorId: owner, knowledgeBase: "course-notes" }]);
    await check();
    expect((await events("knowledge.granted")).length).toBe(1);
  });

  it("counts a listed service with no container as missing, and one the file doesn't start as not", async () => {
    await give(["course-notes"]);
    // The interrupted apply had removed the web service's container. Another service keeps the app running.
    runtime.running.set("ys-notes", [{ name: "side", role: "app", state: "running" }]);
    const before = applies();
    await check();
    expect(applies()).toBe(before + 1);
    expect(mounted()).toEqual(["course-notes"]);
    // The containers match again, which a check confirms and which ends the wait between tries.
    await check();
    expect(applies()).toBe(before + 1);
    // A kit that lists a service the app's file doesn't start is not held against the app.
    const id = await appId();
    const [row] = await t.db.select({ kit: app.kit }).from(app).where(eq(app.id, id));
    await t.db
      .update(app)
      .set({ kit: { ...row!.kit!, knowledge: { mounts: [...row!.kit!.knowledge!.mounts, { service: "profiled", path: "/knowledge" }] } } })
      .where(eq(app.id, id));
    await check();
    await check();
    expect(applies()).toBe(before + 1);
    // A container that keeps restarting without the folder counts as missing it.
    runtime.running.set("ys-notes", [
      { name: "side", role: "app", state: "running" },
      { name: "web", role: "app", state: "restarting" },
    ]);
    await check();
    expect(applies()).toBe(before + 2);
  });

  it("waits for every running replica to lose a revoked mount before recording it", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    const apply = runtime.apply.bind(runtime);
    runtime.apply = async (spec, emit) => {
      await apply(spec, emit);
      runtime.running.get(spec.project)!.push({ name: "web", role: "app", state: "running", knowledge: ["course-notes"] });
    };
    await check();
    expect(await events("knowledge.revoked")).toEqual([]);
    runtime.apply = apply;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 61_000);
    await check();
    expect((await events("knowledge.revoked")).map((entry) => entry.knowledgeBase)).toEqual(["course-notes"]);
  });

  it("leaves a stopped app as it is", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.name, "notes"));
    runtime.running.set("ys-notes", [{ name: "web", role: "app", state: "exited", exitCode: 0, knowledge: ["course-notes"] }]);
    const before = applies();
    await check();
    expect(applies()).toBe(before);
    expect(await events("knowledge.revoked")).toEqual([]);
  });

  it("tries a failed apply again after a minute, then twice as long each time, up to an hour", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    runtime.failApply = "The engine stopped answering.";
    const tries: number[] = [];
    const start = Date.now();
    let last = applies();
    // The check runs about every 15 seconds. Each try that fails leaves the folder mounted.
    for (let elapsed = 0; elapsed <= 4 * 60 * 60_000; elapsed += 15_000) {
      vi.setSystemTime(start + elapsed);
      await check();
      if (applies() !== last) {
        tries.push(elapsed / 60_000);
        last = applies();
      }
    }
    expect(tries.slice(0, 7)).toEqual([0, 1, 3, 7, 15, 31, 63]);
    // After that it waits an hour each time.
    expect(tries[7]! - tries[6]!).toBe(60);
    expect(mounted()).toEqual(["course-notes"]);
    // Once the engine answers, the next try finishes the change.
    runtime.failApply = undefined;
    vi.setSystemTime(start + 6 * 60 * 60_000);
    await check();
    expect(mounted()).toEqual([]);
    expect((await events("knowledge.revoked")).map((e) => e.knowledgeBase)).toEqual(["course-notes"]);
  });

  it("keeps the failed change visible between two tries", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    runtime.failApply = "The engine stopped answering.";
    await check();
    // The old containers still run with the previous grant while the retry waits.
    expect((await t.db.select({ state: app.state }).from(app).where(eq(app.name, "notes")))[0]!.state).toBe("failed");
    const before = applies();
    await server.apps!.reconcile();
    await settled();
    expect(applies()).toBe(before);
    expect((await t.db.select({ state: app.state }).from(app).where(eq(app.name, "notes")))[0]!.state).toBe("failed");
  });

  it("settles a detached grant after another failed recovery and a server restart", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    runtime.running.set("ys-notes", [{ name: "web", role: "app", state: "running", knowledge: [] }]);
    await t.db.update(app).set({ state: "failed", stateReason: "The change was interrupted by a restart of Your Space." }).where(eq(app.name, "notes"));
    runtime.failApply = "The engine stopped answering.";
    await check();
    expect(await events("knowledge.revoked")).toEqual([]);
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
    runtime.failApply = undefined;
    await check();
    await check();
    const [system] = await t.db.select().from(actor).where(eq(actor.kind, "operator"));
    expect(await events("knowledge.revoked")).toEqual([{ actorId: system!.id, knowledgeBase: "course-notes" }]);
    expect((await t.db.select().from(app).where(eq(app.name, "notes")))[0]!.state).toBe("running");
  });

  it("waits a full minute after a long recovery fails", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const apply = runtime.apply.bind(runtime);
    runtime.failApply = "Synthetic failure";
    vi.spyOn(runtime, "apply").mockImplementationOnce(async (...args) => {
      vi.setSystemTime(start + 90_000);
      return apply(...args);
    });
    await check();
    const before = applies();
    vi.setSystemTime(start + 149_999);
    await check();
    expect(applies()).toBe(before);
    vi.setSystemTime(start + 150_000);
    await check();
    expect(applies()).toBe(before + 1);
  });

  it("does not carry a removed app's backoff into a reinstall that needs recovery", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    runtime.failApply = "Synthetic failure";
    await check();
    runtime.failApply = undefined;
    await jobOf(await send("/api/apps/notes/remove", {}));
    const id = await appId();
    // A retained-data reinstall reuses its app row and can fail before its first verified inventory.
    await t.db.update(app).set({ desired: "running", state: "failed", stateReason: "The change was interrupted by a restart of Your Space." }).where(eq(app.id, id));
    const before = applies();
    await check();
    expect(applies()).toBe(before + 1);
  });

  it("records the detached mount when a restart interrupted settlement", async () => {
    await give(["course-notes"]);
    await savedWithoutApply([]);
    runtime.running.delete("ys-notes");
    await t.db.update(app).set({ state: "failed", stateReason: "The change was interrupted by a restart of Your Space." }).where(eq(app.name, "notes"));
    await check();
    await check();
    expect(mounted()).toEqual([]);
    expect((await events("knowledge.revoked")).map((e) => e.knowledgeBase)).toEqual(["course-notes"]);
  });

  it("finishes a removal the owner asked for, and records what it takes away against Your Space", async () => {
    await give(["course-notes"]);
    // The owner asked to remove the app, and Your Space stopped before the removal ran.
    await t.db.update(app).set({ desired: "removed", state: "failed" }).where(eq(app.name, "notes"));
    await check();
    expect((await t.db.select({ state: app.state }).from(app).where(eq(app.name, "notes")))[0]!.state).toBe("removed");
    expect(runtime.calls.filter((c) => c.method === "down").length).toBe(1);
    expect(await t.db.select().from(appKnowledgeBase).where(and(eq(appKnowledgeBase.appId, await appId())))).toEqual([]);
    const revoked = await events("knowledge.revoked");
    expect(revoked.map((e) => e.knowledgeBase)).toEqual(["course-notes"]);
    expect(revoked[0]!.actorId).not.toBe(owner);
  });
});
