// Journey 014, "Synced knowledge bases": Your Space runs one rclone for each synced knowledge base,
// gives it the sign-in and the folder, starts runs, keeps the last result and offers Resync and
// Disconnect. A fake stands in for rclone's remote control. What a sync copies is rclone's own
// behaviour and isn't tested here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { GoogleDrive } from "../src/apps/google-drive.ts";
import { moveSettingsToDataKey } from "../src/apps/keys.ts";
import { folderIdOf, KnowledgeSync } from "../src/apps/knowledge-sync.ts";
import { RcError } from "../src/apps/rclone.ts";
import { RuntimeError } from "../src/apps/runtime-client.ts";
import { encrypt } from "../src/apps/settings.ts";
import { actor, event, eventKnowledgeBase, googleConnection, knowledgeBase, knowledgeSync } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { TEST_DATA_KEY } from "./helpers/env.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { fakeGithub, FakeRuntime } from "./helpers/runtime.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

const FOLDER = "1AbCdEfGhIjKlMnOpQrStUvWxYz012345";
const TOKEN = JSON.stringify({ access_token: "ya29.test", token_type: "Bearer", refresh_token: "1//test-refresh-token", expiry: "2030-01-01T00:00:00.000Z" });

/** A knowledge base's rclone: its remotes, its calls, and the job the next status answers with. */
class FakeRclone {
  calls: { command: string; params: Record<string, unknown> }[] = [];
  remotes: string[] = [];
  jobs = 0;
  /** What `job/status` answers. Undefined means rclone forgot the job, as after a restart. */
  job: { finished: boolean; success: boolean; error: string } | undefined = { finished: false, success: false, error: "" };
  down = false;

  async call<T>(command: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.down) throw new RcError("The sync for this knowledge base isn't running.", 503);
    this.calls.push({ command, params });
    if (command === "job/list") return { runningIds: [] } as T;
    if (command === "config/listremotes") return { remotes: [...this.remotes] } as T;
    if (command === "config/create") this.remotes.push(String(params.name));
    if (command === "config/delete") this.remotes = this.remotes.filter((name) => name !== params.name);
    if (command === "sync/bisync") return { jobid: ++this.jobs } as T;
    if (command === "job/status") {
      if (!this.job) throw new RcError("job not found", 500);
      return { ...this.job, group: "knowledge-bisync" } as T;
    }
    return {} as T;
  }

  of(command: string) {
    return this.calls.filter((call) => call.command === command).map((call) => call.params);
  }
}

let runtime: FakeRuntime;
let rclones: Map<string, FakeRclone>;
let t: TestDatabase;
let server: TestServer;
let cookie: string;
let owner: string;

const rclone = (name: string) => {
  if (!rclones.has(name)) rclones.set(name, new FakeRclone());
  return rclones.get(name)!;
};

beforeEach(async () => {
  runtime = new FakeRuntime();
  rclones = new Map();
  t = await createTestDatabase();
  server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}), rclone, syncIntervalMs: 60_000 } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  cookie = cookieHeader(await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) }));
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
  for (const name of ["course-notes", "recipes"]) expect((await send("/api/knowledge", { name })).status).toBe(201);
});

afterEach(async () => {
  server.apps?.sync?.stop();
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });
const tick = () => server.apps!.sync!.tick();
const connect = (name: string, folder: unknown = `https://drive.google.com/drive/folders/${FOLDER}`) => send(`/api/knowledge/${name}/sync`, { folder }, "PUT");

/** The owner is signed in to Google, with a client and a token as the sign-in stores them. */
async function signedIn(): Promise<void> {
  await t.db.insert(googleConnection).values({ clientId: "client.apps.googleusercontent.com", clientSecret: encrypt(TEST_DATA_KEY, "client-secret"), token: encrypt(TEST_DATA_KEY, TOKEN), accountEmail: "sam.rivera@example.com", createdBy: owner });
}

