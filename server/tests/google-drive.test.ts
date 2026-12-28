// Journey 014, "The Google sign-in": the owner saves their own OAuth client and signs in with one
// Google account. A stand-in answers for Google's token endpoint and Drive, checking the PKCE
// verifier as Google does. No request leaves the test.
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { RuntimeError } from "../src/apps/runtime-client.ts";
import { redirectUri } from "../src/apps/google-drive.ts";
import { moveSettingsToDataKey } from "../src/apps/keys.ts";
import { decrypt } from "../src/apps/settings.ts";
import { actor, event, googleConnection } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { fakeGithub, FakeRuntime } from "./helpers/runtime.ts";
import { TEST_DATA_KEY } from "./helpers/env.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

const CLIENT_ID = "ys-test-client.apps.googleusercontent.com";
const CLIENT_SECRET = "ys-test-client-secret";
const DRIVE = "https://www.googleapis.com/auth/drive";
const REFRESH = "1//test-refresh-token";
const ACCESS = "ya29.test-access-token";

let google: Server;
let endpoints: { auth: string; token: string; about: string };
/** What the stand-in answers with next, and what it was sent. */
let grant: { scope: string; refresh: boolean; about?: boolean; omitEmail?: boolean };
let tokenRequests: URLSearchParams[];
let t: TestDatabase;
let server: TestServer;
let runtime: FakeRuntime;
let cookie: string;
let owner: string;

beforeEach(async () => {
  grant = { scope: DRIVE, refresh: true, about: true };
  tokenRequests = [];
  google = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://google");
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.method === "POST" && url.pathname === "/token") {
      let text = "";
      for await (const chunk of req) text += chunk;
      const form = new URLSearchParams(text);
      tokenRequests.push(form);
      if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return json(401, { error: "invalid_client" });
      // The code the test's browser returns is bound to the challenge, as Google binds its codes.
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (form.get("code") !== `ok.${challenge}`) return json(400, { error: "invalid_grant" });
      return json(200, { access_token: ACCESS, expires_in: 3599, ...(grant.refresh ? { refresh_token: REFRESH } : {}), scope: grant.scope, token_type: "Bearer" });
    }
    if (req.method === "GET" && url.pathname === "/about" && !grant.about) return json(403, { error: { message: "Drive API has not been used in this project." } });
    if (req.method === "GET" && url.pathname === "/about") {
      if (req.headers.authorization !== `Bearer ${ACCESS}`) return json(401, { error: { message: "Unauthorized" } });
      return json(200, { user: { emailAddress: grant.omitEmail ? undefined : "sam.rivera@example.com", displayName: "Sam Rivera" } });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => google.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  endpoints = { auth: "http://accounts.google.test/o/oauth2/v2/auth", token: `${base}/token`, about: `${base}/about` };
  t = await createTestDatabase();
  runtime = new FakeRuntime();
  server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub({}), google: endpoints } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  cookie = await signIn();
  owner = (await t.db.select({ id: actor.id }).from(actor).where(eq(actor.kind, "human")))[0]!.id;
});

afterEach(async () => {
  await server?.close();
  await t?.destroy();
  await new Promise((resolve) => google.close(resolve));
});

async function signIn(): Promise<string> {
  return cookieHeader(await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) }));
}

