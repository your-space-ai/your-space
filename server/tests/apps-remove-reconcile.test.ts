import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { createOwnerWithPassword, OWNER } from "./helpers/owner.ts";
import { fakeGithub, FakeRuntime, kitLink, plainKit } from "./helpers/runtime.ts";
import { cookieHeader, startServer, type TestServer } from "./helpers/server.ts";

const PLAIN = `services:
  web:
    image: traefik/whoami:latest
    ports: ["8000:80"]
`;

/** A gate a test opens: `reached` resolves when the runtime arrives at it. */
function gate() {
  let open!: () => void;
  let arrive!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  return { open, arrive, opened, reached };
}

/**
 * Holds a removal once the app's containers are gone, and the regular check at the first app's
 * blocked hosts, so a test can order the two.
 */
class PausingRuntime extends FakeRuntime {
  removing?: ReturnType<typeof gate>;
  checking?: ReturnType<typeof gate>;
  override async down(project: string) {
    await super.down(project);
    if (this.removing) {
      this.removing.arrive();
      await this.removing.opened;
    }
  }
  override async denials(project: string) {
    if (this.checking && project === "ys-first") {
      this.checking.arrive();
      await this.checking.opened;
    }
    return super.denials(project);
  }
}

const runtime = new PausingRuntime();
let t: TestDatabase;
let server: TestServer;
let cookie: string;

beforeAll(async () => {
  t = await createTestDatabase();
  const files = { "ys-fixtures/first/compose.yaml": PLAIN, "ys-fixtures/second/compose.yaml": PLAIN, ...plainKit("first"), ...plainKit("second") };
  server = await startServer(t.db, { apps: { runtime, fetch: fakeGithub(files) } });
  await createOwnerWithPassword(t.db, OWNER, server.publicUrl);
  const signedIn = await server.request("/api/auth/sign-in/username", { method: "POST", body: JSON.stringify({ username: OWNER.username, password: OWNER.password }) });
  cookie = cookieHeader(signedIn);
});
afterAll(async () => {
  await server?.close();
  await t?.destroy();
});

const api = (path: string, init: RequestInit = {}) => server.request(path, { ...init, headers: { cookie, ...(init.headers as object) } });
const send = (path: string, body: unknown) => api(path, { method: "POST", body: JSON.stringify(body) });

async function waitForJob(response: Response): Promise<any> {
  expect(response.status).toBe(202);
  const { jobId } = (await response.json()) as { jobId: string };
  for (let i = 0; i < 100; i++) {
    const job = (await (await api(`/api/jobs/${jobId}`)).json()) as any;
    if (job.state !== "running") return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("The job didn't finish.");
}

async function install(name: string): Promise<void> {
  const review = (await (await send("/api/kits/preview", { kitUrl: kitLink(name) })).json()) as any;
  expect((await waitForJob(await send("/api/apps", { previewId: review.previewId }))).state).toBe("succeeded");
}

describe("an app removed while the regular check of the apps is under way", () => {
  it("stays removed, with its data kept", async () => {
    await install("first");
    await install("second");

    // The removal has taken the app's containers down and not yet recorded it as removed.
    runtime.removing = gate();
    const removal = send("/api/apps/second/remove", {});
    await runtime.removing.reached;

    // The check reads the app as installed with nothing running, then is busy with the first app
    // while the removal finishes. It asks whether an app is busy as it comes to each one, which
    // shows the order: this test needs it to come to the removed app after the removal.
    const busy = (server.apps as unknown as { busy: Set<string> }).busy;
    const has = busy.has.bind(busy);
    let reachedApps = 0;
    busy.has = (id) => {
      reachedApps++;
      return has(id);
    };
    runtime.checking = gate();
    const check = server.apps!.reconcile();
    await runtime.checking.reached;
    expect(reachedApps).toBe(1);
    runtime.removing.open();
    expect((await waitForJob(await removal)).state).toBe("succeeded");
    // The job reports success just before the app stops counting as busy, and the check skips a
    // busy app, which would pass here without the write this test is about.
    await vi.waitFor(() => expect(busy.size).toBe(0));
    runtime.checking.open();
    await check;
    expect(reachedApps).toBe(2);

    const list = (await (await api("/api/apps")).json()) as { apps: { name: string }[]; retained: { name: string }[] };
    expect(list.apps.map((a) => a.name)).toEqual(["first"]);
    expect(list.retained.map((a) => a.name)).toEqual(["second"]);
  });
});