async function removeBase(name: string) {
  const list = await (await api("/api/knowledge")).json() as { knowledgeBases: { name: string; deletionTag: string }[] };
  return send(`/api/knowledge/${name}`, { confirm: name, deletionTag: list.knowledgeBases.find((base) => base.name === name)?.deletionTag }, "DELETE");
}
async function status(name: string) {
  const list = (await (await api("/api/knowledge")).json()) as { knowledgeBases: { name: string; sync: { folderId: string; running: boolean; result: string | null; message: string | null; lastSyncedAt: string | null } | null }[] };
  return list.knowledgeBases.find((base) => base.name === name)!.sync;
}

const events = async (type: string) =>
  (await t.db.select({ actorId: event.actorId, name: eventKnowledgeBase.name }).from(event).leftJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id)).where(eq(event.type, type))).map((e) => `${e.actorId === owner ? "owner" : "other"} ${e.name}`);

describe("a Drive folder's link", () => {
  it("gives the folder's ID, and anything else is refused", () => {
    expect(folderIdOf(`https://drive.google.com/drive/folders/${FOLDER}`)).toBe(FOLDER);
    expect(folderIdOf(`https://drive.google.com/drive/u/1/folders/${FOLDER}?usp=sharing`)).toBe(FOLDER);
    expect(folderIdOf(`https://drive.google.com/open?id=${FOLDER}`)).toBe(FOLDER);
    expect(folderIdOf(` ${FOLDER} `)).toBe(FOLDER);
    for (const bad of ["", "notes", "https://drive.google.com/drive/my-drive", `https://drive.google.com/file/d/${FOLDER}/view`, `http://drive.google.com/drive/folders/${FOLDER}`, `https://example.com/drive/folders/${FOLDER}`, 7, null]) {
      expect(folderIdOf(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });
});

describe("connecting a knowledge base to a Drive folder", () => {
  it("needs the Google sign-in, a folder's link, an existing knowledge base and the owner", async () => {
    expect((await connect("course-notes")).status).toBe(409);
    await signedIn();
    expect((await connect("course-notes", "not a link")).status).toBe(400);
    expect((await connect("missing")).status).toBe(404);
    expect((await server.request("/api/knowledge/course-notes/sync", { method: "PUT", body: JSON.stringify({ folder: FOLDER }) })).status).toBe(401);
    expect(await t.db.select().from(knowledgeSync)).toEqual([]);
    expect(runtime.calls.filter((c) => c.method === "ensureSync")).toEqual([]);
  });

  it("runs a sync container for it, and its first run is a resync with rclone's options and the remote made in memory", async () => {
    await signedIn();
    expect((await connect("course-notes")).status).toBe(204);
    expect(runtime.synced).toEqual(["course-notes"]);
    expect(await events("knowledge.connected")).toEqual(["owner course-notes"]);
    await tick();
    const rc = rclone("course-notes");
    // The remote is created with the client and the token, and its root is the chosen folder.
    expect(rc.of("config/create")).toEqual([
      {
        name: "drive",
        type: "drive",
        parameters: { client_id: "client.apps.googleusercontent.com", client_secret: "client-secret", token: TOKEN, scope: "drive", root_folder_id: FOLDER, skip_gdocs: true, skip_shortcuts: true },
        opt: { nonInteractive: true },
      },
    ]);
    // Drive is path1 and the knowledge base path2, so the knowledge base's copy keeps its name in a conflict.
    expect(rc.of("sync/bisync")).toEqual([
      {
        path1: "drive:",
        path2: ":local,links:/knowledge/course-notes",
        conflictResolve: "path2",
        resilient: true,
        recover: true,
        maxLock: "2m",
        createEmptySrcDirs: true,
        _filter: { ExcludeRule: ["*.rclonelink"] },
        resync: true,
        resyncMode: "newer",
        _async: true,
        _group: "knowledge-bisync",
      },
    ]);
    expect(await status("course-notes")).toMatchObject({ folderId: FOLDER, running: true, result: null });
    // The token is in no answer of the API.
    expect(JSON.stringify(await (await api("/api/knowledge")).json())).not.toContain("refresh");
  });

  it.each([true, false])("cleans up a partially started worker only when its mount is verified (verified=%s)", async (verified) => {
    await signedIn();
    const ensure = runtime.ensureSyncWorker.bind(runtime);
    runtime.ensureSyncWorker = async (name, generation) => {
      await ensure(name, generation);
      if (!verified) runtime.workerMounts.set(name, crypto.randomUUID());
      throw new RuntimeError("The worker start did not complete.", 503, "engine_error");
    };
    const response = await connect("recipes");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ message: "The worker start did not complete." });
    expect(await status("recipes")).toBeNull();
    expect(runtime.synced).toEqual(verified ? [] : ["recipes"]);
    expect(await events("knowledge.connected")).toEqual([]);
    await tick();
    expect(rclone("recipes").calls).toEqual([]);
    expect(runtime.knowledge.has("recipes")).toBe(true);
  });

  it("preserves the database error if rollback cannot reach the worker", async () => {
    await signedIn();
    await t.pool.query("create function reject_connect() returns trigger language plpgsql as $$ begin raise exception 'fixture-rejected-connection'; end $$");
    await t.pool.query("create trigger reject_connect before insert on knowledge_sync for each row execute function reject_connect()");
    runtime.removeSyncState = async () => { throw new RuntimeError("Cleanup unavailable", 503, "unavailable"); };
    await expect(server.apps!.sync!.connect("recipes", FOLDER, owner)).rejects.toMatchObject({ cause: { message: "fixture-rejected-connection" } });
    expect(await status("recipes")).toBeNull();
    expect(await events("knowledge.connected")).toEqual([]);
  });

  it("isn't kept when no sync container can run, as with apps on another engine", async () => {
    await signedIn();
    runtime.failSync = new RuntimeError("Knowledge bases sync only when apps run on the engine Your Space's server runs on.", 503, "engine_error");
    expect((await connect("course-notes")).status).toBe(503);
    expect(await t.db.select().from(knowledgeSync)).toEqual([]);
  });

  it("does not finish an old remote operation in a replacement connection", async () => {
    await signedIn();
    await connect("course-notes");
    const rc = rclone("course-notes");
    const create = rc.call.bind(rc);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    rc.call = async (command, params) => {
      if (command === "config/create") {
        entered.resolve();
        await resume.promise;
      }
      return create(command, params);
    };
    const pass = tick();
    await entered.promise;
    const sync = server.apps!.sync!;
    const disconnect = sync.disconnect("course-notes", owner);
    const reconnect = sync.connect("course-notes", "replacement-folder", owner);
    try {
      expect(await status("course-notes")).toMatchObject({ folderId: FOLDER });
    } finally {
      resume.resolve();
    }
    await Promise.all([pass, disconnect, reconnect]);
    await tick();
    expect(rc.of("config/create").map((call) => (call.parameters as { root_folder_id: string }).root_folder_id)).toEqual([FOLDER, "replacement-folder"]);
  });

  it("adopts the still-running bisync after its acknowledgement was lost", async () => {
    await signedIn();
    await connect("course-notes");
    const rc = rclone("course-notes");
    const call = rc.call.bind(rc);
    rc.call = async <T>(command: string, params: Record<string, unknown> = {}) => {
      if (command === "job/list") return { runningIds: [17] } as T;
      return call<T>(command, params);
    };
    await tick();
    expect(rc.of("sync/bisync")).toEqual([]);
    const [row] = await t.db.select().from(knowledgeSync);
    expect(row?.jobId).toBe(17);
  });

  it("keeps a Resync requested while a timed ordinary run is starting", async () => {
    await signedIn();
    await connect("course-notes");
    await t.db.update(knowledgeSync).set({ resync: false, requested: false });
    const rc = rclone("course-notes");
    const call = rc.call.bind(rc);
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    rc.call = async (command, params) => {
      if (command === "sync/bisync") {
        entered.resolve();
        await resume.promise;
      }
      return call(command, params);
    };
    const pass = tick();
    await entered.promise;
    const request = server.apps!.sync!.request("course-notes", true, owner);
    resume.resolve();
    await Promise.all([pass, request]);
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    await tick();
    expect(rc.of("sync/bisync").map((params) => params.resync)).toEqual([undefined, true]);
  });

  it("reports a runtime inventory failure on the first pass after restart", async () => {
    await signedIn();
    await connect("course-notes");
    await server.close();
    runtime.syncService = async () => { throw new RuntimeError("Inventory unavailable", 503, "engine_error"); };
    server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}), rclone, syncIntervalMs: 60_000 } });
    await tick();
    const [row] = await t.db.select().from(knowledgeSync);
    expect(row).toMatchObject({ result: "failed", message: "Inventory unavailable" });
  });

  it("creates the remote and runs again after rotating the data key", async () => {
    await signedIn();
    await connect("course-notes");
    const nextKey = "n".repeat(43);
    expect((await moveSettingsToDataKey(t.db, { dataKey: nextKey, previousDataKey: TEST_DATA_KEY })).unreadable).toBe(0);
    const google = new GoogleDrive(t.db, { publicUrl: server.publicUrl, dataKey: nextKey });
    await new KnowledgeSync(server.apps!, google, rclone, 60_000).tick();
    const rc = rclone("course-notes");
    expect(rc.of("config/create")[0]?.parameters).toMatchObject({ token: TOKEN });
    expect(rc.of("sync/bisync")).toHaveLength(1);
  });

  it("is refused for one that already syncs", async () => {
    await signedIn();
    await connect("course-notes");
    expect((await connect("course-notes")).status).toBe(409);
  });
});

