// Spec 018: the owner saves one app API key per agent and app. The agent lists the apps it has a key
// for and GETs under each kit's API path; Your Space sends the key and the agent never sees it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { startServer, cookieHeader } from "./helpers/server.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { TEST_DATA_KEY as key } from "./helpers/env.ts";
import { parseAgentAccess } from "../src/apps/agent-kit.ts";
import { decrypt } from "../src/apps/settings.ts";
import { moveSettingsToDataKey } from "../src/apps/keys.ts";
import { MIGRATIONS_FOLDER, runMigrations } from "../src/migrate.ts";
import { activity, dashboard, hash, identity, transaction } from "../src/agents/store.ts";
import { createAgent, editAgent, manageKey, setAppKey } from "../src/agents/owner.ts";
import { callApp, discoverApps, requestOutcome } from "../src/agents/call.ts";
import { dispatchAppAction, resolveAppTarget } from "../src/agents/transport.ts";

vi.mock("../src/agents/transport.ts", () => ({ resolveAppTarget: vi.fn().mockResolvedValue("127.0.0.1:1234"), dispatchAppAction: vi.fn() }));
let t: TestDatabase;
let agent: string, installation: string, owner: string, verifier: string, agentKey: string;
const secret = "synthetic-app-key-1";
// A wrapped, nested response, as REST APIs such as Twenty's return one; it reaches the agent unchanged.
const item = { data: { item: { id: "item-1", name: { firstName: "Ada" }, tags: ["x"] } }, totalCount: 1 };
const access = parseAgentAccess({ api: "/items/", key: { header: "Authorization", scheme: "Bearer" } });
// What a kit declared before 2026-11-29, as an app installed then still stores it.
const routeBased = {
  credential: { binding: "service", inject: { location: "header", name: "X-API-Key" } },
  routes: { list: { method: "GET", path: "/items", effect: "read" } },
  roles: { reader: { title: "Reader", routes: ["list"] } },
};
async function install(name: string, agentAccess: unknown = access) {
  const id = (
    await t.pool.query(
      `insert into app(name,title,source_url,repo,path,ref,commit,compose,images,adaptations,limits,installed_by,state,interface,kit)
      values ($1,$2,'https://example.test/app','sample/app','compose.yaml','main',$3,'{}','{}','[]','{}',$4,'running',$5,$6) returning id`,
      [name, name[0]!.toUpperCase() + name.slice(1), "f".repeat(40), owner, { service: name, port: 1234 }, { kit: 2, agentAccess }],
    )
  ).rows[0].id;
  return id as string;
}
const newAgent = (name: string) =>
  transaction(t.db, async (c) => {
    const { id } = await createAgent(c, owner, name);
    const issued = await manageKey(c, owner, id);
    return { id: id as string, verifier: hash(issued.key!), keyId: issued.id as string };
  });
const save = (value: unknown, who = agent, appId = installation) =>
  transaction(t.db, (c) => setAppKey(c, owner, who, appId, { key: value }, key));
const apps = (token = verifier) => transaction(t.db, async (c) => discoverApps(c, await identity(c, token)));
const read = (path = "/items", token = verifier, appId = installation) =>
  callApp(t.db, key, token, { installationId: appId, method: "GET", path });
const sentHeaders = () => vi.mocked(dispatchAppAction).mock.calls.map(([call]) => call.headers);

beforeEach(async () => {
  t = await createTestDatabase();
  await createOwnerWithPassword(t.db);
  owner = (await t.pool.query("select id from actor where kind='human'")).rows[0].id;
  installation = await install("example");
  ({ id: agent, verifier, keyId: agentKey } = await newAgent("Test"));
  vi.mocked(resolveAppTarget).mockReset().mockResolvedValue("127.0.0.1:1234");
  vi.mocked(dispatchAppAction).mockReset().mockResolvedValue({ status: 200, body: item, usable: true });
});
afterEach(async () => {
  await t?.destroy();
});