const api = (path: string, init: RequestInit = {}, as = cookie) => server.request(path, { ...init, headers: { cookie: as, ...(init.headers as object) } });
const send = (path: string, body: unknown, method = "POST") => api(path, { method, body: JSON.stringify(body) });
const status = async () => (await (await api("/api/google-drive")).json()) as { redirectUri: string; clientId: string | null; state: string; account: { email: string; name: string | null } | null };
const saveClient = () => send("/api/google-drive", { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, "PUT");

/** Starts a sign-in and answers what Google's page would send the browser back with. */
async function start(native = false): Promise<{ sent: URL; back: string }> {
  const response = await send("/api/google-drive/authorize", native ? { native: true } : {});
  expect(response.status).toBe(200);
  const sent = new URL(((await response.json()) as { url: string }).url);
  const back = `/api/google-drive/callback?state=${sent.searchParams.get("state")}&code=ok.${sent.searchParams.get("code_challenge")}&scope=${encodeURIComponent(DRIVE)}`;
  return { sent, back };
}

const events = async (type: string) => (await t.db.select({ actorId: event.actorId }).from(event).where(eq(event.type, type))).map((e) => e.actorId);

describe("the redirect address", () => {
  it("is the loopback address on a local install, and Your Space's own address behind HTTPS", () => {
    expect(redirectUri("http://space.localhost")).toBe("http://127.0.0.1/api/google-drive/callback");
    expect(redirectUri("http://space.localhost:8081")).toBe("http://127.0.0.1:8081/api/google-drive/callback");
    expect(redirectUri("https://space.example.com")).toBe("https://space.example.com/api/google-drive/callback");
    expect(redirectUri("https://myserver.tail1234.ts.net")).toBe("https://myserver.tail1234.ts.net/api/google-drive/callback");
  });
});

describe("the owner's OAuth client", () => {
  it("is saved with its secret encrypted, never shown again, and recorded against the owner", async () => {
    expect((await status()).state).toBe("not_set_up");
    const saved = await saveClient();
    expect(saved.status).toBe(200);
    const body = JSON.stringify(await saved.json());
    expect(body).not.toContain(CLIENT_SECRET);
    expect(await status()).toMatchObject({ clientId: CLIENT_ID, state: "signed_out", account: null });
    const [row] = await t.db.select().from(googleConnection);
    expect(row!.clientSecret).not.toContain(CLIENT_SECRET);
    expect(decrypt(TEST_DATA_KEY, row!.clientSecret)).toBe(CLIENT_SECRET);
    expect(await events("google.client_saved")).toEqual([owner]);
  });

  it("enforces a single connection even for a direct database write", async () => {
    await saveClient();
    await expect(t.db.update(googleConnection).set({ single: false })).rejects.toMatchObject({
      cause: { code: "23514", constraint: "google_connection_single_row" },
    });
  });

  it("is refused when it isn't a client ID and a secret, from anyone but the owner, and from an app's page", async () => {
    for (const bad of [{}, { clientId: CLIENT_ID }, { clientId: "x", clientSecret: CLIENT_SECRET }, { clientId: CLIENT_ID, clientSecret: "short" }, { clientId: CLIENT_ID, clientSecret: "has a space in it" }]) {
      expect((await send("/api/google-drive", bad, "PUT")).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await server.request("/api/google-drive", { method: "PUT", body: JSON.stringify({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }) })).status).toBe(401);
    const host = new URL(server.publicUrl).host;
    expect((await api("/api/google-drive", { method: "PUT", headers: { origin: `http://notes.${host}` }, body: JSON.stringify({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }) })).status).toBe(403);
    expect(await t.db.select().from(googleConnection)).toEqual([]);
    expect((await send("/api/google-drive/authorize", {})).status).toBe(409);
  });
});

describe("a sign-in started in a browser", () => {
  beforeEach(async () => {
    expect((await saveClient()).status).toBe(200);
  });

  it("sends the standard flow with a state and PKCE, and the loopback address", async () => {
    const { sent } = await start();
    expect(`${sent.origin}${sent.pathname}`).toBe(endpoints.auth);
    expect(Object.fromEntries(sent.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri(server.publicUrl),
      response_type: "code",
      scope: DRIVE,
      access_type: "offline",
      prompt: "consent",
      code_challenge_method: "S256",
    });
    expect(sent.searchParams.get("state")!.length).toBeGreaterThanOrEqual(32);
    expect(sent.searchParams.get("code_challenge")!.length).toBeGreaterThanOrEqual(43);
    expect(sent.searchParams.has("client_secret")).toBe(false);
  });

  it("finishes in the session that started it, keeps the token encrypted and shows the connected account", async () => {
    const { back } = await start();
    const returned = await api(back, { redirect: "manual" });
    expect(returned.status).toBe(302);
    expect(returned.headers.get("location")).toBe(`${server.publicUrl}/knowledge?google=connected`);
    expect(await status()).toMatchObject({ state: "connected", account: { email: "sam.rivera@example.com", name: "Sam Rivera" } });
    // The exchange carried the verifier and the secret to the token endpoint, and the same redirect address.
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]!.get("redirect_uri")).toBe(redirectUri(server.publicUrl));
    expect(tokenRequests[0]!.get("grant_type")).toBe("authorization_code");
    const [row] = await t.db.select().from(googleConnection);
    expect(row!.token).not.toContain(REFRESH);
    // The token is kept as rclone reads one.
    expect(JSON.parse(decrypt(TEST_DATA_KEY, row!.token!))).toMatchObject({ access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expiry: expect.any(String) });
    expect(JSON.stringify(await status())).not.toContain(REFRESH);
    expect(await events("google.connected")).toEqual([owner]);
  });

  it("is refused without the session, and from another session, and still works in its own", async () => {
    const { back } = await start();
    const signedOut = await server.request(back, { redirect: "manual" });
    expect(signedOut.headers.get("location")).toBe(`${server.publicUrl}/knowledge?google=expired`);
    const other = await api(back, { redirect: "manual" }, await signIn());
    expect(other.headers.get("location")).toBe(`${server.publicUrl}/knowledge?google=expired`);
    expect(tokenRequests).toHaveLength(0);
    expect((await status()).state).toBe("signed_out");
    // Neither attempt used the state up, so the owner's own browser still finishes.
    expect((await api(back, { redirect: "manual" })).headers.get("location")).toBe(`${server.publicUrl}/knowledge?google=connected`);
  });

  it("retains the previous sign-in when workers cannot stop and accepts only a fresh callback after recovery", async () => {
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=connected");
    expect((await send("/api/knowledge", { name: "recipes" })).status).toBe(201);
    expect((await send("/api/knowledge/recipes/sync", { folder: "synthetic-folder-id" }, "PUT")).status).toBe(204);
    const [previous] = await t.db.select().from(googleConnection);
    const callback = (await start()).back;
    runtime.failSync = new RuntimeError("Worker unreachable", 503, "engine_error");
    expect((await api(callback, { redirect: "manual" })).headers.get("location")).toContain("google=workers_unavailable");
    expect(await t.db.select().from(googleConnection)).toEqual([previous]);
    expect(await events("google.connected")).toEqual([owner]);
    expect(runtime.synced).toEqual(["recipes"]);
    runtime.failSync = undefined;
    expect((await api(callback, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=connected");
    expect(runtime.synced).toEqual([]);
    expect(await events("google.connected")).toEqual([owner, owner]);
  });

  it("works once, and says what went wrong otherwise", async () => {
    const first = await start();
    expect((await api(first.back, { redirect: "manual" })).headers.get("location")).toContain("google=connected");
    expect((await api(first.back, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    expect((await api("/api/google-drive/callback?state=made-up&code=x", { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    const denied = await start();
    expect((await api(`/api/google-drive/callback?state=${denied.sent.searchParams.get("state")}&error=access_denied`, { redirect: "manual" })).headers.get("location")).toContain("google=denied");
    // A code that wasn't issued for this sign-in's challenge is refused by the token endpoint.
    const injected = await start();
    const wrong = injected.back.replace(/code=ok\.[^&]+/, "code=ok.someone-elses-challenge");
    expect((await api(wrong, { redirect: "manual" })).headers.get("location")).toContain("google=refused");
    // Drive left unticked on Google's page, and an answer with no refresh token.
    grant = { scope: "openid", refresh: true, about: true };
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=no_drive");
    grant = { scope: DRIVE, refresh: false, about: true };
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=refused");
    // Drive not answering for the account is another problem than a refused sign-in, and nothing is saved.
    grant = { scope: DRIVE, refresh: true, about: false };
    const connects = (await events("google.connected")).length;
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=no_account");
    grant = { scope: DRIVE, refresh: true, about: true, omitEmail: true };
    expect((await api((await start()).back, { redirect: "manual" })).headers.get("location")).toContain("google=no_account");
    expect((await events("google.connected")).length).toBe(connects);
  });

  it("is void once the client is saved again or forgotten, also with the same client ID", async () => {
    const other = await start();
    expect((await send("/api/google-drive", { clientId: "another-client.apps.googleusercontent.com", clientSecret: CLIENT_SECRET }, "PUT")).status).toBe(200);
    expect((await api(other.back, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    await saveClient();
    const same = await start();
    await saveClient();
    expect((await api(same.back, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    const forgotten = await start();
    expect((await send("/api/google-drive", {}, "DELETE")).status).toBe(204);
    await saveClient();
    expect((await api(forgotten.back, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    expect(tokenRequests).toHaveLength(0);
    expect(await events("google.connected")).toEqual([]);
  });

  it("shows that the saved client can't be read after the data key was replaced without the old one", async () => {
    await api((await start()).back, { redirect: "manual" });
    expect((await status()).state).toBe("connected");
    // The secret and the token as another data key encrypted them.
    const { encrypt } = await import("../src/apps/settings.ts");
    await t.db.update(googleConnection).set({ clientSecret: encrypt("o".repeat(43), CLIENT_SECRET), token: encrypt("o".repeat(43), "{}") });
    expect(await status()).toMatchObject({ state: "unreadable", account: null });
    // Saving the client again makes it usable.
    await saveClient();
    expect((await status()).state).toBe("signed_out");
  });
});

describe("a sign-in started in the Mac app", () => {
  beforeEach(async () => {
    expect((await saveClient()).status).toBe(200);
  });

  it("finishes in a browser without a session, once, with a short page", async () => {
    const { back } = await start(true);
    const returned = await server.request(back, { redirect: "manual" });
    expect(returned.status).toBe(200);
    const page = await returned.text();
    expect(page).toContain("Google Drive is connected.");
    expect(page).not.toContain(REFRESH);
    expect(page).not.toContain(ACCESS);
    expect(await status()).toMatchObject({ state: "connected", account: { email: "sam.rivera@example.com" } });
    // The record is against the owner who started it.
    expect(await events("google.connected")).toEqual([owner]);
    const again = await server.request(back, { redirect: "manual" });
    expect(await again.text()).toContain("expired or was already used");
    expect(tokenRequests).toHaveLength(1);
  });

  it("is issued only when Your Space's own page asks for it in an owner session", async () => {
    // A request that says nothing gets the web kind, which needs the session.
    const web = await start();
    expect((await server.request(web.back, { redirect: "manual" })).headers.get("location")).toContain("google=expired");
    // Nothing in what comes back can turn a web sign-in into a native one.
    expect((await server.request(`${web.back}&native=true&kind=native`, { redirect: "manual" })).status).toBe(302);
    expect((await server.request("/api/google-drive/authorize", { method: "POST", body: JSON.stringify({ native: true }) })).status).toBe(401);
    expect((await status()).state).toBe("signed_out");
  });
});

describe("forgetting the sign-in, and replacing the data key", () => {
  it("removes the client, the secret, the token and the account", async () => {
    await saveClient();
    await api((await start()).back, { redirect: "manual" });
    expect((await send("/api/google-drive", {}, "DELETE")).status).toBe(204);
    expect(await t.db.select().from(googleConnection)).toEqual([]);
    expect(await status()).toMatchObject({ state: "not_set_up", clientId: null, account: null });
    expect(await events("google.removed")).toEqual([owner]);
  });

  it("moves the secret and the token to a new data key", async () => {
    await saveClient();
    await api((await start()).back, { redirect: "manual" });
    const next = "n".repeat(43);
    const moved = await moveSettingsToDataKey(t.db, { dataKey: next, previousDataKey: TEST_DATA_KEY });
    expect(moved.unreadable).toBe(0);
    const [row] = await t.db.select().from(googleConnection);
    expect(decrypt(next, row!.clientSecret)).toBe(CLIENT_SECRET);
    expect(JSON.parse(decrypt(next, row!.token!)).refresh_token).toBe(REFRESH);
    expect(() => decrypt(TEST_DATA_KEY, row!.token!)).toThrow();
  });
});
