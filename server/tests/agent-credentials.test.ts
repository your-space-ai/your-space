// Spec 017 decision 1: a kit names its app credentials and each route the one it is sent with, so a
// setup role uses an admin credential that no record role carries. The owner binds each separately.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword } from "./helpers/owner.ts";
import { TEST_DATA_KEY as key } from "./helpers/env.ts";
import { parseAgentAccess, type AgentAccess, type AppApiAccess } from "../src/apps/agent-kit.ts";
import { decrypt, encrypt } from "../src/apps/settings.ts";
import { moveSettingsToDataKey } from "../src/apps/keys.ts";
import { MIGRATIONS_FOLDER, runMigrations } from "../src/migrate.ts";
import { app } from "../src/db/schema.ts";
import { dashboard, hash, identity, transaction } from "../src/agents/store.ts";
import { bind, createAgent, grant, manageKey } from "../src/agents/owner.ts";
import { callApp, decide, discover, discoverApps, invoke, requestOutcome } from "../src/agents/invoke.ts";
import { dispatchAppAction, resolveAppTarget } from "../src/agents/transport.ts";

vi.mock("../src/agents/transport.ts", () => ({ resolveAppTarget: vi.fn().mockResolvedValue("127.0.0.1:1234"), dispatchAppAction: vi.fn() }));
let t: TestDatabase;
let agent: string, installation: string, owner: string, verifier: string;
const bearer = { location: "header", name: "Authorization", scheme: "Bearer" };
const access = parseAgentAccess({
  credentials: { records: { inject: bearer }, setup: { inject: bearer } },
  routes: {
    list: { method: "GET", path: "/items", effect: "read", credential: "records" },
    create: { method: "POST", path: "/items", credential: "records", approval: "allow" },
    fields: { method: "GET", path: "/meta/fields", effect: "read", credential: "setup" },
    "add-field": { method: "POST", path: "/meta/fields", credential: "setup", approval: "allow" },
  },
  roles: {
    editor: { title: "Editor", routes: ["list", "create"] },
    setup: { title: "Setup", routes: ["fields", "add-field"] },
  },
});
const records = "synthetic-record-key";
const admin = "synthetic-admin-key";
async function install(agentAccess: AgentAccess | AppApiAccess) {
  const [row] = await t.db
    .insert(app)
    .values({
      name: "example",
      title: "Example",
      sourceUrl: "https://example.test/app",
      repo: "sample/app",
      path: "compose.yaml",
      ref: "main",
      commit: "f".repeat(40),
      compose: "{}",
      images: {},
      adaptations: [],
      limits: {},
      installedBy: owner,
      state: "running",
      interface: { service: "app", port: 1234 },
      kit: { kit: 2, agentAccess },
    })
    .returning({ id: app.id });
  return row!.id;
}
const binding = (body: Record<string, unknown>) => transaction(t.db, (c) => bind(c, installation, body, key));
const allow = (roles: string[], revision: number, bindingRevision: number, overrides = {}) =>
  transaction(t.db, (c) => grant(c, owner, agent, installation, { revision, bindingRevision, roles, overrides }));
const actions = async () =>
  (await transaction(t.db, async (c) => discover(c, await identity(c, verifier)))).actions.map((a) => a.actionId).sort();

beforeEach(async () => {
  t = await createTestDatabase();
  await createOwnerWithPassword(t.db);
  owner = (await t.pool.query("select id from actor where kind='human'")).rows[0].id;
  await transaction(t.db, async (c) => {
    agent = (await createAgent(c, owner, "Builder")).id;
    verifier = hash((await manageKey(c, owner, agent)).key!);
  });
  vi.mocked(dispatchAppAction).mockReset().mockResolvedValue({ status: 201, body: { ok: true }, usable: true });
});
afterEach(async () => {
  await t?.destroy();
});

