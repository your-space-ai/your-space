// Journey 014, slice 1: local knowledge bases. The owner creates them and gives them to apps whose kits
// ask for knowledge; each change is recorded against the owner. Removing an app, or deleting its data,
// never deletes a knowledge base, and deleting one takes it away from its apps first.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("a kit's knowledge", () => {
  const kit = (more: string, version = 1) => parseKit(`kit: ${version}\n${SOURCE}\ninterface: { service: web, port: 80 }\n${more}`);

  it("asks for knowledge bases at /knowledge, or at the kit's own normalised path", () => {
    expect(kit("knowledge: {}").knowledge).toEqual({ path: "/knowledge" });
    expect(kit("knowledge: { path: /vault }").knowledge).toEqual({ path: "/vault" });
    expect(kit("knowledge: { path: /data/vault/ }").knowledge).toEqual({ path: "/data/vault" });
    expect(kit("knowledge: { path: //data/./vault }").knowledge).toEqual({ path: "/data/vault" });
    // Both kit formats take it: a Your Space that doesn't know it refuses it as an unknown field.
    const agentAccess = "agentAccess: { credential: { binding: service, inject: { location: header, name: X-API-Key } }, roles: { read: { title: Read, routes: [list] } }, routes: { list: { method: GET, path: /items, effect: read } } }";
    expect(kit(`knowledge: {}\n${agentAccess}`, 2).knowledge).toEqual({ path: "/knowledge" });
    // A kit without the field asks for none.
    expect(kit("").knowledge).toBeUndefined();
  });

  it("refuses an unknown field, or a path that is relative, /, names .. or is a system folder", () => {
    for (const [field, message] of [
      ["knowledge: { path: /knowledge, readOnly: true }", /unknown field readOnly/],
      ["knowledge: { path: knowledge }", /absolute/],
      ["knowledge: { path: / }", /can't be \//],
      ["knowledge: { path: /./ }", /can't be \//],
      ["knowledge: { path: /data/../etc }", /\.\./],
      ["knowledge: { path: /.. }", /\.\./],
      ["knowledge: { path: /proc/notes }", /system folder/],
      ["knowledge: { path: /dev }", /system folder/],
      ["knowledge: { path: /etc/resolv.conf }", /in \/etc\/resolv\.conf, a system folder or file/],
      ["knowledge: { path: /etc/hosts/notes }", /in \/etc\/hosts, a system folder or file/],
      ["knowledge: { path: /etc/hostname }", /system folder or file/],
      ["knowledge: { path: '/my notes' }", /folder names/],
      ["knowledge: { path: /.hidden }", /folder names/],
      ["knowledge: { path: /-vault }", /starting with a letter, digit or underscore/],
      ["knowledge: { path: /a/b/c/d/e/f/g/h/i }", /at most 8 folder names deep/],
      [`knowledge: { path: /${"a".repeat(65)} }`, /each 1 to 64/],
      ["knowledge: { path: 7 }", /absolute/],
      ["knowledge: true", /mapping/],
      ["knowledge:", /mapping/],
    ] as const) {
      expect(() => kit(field), field).toThrow(KitError);
      expect(() => kit(field), field).toThrow(message);
    }
  });

  it("needs an interface, where the knowledge bases are mounted", () => {
    expect(() => parseKit(`kit: 1\n${SOURCE}\nknowledge: {}\n`)).toThrow(/needs an interface/);
  });
});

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
    "ys-fixtures/plain/compose.yaml": COMPOSE,
    "ys-fixtures/atlas/compose.yaml": COMPOSE,
    "ys-fixtures/twice/compose.yaml": COMPOSE,
    "ys-fixtures/etc/compose.yaml": COMPOSE,
    ...plainKit("notes", "knowledge: {}\n"),
    ...plainKit("atlas", "knowledge: {}\n"),
    ...plainKit("vault", "knowledge: { path: /vault/ }\n"),
    ...plainKit("plain"),
    ...plainKit("twice"),
    ...plainKit("etc", "knowledge: { path: /etc }\n"),
  });
  server = await startServer(t.db, { apps: { runtime, fetch } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  const signedIn = await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) });
  cookie = cookieHeader(signedIn);
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });

