// Journey 014: the owner renames a knowledge base, which changes nothing in any app, and deletes
// one, which first takes it from every app that has it or whose containers still mount it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { RuntimeError } from "../src/apps/runtime-client.ts";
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

beforeEach(async () => {
  runtime = new FakeRuntime();
  t = await createTestDatabase();
  const fetch = fakeGithub({
    "ys-fixtures/notes/compose.yaml": COMPOSE,
    "ys-fixtures/vault/compose.yaml": COMPOSE,
    ...plainKit("notes", "knowledge: {}\n"),
    ...plainKit("vault", "knowledge: {}\n"),
  });
  server = await startServer(t.db, { apps: { runtime, fetch } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  const signedIn = await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) });
  cookie = cookieHeader(signedIn);
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
  expect((await send("/api/knowledge", { name: "course-notes", title: "Course notes" })).status).toBe(201);
  expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
});

afterEach(async () => {
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });

async function settled(): Promise<void> {
  for (let i = 0; i < 300; i++) {
    const [job] = await t.db.select({ id: installJob.id }).from(installJob).where(eq(installJob.state, "running"));
    if (!job) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function install(name: string, bases: string[]): Promise<string> {
  const preview = (await (await send("/api/kits/preview", { kitUrl: kitLink(name) })).json()) as { previewId: string };
  expect((await send("/api/apps", { previewId: preview.previewId, reuseData: true })).status).toBe(202);
  await settled();
  if (bases.length) {
    expect((await send(`/api/apps/${name}/knowledge`, { bases }, "PUT")).status).toBe(202);
    await settled();
  }
  return (await t.db.select({ id: app.id }).from(app).where(eq(app.name, name)))[0]!.id;
}

async function events(type: string) {
  return t.db
    .select({ actorId: event.actorId, subjectAppId: event.subjectAppId, knowledgeBase: eventKnowledgeBase.name })
    .from(event)
    .leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
    .where(eq(event.type, type))
    .orderBy(asc(event.createdAt));
}

const names = async () => (await t.db.select({ name: knowledgeBase.name }).from(knowledgeBase).orderBy(asc(knowledgeBase.name))).map((base) => base.name);
const mounted = (name: string) => runtime.running.get(`ys-${name}`)?.find((service) => service.name === "web")?.knowledge ?? [];
async function tagFor(name: string) {
  const { knowledgeBases } = await (await api("/api/knowledge")).json() as { knowledgeBases: { name: string; deletionTag: string }[] };
  return knowledgeBases.find((base) => base.name === name)?.deletionTag;
}
const remove = async (name: string, confirm: unknown = name) => send(`/api/knowledge/${name}`, { confirm, deletionTag: await tagFor(name) }, "DELETE");

describe("renaming a knowledge base", () => {
  it("changes its title and nothing else, and records it against the owner", async () => {
    await install("notes", ["course-notes"]);
    const applies = runtime.calls.filter((c) => c.method === "apply").length;
    const renamed = await send("/api/knowledge/course-notes", { title: "  Biology notes " }, "PATCH");
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ name: "course-notes", title: "Biology notes" });
    expect(await names()).toEqual(["course-notes", "recipes"]);
    expect(mounted("notes")).toEqual(["course-notes"]);
    expect(runtime.calls.filter((c) => c.method === "apply").length).toBe(applies);
    expect(await events("knowledge.retitled")).toEqual([{ actorId: owner, subjectAppId: null, knowledgeBase: "course-notes" }]);
    // The same title again records nothing.
    expect((await send("/api/knowledge/course-notes", { title: "Biology notes" }, "PATCH")).status).toBe(200);
    expect((await events("knowledge.retitled")).length).toBe(1);
  });

  it("refuses a title that isn't 1 to 80 characters on one line, an unknown name, and anyone but the owner", async () => {
    for (const title of ["", " ", "x".repeat(81), 7, undefined, "two\nlines"]) {
      expect((await send("/api/knowledge/course-notes", { title }, "PATCH")).status, JSON.stringify(title)).toBe(400);
    }
    expect((await send("/api/knowledge/missing", { title: "x" }, "PATCH")).status).toBe(404);
    expect((await send("/api/knowledge/Bad Name", { title: "x" }, "PATCH")).status).toBe(404);
    expect((await server.request("/api/knowledge/course-notes", { method: "PATCH", body: JSON.stringify({ title: "x" }) })).status).toBe(401);
    expect(await events("knowledge.retitled")).toEqual([]);
  });
});