it("parses named credentials, one per route and per role, and refuses a mix", () => {
  expect(access.credentials).toEqual({ records: { inject: bearer }, setup: { inject: bearer } });
  expect(access.routes["add-field"]!.credential).toBe("setup");
  const base = { credentials: { records: { inject: bearer }, setup: { inject: bearer } } };
  const list = { method: "GET", path: "/items", effect: "read", credential: "records" };
  const meta = { method: "POST", path: "/meta", credential: "setup" };
  for (const kit of [
    { ...base, routes: { list, meta }, roles: { both: { title: "Both", routes: ["list", "meta"] } } },
    { ...base, routes: { list: { ...list, credential: undefined } }, roles: {} },
    { ...base, routes: { list: { ...list, credential: "missing" } }, roles: {} },
    { ...base, credential: { binding: "key", inject: bearer }, routes: { list }, roles: {} },
    { credential: { binding: "key", inject: bearer }, routes: { list }, roles: {} },
    { credentials: {}, routes: {}, roles: {} },
  ]) {
    expect(() => parseAgentAccess(JSON.parse(JSON.stringify(kit)))).toThrow();
  }
});

it("sends each route with only its own credential, and never a route whose credential isn't bound", async () => {
  installation = await install(access);
  await expect(binding({ revision: 0, enabledRoles: ["setup"], credentials: { records } })).rejects.toThrow(
    /Supply the setup credential/,
  );
  await expect(binding({ revision: 0, enabledRoles: [], credential: records })).rejects.toThrow(/supply credentials/);
  const first = await binding({ revision: 0, enabledRoles: ["editor"], credentials: { records } });
  await allow(["editor"], 0, first.revision);
  expect(await actions()).toEqual(["create", "list"]);
  const overview = await transaction(t.db, (c) => dashboard(c, owner, key));
  expect(overview.installations[0]).toMatchObject({
    credentials: [
      { name: "records", bound: true },
      { name: "setup", bound: false },
    ],
    roleCredentials: { editor: "records", setup: "setup" },
  });

  // Binding the admin credential later keeps the record grant.
  const second = await binding({ revision: first.revision, enabledRoles: ["editor", "setup"], credentials: { setup: admin } });
  await allow(["editor", "setup"], 1, second.revision);
  expect(await actions()).toEqual(["add-field", "create", "fields", "list"]);
  await invoke(t.db, key, verifier, { installationId: installation, actionId: "create", input: { body: { title: "x" } } });
  await invoke(t.db, key, verifier, { installationId: installation, actionId: "add-field", input: { body: { name: "y" } } });
  const sent = vi.mocked(dispatchAppAction).mock.calls.map(([call]) => call.headers.Authorization);
  expect(sent).toEqual(["Bearer " + records, "Bearer " + admin]);
  const stored = (await t.pool.query("select name, credential from agent_credential order by name")).rows;
  expect(stored.map((row) => row.name)).toEqual(["records", "setup"]);
  expect(JSON.stringify(stored)).not.toContain(admin);
  expect(decrypt(key, stored[1].credential)).toBe(admin);

  // A response that echoes the other bound credential is withheld.
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: { leaked: admin }, usable: true });
  const read = await invoke(t.db, key, verifier, { installationId: installation, actionId: "list" });
  expect(read).toEqual({ id: read.id, status: "unknown" });

  // So is one bound while the app was answering.
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await t.pool.query("update agent_credential set credential=$2 where app_id=$1 and name='setup'", [
      installation,
      encrypt(key, "rotated-admin-key"),
    ]);
    return { status: 200, body: { leaked: "rotated-admin-key" }, usable: true };
  });
  expect((await invoke(t.db, key, verifier, { installationId: installation, actionId: "list" })).status).toBe("unknown");
  await t.pool.query("update agent_credential set credential=$2 where app_id=$1 and name='setup'", [installation, encrypt(key, admin)]);
  // A write the app confirmed stays succeeded when the bound credentials can't be read again.
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await t.pool.query("update agent_credential set credential='unreadable' where app_id=$1 and name='setup'", [installation]);
    return { status: 201, body: { ok: true }, usable: true };
  });
  const confirmed = await invoke(t.db, key, verifier, { installationId: installation, actionId: "create", input: { body: {} } });
  expect(confirmed).toEqual({ id: confirmed.id, status: "succeeded" });
  await t.pool.query("update agent_credential set credential=$2 where app_id=$1 and name='setup'", [installation, encrypt(key, admin)]);
  // A refusal reads nothing again: it stays refused even if the credentials changed meanwhile.
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await t.pool.query("update agent_credential set credential='unreadable' where app_id=$1 and name='setup'", [installation]);
    return { status: 404, body: null, usable: false };
  });
  expect((await invoke(t.db, key, verifier, { installationId: installation, actionId: "list" })).status).toBe("refused");
  await t.pool.query("update agent_credential set credential=$2 where app_id=$1 and name='setup'", [installation, encrypt(key, admin)]);

  // Replacing the admin credential keeps both roles. Disconnecting it withdraws only setup.
  const third = await binding({ revision: second.revision, enabledRoles: ["editor", "setup"], credentials: { setup: admin + "-2" } });
  expect(await actions()).toEqual(["add-field", "create", "fields", "list"]);
  await invoke(t.db, key, verifier, { installationId: installation, actionId: "fields" });
  expect(vi.mocked(dispatchAppAction).mock.lastCall?.[0].headers).toEqual({ Authorization: "Bearer " + admin + "-2" });
  // Removing it leaves the setup role unbindable until it is supplied again.
  await expect(
    binding({ revision: third.revision, enabledRoles: ["editor", "setup"], credentials: { setup: null } }),
  ).rejects.toThrow(/Supply the setup credential/);
  const disconnected = await binding({ revision: third.revision, enabledRoles: ["editor"], credentials: { setup: null } });
  expect(await actions()).toEqual(["create", "list"]);
  expect((await t.pool.query("select name from agent_credential")).rows).toEqual([{ name: "records" }]);
  await binding({ revision: disconnected.revision, enabledRoles: ["editor", "setup"], credentials: { setup: admin } });
  expect(await actions()).toEqual(["create", "list"]);
});

