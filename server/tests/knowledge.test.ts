// Journey 014: the owner creates knowledge bases, which belong to Your Space. Each is recorded
// against the owner, and its storage is made before its record.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { RuntimeError } from "../src/apps/runtime-client.ts";
import { actor, event, eventKnowledgeBase, knowledgeBase } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { fakeGithub, FakeRuntime } from "./helpers/runtime.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

let runtime: FakeRuntime;
let t: TestDatabase;
let server: TestServer;
let cookie: string;
let owner: string;

beforeEach(async () => {
  runtime = new FakeRuntime();
  t = await createTestDatabase();
  server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}) } });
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
const creates = () => runtime.calls.filter((c) => c.method === "createKnowledge").length;

/** The knowledge base of each event of a type, by the name the event keeps, with who it is recorded against. */
async function events(type: string) {
  return t.db
    .select({ actorId: event.actorId, subjectAppId: event.subjectAppId, knowledgeBase: eventKnowledgeBase.name })
    .from(event)
    .leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
    .where(eq(event.type, type))
    .orderBy(asc(eventKnowledgeBase.name));
}

describe("the knowledge API", () => {
  it("refuses everyone but the signed-in owner, and changes nothing", async () => {
    for (const method of ["GET", "POST"] as const) {
      const response = await server.request("/api/knowledge", { method, body: method === "GET" ? undefined : JSON.stringify({ name: "notes", title: "x" }) });
      expect(response.status, method).toBe(401);
    }
    expect(creates()).toBe(0);
    expect(await t.db.select().from(knowledgeBase)).toEqual([]);
  });

  it("creates a knowledge base only from Your Space's own pages, not from an app's", async () => {
    const host = new URL(server.publicUrl).host;
    for (const origin of [`http://notes.${host}`, "null", "https://elsewhere.example"]) {
      const response = await api("/api/knowledge", { method: "POST", headers: { origin }, body: JSON.stringify({ name: "notes", title: "x" }) });
      expect(response.status, origin).toBe(403);
    }
    expect(runtime.knowledge.size).toBe(0);
    expect(await t.db.select().from(knowledgeBase)).toEqual([]);
  });
});

describe("knowledge bases", () => {
  it("are created with a fixed name and a title, recorded against the owner", async () => {
    const created = await send("/api/knowledge", { name: "course-notes", title: "Course notes" });
    expect(created.status).toBe(201);
    // The API answers with names only, never with a knowledge base's internal ID.
    expect(await created.json()).toEqual({ name: "course-notes", title: "Course notes" });
    // Without a title, the name is its title.
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
    expect([...runtime.knowledge].sort()).toEqual(["course-notes", "recipes"]);
    expect(await events("knowledge.created")).toEqual([
      { actorId: owner, subjectAppId: null, knowledgeBase: "course-notes" },
      { actorId: owner, subjectAppId: null, knowledgeBase: "recipes" },
    ]);
    const list = (await (await api("/api/knowledge")).json()) as { knowledgeBases: Record<string, unknown>[] };
    expect(list.knowledgeBases.map(({ name, title }) => ({ name, title }))).toEqual([
      { name: "course-notes", title: "Course notes" },
      { name: "recipes", title: "recipes" },
    ]);
    expect(Object.keys(list.knowledgeBases[0]!).sort()).toEqual(["apps", "createdAt", "deletionTag", "name", "sync", "title"]);
  });

  it("refuses a name that isn't a folder's, or one that exists, before making anything", async () => {
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
    const before = creates();
    for (const name of ["Course", "-notes", "notes-", "a/b", "..", "", "a".repeat(41), 7]) {
      const response = await send("/api/knowledge", { name });
      expect(response.status, JSON.stringify(name)).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("bad_name");
    }
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(409);
    for (const title of [" ", "x".repeat(81), 7, "notes\u0000", "two\nlines"]) {
      const response = await send("/api/knowledge", { name: "x", title });
      expect(response.status, JSON.stringify(title)).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("bad_title");
    }
    expect(creates()).toBe(before);
  });

  it("saves no record when the storage can't be made, and a retry finishes it", async () => {
    runtime.failKnowledge = new RuntimeError("A volume of that name exists, but Your Space didn't make it.", 409, "engine_error");
    const refused = await send("/api/knowledge", { name: "notes" });
    expect(refused.status).toBe(409);
    expect(await t.db.select().from(knowledgeBase)).toEqual([]);
    expect(await events("knowledge.created")).toEqual([]);
    // The engine not answering is the runtime manager's problem, not a mistake in the request.
    runtime.failKnowledge = new RuntimeError("The engine didn't answer.", 502, "engine_error");
    expect((await send("/api/knowledge", { name: "notes" })).status).toBe(503);
    runtime.failKnowledge = undefined;
    expect((await send("/api/knowledge", { name: "notes" })).status).toBe(201);
    expect((await events("knowledge.created")).length).toBe(1);
  });

  it("refuses a second request for a name while the first is still making its storage", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => (entered = resolve));
    const make = runtime.createKnowledge.bind(runtime);
    runtime.createKnowledge = async (name) => {
      entered();
      await held;
      return make(name);
    };
    const first = send("/api/knowledge", { name: "notes" });
    // The second arrives once the first has reached the runtime manager.
    await reached;
    const second = await send("/api/knowledge", { name: "notes" });
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe("busy");
    release();
    expect((await first).status).toBe(201);
    expect(await t.db.select({ name: knowledgeBase.name }).from(knowledgeBase)).toEqual([{ name: "notes" }]);
  });
});