describe("deleting a knowledge base", () => {
  it("needs its name typed, and is refused for anyone but the owner", async () => {
    for (const confirm of [null, "", "recipe", 7]) expect((await remove("recipes", confirm)).status, JSON.stringify(confirm)).toBe(400);
    expect((await server.request("/api/knowledge/recipes", { method: "DELETE", body: JSON.stringify({ confirm: "recipes" }) })).status).toBe(401);
    expect((await remove("missing")).status).toBe(404);
    expect(await names()).toEqual(["course-notes", "recipes"]);
    expect(runtime.calls.filter((c) => c.method === "deleteKnowledge")).toEqual([]);
  });

  it("deletes one no app has, with its storage, and records it against the owner", async () => {
    const deleted = await remove("recipes");
    expect(deleted.status).toBe(200);
    expect(await names()).toEqual(["course-notes"]);
    expect([...runtime.knowledge]).toEqual(["course-notes"]);
    // The record keeps the name after the knowledge base is gone.
    expect(await events("knowledge.deleted")).toEqual([{ actorId: owner, subjectAppId: null, knowledgeBase: "recipes" }]);
    // The name can be used again.
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
  });

  it("takes it from every running app first, which keeps their other knowledge bases", async () => {
    const notes = await install("notes", ["course-notes", "recipes"]);
    const vault = await install("vault", ["course-notes"]);
    expect((await remove("course-notes")).status).toBe(200);
    expect(mounted("notes")).toEqual(["recipes"]);
    expect(mounted("vault")).toEqual([]);
    expect(await names()).toEqual(["recipes"]);
    expect((await events("knowledge.revoked")).map((e) => [e.actorId, e.subjectAppId, e.knowledgeBase]).sort()).toEqual(
      [
        [owner, notes, "course-notes"],
        [owner, vault, "course-notes"],
      ].sort(),
    );
    expect(await t.db.select().from(appKnowledgeBase)).toHaveLength(1);
  });

  it("deletes nothing when an app can't let go of it, and that app keeps it", async () => {
    await install("notes", ["course-notes"]);
    runtime.failApply = "The engine stopped answering.";
    const refused = await remove("course-notes");
    expect(refused.status).toBe(409);
    const answer = (await refused.json()) as { error: string; message: string };
    expect(answer.error).toBe("in_use");
    expect(answer.message).toContain("notes");
    expect(answer.message).toContain("nothing was deleted");
    expect(await names()).toEqual(["course-notes", "recipes"]);
    expect(runtime.knowledge.has("course-notes")).toBe(true);
    expect(mounted("notes")).toEqual(["course-notes"]);
    expect(await t.db.select().from(appKnowledgeBase)).toHaveLength(1);
    expect(await events("knowledge.deleted")).toEqual([]);
    // Once the app can be applied, deleting again works.
    runtime.failApply = undefined;
    await settled();
    expect((await remove("course-notes")).status).toBe(200);
    expect(await names()).toEqual(["recipes"]);
  });

  it("holds the app through a failed release and refuses new grants of the deleting base", async () => {
    await install("notes", ["course-notes"]);
    await install("vault", []);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const apply = runtime.apply.bind(runtime);
    runtime.apply = async () => {
      entered.resolve();
      await resume.promise;
      throw new Error("Apply failed");
    };
    const deletion = remove("course-notes");
    try {
      await entered.promise;
      expect((await send("/api/apps/notes/knowledge", { bases: [] }, "PUT")).status).toBe(409);
      expect((await send("/api/apps/vault/knowledge", { bases: ["course-notes"] }, "PUT")).status).toBe(409);
    } finally {
      resume.resolve();
      runtime.apply = apply;
    }
    expect((await deletion).status).toBe(409);
    expect(await t.db.select().from(appKnowledgeBase)).toHaveLength(1);
    expect((await send("/api/apps/notes/knowledge", { bases: [] }, "PUT")).status).toBe(202);
    await settled();
    expect(await t.db.select().from(appKnowledgeBase)).toHaveLength(0);
  });

  it("recreates a stopped app without the folder and stops it again", async () => {
    const notes = await install("notes", ["course-notes"]);
    await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.id, notes));
    runtime.running.set("ys-notes", [{ name: "web", role: "app", state: "exited", exitCode: 0, knowledge: ["course-notes"] }]);
    const applies = runtime.calls.filter((c) => c.method === "apply").length;
    expect((await remove("course-notes")).status).toBe(200);
    expect(runtime.calls.filter((c) => c.method === "apply").length).toBe(applies + 1);
    expect(runtime.calls.filter((c) => c.method === "stop").length).toBe(1);
    expect((await t.db.select({ desired: app.desired }).from(app).where(eq(app.id, notes)))[0]!.desired).toBe("stopped");
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: notes, knowledgeBase: "course-notes" }]);
  });

  it("records it for an app that isn't running and only mounted it", async () => {
    const notes = await install("notes", ["course-notes"]);
    await t.db.delete(appKnowledgeBase).where(eq(appKnowledgeBase.appId, notes));
    await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.id, notes));
    runtime.running.set("ys-notes", [{ name: "web", role: "app", state: "exited", exitCode: 0, knowledge: ["course-notes"] }]);
    expect((await remove("course-notes")).status).toBe(200);
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: notes, knowledgeBase: "course-notes" }]);
  });

  it("takes it from an app whose containers still mount it without a grant", async () => {
    const notes = await install("notes", ["course-notes"]);
    // The owner took it away and the apply never ran, so the containers still have the folder.
    await t.db.delete(appKnowledgeBase).where(eq(appKnowledgeBase.appId, notes));
    expect((await remove("course-notes")).status).toBe(200);
    expect(mounted("notes")).toEqual([]);
    expect(await names()).toEqual(["recipes"]);
  });

  it.each([false, true])("preserves the original grant on unknown release, unless the release was already audited (settled=%s)", async (audited) => {
    const id = await install("notes", ["course-notes"]);
    const original = await t.db.select().from(appKnowledgeBase).where(eq(appKnowledgeBase.appId, id));
    const inventory = runtime.apps.bind(runtime);
    const apply = runtime.apply.bind(runtime);
    if (audited) {
      await t.pool.query("create function fail_after_release() returns trigger language plpgsql as $$ begin if new.state = 'running' then raise exception 'interrupted after audit'; end if; return new; end $$");
      await t.pool.query("create trigger interrupt_settlement before update on app for each row execute function fail_after_release()");
    }
    let remainingReads = 0;
    runtime.apply = async (...args) => {
      if (audited) {
        await apply(...args);
        remainingReads = 1;
      } else {
        remainingReads = -1;
        throw new Error("Synthetic release failure");
      }
    };
    runtime.apps = async () => {
      if (remainingReads === -1) throw new RuntimeError("Inventory unavailable", 503, "unavailable");
      if (remainingReads === 1) remainingReads = -1;
      return inventory();
    };
    expect((await remove("course-notes")).status).toBe(409);
    expect(await t.db.select().from(appKnowledgeBase).where(eq(appKnowledgeBase.appId, id))).toEqual(audited ? [] : original);
    expect(await events("knowledge.revoked")).toHaveLength(audited ? 1 : 0);
    expect(runtime.knowledge.has("course-notes")).toBe(true);
    expect(runtime.calls.some((call) => call.method === "deleteKnowledge")).toBe(false);
    runtime.apps = inventory;
    runtime.apply = apply;
    expect((await remove("course-notes")).status).toBe(200);
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: id, knowledgeBase: "course-notes" }]);
  });

  it("preserves a completed release when stopping the app fails, and retries stops independently", async () => {
    const notes = await install("notes", ["course-notes"]);
    const vault = await install("vault", []);
    await t.db.update(app).set({ desired: "stopped", state: "stopped" }).where(eq(app.id, notes));
    runtime.running.set("ys-notes", [{ name: "web", role: "app", state: "exited", knowledge: ["course-notes"] }]);
    const stop = runtime.stop.bind(runtime);
    runtime.stop = async (project) => {
      if (project === "ys-notes") throw new RuntimeError("Cannot stop notes.", 503, "unavailable");
      return stop(project);
    };
    const response = await remove("course-notes");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "stop_failed" });
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: notes, knowledgeBase: "course-notes" }]);
    expect(await t.db.select().from(appKnowledgeBase)).toHaveLength(0);
    expect(mounted("notes")).toEqual([]);
    expect(runtime.knowledge.has("course-notes")).toBe(true);
    await t.db.update(app).set({ desired: "stopped" }).where(eq(app.id, vault));
    await server.apps!.reconcile();
    expect(runtime.calls.filter(call => call.method === "stop" && call.project === "ys-vault")).toHaveLength(1);
    runtime.stop = stop;
    await server.apps!.reconcile();
    expect(runtime.calls.filter(call => call.method === "stop" && call.project === "ys-notes")).toHaveLength(1);
    expect(await events("knowledge.revoked")).toHaveLength(1);
  });

  it("accepts only a fresh confirmation after an identified refusal", async () => {
    runtime.running.set("foreign-worker", [{ name: "other", role: "app", state: "running", knowledge: ["recipes"] }]);
    const dispatch = runtime.deleteKnowledge.bind(runtime);
    let attempt: typeof event.$inferSelect | undefined;
    runtime.deleteKnowledge = async (name, generation, requestId) => {
      [attempt] = await t.db.select().from(event).where(eq(event.id, requestId));
      return dispatch(name, generation, requestId);
    };
    const result = await remove("recipes");
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: "in_use" });
    expect(runtime.knowledge.has("recipes")).toBe(true);
    expect(await events("knowledge.removal_refused")).toHaveLength(1);
    expect(attempt?.type).toBe("knowledge.removal_requested");
    expect(await t.db.select().from(event).where(eq(event.id, attempt!.id))).toEqual([{ ...attempt, type: "knowledge.removal_refused" }]);
    expect(await events("knowledge.deleted")).toEqual([]);
    runtime.running.delete("foreign-worker");
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
    expect(runtime.calls.filter(call => call.method === "deleteKnowledge")).toHaveLength(1);
    expect((await remove("recipes")).status).toBe(200);
    expect(runtime.calls.filter(call => call.method === "deleteKnowledge")).toHaveLength(2);
    expect(await events("knowledge.deleted")).toHaveLength(1);
  });

  it.each(["generic conflict", "wrong dispatch", "wrong generation"])("keeps the fence after %s", async (kind) => {
    let attempts = 0;
    runtime.deleteKnowledge = async (_name, generation, requestId) => {
      attempts++;
      if (kind === "generic conflict") throw new RuntimeError("Conflict.", 409, "engine_error");
      return { deleted: false as const, generation: kind === "wrong generation" ? crypto.randomUUID() : generation,
        requestId: kind === "wrong dispatch" ? crypto.randomUUID() : requestId, message: "Synthetic refusal" };
    };
    const first = await remove("recipes");
    expect((await first.json()) as object).toMatchObject({ error: "removal_unverified" });
    expect((await remove("recipes")).status).toBe(409);
    expect(attempts).toBe(1);
    expect(await events("knowledge.removal_refused")).toEqual([]);
    expect(await events("knowledge.deleted")).toEqual([]);
  });

  it("finishes when it is repeated after the storage was deleted and the record wasn't", async () => {
    const tag = await tagFor("recipes");
    await t.pool.query("create function interrupt_cleanup() returns trigger language plpgsql as $$ begin raise exception 'interrupted'; end $$");
    await t.pool.query("create trigger interrupt before delete on knowledge_base for each row execute function interrupt_cleanup()");
    expect((await remove("recipes")).status).toBe(500);
    expect(runtime.knowledge.has("recipes")).toBe(false);
    expect(await names()).toContain("recipes");
    expect(await events("knowledge.deleted")).toHaveLength(1);
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
    const attempts = () => runtime.calls.filter((call) => call.method === "deleteKnowledge").length;
    expect(attempts()).toBe(1);
    expect(await names()).toContain("recipes");
    await t.pool.query("drop trigger interrupt on knowledge_base");
    runtime.knowledge.add("recipes");
    runtime.generations.set("recipes", crypto.randomUUID());
    runtime.failKnowledge = new RuntimeError("Original disk is offline.", 503, "engine_error");
    expect((await remove("recipes")).status).toBe(200);
    expect(await events("knowledge.deleted")).toEqual([{ actorId: owner, subjectAppId: null, knowledgeBase: "recipes" }]);
    expect(attempts()).toBe(1);
    expect(runtime.knowledge.has("recipes")).toBe(true);
    expect(await names()).toEqual(["course-notes"]);
    runtime.failKnowledge = undefined;
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
    expect((await send("/api/knowledge/recipes", { confirm: "recipes", deletionTag: tag }, "DELETE")).status).toBe(409);
    expect(attempts()).toBe(1);
  });

  it.each([true, false])("retains an uncertain dispatch after a restart when Docker removed the volume = %s", async (removed) => {
    const before = runtime.calls.filter((c) => c.method === "createKnowledge").length;
    let attempts = 0;
    runtime.deleteKnowledge = async () => {
      attempts++;
      if (removed) runtime.knowledge.delete("recipes");
      throw new RuntimeError("The connection closed before the acknowledgement.", 503, "runtime_unavailable");
    };
    expect((await remove("recipes")).status).toBe(503);
    expect(await events("knowledge.deleted")).toEqual([]);
    expect(await events("knowledge.removal_requested")).toHaveLength(1);
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
    const result = await remove("recipes");
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: "removal_unverified" });
    expect(attempts).toBe(1);
    expect(runtime.calls.filter((c) => c.method === "createKnowledge")).toHaveLength(before);
    expect(runtime.knowledge.has("recipes")).toBe(!removed);
    expect(await names()).toContain("recipes");
  });

  it("leaves a missing or replacement volume and the original row alone", async () => {
    runtime.knowledge.delete("recipes");
    expect((await remove("recipes")).status).toBe(409);
    runtime.knowledge.add("recipes");
    runtime.generations.set("recipes", crypto.randomUUID());
    expect((await remove("recipes")).status).toBe(409);
    expect(await events("knowledge.removal_requested")).toEqual([]);
    expect(await events("knowledge.deleted")).toEqual([]);
    expect(runtime.calls.filter((c) => c.method === "deleteKnowledge")).toEqual([]);
    expect(runtime.knowledge.has("recipes")).toBe(true);
    expect(await names()).toContain("recipes");
  });

  it("keeps the record when the storage can't be deleted", async () => {
    runtime.failKnowledge = new RuntimeError("The engine didn't answer.", 502, "engine_error");
    expect((await remove("recipes")).status).toBe(503);
    expect(await events("knowledge.removal_requested")).toEqual([]);
    expect(runtime.knowledge.has("recipes")).toBe(true);
    expect(await names()).toEqual(["course-notes", "recipes"]);
    expect(await events("knowledge.deleted")).toEqual([]);
    await server.close();
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
    runtime.failKnowledge = undefined;
    expect(runtime.calls.filter((call) => call.method === "deleteKnowledge")).toEqual([]);
    expect((await remove("recipes")).status).toBe(200);
    expect(runtime.knowledge.has("recipes")).toBe(false);
    expect(await events("knowledge.deleted")).toHaveLength(1);
  });
});