it("keeps single-key grants and approval overrides on replacement and stales pending requests", async () => {
  const single = parseAgentAccess({
    credential: { binding: "service", inject: { location: "header", name: "X-API-Key" } },
    routes: { list: { method: "GET", path: "/items", effect: "read" } },
    // A role with no routes uses no credential.
    roles: { reader: { title: "Reader", routes: ["list"] }, empty: { title: "Empty", routes: [] } },
  });
  installation = await install(single);
  await expect(binding({ revision: 0, enabledRoles: ["reader"], credentials: { service: records } })).rejects.toThrow(
    /supply credential/,
  );
  const bound = await binding({ revision: 0, enabledRoles: ["reader", "empty"], credential: records });
  await allow(["reader", "empty"], 0, bound.revision, { list: "ask" });
  const list = () => invoke(t.db, key, verifier, { installationId: installation, actionId: "list" });
  const pending = await list();
  expect(pending.status).toBe("pending");
  await binding({ revision: bound.revision, enabledRoles: ["reader", "empty"], credential: records + "-2" });
  expect((await t.pool.query("select roles, overrides, revision from agent_grant")).rows).toEqual([
    { roles: ["reader", "empty"], overrides: { list: "ask" }, revision: 1 },
  ]);
  expect(await actions()).toEqual(["list"]);
  expect((await t.pool.query("select status, input from agent_request where id=$1", [pending.id])).rows)
    .toEqual([{ status: "stale", input: null }]);
  const approve = (id: string) => decide(t.db, key, owner, id, { approve: true, revision: 1 });
  await expect(approve(pending.id)).rejects.toMatchObject({ status: 409 });
  const fresh = await list();
  expect(fresh.status).toBe("pending");
  expect(dispatchAppAction).not.toHaveBeenCalled();
  expect((await approve(fresh.id)).status).toBe("succeeded");
  expect(vi.mocked(dispatchAppAction).mock.lastCall?.[0].headers).toEqual({ "X-API-Key": records + "-2" });
  const next = key + "-next";
  await moveSettingsToDataKey(t.db, { dataKey: next, previousDataKey: key });
  const { credential } = (await t.pool.query("select credential from agent_credential")).rows[0];
  expect(decrypt(next, credential)).toBe(records + "-2");
  // A kit change retires its credentials with its grants.
  await t.pool.query("update app set commit=$2 where id=$1", [installation, "e".repeat(40)]);
  expect((await t.pool.query("select count(*) from agent_credential")).rows[0].count).toBe("0");
});

