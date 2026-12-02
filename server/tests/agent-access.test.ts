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
import { activity, dashboard, hash, identity, limits, setLimits, transaction, waitingCount } from "../src/agents/store.ts";
import { createAgent, editAgent, manageKey, setAppKey } from "../src/agents/owner.ts";
import { callApp, decide, discoverApps, requestOutcome } from "../src/agents/call.ts";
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
const setWrites = (writes: unknown, who = agent, appId = installation) =>
  transaction(t.db, (c) => setAppKey(c, owner, who, appId, { writes }, key));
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
  expect(await apps()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items", writes: "none" }] });

  // Only a known method under the API path, with nothing else from the agent, and no body on a GET.
  for (const fields of [{ method: "HEAD" }, { method: "get" }, { body: null }, { headers: {} }, { key: "other" }, { path: "/metadata" }, { path: "/itemsx" }, { path: 7 }])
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
  // The agent got the app's reply in the answer to its call. Nothing of the reply is kept, so the
  // request's row holds no content and a later lookup returns the status alone.
  const row = (await t.pool.query("select * from agent_request where id=$1", [response.id])).rows[0];
  expect(row).toMatchObject({ route: "GET /items/42", app_key_id: stored[0].id, status: "succeeded" });
  expect(row).toMatchObject({ input: null, reply: null, reply_until: null, decision: null });
  expect(JSON.stringify(row)).not.toContain("Ada");
  const receipt = { id: response.id, status: "succeeded" };
  expect(await requestOutcome(t.db, verifier, response.id, key)).toEqual({ id: receipt.id, status: receipt.status });

  // Saving the same key again changes nothing.
  expect(await save(secret)).toEqual({ access: true });
  expect((await t.pool.query("select id from agent_app_key")).rows).toEqual([{ id: stored[0].id }]);
  // A replacement is a new key, and later calls use it. The status of an earlier call stays readable.
  await save(secret + "-2");
  expect(await requestOutcome(t.db, verifier, response.id, key)).toEqual({ id: receipt.id, status: receipt.status });
  expect((await read()).status).toBe("succeeded");
  expect(sentHeaders().at(-1)).toEqual({ Authorization: "Bearer " + secret + "-2" });

  expect(await save(null)).toEqual({ access: false });
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
  expect(await apps()).toEqual({ apps: [] });
  expect((await read()).status).toBe("denied");
  expect(dispatchAppAction).toHaveBeenCalledTimes(2);
});

const write = (method: string, path: string, json?: unknown, token = verifier) =>
  callApp(t.db, key, token, { installationId: installation, method, path, ...(json === undefined ? {} : { body: json }) });

it("keeps a saved key read only until the owner lets the agent write, per agent and app", async () => {
  await expect(setWrites("allow")).rejects.toMatchObject({ status: 400, message: "Save the app's API key first." });
  await save(secret);
  expect((await apps()).apps[0]).toMatchObject({ writes: "none" });
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) expect((await write(method, "/items/1")).status).toBe("denied");
  expect(dispatchAppAction).not.toHaveBeenCalled();
  for (const value of ["always", "", true, null]) await expect(setWrites(value)).rejects.toMatchObject({ status: 400 });
  await expect(transaction(t.db, (c) => setAppKey(c, owner, agent, installation, {}, key))).rejects.toMatchObject({ status: 400 });
  await expect(transaction(t.db, (c) => setAppKey(c, owner, agent, installation, { key: null, writes: "allow" }, key))).rejects.toMatchObject({ status: 400 });

  // Another agent's setting for the same app, and this agent's for another app, are their own.
  const other = await newAgent("Observer");
  await save("other-key", other.id);
  expect(await setWrites("allow")).toEqual({ access: true });
  const keyId = (await t.pool.query("select id from agent_app_key where agent_id=$1", [agent])).rows[0].id;
  expect((await apps()).apps[0]).toMatchObject({ writes: "allow" });
  expect((await write("POST", "/items", {})).status).toBe("succeeded");
  expect((await write("POST", "/items", {}, other.verifier)).status).toBe("denied");
  expect(sentHeaders()).toEqual([{ Authorization: "Bearer " + secret }]);
  const seen = (await transaction(t.db, (c) => dashboard(c, owner, key))).agents.map((a) => [a.name, a.apps, a.access]);
  expect(seen).toEqual([["Observer", [installation], { [installation]: "none" }], ["Test", [installation], { [installation]: "allow" }]]);

  // The setting isn't a new key, so receipts stay readable. A replacement key keeps the setting.
  const done = await read();
  await setWrites("none");
  expect(await requestOutcome(t.db, verifier, done.id, key)).toEqual({ id: done.id, status: done.status });
  expect((await write("DELETE", "/items/1")).status).toBe("denied");
  expect((await read()).status).toBe("succeeded");
  await transaction(t.db, (c) => setAppKey(c, owner, agent, installation, { key: secret + "-2", writes: "allow" }, key));
  await save(secret + "-3");
  const row = (await t.pool.query("select id,writes from agent_app_key where agent_id=$1", [agent])).rows[0];
  expect(row.writes).toBe("allow");
  expect(row.id).not.toBe(keyId);
  // The access is the agent's, so rotating the agent's own key keeps it too.
  const rotated = await transaction(t.db, (c) => manageKey(c, owner, agent, agentKey));
  verifier = hash(rotated.key!);
  expect((await apps()).apps[0]).toMatchObject({ writes: "allow" });
  expect((await write("POST", "/items", {})).status).toBe("succeeded");
  // A key saved after the access was removed starts read only again.
  await save(null);
  await save(secret);
  expect((await apps()).apps[0]).toMatchObject({ writes: "none" });
});

