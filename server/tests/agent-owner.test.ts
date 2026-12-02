import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseKit } from "../src/apps/kits.ts";
import { app } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

let database: TestDatabase;
let server: TestServer;
let cookie: string;

beforeEach(async () => {
  database = await createTestDatabase();
  await createOwnerWithPassword(database.db);
  server = await startServer(database.db);
  const login = await server.request("/api/auth/sign-in/username", {
    method: "POST",
    body: JSON.stringify({ username: OWNER.username, password: OWNER.password }),
  });
  expect(login.status).toBe(200);
  cookie = cookieHeader(login);
});

afterEach(async () => {
  await server?.close();
  await database?.destroy();
});

function change(path: string, method: string, body: unknown) {
  return server.request(path, { method, headers: { cookie }, body: JSON.stringify(body) });
}

it("lets the owner issue and retire keys while keeping the dashboard free of secrets", async () => {
  const created = await change("/api/agents", "POST", { name: "Assistant" });
  expect(created.status).toBe(200);
  const { id } = (await created.json()) as { id: string };
  const agent = "/api/agents/" + id;
  expect((await change(agent, "PATCH", { name: "Researcher" })).status).toBe(200);
  const issued = await change(agent + "/keys", "POST", {});
  expect(issued.status).toBe(200);
  expect(issued.headers.get("cache-control")).toBe("no-store");
  const first = (await issued.json()) as { id: string; key: string };
  expect(first.key).toMatch(/^ysa_[A-Za-z0-9_-]{43}$/);
  const stored = await database.pool.query("select verifier from agent_key where id=$1", [first.id]);
  expect(stored.rows).toEqual([{ verifier: createHash("sha256").update(first.key).digest("hex") }]);

  expect((await server.request("/api/agents/dashboard")).status).toBe(401);
  const unauthenticated = await server.request(agent + "/keys", {
    method: "POST", headers: { authorization: "Bearer " + first.key }, body: "{}",
  });
  expect(unauthenticated.status).toBe(401);
  const otherOrigin = await server.request(agent + "/keys", {
    method: "POST", headers: { cookie, origin: "https://other.example.test" }, body: "{}",
  });
  expect(otherOrigin.status).toBe(403);

  const rotated = await change(agent + "/keys/" + first.id + "/rotate", "POST", {});
  expect(rotated.status).toBe(200);
  const next = (await rotated.json()) as { id: string; key: string };
  expect(next.key).not.toBe(first.key);
  expect((await change(agent + "/keys/" + next.id + "/revoke", "POST", {})).status).toBe(200);
  const dashboard = await server.request("/api/agents/dashboard", { headers: { cookie } });
  expect(dashboard.status).toBe(200);
  const view = (await dashboard.json()) as { agents: { keys: { id: string; revoked: boolean }[] }[] };
  expect(view.agents).toEqual([{ id, name: "Researcher", disabled: false, apps: [], access: {}, keys: expect.any(Array) }]);
  expect(view.agents[0]!.keys).toHaveLength(2);
  expect(view.agents[0]!.keys).toEqual(expect.arrayContaining([{ id: first.id, revoked: true }, { id: next.id, revoked: true }]));
  expect((await change(agent, "PATCH", { disabled: true })).status).toBe(200);
  expect((await change(agent + "/keys", "POST", {})).status).toBe(403);

  // Even a signed-in human must hold the workspace's owner role.
  await database.pool.query("update member set role='member' where role='owner'");
  expect((await server.request("/api/agents/dashboard", { headers: { cookie } })).status).toBe(403);
  expect((await change("/api/agents", "POST", { name: "Another" })).status).toBe(403);
});

it("saves an app key for one agent, shows only that it has one, and clears it", async () => {
  const owner = (await database.pool.query("select id from actor where kind='human'")).rows[0].id;
  const kit = parseKit(JSON.stringify({ kit: 2, agentAccess: { api: "/items", key: { header: "X-API-Key" } } }));
  const [installation] = await database.db.insert(app).values({
    name: "catalog", title: "Catalog", sourceUrl: "https://example.test/catalog", repo: "sample/catalog",
    path: "compose.yaml", ref: "main", commit: "a".repeat(40), compose: "{}", images: {}, adaptations: [],
    limits: {}, installedBy: owner, state: "running", interface: { service: "catalog", port: 8080 }, kit,
  }).returning({ id: app.id });
  const install = installation!.id;
  const secret = "synthetic-catalog-key";
  const { id } = (await (await change("/api/agents", "POST", { name: "Reader" })).json()) as { id: string };
  const { id: other } = (await (await change("/api/agents", "POST", { name: "Other" })).json()) as { id: string };
  const view = async () => (await server.request("/api/agents/dashboard", { headers: { cookie } })).text();
  expect(JSON.parse(await view())).toMatchObject({
    agents: [{ id: other, apps: [] }, { id, apps: [] }],
    installations: [{ id: install, name: "catalog", title: "Catalog", api: "/items" }],
    events: [],
  });

  const path = "/api/agents/" + id + "/apps/" + install;
  expect((await change(path, "PUT", { key: "two words" })).status).toBe(400);
  expect((await change(path, "PUT", {})).status).toBe(400);
  expect((await change("/api/agents/" + id + "/apps/" + id, "PUT", { key: secret })).status).toBe(403);
  const saved = await change(path, "PUT", { key: secret });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ access: true });
  const after = await view();
  expect(after).not.toContain(secret);
  expect(JSON.parse(after)).toMatchObject({ agents: [{ id: other, apps: [] }, { id, apps: [install], access: { [install]: "none" } }] });
  expect(await (await change(path, "PUT", { key: null })).json()).toEqual({ access: false });
  expect(JSON.parse(await view())).toMatchObject({ agents: [{ id: other, apps: [] }, { id, apps: [] }] });
  // A disabled agent takes no key.
  expect((await change("/api/agents/" + id, "PATCH", { disabled: true })).status).toBe(200);
  expect((await change(path, "PUT", { key: secret })).status).toBe(403);
  const activity = await server.request("/api/agents/activity", { headers: { cookie } });
  expect(await activity.json()).toEqual({ events: [], nextCursor: null });
});