it.each(["replace", "disconnect"] as const)("stops an admitted call when its key changes before delivery (%s)", async (change) => {
  installation = await install(access);
  await binding({ revision: 0, enabledRoles: ["editor"], credentials: { records } });
  await allow(["editor"], 0, 1);
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    // Admission committed. The runtime is resolving the interface and has yet to hand the call to the socket.
    const replace = change === "replace";
    await binding({ revision: 1, enabledRoles: replace ? ["editor"] : [], credentials: { records: replace ? records + "-2" : null } });
    return "127.0.0.1:1234";
  });
  const call = await invoke(t.db, key, verifier, { installationId: installation, actionId: "create", input: { body: {} } });
  expect(call.status).toBe("stale");
  expect((await t.pool.query("select status from agent_request where id=$1", [call.id])).rows).toEqual([{ status: "stale" }]);
  expect(dispatchAppAction).not.toHaveBeenCalled();
});

it("allows an unchanged route key at handoff and lets an in-flight call finish through rotation", async () => {
  installation = await install(access);
  await binding({ revision: 0, enabledRoles: ["editor", "setup"], credentials: { records, setup: admin } });
  await allow(["editor"], 0, 1);
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await binding({ revision: 1, enabledRoles: ["editor", "setup"], credentials: { setup: admin + "-2" } });
    return "127.0.0.1:1234";
  });
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    // The app has the request. Rotation must be able to finish before its response arrives.
    await binding({ revision: 2, enabledRoles: ["editor", "setup"], credentials: { records: records + "-2" } });
    return { status: 200, body: { ok: true }, usable: true };
  });
  const list = () => invoke(t.db, key, verifier, { installationId: installation, actionId: "list" });
  expect(await list()).toMatchObject({ status: "succeeded", result: { ok: true } });
  expect((await list()).status).toBe("succeeded");
  expect(vi.mocked(dispatchAppAction).mock.calls.map(([call]) => call.headers.Authorization))
    .toEqual(["Bearer " + records, "Bearer " + records + "-2"]);
  expect(await actions()).toEqual(["create", "list"]);
});

it("moves a credential bound before 0018 to a row named by its kit's binding", async () => {
  await t.destroy();
  t = await createTestDatabase({ migrate: false });
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
  const before = journal.entries.filter((entry: { tag: string }) => entry.tag < "0018_agent_credentials");
  const folder = mkdtempSync(join(tmpdir(), "ys-before-credentials-"));
  try {
    mkdirSync(join(folder, "meta"));
    for (const { tag } of before) cpSync(join(MIGRATIONS_FOLDER, tag + ".sql"), join(folder, tag + ".sql"));
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: before }));
    await runMigrations(t.pool, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  await createOwnerWithPassword(t.db);
  owner = (await t.pool.query("select id from actor where kind='human'")).rows[0].id;
  const kit = JSON.stringify({ kit: 2, agentAccess: { credential: { binding: "service", inject: bearer }, routes: {}, roles: {} } });
  const id = (
    await t.pool.query(
      `insert into app(name,title,source_url,repo,path,ref,commit,compose,images,adaptations,limits,installed_by,state,kit)
      values ('legacy','Legacy','https://example.test/app','sample/app','compose.yaml','main',$1,'{}','{}','[]','{}',$2,'running',$3) returning id`,
      ["f".repeat(40), owner, kit],
    )
  ).rows[0].id;
  await t.pool.query(
    "insert into agent_binding(app_id,credential,enabled_roles,kit_digest,revision) values ($1,'sealed-value','{}','d',1)",
    [id],
  );
  await runMigrations(t.pool);
  expect((await t.pool.query("select app_id, name, credential from agent_credential")).rows).toEqual([
    { app_id: id, name: "service", credential: "sealed-value" },
  ]);
  expect((await t.pool.query("select credential from agent_binding")).rows).toEqual([{ credential: null }]);
});