it("doesn't send a write whose leave the owner withdrew before the handoff", async () => {
  await save(secret);
  await setWrites("allow");
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await setWrites("none");
    return "127.0.0.1:1234";
  });
  expect((await write("POST", "/items", {})).status).toBe("stale");
  // A read admitted before the same write is still sent.
  await setWrites("allow");
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await setWrites("none");
    return "127.0.0.1:1234";
  });
  expect((await read()).status).toBe("succeeded");
  expect(dispatchAppAction).toHaveBeenCalledTimes(1);
});

const waiting = async () => (await transaction(t.db, (c) => dashboard(c, owner, key))).waiting;
const answer = (id: string, approve: unknown) => decide(t.db, key, owner, id, { approve });

it("holds a write for the owner under an answer that asks, and sends the exact request once it is approved", async () => {
  await save(secret);
  await setWrites("ask");
  expect((await apps()).apps[0]).toMatchObject({ writes: "ask" });
  const body = { name: { firstName: "Ada" }, note: "body-marker" };
  const asked = await write("POST", "/items?depth=1", body);
  expect(asked).toEqual({ id: asked.id, status: "pending" });
  expect((await read()).status).toBe("succeeded");
  expect(dispatchAppAction).toHaveBeenCalledTimes(1);
  expect(await requestOutcome(t.db, verifier, asked.id, key)).toEqual(asked);
  // The owner sees the request as the agent made it. It is stored encrypted, for a day.
  expect(await waiting()).toEqual([
    { id: asked.id, agentId: agent, installationId: installation, method: "POST", path: "/items?depth=1", body, createdAt: expect.any(Date), expiresAt: expect.any(Date) },
  ]);
  const held = (await t.pool.query("select route,input,expires_at-created_at as wait from agent_request where id=$1", [asked.id])).rows[0];
  expect(held.route).toBe("POST /items");
  expect(held.input).not.toContain("body-marker");
  expect(held.wait.days).toBe(1);

  for (const value of ["yes", 1, undefined]) await expect(answer(asked.id, value)).rejects.toMatchObject({ status: 400 });
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 201, body: item, usable: true });
  const done = await answer(asked.id, true);
  expect(done).toEqual({ id: asked.id, status: "succeeded", result: item });
  expect(vi.mocked(dispatchAppAction).mock.calls.at(-1)![0]).toMatchObject({ method: "POST", path: "/items?depth=1", body: JSON.stringify(body), headers: { Authorization: "Bearer " + secret } });
  // The request is deleted the moment it is approved. The app's reply is kept encrypted for the owner's
  // set time, 24 hours unless the owner picked another, and its agent can read it more than once.
  const kept = (await t.pool.query("select status,decision,input,reply,reply_until-now() as left from agent_request where id=$1", [asked.id])).rows[0];
  expect(kept).toMatchObject({ status: "succeeded", decision: "approved", input: null });
  expect(kept.reply).not.toContain("Ada");
  expect(kept.left.hours).toBe(23);
  expect(await requestOutcome(t.db, verifier, asked.id, key)).toEqual(done);
  expect(await requestOutcome(t.db, verifier, asked.id, key)).toEqual(done);
  // The reply belongs to the agent, so it stays readable when either key changes.
  await save(secret + "-2");
  const rotated = await transaction(t.db, (c) => manageKey(c, owner, agent, agentKey));
  verifier = hash(rotated.key!);
  expect(await requestOutcome(t.db, verifier, asked.id, key)).toEqual(done);
  await save(secret);
  // When its time is up the reply is deleted, and the request keeps its status.
  await t.pool.query("update agent_request set reply_until=now()-interval '1 second' where id=$1", [asked.id]);
  expect(await requestOutcome(t.db, verifier, asked.id, key)).toEqual({ id: asked.id, status: "succeeded" });
  expect((await t.pool.query("select reply,reply_until from agent_request where id=$1", [asked.id])).rows).toEqual([{ reply: null, reply_until: null }]);
  // An approval is used once.
  await expect(answer(asked.id, true)).rejects.toMatchObject({ status: 409 });
  await expect(answer(asked.id, false)).rejects.toMatchObject({ status: 409 });
  expect(dispatchAppAction).toHaveBeenCalledTimes(2);
  expect(await waiting()).toEqual([]);

  // A denied request is never sent, and the agent reads that it was rejected.
  const second = await write("DELETE", "/items/1");
  expect(await answer(second.id, false)).toEqual({ id: second.id, status: "rejected" });
  // Nothing of the request is kept once it is decided, only the method and path Activity shows.
  expect((await t.pool.query("select route,status,decision,input,reply from agent_request where id=$1", [second.id])).rows).toEqual([
    { route: "DELETE /items/1", status: "rejected", decision: "denied", input: null, reply: null },
  ]);
  expect(await requestOutcome(t.db, verifier, second.id, key)).toEqual({ id: second.id, status: "rejected" });
  await expect(answer(second.id, true)).rejects.toMatchObject({ status: 409 });
  expect(dispatchAppAction).toHaveBeenCalledTimes(2);
  const events = (await transaction(t.db, (c) => activity(c, owner))).events;
  expect(events.map((e) => [e.call, e.status, e.decision])).toEqual([
    ["DELETE /items/1", "rejected", "denied"], ["GET /items", "succeeded", null], ["POST /items", "succeeded", "approved"],
  ]);
  // Another owner's request, or an unknown one, can't be decided.
  await expect(decide(t.db, key, agent, second.id, { approve: true })).rejects.toMatchObject({ status: 403 });
});