it("gives an agent GETs under the app's API with the key saved for it, and withdraws them when it is cleared", async () => {
  expect(await apps()).toEqual({ apps: [] });
  expect((await read()).status).toBe("denied");
  for (const value of ["has space", "", "x".repeat(4097), 7, undefined]) await expect(save(value)).rejects.toMatchObject({ status: 400 });
  await expect(transaction(t.db, (c) => setAppKey(c, owner, agent, installation, { key: secret, name: "records" }, key))).rejects.toMatchObject({ status: 400 });
  expect(await save(secret)).toEqual({ access: true });
  const stored = (await t.pool.query("select id,key from agent_app_key")).rows;
  expect(stored).toHaveLength(1);
  expect(stored[0].key).not.toContain(secret);
  expect(decrypt(key, stored[0].key)).toBe(secret);
  expect(await apps()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items" }] });

  // Only a GET under the API path, with nothing else from the agent.
  for (const fields of [{ method: "POST" }, { body: null }, { headers: {} }, { key: "other" }, { path: "/metadata" }, { path: "/itemsx" }])
    await expect(callApp(t.db, key, verifier, { installationId: installation, method: "GET", path: "/items", ...fields })).rejects.toThrow();
  expect(dispatchAppAction).not.toHaveBeenCalled();
  const response = await read("/items/42?view=full&view=size");
  expect(response).toEqual({ id: response.id, status: "succeeded", result: item });
  expect(dispatchAppAction).toHaveBeenCalledWith(
    {
      installation: { id: installation, name: "example", interfaceService: "example", interfacePort: 1234 },
      method: "GET",
      path: "/items/42?view=full&view=size",
      headers: { Authorization: "Bearer " + secret },
    },
    "127.0.0.1:1234",
  );
  const row = (await t.pool.query("select route,app_key_id,result from agent_request where id=$1", [response.id])).rows[0];
  expect(row).toMatchObject({ route: "GET /items/42", app_key_id: stored[0].id });
  expect(row.result).not.toContain("Ada");
  expect(await requestOutcome(t.db, verifier, response.id, key)).toEqual(response);

  // Saving the same key again changes nothing: the receipt stays readable.
  expect(await save(secret)).toEqual({ access: true });
  expect((await t.pool.query("select id from agent_app_key")).rows).toEqual([{ id: stored[0].id }]);
  expect(await requestOutcome(t.db, verifier, response.id, key)).toEqual(response);
  // A replacement is a new key: later calls use it, and receipts of the old one are closed.
  await save(secret + "-2");
  await expect(requestOutcome(t.db, verifier, response.id, key)).rejects.toMatchObject({ status: 403 });
  expect((await read()).status).toBe("succeeded");
  expect(sentHeaders().at(-1)).toEqual({ Authorization: "Bearer " + secret + "-2" });

  expect(await save(null)).toEqual({ access: false });
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
  expect(await apps()).toEqual({ apps: [] });
  expect((await read()).status).toBe("denied");
  expect(dispatchAppAction).toHaveBeenCalledTimes(2);
});

it("keeps two agents' keys and receipts apart, on one app and across apps", async () => {
  const sensor = await install("sensor", parseAgentAccess({ api: "/", key: { header: "X-API-Key" } }));
  const other = await newAgent("Observer");
  await save(secret);
  await save("sensor-fixture", other.id, sensor);
  expect(await apps()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items" }] });
  expect(await apps(other.verifier)).toEqual({ apps: [{ installationId: sensor, appName: "Sensor", api: "/" }] });
  expect((await read("/observations", verifier, sensor)).status).toBe("denied");
  expect((await read("/items", other.verifier)).status).toBe("denied");
  expect(dispatchAppAction).not.toHaveBeenCalled();

  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: [{ degrees: 19 }], usable: true });
  const outcome = await read("/observations?room=hall", other.verifier, sensor);
  expect(outcome).toMatchObject({ status: "succeeded", result: [{ degrees: 19 }] });
  expect(vi.mocked(dispatchAppAction).mock.lastCall?.[0]).toMatchObject({
    installation: { id: sensor, interfaceService: "sensor" },
    path: "/observations?room=hall",
    headers: { "X-API-Key": "sensor-fixture" },
  });
  await expect(requestOutcome(t.db, verifier, outcome.id, key)).rejects.toMatchObject({ status: 403 });
  const { events } = await transaction(t.db, (c) => activity(c, owner));
  expect(events.find((event) => event.id === outcome.id)).toMatchObject({
    agentId: other.id, ownerId: owner, installationId: sensor, call: "GET /observations", status: "succeeded",
  });

  // Each agent's call to the same app carries its own key, and a response that echoes the other's is withheld.
  await save("other-example-key", other.id);
  expect((await read("/items", other.verifier)).status).toBe("succeeded");
  expect(sentHeaders().at(-1)).toEqual({ Authorization: "Bearer other-example-key" });
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: { echo: secret }, usable: true });
  expect(await read("/items", other.verifier)).toEqual({ id: expect.any(String), status: "unknown" });
  // Clearing one agent's key leaves the other's.
  await save(null, other.id);
  expect((await read()).status).toBe("succeeded");
  // An app with no registered interface isn't listed.
  await t.pool.query("update app set interface=null where id=$1", [sensor]);
  expect(await apps(other.verifier)).toEqual({ apps: [] });
});