it("grants an agent GETs on one API using one bound key, and withdraws them on disconnect", async () => {
  installation = await install(parseAgentAccess({
    api: "/items/", credentials: { records: { inject: bearer }, setup: { inject: { location: "header", name: "Api-Key" } } },
  }));
  const choose = (credential: string | null, revision: number, bindingRevision: number) =>
    transaction(t.db, (c) => grant(c, owner, agent, installation, { credential, revision, bindingRevision }));
  const apps = (secret: string) => transaction(t.db, async (c) => discoverApps(c, await identity(c, secret)));
  const read = (secret = verifier) => callApp(t.db, key, secret, {
    installationId: installation, method: "GET", path: "/items/42?view=full&view=size",
  });
  const otherKey = await transaction(t.db, async (c) => {
    const other = await createAgent(c, owner, "Other");
    return hash((await manageKey(c, owner, other.id)).key!);
  });

  await binding({ revision: 0, credentials: { records } });
  await expect(choose("setup", 0, 1)).rejects.toThrow(/bound app credential/);
  await expect(allow([], 0, 1)).rejects.toThrow();
  expect(await apps(verifier)).toEqual({ apps: [] });
  await binding({ revision: 1, credentials: { setup: admin } });
  await choose("setup", 0, 2);
  expect(await apps(otherKey)).toEqual({ apps: [] });
  expect((await read(otherKey)).status).toBe("denied");
  expect(await apps(verifier)).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items" }] });
  expect(await actions()).toEqual([]);
  expect((await invoke(t.db, key, verifier, { installationId: installation, actionId: "list" })).status).toBe("denied");

  for (const fields of [{ method: "POST" }, { body: null }, { headers: {} }, { credential: "records" }, { path: "/metadata" }])
    await expect(callApp(t.db, key, verifier, { installationId: installation, method: "GET", path: "/items", ...fields })).rejects.toThrow();
  expect(dispatchAppAction).not.toHaveBeenCalled();
  const response = await read();
  expect(response.status).toBe("succeeded");
  const sent = vi.mocked(dispatchAppAction).mock.lastCall?.[0];
  expect(sent).toMatchObject({ method: "GET", path: "/items/42?view=full&view=size" });
  expect(sent?.headers).toEqual({ "Api-Key": admin });
  expect(sent?.body).toBeUndefined();
  expect((await t.pool.query("select route,input from agent_request where id=$1", [response.id])).rows)
    .toEqual([{ route: "GET /items/42", input: null }]);
  expect(await choose("setup", 1, 2)).toEqual({ revision: 1 });
  await expect(choose("setup", 0, 2)).rejects.toThrow(/record changed/i);
  await expect(choose("setup", 1, 1)).rejects.toThrow(/record changed/i);
  expect(await requestOutcome(t.db, verifier, response.id, key)).toEqual(response);
  await expect(requestOutcome(t.db, otherKey, response.id, key)).rejects.toThrow();
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: { echo: records }, usable: true });
  expect((await read()).status).toBe("unknown");

  await choose("records", 1, 2);
  await expect(requestOutcome(t.db, verifier, response.id, key)).rejects.toThrow();
  await binding({ revision: 2, credentials: { records: records + "-new", setup: null } });
  expect((await read()).status).toBe("succeeded");
  expect(vi.mocked(dispatchAppAction).mock.lastCall?.[0].headers).toEqual({ Authorization: "Bearer " + records + "-new" });
  await binding({ revision: 3, credentials: { records: null } });
  await binding({ revision: 4, credentials: { records } });
  expect(await apps(verifier)).toEqual({ apps: [] });
  expect((await read()).status).toBe("denied");
});

it("stops a single-credential GET withdrawn during target resolution and rejects calls on a route kit", async () => {
  installation = await install(parseAgentAccess({ api: "/", credential: { binding: "service", inject: bearer } }));
  await binding({ credential: records, revision: 0 });
  const choose = (credential: string | null, revision: number) =>
    transaction(t.db, (c) => grant(c, owner, agent, installation, { credential, revision, bindingRevision: 1 }));
  await choose("service", 0);
  const read = () => callApp(t.db, key, verifier, { installationId: installation, method: "GET", path: "/items" });
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await choose(null, 1);
    return "127.0.0.1:1234";
  });
  expect((await read()).status).toBe("stale");
  expect(dispatchAppAction).not.toHaveBeenCalled();
  await choose("service", 2);
  expect((await read()).status).toBe("succeeded");

  await t.pool.query("update app set kit=$2 where id=$1", [installation, JSON.stringify({ kit: 2, agentAccess: access })]);
  await binding({ revision: 2, enabledRoles: ["editor"], credentials: { records } });
  await allow(["editor"], 0, 3, { list: "ask" });
  expect((await read()).status).toBe("denied");
  expect((await invoke(t.db, key, verifier, { installationId: installation, actionId: "list" })).status).toBe("pending");
  expect(dispatchAppAction).toHaveBeenCalledTimes(1);
});