it("asks only before a delete under that answer, and holds at most twenty requests per agent", async () => {
  await save(secret);
  await setWrites("ask_delete");
  expect((await write("POST", "/items", {})).status).toBe("succeeded");
  expect((await write("PATCH", "/items/1", {})).status).toBe("succeeded");
  const first = await write("DELETE", "/items/1");
  expect(first.status).toBe("pending");
  for (let n = 2; n <= 20; n++) expect((await write("DELETE", "/items/" + n)).status).toBe("pending");
  await expect(write("DELETE", "/items/21")).rejects.toMatchObject({ status: 429, code: "too_many_waiting" });
  expect(await waiting()).toHaveLength(20);
  // A request that isn't well formed is refused when it is made, not held.
  await expect(write("DELETE", "/metadata/1")).rejects.toThrow("outside the app API");
  await answer(first.id, false);
  expect((await write("DELETE", "/items/21")).status).toBe("pending");
  expect(dispatchAppAction).toHaveBeenCalledTimes(2);
});

it("keeps a waiting write through a change of either key, and never sends it once the access, the owner's answer or its time has gone", async () => {
  await save(secret);
  await setWrites("ask");
  const ask = async () => (await write("POST", "/items", { n: 1 })).id;
  const state = async (id: string) => (await t.pool.query("select status,input from agent_request where id=$1", [id])).rows[0];
  const gone = { status: "stale", input: null };

  // A waiting write belongs to the agent. It stays when the app's API key is replaced and when the
  // agent's own key is revoked and a new one issued, and an approval then sends it with the API key
  // saved at that moment.
  let id = await ask();
  await save(secret + "-2");
  await transaction(t.db, (c) => manageKey(c, owner, agent, agentKey, true));
  const fresh = await transaction(t.db, (c) => manageKey(c, owner, agent));
  verifier = hash(fresh.key!);
  expect((await state(id)).status).toBe("pending");
  expect(await waiting()).toHaveLength(1);
  expect((await answer(id, true)).status).toBe("succeeded");
  expect(sentHeaders().at(-1)).toEqual({ Authorization: "Bearer " + secret + "-2" });
  const sent = vi.mocked(dispatchAppAction).mock.calls.length;

  // What waited is dropped when the owner returns to Read only or removes the access, and the agent
  // can still read that it went stale.
  id = await ask();
  await setWrites("none");
  expect(await state(id)).toEqual(gone);
  await expect(answer(id, true)).rejects.toMatchObject({ status: 409 });
  await setWrites("ask");
  id = await ask();
  await save(null);
  expect(await state(id)).toEqual(gone);
  expect(await requestOutcome(t.db, verifier, id, key)).toEqual({ id, status: "stale" });
  await save(secret);
  expect((await apps()).apps[0]).toMatchObject({ writes: "none" });
  await setWrites("ask");

  // When nobody answers for a day, the request expires unsent and can't be approved afterwards.
  id = await ask();
  await t.pool.query("update agent_request set expires_at=now()-interval '1 second' where id=$1", [id]);
  expect(await waiting()).toEqual([]);
  expect(await state(id)).toEqual({ status: "expired", input: null });
  expect(await requestOutcome(t.db, verifier, id, key)).toEqual({ id, status: "expired" });
  await expect(answer(id, true)).rejects.toMatchObject({ status: 409 });

  // The write goes stale when the owner switches to Read only between the approval and the handoff.
  id = await ask();
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await t.pool.query("update agent_app_key set writes='none' where agent_id=$1", [agent]);
    return "127.0.0.1:1234";
  });
  expect(await answer(id, true)).toEqual({ id, status: "stale" });
  // A write admitted without asking isn't sent once the owner's answer says to ask.
  await setWrites("allow");
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await setWrites("ask");
    return "127.0.0.1:1234";
  });
  expect((await write("POST", "/items", {})).status).toBe("stale");

  // The app's kit moves its API after the agent asked, so the stored request is outside it and isn't sent.
  await setWrites("ask");
  id = await ask();
  const kit = (await t.pool.query("select kit from app where id=$1", [installation])).rows[0].kit;
  await t.pool.query("update app set kit=$2 where id=$1", [installation, { ...kit, agentAccess: { ...kit.agentAccess, api: "/v2" } }]);
  expect(await answer(id, true)).toEqual({ id, status: "stale" });
  await t.pool.query("update app set kit=$2 where id=$1", [installation, kit]);

  // Removing the app deletes its keys, and what waited for it is dropped, body and all.
  const sensor = await install("sensor");
  await save("sensor-key", agent, sensor);
  await setWrites("ask", agent, sensor);
  const orphan = (await callApp(t.db, key, verifier, { installationId: sensor, method: "POST", path: "/items", body: {} })).id;
  expect((await transaction(t.db, (c) => waitingCount(c, owner))).count).toBe(1);
  await t.pool.query("update app set desired='removed' where id=$1", [sensor]);
  expect(await waiting()).toEqual([]);
  expect(await state(orphan)).toEqual(gone);
  expect(await requestOutcome(t.db, verifier, orphan, key)).toEqual({ id: orphan, status: "stale" });
  expect((await transaction(t.db, (c) => waitingCount(c, owner))).count).toBe(0);

  // The owner removes the agent's access while the app is answering an approved write. The write was
  // sent, and its reply is not kept for an agent that no longer has access.
  await setWrites("ask");
  id = await ask();
  vi.mocked(dispatchAppAction).mockImplementationOnce(async () => {
    await save(null);
    return { status: 201, body: item, usable: true };
  });
  expect((await answer(id, true)).status).toBe("succeeded");
  expect((await t.pool.query("select status,reply,reply_until from agent_request where id=$1", [id])).rows).toEqual([{ status: "succeeded", reply: null, reply_until: null }]);
  expect(await requestOutcome(t.db, verifier, id, key)).toEqual({ id, status: "succeeded" });
  await save(secret);
  await setWrites("ask");

  // A disabled agent's waiting writes go with it, and a stopped app's wait for it to run.
  id = await ask();
  await t.pool.query("update app set state='stopped' where id=$1", [installation]);
  await expect(answer(id, true)).rejects.toMatchObject({ status: 503 });
  expect((await state(id)).status).toBe("pending");
  await transaction(t.db, (c) => editAgent(c, owner, agent, { disabled: true }));
  expect(await state(id)).toEqual(gone);
  expect(dispatchAppAction).toHaveBeenCalledTimes(sent + 1);
});