it("saves no result when the app echoes a key, answers too much or answers with no JSON", async () => {
  await save(secret);
  const echoes = [
    { data: { items: [{ note: "Bad key " + secret }] } },
    { error: JSON.stringify({ header: "Authorization: Bearer " + secret }) },
    { text: "x".repeat(256 * 1024) },
  ];
  for (const body of echoes) {
    vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body, usable: true });
    const outcome = await read();
    expect(outcome).toEqual({ id: outcome.id, status: "unknown" });
    expect(JSON.stringify(await requestOutcome(t.db, verifier, outcome.id, key))).not.toContain(secret);
  }
  // So is a response that echoes a key saved for this app while it was answering.
  const other = await newAgent("Late");
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await save("late-app-key", other.id);
    return { status: 200, body: { leaked: "late-app-key" }, usable: true };
  });
  expect((await read()).status).toBe("unknown");
  // And one that echoes a key cleared while it was answering, which the app may still accept.
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await save(null, other.id);
    return { status: 200, body: { leaked: "late-app-key" }, usable: true };
  });
  expect((await read()).status).toBe("unknown");
  // The transport marks a body that isn't JSON unusable. A 202 says nothing about the outcome.
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: null, usable: false });
  expect((await read()).status).toBe("unknown");
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 202, body: {}, usable: true });
  expect((await read()).status).toBe("unknown");
  vi.mocked(dispatchAppAction).mockRejectedValueOnce(new Error("App transport unavailable"));
  expect((await read()).status).toBe("unknown");
  const results = (await t.pool.query("select result from agent_request where status='unknown'")).rows;
  expect(results).toHaveLength(8);
  expect(results.every((row) => row.result === null)).toBe(true);
  // The check covers saved keys only. Your Space keeps no copy of a cleared key, so one cleared before
  // the call, or saved and cleared while the app answers, isn't recognized.
  for (const value of ["late-app-key", "brief-app-key"]) {
    vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
      if (value === "brief-app-key") {
        await save(value, other.id);
        await save(null, other.id);
      }
      return { status: 200, body: { echoed: value }, usable: true };
    });
    expect(await read()).toMatchObject({ status: "succeeded", result: { echoed: value } });
  }
  // The app's own refusal is reported as one, with nothing passed on.
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 401, body: null, usable: false });
  expect(await read()).toEqual({ id: expect.any(String), status: "refused" });
});