describe("the runs of a synced knowledge base", () => {
  beforeEach(async () => {
    await signedIn();
    await connect("course-notes");
    await tick();
  });

  it("never overlap, and the next one starts only when it is due or asked for", async () => {
    const rc = rclone("course-notes");
    await tick();
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(1);
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    expect(await status("course-notes")).toMatchObject({ running: false, result: "synced", message: null });
    expect((await status("course-notes"))!.lastSyncedAt).not.toBeNull();
    // Not due for about a minute.
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(1);
    // Sync now starts one at once, and it is an ordinary run, since the first one worked.
    expect((await send("/api/knowledge/course-notes/sync", {})).status).toBe(204);
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(2);
    expect(rc.of("sync/bisync")[1]).not.toHaveProperty("resync");
    expect(rc.of("config/create")).toHaveLength(1);
    expect(await events("knowledge.sync_requested")).toEqual(["owner course-notes"]);
    // Once the last run is a minute old, the timer starts the next.
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    await t.db.update(knowledgeSync).set({ lastRunAt: new Date(Date.now() - 61_000) });
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(3);
  });

  it("show rclone's own message when a run fails, and Resync is rclone's recovery", async () => {
    const rc = rclone("course-notes");
    rc.job = { finished: true, success: false, error: "too many deletes" };
    await tick();
    expect(await status("course-notes")).toMatchObject({ running: false, result: "failed", message: "too many deletes" });
    // The first run didn't work, so the next is still a resync.
    rc.job = { finished: false, success: false, error: "" };
    expect((await send("/api/knowledge/course-notes/sync", { resync: true })).status).toBe(204);
    await tick();
    expect(rc.of("sync/bisync")[1]).toMatchObject({ resync: true, resyncMode: "newer" });
    expect(await events("knowledge.resync_requested")).toEqual(["owner course-notes"]);
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    expect(await status("course-notes")).toMatchObject({ result: "synced", message: null });
  });

  it("carry on after rclone restarted and forgot the run, with its remote made again", async () => {
    const rc = rclone("course-notes");
    rc.job = undefined;
    rc.remotes = [];
    await tick();
    expect(await status("course-notes")).toMatchObject({ running: false, result: "failed" });
    await t.db.update(knowledgeSync).set({ lastRunAt: new Date(Date.now() - 61_000) });
    rc.job = { finished: false, success: false, error: "" };
    await tick();
    expect(rc.of("config/create")).toHaveLength(2);
    expect(rc.of("sync/bisync")).toHaveLength(2);
  });

  it("keeps one manual request through a worker outage and starts it on recovery", async () => {
    const rc = rclone("course-notes");
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    const before = rc.jobs;
    rc.down = true;
    await server.apps!.sync!.request("course-notes", false, owner);
    await tick();
    expect((await t.db.select().from(knowledgeSync))[0]).toMatchObject({ requested: true, result: "failed" });
    expect(rc.of("sync/bisync")).toHaveLength(before);
    rc.down = false;
    await tick();
    expect((await t.db.select().from(knowledgeSync))[0]).toMatchObject({ requested: false, jobId: before + 1 });
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(before + 1);
    expect(await events("knowledge.sync_requested")).toEqual(["owner course-notes"]);
  });

  it("start the sync container again when it isn't there", async () => {
    const rc = rclone("course-notes");
    rc.down = true;
    const before = runtime.calls.filter((c) => c.method === "ensureSync").length;
    await tick();
    expect(runtime.calls.filter((c) => c.method === "ensureSync").length).toBe(before + 1);
    expect(await status("course-notes")).toMatchObject({ result: "failed", message: "The sync for this knowledge base isn't running." });
  });

  it("use the new token after the owner signs in again, and don't run until the old remote is gone", async () => {
    const rc = rclone("course-notes");
    await server.apps!.sync!.forgetRemotes();
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    // rclone can't delete the old remote this time, so no run starts with the old token.
    const call = rc.call.bind(rc);
    rc.call = async (command, params) => {
      if (command === "config/delete") throw new RcError("rclone is busy", 500);
      return call(command, params);
    };
    await send("/api/knowledge/course-notes/sync", {});
    await tick();
    expect(rc.of("sync/bisync")).toHaveLength(1);
    expect(await status("course-notes")).toMatchObject({ result: "failed", message: "rclone is busy" });
    // The next time it works, the remote is made again with the saved token, and the run starts.
    rc.call = call;
    await send("/api/knowledge/course-notes/sync", {});
    await tick();
    expect(rc.remotes).toEqual(["drive"]);
    expect(rc.of("config/create")).toHaveLength(2);
    expect(rc.of("sync/bisync")).toHaveLength(2);
  });

  it("keep a Resync asked for while a run is under way", async () => {
    const rc = rclone("course-notes");
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    await send("/api/knowledge/course-notes/sync", {});
    await tick();
    // An ordinary run is under way when the owner asks for a Resync.
    rc.job = { finished: false, success: false, error: "" };
    expect((await send("/api/knowledge/course-notes/sync", { resync: true })).status).toBe(204);
    rc.job = { finished: true, success: true, error: "" };
    await tick();
    await tick();
    expect(rc.of("sync/bisync").at(-1)).toMatchObject({ resync: true, resyncMode: "newer" });
  });
});