it("sends a write's method and JSON body with the agent's key, once, and keeps no copy of the body", async () => {
  await save(secret);
  await setWrites("allow");
  const body = { name: { firstName: "Ada" }, note: "body-marker" };
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 201, body: item, usable: true });
  const created = await write("POST", "/items?depth=1", body);
  expect(created).toEqual({ id: created.id, status: "succeeded", result: item });
  expect(dispatchAppAction).toHaveBeenLastCalledWith(
    {
      installation: { id: installation, name: "example", interfaceService: "example", interfacePort: 1234 },
      method: "POST",
      path: "/items?depth=1",
      body: JSON.stringify(body),
      headers: { Authorization: "Bearer " + secret },
    },
    "127.0.0.1:1234",
  );
  expect(await requestOutcome(t.db, verifier, created.id, key)).toEqual({ id: created.id, status: created.status });
  for (const [method, path, json] of [["PATCH", "/items/1", { note: "x" }], ["PUT", "/items/1", body], ["DELETE", "/items/1", undefined]] as const)
    expect((await write(method, path, json)).status).toBe("succeeded");
  expect(vi.mocked(dispatchAppAction).mock.calls.at(-1)![0]).not.toHaveProperty("body");
  const rows = (await t.pool.query("select * from agent_request order by created_at,id")).rows;
  expect(rows.map((row) => row.route)).toEqual(["POST /items", "PATCH /items/1", "PUT /items/1", "DELETE /items/1"]);
  expect(JSON.stringify(rows)).not.toContain("body-marker");

  // The app applied a write it answered with a 2xx status, so a response that can't be passed on
  // still reports the write as done, without a result.
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: null, usable: false });
  const withheld = await write("POST", "/items", body);
  expect(withheld).toEqual({ id: withheld.id, status: "succeeded" });
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 200, body: { echoed: secret }, usable: true });
  const echoed = await write("POST", "/items", body);
  expect(echoed).toEqual({ id: echoed.id, status: "succeeded" });
  expect(await requestOutcome(t.db, verifier, echoed.id, key)).toEqual({ id: echoed.id, status: echoed.status });
  // Nothing is sent again when the app refused a write, queued it, or didn't answer.
  const sent = vi.mocked(dispatchAppAction).mock.calls.length;
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 422, body: null, usable: false });
  expect((await write("POST", "/items", body)).status).toBe("refused");
  vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 202, body: null, usable: false });
  expect((await write("POST", "/items", body)).status).toBe("unknown");
  vi.mocked(dispatchAppAction).mockRejectedValueOnce(new Error("timeout"));
  expect((await write("POST", "/items", body)).status).toBe("unknown");
  expect(dispatchAppAction).toHaveBeenCalledTimes(sent + 3);

  // A body over 32 KiB, a write outside the API path and a write without a key send nothing.
  await expect(write("POST", "/items", "x".repeat(32 * 1024))).rejects.toThrow("larger than 32 KiB");
  await expect(write("DELETE", "/metadata/1")).rejects.toThrow("outside the app API");
  await save(null);
  expect((await write("DELETE", "/items/1")).status).toBe("denied");
  expect(dispatchAppAction).toHaveBeenCalledTimes(sent + 3);
  expect((await t.pool.query("select route from agent_request where status='denied'")).rows).toEqual([{ route: "DELETE" }]);
});