it.each(["replace", "clear", "revoke", "disable", "remove"] as const)(
  "stops an admitted call when its authority ends before delivery (%s)",
  async (change) => {
    await save(secret);
    vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
      // Admission committed. The runtime is resolving the interface and has yet to hand the call to the socket.
      if (change === "replace") await save(secret + "-2");
      if (change === "clear") await save(null);
      if (change === "revoke") await transaction(t.db, (c) => manageKey(c, owner, agent, agentKey, true));
      if (change === "disable") await transaction(t.db, (c) => editAgent(c, owner, agent, { disabled: true }));
      if (change === "remove") await t.pool.query("update app set desired='removed' where id=$1", [installation]);
      return "127.0.0.1:1234";
    });
    const call = await read();
    expect(call.status).toBe("stale");
    expect((await t.pool.query("select status,result from agent_request where id=$1", [call.id])).rows).toEqual([{ status: "stale", result: null }]);
    expect(dispatchAppAction).not.toHaveBeenCalled();
  },
);

it("lets a call already handed off finish through a replacement, and sends the next with the new key", async () => {
  await save(secret);
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    // The app has the request. A replacement must be able to finish before its response arrives.
    await save(secret + "-2");
    return { status: 200, body: { ok: true }, usable: true };
  });
  expect(await read()).toMatchObject({ status: "succeeded", result: { ok: true } });
  expect((await read()).status).toBe("succeeded");
  expect(sentHeaders()).toEqual([{ Authorization: "Bearer " + secret }, { Authorization: "Bearer " + secret + "-2" }]);
});

it("keeps an interrupted claim unknown after its deadline and never sends it again", async () => {
  await save(secret);
  const { id: appKey } = (await t.pool.query("select id from agent_app_key")).rows[0];
  // A stopped process can leave a committed dispatch claim without any upstream response.
  const { id } = (
    await t.pool.query(
      `insert into agent_request(agent_id,key_id,app_id,app_key_id,route,status,expires_at)
      values ($1,$2,$3,$4,'GET /items','dispatching',now() - interval '1 minute') returning id`,
      [agent, agentKey, installation, appKey],
    )
  ).rows[0];
  expect(await requestOutcome(t.db, verifier, id, key)).toEqual({ id, status: "unknown" });
  expect(dispatchAppAction).not.toHaveBeenCalled();
});

it("keeps keys through a change to the installed app and ends them when the app is removed", async () => {
  await save(secret);
  const before = await read();
  // A new kit, commit or Compose file under the same installation keeps its agents' keys (decision 5).
  await t.pool.query("update app set commit=$2, compose='services: {}' where id=$1", [installation, "e".repeat(40)]);
  expect((await apps()).apps).toHaveLength(1);
  expect(await requestOutcome(t.db, verifier, before.id, key)).toEqual(before);
  // Removal ends them, also when the row is kept and the app is installed again under the same ID.
  await t.pool.query("update app set desired='removed' where id=$1", [installation]);
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
  await expect(save(secret)).rejects.toMatchObject({ status: 403 });
  await t.pool.query("update app set desired='running' where id=$1", [installation]);
  expect(await apps()).toEqual({ apps: [] });
  await save(secret);
  await expect(requestOutcome(t.db, verifier, before.id, key)).rejects.toMatchObject({ status: 403 });
  // Deleting the row takes any keys with it.
  await t.pool.query("delete from app where id=$1", [installation]);
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
});

it("lists a stopped app and doesn't call it", async () => {
  await save(secret);
  await t.pool.query("update app set state='stopped' where id=$1", [installation]);
  expect((await apps()).apps).toHaveLength(1);
  await expect(read()).rejects.toMatchObject({ status: 503, code: "app_unavailable" });
  expect(dispatchAppAction).not.toHaveBeenCalled();
});

it("leaves an app whose stored kit is route-based without agent access", async () => {
  const legacy = await install("legacy", routeBased);
  const overview = await transaction(t.db, (c) => dashboard(c, owner));
  expect(overview.installations).toEqual([
    { id: installation, name: "example", title: "Example", source: null, api: "/items" },
    { id: legacy, name: "legacy", title: "Legacy", source: null },
  ]);
  await expect(save(secret, agent, legacy)).rejects.toThrow(/no longer gives agent access/);
  // Even a key row left for it gives nothing.
  await t.pool.query("insert into agent_app_key(agent_id,app_id,key) values ($1,$2,'sealed')", [agent, legacy]);
  expect(await apps()).toEqual({ apps: [] });
  expect((await read("/items", verifier, legacy)).status).toBe("denied");
  expect(await save(null, agent, legacy)).toEqual({ access: false });
  // A key is removable whatever its app offers now, even nothing.
  await t.pool.query("insert into agent_app_key(agent_id,app_id,key) values ($1,$2,'sealed')", [agent, legacy]);
  await t.pool.query("update app set kit='{\"kit\":1}' where id=$1", [legacy]);
  await expect(save(secret, agent, legacy)).rejects.toMatchObject({ status: 403 });
  expect(await save(null, agent, legacy)).toEqual({ access: false });
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
  expect(dispatchAppAction).not.toHaveBeenCalled();
});