async function waitForJob(jobId: string): Promise<{ state: string; error: string | null }> {
  for (let i = 0; i < 100; i++) {
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as { state: string; error: string | null };
    if (job.state === "succeeded" || job.state === "failed") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("The job didn't finish.");
}

async function createBases(...names: string[]): Promise<void> {
  for (const name of names) {
    const result = await send("/api/knowledge", { name, title: name === "course-notes" ? "Course notes" : name });
    expect(result.status).toBe(201);
  }
}

async function review(name: string) {
  const response = await send("/api/kits/preview", { kitUrl: kitLink(name) });
  expect(response.status).toBe(200);
  return (await response.json()) as { previewId: string; knowledge: { path: string } | null };
}

/** Installs the app, reusing the data kept from an earlier install of it. */
async function install(name: string, knowledge?: string[]): Promise<Response> {
  const { previewId } = await review(name);
  const response = await send("/api/apps", { previewId, reuseData: true });
  if (response.status === 202) expect((await waitForJob(((await response.clone().json()) as { jobId: string }).jobId)).state).toBe("succeeded");
  if (knowledge) {
    expect(lastApply(name).knowledge?.bases).toEqual([]);
    const change = await send(`/api/apps/${name}/knowledge`, { bases: knowledge }, "PUT");
    expect(change.status).toBe(202);
    expect((await waitForJob(((await change.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
  }
  return response;
}

/**
 * The knowledge base of each event of a type, by the name the event keeps, with who it is recorded
 * against, in the order of the knowledge bases' names.
 */
async function events(type: string) {
  return t.db
    .select({ actorId: event.actorId, subjectAppId: event.subjectAppId, knowledgeBase: eventKnowledgeBase.name })
    .from(event)
    .leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
    .where(eq(event.type, type))
    .orderBy(asc(eventKnowledgeBase.name));
}

const grantsOf = async (name: string) =>
  (await t.db.select({ name: knowledgeBase.name }).from(appKnowledgeBase).innerJoin(knowledgeBase, eq(appKnowledgeBase.knowledgeBaseId, knowledgeBase.id)).where(eq(appKnowledgeBase.appId, await appId(name))))
    .map((g) => g.name)
    .sort();

const appId = async (name: string) => (await t.db.select({ id: app.id }).from(app).where(eq(app.name, name)))[0]!.id;
const lastApply = (name: string) => runtime.lastApply(`ys-${name}`)!;

describe("the knowledge API", () => {
  it("refuses everyone but the signed-in owner, and changes nothing", async () => {
    const calls = runtime.calls.length;
    for (const [method, path] of [
      ["GET", "/api/knowledge"],
      ["POST", "/api/knowledge"],
      ["PUT", "/api/apps/notes/knowledge"],
    ] as const) {
      const response = await server.request(path, { method, body: method === "GET" ? undefined : JSON.stringify({ name: "notes", title: "x", bases: [] }) });
      expect(response.status, `${method} ${path}`).toBe(401);
    }
    expect(runtime.calls.length).toBe(calls);
    expect(await t.db.select().from(knowledgeBase)).toEqual([]);
  });

  it("changes knowledge bases only from Your Space's own pages, not from an app's", async () => {
    const host = new URL(server.publicUrl).host;
    for (const origin of [`http://notes.${host}`, "null", "https://elsewhere.example"]) {
      for (const [method, path] of [["POST", "/api/knowledge"], ["PUT", "/api/apps/notes/knowledge"]] as const) {
        const response = await api(path, { method, headers: { origin }, body: JSON.stringify({ name: "notes", title: "x", bases: [] }) });
        expect(response.status, `${method} ${path} from ${origin}`).toBe(403);
      }
    }
    expect(runtime.knowledge.size).toBe(0);
    expect(await t.db.select().from(knowledgeBase)).toEqual([]);
  });
});

describe("knowledge bases", () => {
  it("are created with a fixed name and a title, recorded against the owner", async () => {
    const created = await send("/api/knowledge", { name: "course-notes", title: "Course notes" });
    expect(created.status).toBe(201);
    // Names only: the API never answers with a knowledge base's internal ID.
    expect(await created.json()).toEqual({ name: "course-notes", title: "Course notes" });
    // Without a title, the name is its title.
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
    expect([...runtime.knowledge].sort()).toEqual(["course-notes", "recipes"]);
    expect(await events("knowledge.created")).toEqual([
      { actorId: owner, subjectAppId: null, knowledgeBase: "course-notes" },
      { actorId: owner, subjectAppId: null, knowledgeBase: "recipes" },
    ]);
    const list = (await (await api("/api/knowledge")).json()) as { knowledgeBases: unknown[] };
    expect(list.knowledgeBases).toEqual([
      expect.objectContaining({ name: "course-notes", title: "Course notes", apps: [] }),
      expect.objectContaining({ name: "recipes", title: "recipes", apps: [] }),
    ]);
  });

  it("refuses a name that isn't a folder's, or one that exists, before making anything", async () => {
    await createBases("recipes");
    const calls = runtime.calls.filter((c) => c.method === "createKnowledge").length;
    for (const name of ["Course", "-notes", "notes-", "a/b", "..", "", "a".repeat(41), 7]) {
      const response = await send("/api/knowledge", { name });
      expect(response.status, JSON.stringify(name)).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("bad_name");
    }
    const taken = await send("/api/knowledge", { name: "recipes" });
    expect(taken.status).toBe(409);
    for (const title of [" ", "x".repeat(81), 7]) {
      const response = await send("/api/knowledge", { name: "x", title });
      expect(response.status, JSON.stringify(title)).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("bad_title");
    }
    expect(runtime.calls.filter((c) => c.method === "createKnowledge").length).toBe(calls);
  });

});

describe("giving knowledge bases to apps", () => {
  it("reviews a kit that asks for knowledge with its path, and checks the file with it", async () => {
    expect((await review("notes")).knowledge).toEqual({ path: "/knowledge" });
    expect(runtime.calls.filter((c) => c.method === "check").at(-1)!.spec!.knowledge).toEqual({ path: "/knowledge", bases: [] });
    expect((await review("vault")).knowledge).toEqual({ path: "/vault" });
    expect((await review("plain")).knowledge).toBeNull();
    expect(runtime.calls.filter((c) => c.method === "check").at(-1)!.spec!.knowledge).toBeNull();
  });

  it("installs with no grants and mounts the bases the owner selects on the app page", async () => {
    await createBases("course-notes", "recipes");
    expect((await install("notes", ["course-notes"])).status).toBe(202);
    expect(lastApply("notes").knowledge).toEqual({ path: "/knowledge", bases: ["course-notes"] });
    expect((await install("vault", ["recipes", "course-notes"])).status).toBe(202);
    expect(lastApply("vault").knowledge).toEqual({ path: "/vault", bases: ["course-notes", "recipes"] });
    expect(await events("knowledge.granted")).toEqual(
      expect.arrayContaining([
        { actorId: owner, subjectAppId: await appId("notes"), knowledgeBase: "course-notes" },
        { actorId: owner, subjectAppId: await appId("vault"), knowledgeBase: "course-notes" },
        { actorId: owner, subjectAppId: await appId("vault"), knowledgeBase: "recipes" },
      ]),
    );
    const detail = (await (await api("/api/apps/vault")).json()) as { knowledge: unknown };
    expect(detail.knowledge).toEqual({ path: "/vault", bases: [{ name: "course-notes", title: "Course notes" }, { name: "recipes", title: "recipes" }] });
    const list = (await (await api("/api/knowledge")).json()) as { knowledgeBases: { name: string; apps: { name: string }[] }[] };
    expect(list.knowledgeBases.find((k) => k.name === "course-notes")!.apps.map((a) => a.name).sort()).toEqual(["notes", "vault"]);
  });

  it("gives none to an app whose kit doesn't ask for knowledge, and refuses ones that don't exist", async () => {
    await install("notes");
    expect((await install("plain")).status).toBe(202);
    expect(lastApply("plain").knowledge).toBeNull();
    expect(((await (await api("/api/apps/plain")).json()) as { knowledge: unknown }).knowledge).toBeNull();
    const editor = await send("/api/apps/plain/knowledge", { bases: [] }, "PUT");
    expect(editor.status).toBe(400);
    expect(((await editor.json()) as { error: string }).error).toBe("no_knowledge");
    const missing = await send("/api/apps/notes/knowledge", { bases: ["nope"] }, "PUT");
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: string }).error).toBe("unknown_knowledge_base");
    expect(await t.db.select().from(appKnowledgeBase).where(eq(appKnowledgeBase.appId, await appId("plain")))).toEqual([]);
  });

  it("changes an app's knowledge bases on its page, which applies it again", async () => {
    await createBases("course-notes", "recipes");
    await install("notes");
    const added = await send("/api/apps/notes/knowledge", { bases: ["course-notes", "recipes"] }, "PUT");
    expect(added.status).toBe(202);
    expect((await waitForJob(((await added.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(lastApply("notes").knowledge).toEqual({ path: "/knowledge", bases: ["course-notes", "recipes"] });
    const notesId = await appId("notes");
    await expect.poll(() => server.apps!.isBusy(notesId)).toBe(false);
    const removed = await send("/api/apps/notes/knowledge", { bases: ["recipes"] }, "PUT");
    expect(removed.status).toBe(202);
    expect((await waitForJob(((await removed.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    await expect.poll(() => server.apps!.isBusy(notesId)).toBe(false);
    expect(lastApply("notes").knowledge).toEqual({ path: "/knowledge", bases: ["recipes"] });
    expect(await events("knowledge.revoked")).toEqual([{ actorId: owner, subjectAppId: await appId("notes"), knowledgeBase: "course-notes" }]);
  });

  it("keeps a knowledge base taken away when the apply that would unmount it fails", async () => {
    await createBases("course-notes", "recipes");
    await install("notes", ["recipes"]);
    const notesId = await appId("notes");
    const invalid = await send("/api/apps/notes/knowledge", { bases: null }, "PUT");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: "bad_knowledge" });
    expect(await grantsOf("notes")).toEqual(["recipes"]);
    const revoked = (await events("knowledge.revoked")).length;
    runtime.failApply = "The engine stopped.";
    const taken = await send("/api/apps/notes/knowledge", { bases: [] }, "PUT");
    expect(taken.status).toBe(202);
    const job = await waitForJob(((await taken.json()) as { jobId: string }).jobId);
    await expect.poll(() => server.apps!.isBusy(notesId)).toBe(false);
    runtime.failApply = undefined;
    expect(job.state).toBe("failed");
    // Its containers still mount it, so it keeps its grant, and nothing records it as taken away.
    const detail = (await (await api("/api/apps/notes")).json()) as { knowledge: { bases: { name: string }[] } };
    expect(detail.knowledge.bases.map((base) => base.name)).toEqual(["recipes"]);
    expect((await events("knowledge.revoked")).length).toBe(revoked);
    // Replaced, it keeps what its containers mount: the one taken away, and not the one added, so a
    // failed change never leaves it more than it can mount.
    const granted = (await events("knowledge.granted")).length;
    runtime.failApply = "The engine stopped.";
    const replaced = await send("/api/apps/notes/knowledge", { bases: ["course-notes"] }, "PUT");
    expect((await waitForJob(((await replaced.json()) as { jobId: string }).jobId)).state).toBe("failed");
    await expect.poll(() => server.apps!.isBusy(notesId)).toBe(false);
    runtime.failApply = undefined;
    const kept = (await (await api("/api/apps/notes")).json()) as { knowledge: { bases: { name: string }[] } };
    expect(kept.knowledge.bases.map((base) => base.name)).toEqual(["recipes"]);
    expect((await events("knowledge.granted")).length).toBe(granted);
    expect((await events("knowledge.revoked")).length).toBe(revoked);
    // Applied again as it is, it starts with it.
    const again = await send("/api/apps/notes/knowledge", { bases: ["recipes"] }, "PUT");
    expect((await waitForJob(((await again.json()) as { jobId: string }).jobId)).state).toBe("succeeded");
    expect(lastApply("notes").knowledge).toEqual({ path: "/knowledge", bases: ["recipes"] });
  });

  it("refuses a knowledge base whose folder in the app would be one of the files Docker mounts", async () => {
    // Refused by its name and the kit's path alone, before the knowledge base is looked for.
    await install("etc");
    const refused = await send("/api/apps/etc/knowledge", { bases: ["hosts"] }, "PUT");
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string; message: string })).toMatchObject({ error: "reserved_knowledge_path", message: expect.stringContaining("/etc/hosts") });
  });

  it("installs from a review once, even when two requests read it before either used it", async () => {
    const { previewId } = await review("twice");
    const [first, second] = await Promise.allSettled([server.apps!.install(previewId, {}, false, owner), server.apps!.install(previewId, {}, false, owner)]);
    expect(second).toMatchObject({ status: "rejected", reason: { code: "preview_expired" } });
    expect(first.status).toBe("fulfilled");
    if (first.status === "fulfilled") await first.value.done;
    expect((await t.db.select().from(app).where(eq(app.name, "twice")))[0]).toMatchObject({ state: "running" });
  });
});

describe("removing an app and deleting its data", () => {
  it("rolls back removal and its grant activity if completing the job fails", async () => {
    await createBases("recipes");
    await install("notes", ["recipes"]);
    const notes = await appId("notes");
    const removed = () => t.db.select({ state: app.state, removedAt: app.removedAt }).from(app).where(eq(app.id, notes));
    const revocations = async () => (await events("knowledge.revoked")).filter(e => e.subjectAppId === notes);
    const remove = async () => {
      const response = await send("/api/apps/notes/remove", {});
      expect(response.status).toBe(202);
      const { jobId } = await response.json() as { jobId: string };
      const job = await waitForJob(jobId);
      await expect.poll(() => server.apps!.isBusy(notes)).toBe(false);
      return job.state;
    };
    await t.pool.query("create function fail_completion() returns trigger language plpgsql as $$ begin raise exception 'completion unavailable'; end $$");
    await t.pool.query("create trigger fail_completion before update on install_job for each row when (new.kind = 'remove' and new.state = 'succeeded') execute function fail_completion()");
    expect(await remove()).toBe("failed");
    expect(await removed()).toEqual([{ state: "failed", removedAt: null }]);
    expect(await grantsOf("notes")).toEqual(["recipes"]);
    expect(await revocations()).toEqual([]);
    await t.pool.query("drop trigger fail_completion on install_job");
    expect(await remove()).toBe("succeeded");
    expect((await removed())[0]?.state).toBe("removed");
    expect(await grantsOf("notes")).toEqual([]);
    expect(await revocations()).toEqual([{ actorId: owner, subjectAppId: notes, knowledgeBase: "recipes" }]);
  });

  it("never deletes a knowledge base", async () => {
    await createBases("course-notes", "recipes");
    await install("notes", ["recipes"]);
    const notes = await appId("notes");
    expect(await grantsOf("notes")).toEqual(["recipes"]);
    const fromNotes = async () => (await events("knowledge.revoked")).filter((e) => e.subjectAppId === notes && e.knowledgeBase === "recipes");
    expect(await fromNotes()).toEqual([]);
    const removed = await send("/api/apps/notes/remove", {});
    await waitForJob(((await removed.json()) as { jobId: string }).jobId);
    // A removed app uses no knowledge base, and installing it again starts with the owner's picks.
    expect(await t.db.select().from(appKnowledgeBase).where(eq(appKnowledgeBase.appId, notes))).toEqual([]);
    // Each it had is recorded as taken away, against the owner who removed it, so its grant ends in the knowledge base's history.
    expect(await fromNotes()).toEqual([{ actorId: owner, subjectAppId: notes, knowledgeBase: "recipes" }]);
    expect((await api("/api/apps/notes/data", { method: "DELETE", body: JSON.stringify({ confirm: "notes" }) })).status).toBe(204);
    expect(runtime.calls.some((c) => c.method === "deleteKnowledge")).toBe(false);
    expect([...runtime.knowledge].sort()).toEqual(["course-notes", "recipes"]);
    expect((await t.db.select({ name: knowledgeBase.name }).from(knowledgeBase)).map((k) => k.name).sort()).toEqual(["course-notes", "recipes"]);
  });
});

describe("concurrent grant changes", () => {
  const jobOf = async (response: Response) => ((await response.json()) as { jobId: string }).jobId;

  it("saves an app's change against the grants it has once its job holds it", async () => {
    await install("vault");
    for (const name of ["first", "second", "third"]) expect((await send("/api/knowledge", { name })).status).toBe(201);
    expect((await waitForJob(await jobOf(await send("/api/apps/vault/knowledge", { bases: ["first"] }, "PUT")))).state).toBe("succeeded");
    // The change to third reads vault's grants, then waits, while another change to vault is asked for.
    const apps = server.apps!;
    const grants = apps.grants.bind(apps);
    let reached = () => {};
    const atGrants = new Promise<void>((resolve) => (reached = resolve));
    let go = () => {};
    const resume = new Promise<void>((resolve) => (go = resolve));
    let pause = true;
    apps.grants = async (id, db) => {
      const found = await grants(id, db);
      if (pause) {
        pause = false;
        reached();
        await resume;
      }
      return found;
    };
    try {
      const late = send("/api/apps/vault/knowledge", { bases: ["third"] }, "PUT");
      await atGrants;
      const other = await send("/api/apps/vault/knowledge", { bases: ["second"] }, "PUT");
      expect(apps.isBusy(await appId("vault"))).toBe(true);
      expect([other.status, ((await other.json()) as { error: string }).error]).toEqual([409, "busy"]);
      go();
      const answer = await late;
      expect(answer.status).toBe(202);
      expect((await waitForJob(await jobOf(answer))).state).toBe("succeeded");
    } finally {
      apps.grants = grants;
      go();
    }
    // The grants are exactly one change's, never a mix of both, and they are what vault runs with.
    const saved = await grantsOf("vault");
    expect(saved).toEqual(["third"]);
    expect(lastApply("vault").knowledge!.bases).toEqual(saved);
  });

  it("saves nothing when the job that would apply a change can't be recorded", async () => {
    await createBases("first");
    await install("vault");
    const before = await grantsOf("vault");
    const granted = (await events("knowledge.granted")).length;
    await t.pool.query("create function refuse_jobs() returns trigger language plpgsql as $$ begin raise exception 'no jobs'; end $$");
    await t.pool.query("create trigger refuse_jobs before insert on install_job for each row execute function refuse_jobs()");
    try {
      expect((await send("/api/apps/vault/knowledge", { bases: ["first"] }, "PUT")).status).toBe(500);
    } finally {
      await t.pool.query("drop trigger refuse_jobs on install_job");
      await t.pool.query("drop function refuse_jobs()");
    }
    expect(await grantsOf("vault")).toEqual(before);
    expect((await events("knowledge.granted")).length).toBe(granted);
    // The app isn't left busy: the change works once its job can be recorded.
    expect((await waitForJob(await jobOf(await send("/api/apps/vault/knowledge", { bases: ["first"] }, "PUT")))).state).toBe("succeeded");
    expect(await grantsOf("vault")).toEqual(["first"]);
  });

  it("uses the actual mounts when an apply replaces a base and then fails", async () => {
    await createBases("first", "second");
    await install("vault", ["first"]);
    const id = await appId("vault");
    const changes = async (type: string) => (await events(type)).filter((e) => e.subjectAppId === id);
    const beforeGrants = await changes("knowledge.granted");
    const beforeRevokes = await changes("knowledge.revoked");
    expect(await grantsOf("vault")).toEqual(["first"]);
    const apply = runtime.apply.bind(runtime);
    vi.spyOn(runtime, "apply").mockImplementationOnce(async (spec, emit) => {
      await apply(spec, emit);
      throw new Error("Cleanup failed after the new mounts took effect.");
    });
    const result = await send("/api/apps/vault/knowledge", { bases: ["second"] }, "PUT");
    expect((await waitForJob(await jobOf(result))).state).toBe("failed");
    await expect.poll(() => server.apps!.isBusy(id)).toBe(false);
    expect(await grantsOf("vault")).toEqual(["second"]);
    expect((await runtime.knowledgeUsers("second")).apps).toContain("vault");
    await server.apps!.reconcile();
    for (const [type, base, earlier] of [
      ["knowledge.granted", "second", beforeGrants],
      ["knowledge.revoked", "first", beforeRevokes],
    ] as const) {
      const after = await changes(type);
      expect(after).toHaveLength(earlier.length + 1);
      expect(after.filter(e => e.knowledgeBase === base && e.actorId === owner)).toHaveLength(
        earlier.filter(e => e.knowledgeBase === base && e.actorId === owner).length + 1,
      );
    }
  });

  it("refuses a delayed grant after an interrupted removal takes down the containers", async () => {
    await createBases("first", "third");
    await install("vault", ["first"]);
    const id = await appId("vault");
    const apps = server.apps!;
    const validator = apps as unknown as { knowledgeBases: (...args: unknown[]) => Promise<unknown> };
    const validate = validator.knowledgeBases.bind(apps);
    const down = runtime.down.bind(runtime);
    // Release validation only once the competing removal has ended and released the app.
    vi.spyOn(validator, "knowledgeBases").mockImplementationOnce(async (...args) => {
      const found = await validate(...args);
      vi.spyOn(runtime, "down").mockImplementationOnce(async (project) => {
        await down(project);
        throw new Error("Removal cleanup failed after the containers stopped.");
      });
      expect((await waitForJob(await jobOf(await send("/api/apps/vault/remove", {})))).state).toBe("failed");
      await expect.poll(() => apps.isBusy(id)).toBe(false);
      return found;
    });
    const beforeGrants = await grantsOf("vault");
    const beforeEvents = await events("knowledge.granted");
    const beforeRevokes = await events("knowledge.revoked");
    const calls = runtime.calls.length;
    const response = await send("/api/apps/vault/knowledge", { bases: ["third"] }, "PUT");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "removed" });
    expect(await grantsOf("vault")).toEqual(beforeGrants);
    expect(await events("knowledge.granted")).toEqual(beforeEvents);
    expect(await events("knowledge.revoked")).toEqual(beforeRevokes);
    expect(runtime.calls.slice(calls).some(c => c.method === "apply")).toBe(false);
    expect(runtime.running.has("ys-vault")).toBe(false);
    expect((await t.db.select({ desired: app.desired }).from(app).where(eq(app.id, id)))[0]?.desired).toBe("removed");
  });
});