describe("disconnecting, and what depends on a sync", () => {
  beforeEach(async () => {
    await signedIn();
    await connect("course-notes");
    await connect("recipes");
  });

  it.each(["missing", "ambiguous"])("disconnects and reconnects a healthy base while another volume is %s", async (problem) => {
    if (problem === "missing") runtime.knowledge.delete("recipes");
    else runtime.ambiguous.add("recipes");
    const otherMount = runtime.workerMounts.get("recipes");
    expect((await send("/api/knowledge/course-notes/sync", {}, "DELETE")).status).toBe(204);
    expect((await connect("course-notes")).status).toBe(204);
    expect(runtime.workerMounts.get("recipes")).toBe(otherMount);
    expect(await status("recipes")).not.toBeNull();
    expect(runtime.knowledge.has("recipes")).toBe(problem !== "missing");
    expect(await events("knowledge.disconnected")).toEqual(["owner course-notes"]);
  });

  it.each(["database generation", "worker mount"])("withholds all rclone calls on a mismatched %s", async (problem) => {
    if (problem === "database generation") runtime.generations.set("course-notes", crypto.randomUUID());
    else runtime.workerMounts.set("course-notes", crypto.randomUUID());
    const before = rclone("course-notes").calls.length;
    await tick();
    expect(rclone("course-notes").calls).toHaveLength(before);
    expect(await status("course-notes")).toMatchObject({ result: "failed" });
    expect((await send("/api/knowledge/course-notes/sync", {}, "DELETE")).status).toBe(409);
    expect(await status("course-notes")).not.toBeNull();
    expect(runtime.synced).toContain("course-notes");
    expect(runtime.knowledge.has("course-notes")).toBe(true);
    expect(await events("knowledge.disconnected")).toEqual([]);
  });

  it("removes that knowledge base's sync container and working files, and leaves the other syncing", async () => {
    expect(runtime.synced).toEqual(["course-notes", "recipes"]);
    expect((await send("/api/knowledge/course-notes/sync", {}, "DELETE")).status).toBe(204);
    expect(runtime.synced).toEqual(["recipes"]);
    expect(runtime.calls.filter((c) => c.method === "removeSyncState").map((c) => (c as { project: string }).project)).toEqual(["course-notes"]);
    expect(await status("course-notes")).toBeNull();
    expect(await status("recipes")).not.toBeNull();
    // The knowledge base and its storage stay.
    expect(runtime.knowledge.has("course-notes")).toBe(true);
    expect(await events("knowledge.disconnected")).toEqual(["owner course-notes"]);
    expect((await send("/api/knowledge/course-notes/sync", {})).status).toBe(409);
  });

  it("can be repeated after it failed halfway, and then removes the container", async () => {
    runtime.failSync = new RuntimeError("The engine didn't answer.", 502, "engine_error");
    expect((await send("/api/knowledge/course-notes/sync", {}, "DELETE")).status).toBe(503);
    expect(await status("course-notes")).toMatchObject({ folderId: FOLDER });
    expect(await events("knowledge.disconnected")).toEqual([]);
    expect((await connect("course-notes", "different-folder")).status).toBe(409);
    expect(runtime.synced).toEqual(["course-notes", "recipes"]);
    runtime.failSync = undefined;
    expect((await send("/api/knowledge/course-notes/sync", {}, "DELETE")).status).toBe(204);
    expect(runtime.synced).toEqual(["recipes"]);
    expect(runtime.calls.filter((c) => c.method === "removeSyncState").map((c) => (c as { project: string }).project)).toEqual(["course-notes"]);
  });

  it("keeps the Google sign-in while a knowledge base syncs through it", async () => {
    expect((await send("/api/google-drive", {}, "DELETE")).status).toBe(409);
    await send("/api/knowledge/course-notes/sync", {}, "DELETE");
    await send("/api/knowledge/recipes/sync", {}, "DELETE");
    expect((await send("/api/google-drive", {}, "DELETE")).status).toBe(204);
  });

  it("deletes a local base while unrelated workers are unreachable", async () => {
    expect((await send("/api/knowledge", { name: "local" })).status).toBe(201);
    runtime.failSync = new RuntimeError("Workers unavailable", 503, "engine_error");
    expect((await removeBase("local")).status).toBe(200);
    expect(runtime.synced).toEqual(["course-notes", "recipes"]);
  });

  it("stops existing workers before committing a replacement account configuration", async () => {
    const replace = () => send("/api/google-drive", { clientId: "replacement-client", clientSecret: "replacement-secret" }, "PUT");
    runtime.failSync = new RuntimeError("Cannot stop the worker", 503, "engine_error");
    expect((await replace()).status).toBe(503);
    expect((await t.db.select().from(googleConnection))[0]?.token).toBeTruthy();
    runtime.failSync = undefined;
    expect((await replace()).status).toBe(200);
    expect(runtime.synced).toEqual([]);
    expect((await t.db.select().from(googleConnection))[0]?.token).toBeNull();
  });

  it("ends the sync of a knowledge base that is deleted, before its storage is", async () => {
    expect((await removeBase("recipes")).status).toBe(200);
    expect(runtime.synced).toEqual(["course-notes"]);
    expect((await t.db.select({ name: knowledgeBase.name }).from(knowledgeBase)).map((base) => base.name)).toEqual(["course-notes"]);
    expect(await t.db.select().from(knowledgeSync)).toHaveLength(1);
  });
});