it("removes a disabled agent's app keys and moves the others to a replacement data key", async () => {
  const other = await newAgent("Other");
  await save(secret);
  await save("other-app-key", other.id);
  const receipt = await read();
  await transaction(t.db, (c) => editAgent(c, owner, other.id, { disabled: true }));
  const next = key + "-next";
  await moveSettingsToDataKey(t.db, { dataKey: next, previousDataKey: key });
  const rows = (await t.pool.query("select agent_id,key from agent_app_key")).rows;
  expect(rows.map((row) => row.agent_id)).toEqual([agent]);
  expect(decrypt(next, rows[0].key)).toBe(secret);
  expect(await requestOutcome(t.db, verifier, receipt.id, next)).toEqual(receipt);
  const overview = await transaction(t.db, (c) => dashboard(c, owner));
  expect(overview.agents.map((a) => [a.name, a.apps])).toEqual([["Other", []], ["Test", [installation]]]);
});

it("keeps owner cookies and agent keys on separate authority paths", async () => {
  const server = await startServer(t.db);
  try {
    const login = await server.request("/api/auth/sign-in/username", {
      method: "POST",
      body: JSON.stringify({ username: OWNER.username, password: OWNER.password }),
    });
    const cookie = cookieHeader(login);
    const issue = await server.request("/api/agents/" + agent + "/keys", { method: "POST", headers: { cookie }, body: "{}" });
    const token = ((await issue.json()) as { key: string }).key;
    const bearer = { authorization: "Bearer " + token };
    const appKey = "/api/agents/" + agent + "/apps/" + installation;
    const call = (headers: Record<string, string>, path = "/items") =>
      server.request("/api/agent/call", { method: "POST", headers, body: JSON.stringify({ installationId: installation, method: "GET", path }) });

    // The owner's session can't act as an agent, and an agent key can't change its own access.
    expect((await server.request("/api/agent/apps", { headers: { cookie } })).status).toBe(401);
    expect((await call({ cookie })).status).toBe(401);
    expect((await server.request(appKey, { method: "PUT", headers: bearer, body: JSON.stringify({ key: secret }) })).status).toBe(401);
    expect((await server.request(appKey, { method: "PUT", headers: { cookie, origin: "https://other.example.test" }, body: JSON.stringify({ key: secret }) })).status).toBe(403);
    const denied = await call(bearer);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "denied", status: "denied" });

    const saved = await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ key: secret }) });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect(await saved.json()).toEqual({ access: true });
    const listed = await server.request("/api/agent/apps", { headers: bearer });
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items" }] });
    const answered = await call(bearer);
    expect(answered.status).toBe(200);
    const receipt = (await answered.json()) as { id: string };
    expect(receipt).toEqual({ id: receipt.id, status: "succeeded", result: item });
    expect(await (await server.request("/api/agent/requests/" + receipt.id, { headers: bearer })).json()).toEqual(receipt);
    const outside = await call(bearer, "/items/../metadata");
    expect(outside.status).toBe(400);
    expect(await outside.json()).toEqual({ error: "invalid_input", message: "Supply a valid path within the app API." });
    vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 404, body: null, usable: false });
    expect((await call(bearer)).status).toBe(422);

    // Route-based access is gone: its endpoints don't exist for either caller.
    for (const [path, method] of [["/api/agent/actions", "GET"], ["/api/agent/invoke", "POST"]] as const)
      expect((await server.request(path, { method, headers: bearer, ...(method === "POST" ? { body: "{}" } : {}) })).status).toBe(404);
    for (const path of ["/api/agents/installations/" + installation, "/api/agents/" + agent + "/grants/" + installation])
      expect((await server.request(path, { method: "PUT", headers: { cookie }, body: "{}" })).status).toBe(404);

    const overview = await (await server.request("/api/agents/dashboard", { headers: { cookie } })).text();
    expect(overview).not.toContain(token);
    expect(overview).not.toContain(secret);
    expect(JSON.parse(overview)).toMatchObject({ agents: [{ id: agent, apps: [installation] }], installations: [{ id: installation, api: "/items" }] });
    const cleared = await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ key: null }) });
    expect(await cleared.json()).toEqual({ access: false });
    expect((await call(bearer)).status).toBe(403);
    expect((await server.request("/api/agent/requests/" + receipt.id, { headers: bearer })).status).toBe(403);
  } finally {
    await server.close();
  }
});