it("keeps two agents' keys and receipts apart, on one app and across apps", async () => {
  const sensor = await install("sensor", parseAgentAccess({ api: "/", key: { header: "X-API-Key" } }));
  const other = await newAgent("Observer");
  await save(secret);
  await save("sensor-fixture", other.id, sensor);
  expect(await apps()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items", writes: "none" }] });
  expect(await apps(other.verifier)).toEqual({ apps: [{ installationId: sensor, appName: "Sensor", api: "/", writes: "none" }] });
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

it("passes on no result when the app echoes a key, answers too much or answers with no JSON", async () => {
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
  expect((await t.pool.query("select count(*)::int as n from agent_request where status='unknown'")).rows).toEqual([{ n: 8 }]);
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
    expect((await t.pool.query("select status from agent_request where id=$1", [call.id])).rows).toEqual([{ status: "stale" }]);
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

it("doesn't send a call whose claim was already reported unknown", async () => {
  await save(secret);
  // The claim outlives its minute while the target resolves, and the sweep reports it before the handoff.
  vi.mocked(resolveAppTarget).mockImplementationOnce(async () => {
    await t.pool.query("update agent_request set expires_at=now()-interval '1 second' where status='dispatching'");
    await apps();
    return "127.0.0.1:1234";
  });
  const outcome = await read();
  expect(outcome).toEqual({ id: outcome.id, status: "unknown" });
  expect(dispatchAppAction).not.toHaveBeenCalled();
  expect(await requestOutcome(t.db, verifier, outcome.id, key)).toEqual({ id: outcome.id, status: outcome.status });
});

it("keeps Activity for the owner's time limit, 90 days unless the owner picks another or forever", async () => {
  await save(secret);
  const aged = async (days: number) => {
    const { id } = await read();
    await t.pool.query("update agent_request set created_at=now()-make_interval(days => $2) where id=$1", [id, days]);
    return id;
  };
  const kept = async () => (await transaction(t.db, (c) => activity(c, owner))).events.map((event) => event.id);
  expect(await limits(t.pool)).toEqual({ activityDays: 90, writeWaitHours: 24, replyHours: 24 });
  const [recent, old] = [await aged(89), await aged(91)];
  expect(await kept()).toEqual([recent]);
  expect((await t.pool.query("select count(*)::int as n from agent_request where id=$1", [old])).rows).toEqual([{ n: 0 }]);

  const set = (activityDays: unknown, seenActivityDays: unknown) => transaction(t.db, (c) => setLimits(c, { activityDays, seenActivityDays }));
  for (const value of [7, "90", undefined, 0]) await expect(set(value, 90)).rejects.toMatchObject({ status: 400 });
  await expect(transaction(t.db, (c) => setLimits(c, { activityDays: 30, seenActivityDays: 90, other: 1 }))).rejects.toMatchObject({ status: 400 });
  await expect(transaction(t.db, (c) => setLimits(c, { activityDays: 30 }))).rejects.toMatchObject({ status: 400 });
  expect(await set(null, 90)).toMatchObject({ activityDays: null });
  const ancient = await aged(4000);
  expect(await kept()).toEqual([recent, ancient]);
  // A page that still shows the limit as 90 days can't save a shorter one over Forever.
  await expect(set(30, 90)).rejects.toMatchObject({ status: 409 });
  expect(await kept()).toEqual([recent, ancient]);
  expect(await set(30, null)).toMatchObject({ activityDays: 30 });
  expect(await kept()).toEqual([]);
  // The other two limits are set the same way, each from its own list, and keep their values otherwise.
  for (const bad of [{ writeWaitHours: 2 }, { replyHours: 72 }, { writeWaitHours: null }, {}])
    await expect(transaction(t.db, (c) => setLimits(c, bad))).rejects.toMatchObject({ status: 400 });
  expect(await transaction(t.db, (c) => setLimits(c, { writeWaitHours: 72, replyHours: 1 }))).toEqual({ activityDays: 30, writeWaitHours: 72, replyHours: 1 });
  expect((await transaction(t.db, (c) => dashboard(c, owner, key))).limits).toEqual({ activityDays: 30, writeWaitHours: 72, replyHours: 1 });
  // A write asked now waits three days, and the reply to an approved write is kept one hour.
  await setWrites("ask");
  const asked = await write("POST", "/items", {});
  expect((await t.pool.query("select expires_at-created_at as wait from agent_request where id=$1", [asked.id])).rows[0].wait.days).toBe(3);
  await decide(t.db, key, owner, asked.id, { approve: true });
  const left = (await t.pool.query("select reply_until-now() as left from agent_request where id=$1", [asked.id])).rows[0].left;
  expect(left.hours ?? 0).toBe(0);
  expect(left.minutes).toBe(59);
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
  expect(await requestOutcome(t.db, verifier, before.id, key)).toEqual({ id: before.id, status: before.status });
  // Removal ends them, also when the row is kept and the app is installed again under the same ID.
  await t.pool.query("update app set desired='removed' where id=$1", [installation]);
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);
  await expect(save(secret)).rejects.toMatchObject({ status: 403 });
  await t.pool.query("update app set desired='running' where id=$1", [installation]);
  expect(await apps()).toEqual({ apps: [] });
  await save(secret);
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
  const overview = await transaction(t.db, (c) => dashboard(c, owner, key));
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
  await setWrites("ask");
  const held = await write("POST", "/items", { note: "kept" });
  await transaction(t.db, (c) => editAgent(c, owner, other.id, { disabled: true }));
  const next = key + "-next";
  await moveSettingsToDataKey(t.db, { dataKey: next, previousDataKey: key });
  // A write waiting for the owner moves too, so the owner can still read and approve it.
  expect((await transaction(t.db, (c) => dashboard(c, owner, next))).waiting).toMatchObject([{ id: held.id, body: { note: "kept" } }]);
  expect((await decide(t.db, next, owner, held.id, { approve: true })).status).toBe("succeeded");
  const rows = (await t.pool.query("select agent_id,key from agent_app_key")).rows;
  expect(rows.map((row) => row.agent_id)).toEqual([agent]);
  expect(decrypt(next, rows[0].key)).toBe(secret);
  expect(await requestOutcome(t.db, verifier, receipt.id, next)).toEqual({ id: receipt.id, status: receipt.status });
  const overview = await transaction(t.db, (c) => dashboard(c, owner, next));
  expect(overview.agents.map((a) => [a.name, a.apps, a.access])).toEqual([["Other", [], {}], ["Test", [installation], { [installation]: "ask" }]]);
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
    expect(await denied.json()).toEqual({ error: "denied", status: "denied", blockedBy: "your-space", message: expect.stringMatching(/^Your Space blocked this call\. .*agent apps/) });

    const saved = await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ key: secret }) });
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect(await saved.json()).toEqual({ access: true });
    const listed = await server.request("/api/agent/apps", { headers: bearer });
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({ apps: [{ installationId: installation, appName: "Example", api: "/items", writes: "none" }] });
    const answered = await call(bearer);
    expect(answered.status).toBe(200);
    const receipt = (await answered.json()) as { id: string };
    expect(receipt).toEqual({ id: receipt.id, status: "succeeded", result: item });
    expect(await (await server.request("/api/agent/requests/" + receipt.id, { headers: bearer })).json()).toEqual({ id: receipt.id, status: "succeeded" });
    const outside = await call(bearer, "/items/../metadata");
    expect(outside.status).toBe(400);
    expect(await outside.json()).toEqual({ error: "invalid_input", blockedBy: "your-space", message: "Your Space blocked this call. Invalid path segment." });
    vi.mocked(dispatchAppAction).mockResolvedValueOnce({ status: 404, body: null, usable: false });
    // A refusal by the app, and an app that gives no usable answer, say that Your Space sent the call.
    const refusedByApp = await call(bearer);
    expect(refusedByApp.status).toBe(422);
    expect(await refusedByApp.json()).toMatchObject({ error: "refused", status: "refused", blockedBy: "app", message: "Your Space sent the call and the app refused it." });
    vi.mocked(dispatchAppAction).mockRejectedValueOnce(new Error("timeout"));
    const unanswered = (await (await call(bearer)).json()) as Record<string, unknown>;
    expect(unanswered).toMatchObject({ error: "unknown", message: expect.stringMatching(/^Your Space sent the call and the app gave no usable answer/) });
    expect(unanswered).not.toHaveProperty("blockedBy");
    // Every refusal by Your Space says so, whatever the reason, and a stopped app is not one of them.
    const wrongKey = await server.request("/api/agent/apps", { headers: { authorization: "Bearer ysa_" + "x".repeat(43) } });
    expect(await wrongKey.json()).toEqual({ error: "invalid_credential", blockedBy: "your-space", message: "Your Space blocked this call. A current agent key is required." });
    await t.pool.query("update app set state='stopped' where id=$1", [installation]);
    const stopped = await call(bearer);
    expect(stopped.status).toBe(503);
    expect(await stopped.json()).toEqual({ error: "app_unavailable", message: "The app is not running, so Your Space did not send the call." });
    await t.pool.query("update app set state='running' where id=$1", [installation]);

    // A write is denied until the owner allows writes, which an agent key can't do for itself.
    const post = (body: unknown) =>
      server.request("/api/agent/call", { method: "POST", headers: bearer, body: JSON.stringify({ installationId: installation, method: "POST", path: "/items", body }) });
    const readOnly = await post({ title: "New" });
    expect(readOnly.status).toBe(403);
    expect(await readOnly.json()).toMatchObject({ status: "denied", blockedBy: "your-space" });
    expect((await server.request(appKey, { method: "PUT", headers: bearer, body: JSON.stringify({ writes: "allow" }) })).status).toBe(401);
    expect(await (await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ writes: "allow" }) })).json()).toEqual({ access: true });
    const written = await post({ title: "New" });
    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({ status: "succeeded", result: item });
    expect(vi.mocked(dispatchAppAction).mock.calls.at(-1)![0]).toMatchObject({ method: "POST", path: "/items", body: '{"title":"New"}' });
    // Under an answer that asks, the call is accepted and waits, and only the owner's session decides it.
    await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ writes: "ask" }) });
    const held = await post({ title: "Held" });
    expect(held.status).toBe(202);
    const pending = (await held.json()) as { id: string };
    expect(pending).toEqual({ id: pending.id, status: "pending", message: expect.stringContaining("waiting for the owner's approval") });
    const decision = "/api/agents/requests/" + pending.id + "/decision";
    expect((await server.request(decision, { method: "POST", headers: bearer, body: JSON.stringify({ approve: true }) })).status).toBe(401);
    expect((await server.request(decision, { method: "POST", headers: { cookie, origin: "https://other.example.test" }, body: JSON.stringify({ approve: true }) })).status).toBe(403);
    const board = (await (await server.request("/api/agents/dashboard", { headers: { cookie } })).json()) as { waiting: unknown[] };
    expect(board.waiting).toMatchObject([{ id: pending.id, agentId: agent, installationId: installation, method: "POST", path: "/items", body: { title: "Held" } }]);
    const approved = await server.request(decision, { method: "POST", headers: { cookie }, body: JSON.stringify({ approve: true }) });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ id: pending.id, status: "succeeded", result: item });
    expect((await server.request(decision, { method: "POST", headers: { cookie }, body: JSON.stringify({ approve: true }) })).status).toBe(409);
    expect(await (await server.request("/api/agent/requests/" + pending.id, { headers: bearer })).json()).toMatchObject({ status: "succeeded", result: item });
    await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ writes: "allow" }) });
    const large = await post("x".repeat(33 * 1024));
    expect(large.status).toBe(400);
    expect(await large.json()).toEqual({ error: "invalid_input", blockedBy: "your-space", message: "Your Space blocked this call. The body is larger than 32 KiB." });

    // Route-based access is gone: its endpoints don't exist for either caller.
    for (const [path, method] of [["/api/agent/actions", "GET"], ["/api/agent/invoke", "POST"]] as const)
      expect((await server.request(path, { method, headers: bearer, ...(method === "POST" ? { body: "{}" } : {}) })).status).toBe(404);
    for (const path of ["/api/agents/installations/" + installation, "/api/agents/" + agent + "/grants/" + installation])
      expect((await server.request(path, { method: "PUT", headers: { cookie }, body: "{}" })).status).toBe(404);

    const overview = await (await server.request("/api/agents/dashboard", { headers: { cookie } })).text();
    expect(overview).not.toContain(token);
    expect(overview).not.toContain(secret);
    expect(JSON.parse(overview)).toMatchObject({ agents: [{ id: agent, apps: [installation], access: { [installation]: "allow" } }], installations: [{ id: installation, api: "/items" }] });
    const cleared = await server.request(appKey, { method: "PUT", headers: { cookie }, body: JSON.stringify({ key: null }) });
    expect(await cleared.json()).toEqual({ access: false });
    expect((await call(bearer)).status).toBe(403);
    expect((await server.request("/api/agent/requests/" + receipt.id, { headers: bearer })).status).toBe(200);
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
  // createAgent and manageKey touch only tables this migration leaves alone. They run on a plain
  // connection, because a transaction's sweep of old requests reads tables a later migration adds.
  const client = await t.pool.connect();
  try {
    agent = (await createAgent(client, owner, "Carried")).id;
    const issued = await manageKey(client, owner, agent);
    verifier = hash(issued.key!);
    agentKey = issued.id;
  } finally {
    client.release();
  }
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
    ["agent_id", "app_id", "app_key_id", "created_at", "decision", "expires_at", "id", "input", "key_id", "reply", "reply_until", "route", "status"],
  );
  // A workspace that already had Activity keeps it forever until the owner picks a limit.
  expect(await limits(t.pool)).toEqual({ activityDays: null, writeWaitHours: 24, replyHours: 24 });
  // The activity history stays; nothing stays pending, and the stored replies are gone with their column.
  expect((await t.pool.query("select route,status,app_key_id from agent_request order by status")).rows).toEqual([
    { route: "list", status: "stale", app_key_id: null },
    { route: "list", status: "succeeded", app_key_id: null },
  ]);
  expect((await t.pool.query("select count(*)::int as n from agent_app_key")).rows).toEqual([{ n: 0 }]);

  const overview = await transaction(t.db, (c) => dashboard(c, owner, key));
  expect(overview.agents).toMatchObject([{ id: agent, apps: [] }]);
  expect(overview.installations).toEqual([{ id: installation, name: "legacy", title: "Legacy", source: null }]);
  expect(overview.events).toHaveLength(2);
  expect(await apps()).toEqual({ apps: [] });
  expect((await read("/items")).status).toBe("denied");
  // The app can still be removed.
  await t.pool.query("update app set desired='removed' where id=$1", [installation]);
});