it("upgrades a workspace with route-based access: nothing carries over, and its app says why", async () => {
  await t.destroy();
  t = await createTestDatabase({ migrate: false });
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"));
  const before = journal.entries.filter((entry: { tag: string }) => entry.tag < "0019");
  expect(before.at(-1).tag).toBe("0018_agent_credentials");
  const folder = mkdtempSync(join(tmpdir(), "ys-before-app-keys-"));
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
  installation = await install("legacy", routeBased);
  // createAgent and manageKey touch only tables this migration leaves alone.
  ({ id: agent, verifier, keyId: agentKey } = await newAgent("Carried"));
  await t.pool.query("insert into agent_binding(app_id,enabled_roles,kit_digest,revision) values ($1,'{reader}','d',1)", [installation]);
  await t.pool.query("insert into agent_credential(app_id,name,credential) values ($1,'service','sealed-value')", [installation]);
  await t.pool.query(
    `insert into agent_grant(app_id,agent_id,roles,ask_all_writes,overrides,revision) values ($1,$2,'{reader}',false,'{"list":"ask"}',1)`,
    [installation, agent],
  );
  await t.pool.query(
    `insert into agent_request(agent_id,key_id,app_id,route,status,input,result,binding_revision,grant_revision,expires_at)
    values ($1,$2,$3,'list','pending','sealed-input',null,1,1,now()+interval '15 minutes'),
           ($1,$2,$3,'list','succeeded',null,'sealed-result',1,1,now())`,
    [agent, agentKey, installation],
  );

  await runMigrations(t.pool);
  const gone = await t.pool.query(
    "select to_regclass('agent_binding') as binding, to_regclass('agent_credential') as credential, to_regclass('agent_grant') as agent_grant, to_regproc('retire_agent_binding') as retire",
  );
  expect(gone.rows).toEqual([{ binding: null, credential: null, agent_grant: null, retire: null }]);
  const columns = (await t.pool.query("select column_name from information_schema.columns where table_name='agent_request' order by 1")).rows;
  expect(columns.map((row) => row.column_name)).toEqual(
    ["agent_id", "app_id", "app_key_id", "created_at", "expires_at", "id", "key_id", "result", "route", "status"],
  );
  // The activity history stays; nothing stays pending and no earlier result stays readable.
  expect((await t.pool.query("select route,status,result,app_key_id from agent_request order by status")).rows).toEqual([
    { route: "list", status: "stale", result: null, app_key_id: null },
    { route: "list", status: "succeeded", result: null, app_key_id: null },
  ]);
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);

  const overview = await transaction(t.db, (c) => dashboard(c, owner));
  expect(overview.agents).toMatchObject([{ id: agent, apps: [] }]);
  expect(overview.installations).toEqual([{ id: installation, name: "legacy", title: "Legacy", source: null }]);
  expect(overview.events).toHaveLength(2);
  expect(await apps()).toEqual({ apps: [] });
  expect((await read("/items")).status).toBe("denied");
  // The app can still be removed.
  await t.pool.query("update app set desired='removed' where id=$1", [installation]);
});
