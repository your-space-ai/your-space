import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { operatorActorId } from "../src/actors.ts";
import { AppsService } from "../src/apps/service.ts";
import { app } from "../src/db/schema.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/db.ts";
import { TEST_DATA_KEY } from "./helpers/env.ts";
import { COMMIT, fakeGithub, FakeRuntime } from "./helpers/runtime.ts";

const NEXT = "b".repeat(40);
const SAME = "c".repeat(40);
const COMMENT = "e".repeat(40);
const WRONG = "d".repeat(40);
const UNNAMED = "1".repeat(40);
const MOVED_SOURCE = "2".repeat(40);
const REPO = "sample/kits";
const PRIVATE = "sample/private";
const KIT = `kit: 2
name: journal
title: My journal
source: { repo: sample/journal, commit: ${COMMIT}, path: compose.yaml }
interface: { service: web, port: 80 }
agentAccess: { api: /entries, key: { header: X-API-Key } }
env: { MODE: old, CUSTOM: old, REMOVED: old, TOKEN: { generate: true } }
outbound: [old.example.test]
limits: { web: { memory: 64M, cpus: 1 } }
`;
const UPDATE = `kit: 2
name: journal
title: New journal
source: { repo: ${PRIVATE}, commit: ${NEXT}, path: next.yaml }
interface: { service: web, port: 81 }
pane: false
agentAccess: { api: /v2, key: { header: Authorization, scheme: Bearer } }
env: { MODE: new, CUSTOM: new, TOKEN: { generate: true }, REQUIRED: { ask: true } }
outbound: [new.example.test]
limits: { web: { memory: 128M, cpus: 2 } }
`;
const installedFile = "services: {web: {image: sample/old}}";
const updatedFile = "services: {web: {image: sample/new}}";
const credential = { login: "fixture", token: "fixture-read" };
const link = (ref: string) => `https://github.com/${REPO}/blob/${ref}/kits/journal.yaml`;

describe("a read-only check and review of an installed kit", () => {
  let t: TestDatabase;
  let service: AppsService;
  let runtime: FakeRuntime;
  let tip: string;
  let comparison: string;
  let offline: boolean;
  let moved: boolean;
  let privateKit: boolean;
  let requests: { url: string; authorization: string | null; accept: string | null }[];
  let operator: string;

  beforeEach(async () => {
    t = await createTestDatabase();
    operator = await operatorActorId(t.db);
    requests = [];
    tip = COMMIT;
    comparison = "ahead";
    offline = false;
    moved = false;
    privateKit = false;
    const readers: Record<string, string[]> = { [PRIVATE]: [credential.token] };
    const fetcher = fakeGithub({
      [REPO + "/kits/journal.yaml"]: KIT,
      [REPO + "@" + NEXT + "/kits/journal.yaml"]: UPDATE,
      [REPO + "@" + SAME + "/kits/journal.yaml"]: KIT,
      [REPO + "@" + COMMENT + "/kits/journal.yaml"]: KIT + "# The author changed this file.\n",
      [REPO + "@" + WRONG + "/kits/journal.yaml"]: UPDATE.replace("name: journal", "name: another"),
      [REPO + "@" + UNNAMED + "/kits/journal.yaml"]: KIT.replace("name: journal\n", ""),
      [REPO + "@" + MOVED_SOURCE + "/kits/journal.yaml"]: UPDATE.replace("name: journal\n", ""),
      "sample/journal/compose.yaml": installedFile,
      [PRIVATE + "@" + NEXT + "/next.yaml"]: updatedFile,
    }, {
      private: readers, calls: requests,
      answer(url) {
        if (!url.pathname.startsWith("/repos/" + REPO + "/")) return;
        if (offline) return new Response("", { status: 503 });
        const ref = decodeURIComponent(url.pathname.split("/commits/")[1] ?? "");
        if (ref === "release" || ref === "topic/first") return new Response(COMMIT);
        if (["heads/main", "heads/topic/first", "HEAD"].includes(ref)) return new Response(tip);
        if (url.pathname.includes("/compare/")) return Response.json({ status: comparison });
      },
    });
    runtime = new FakeRuntime();
    const normalCheck = runtime.check.bind(runtime);
    vi.spyOn(runtime, "check").mockImplementation(async (spec) => {
      const answer = await normalCheck(spec);
      const newer = spec.compose === updatedFile;
      const web = { ...answer.services[0]!, volumes: [newer ? "archive" : "entries"] };
      return {
        ...answer,
        services: [web, { ...web, name: newer ? "worker" : "history" }],
        adaptations: newer ? [{ service: "web", kind: "changed", detail: "Changed a network." }] : answer.adaptations,
        images: newer ? [{ ref: "registry.example.test/journal:2", digest: "sha256:bbb", registry: "registry.example.test", runsHere: true, platforms: [], private: true }] : answer.images,
      };
    });
    service = new AppsService(t.db, runtime, {
      github: { api: "https://api.github.test", raw: "https://raw.github.test" },
      dataKey: TEST_DATA_KEY, publicUrl: "http://space.localhost",
      credentials: { reading: async () => ({ state: "ready", credential, worked: async () => {}, refused: async () => {} }) },
      fetch: (input, init) => {
        if (moved) {
          expect(init?.redirect).toBe("manual");
          return Promise.resolve(new Response("", { status: 301, headers: { location: "https://example.test/relocated" } }));
        }
        if (privateKit) readers[REPO] = [credential.token];
        return fetcher(input, init);
      },
    });
  });
  afterEach(async () => { await t.destroy(); });

  async function install(ref = "main", suffix = "") {
    const review = await service.preview({ link: link(ref) + suffix });
    const job = await service.install(review.previewId, { CUSTOM: "old", TOKEN: "fixture-generated-secret" }, false, operator,
      { port: 8191, bind: "127.0.0.1", link: null });
    await job.done;
    requests.length = 0;
    runtime.calls.length = 0;
  }

  it.each([["topic/first", "topic/first"], ["release", null], [COMMIT, null]])("follows the branch selected at install for %s", async (ref, branch) => {
    await install(ref!);
    expect((await service.rowByName("journal")).kitTracking).toMatchObject({ link: link(ref!), branch });
    tip = NEXT;
    expect(await service.checkUpdate("journal", false)).toMatchObject({ commit: NEXT, error: null });
    expect(decodeURIComponent(requests[0]!.url)).toContain("/commits/" + (branch ? "heads/" + branch : "HEAD"));
    expect(requests.every((r) => r.authorization === null)).toBe(true);
    expect(requests.filter((r) => r.url.includes("/compare/"))).toHaveLength(1);
    expect(runtime.calls).toEqual([]);
  });

  it("stores the original kit path without query parameters or fragments", async () => {
    await install("main", "?plain=1#L2");
    expect((await service.rowByName("journal")).kitTracking?.link).toBe(link("main"));
  });

  it("coalesces page opens, caches failures for twelve hours, and retries immediately on demand", async () => {
    await install();
    offline = true;
    const [first, second] = await Promise.all([service.checkUpdate("journal", true), service.checkUpdate("journal", true)]);
    expect(first).toEqual(second);
    expect(first.error).toContain("503");
    const calls = requests.length;
    offline = false;
    tip = NEXT;
    await service.list();
    await service.detail("journal");
    expect(await service.checkUpdate("journal", true)).toEqual(first);
    expect(requests).toHaveLength(calls);
    await t.db.update(app).set({ updateCheck: { ...first, at: new Date(Date.now() - 13 * 3600_000).toISOString() } });
    expect((await service.checkUpdate("journal", true)).commit).toBe(NEXT);
    tip = SAME;
    expect((await service.checkUpdate("journal", false)).commit).toBeNull();
    expect(runtime.calls).toEqual([]);
  });

  function overlapChecks(onlyIfDue: boolean) {
    const read = service.rowByName.bind(service);
    const bothRead = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(service, "rowByName")
      .mockImplementationOnce(async (name) => {
        const row = await read(name);
        await bothRead.promise;
        return row;
      })
      .mockImplementationOnce(async (name) => {
        const row = await read(name);
        bothRead.resolve();
        await release.promise;
        return row;
      });
    // The second read sees the original row but returns it only after the first check has saved its result.
    const first = service.checkUpdate("journal", true);
    const second = service.checkUpdate("journal", onlyIfDue);
    return { first, second, release: release.resolve };
  }

  it.each(["tracked", "legacy"])("returns the saved check when the second %s row read arrives late", async (kind) => {
    await install();
    if (kind === "legacy") await t.db.update(app).set({ kitTracking: null });
    offline = kind === "tracked";
    tip = COMMENT;
    const checks = overlapChecks(kind === "tracked");
    const winner = await checks.first;
    expect(winner).toMatchObject(offline ? { commit: null, error: expect.stringContaining("503") } : { commit: COMMENT, error: null });
    offline = !offline;
    checks.release();
    await expect(checks.second).resolves.toEqual(winner);
    expect((await service.rowByName("journal")).updateCheck).toEqual(winner);
  });

  it.each(["remove", "reinstall", "reinstall legacy", "change kit", "change legacy branch"])("rejects a late check after a real app change (%s)", async (change) => {
    await install();
    const previous = await service.rowByName("journal");
    if (change.includes("legacy")) await t.db.update(app).set({ kitTracking: null });
    const checks = overlapChecks(false);
    const winner = await checks.first;
    const replacement = { ...winner, commit: NEXT };
    if (change === "remove") await t.db.update(app).set({ state: "removed" });
    if (change.startsWith("reinstall")) await t.db.update(app).set({
      kitTracking: { ...previous.kitTracking!, installation: crypto.randomUUID() }, updateCheck: replacement,
    });
    if (change === "change kit") await t.db.update(app).set({ kitSource: link(NEXT), updateCheck: replacement });
    if (change === "change legacy branch") {
      const { kitTracking } = await service.rowByName("journal");
      await t.db.update(app).set({ kitTracking: { ...kitTracking!, branch: "release" }, updateCheck: replacement });
    }
    const changed = await service.rowByName("journal");
    checks.release();
    await expect(checks.second).rejects.toMatchObject({ status: 409, code: "app_changed" });
    expect(await service.rowByName("journal")).toEqual(changed);
  });

  it("checks an unnamed kit against the app name inferred at install", async () => {
    await install();
    tip = UNNAMED;
    expect(await service.checkUpdate("journal", false)).toMatchObject({ commit: UNNAMED, error: null });
    tip = MOVED_SOURCE;
    expect((await service.checkUpdate("journal", false)).error).toContain("different app");
  });

  it("ignores identical content and rejects a reset, a diverged branch and another app", async () => {
    await install();
    tip = SAME;
    comparison = "diverged";
    expect(await service.checkUpdate("journal", false)).toMatchObject({ commit: null, error: null });
    expect(requests.some((r) => r.url.includes("/compare/"))).toBe(false);
    tip = NEXT;
    for (comparison of ["behind", "diverged"]) {
      expect(await service.checkUpdate("journal", false)).toMatchObject({ commit: null, error: expect.stringContaining("no longer continues") });
    }
    comparison = "ahead";
    tip = WRONG;
    expect((await service.checkUpdate("journal", false)).error).toContain("different app");
    expect(runtime.calls).toEqual([]);
  });

  it("checks legacy pinned kits on the default branch and cannot check local kits", async () => {
    await install();
    await t.db.update(app).set({ kitTracking: null });
    tip = NEXT;
    expect((await service.checkUpdate("journal", false)).commit).toBe(NEXT);
    expect(requests[0]?.url).toContain("/commits/HEAD");
    await t.db.update(app).set({ kitSource: "sha256:local" });
    requests.length = 0;
    await expect(service.checkUpdate("journal", false)).rejects.toMatchObject({ code: "no_kit_link" });
    expect(requests).toEqual([]);
  });

  it("does not follow a public repository to a new location", async () => {
    await install();
    moved = true;
    expect(await service.checkUpdate("journal", false)).toMatchObject({ commit: null, error: expect.stringContaining("301") });
    expect(runtime.calls).toEqual([]);
  });

  it("backfills an older installation’s exact file digest when two revisions parse identically", async () => {
    await install();
    await t.db.update(app).set({ kitTracking: null });
    tip = COMMENT;
    expect((await service.checkUpdate("journal", false)).commit).toBe(COMMENT);
    expect((await service.rowByName("journal")).kitTracking?.branch).toBeNull();
    requests.length = 0;
    tip = SAME;
    expect((await service.checkUpdate("journal", false)).commit).toBeNull();
    expect(requests.some((r) => r.url.includes(COMMIT) || r.url.includes("/compare/"))).toBe(false);
  });

  it("uses the private connection only after a public miss, including for the commit comparison", async () => {
    privateKit = true;
    await install();
    tip = NEXT;
    expect((await service.checkUpdate("journal", false)).commit).toBe(NEXT);
    expect(requests[0]?.authorization).toBeNull();
    expect(requests.find((r) => r.url.includes("/compare/"))?.authorization).toBe("Bearer fixture-read");
    expect(requests.filter((r) => r.authorization).every((r) => r.url.startsWith("https://api.github.test/repos/sample/kits/"))).toBe(true);
    expect(runtime.calls).toEqual([]);
  });

  it("reviews every supported change at the checked commit and keeps all installed state", async () => {
    await install();
    const row = await service.rowByName("journal");
    tip = NEXT;
    await service.checkUpdate("journal", false);
    tip = WRONG;
    await expect(service.previewUpdate("journal", WRONG)).rejects.toMatchObject({ code: "check_changed" });
    const review = await service.previewUpdate("journal", NEXT);
    const permissions = review.needsOk.map((line) => line.detail).join("\n");
    for (const detail of ["entries", "sample/private", "registry.example.test", "REQUIRED", "new.example.test", "128 MiB", "2 CPUs", "web:81", "/v2", "Authorization"]) {
      expect(permissions).toContain(detail);
    }
    expect(review.needsOk.find((l) => l.setting)?.setting).toEqual({ name: "REQUIRED", secret: true });
    const changes = review.changes.map((l) => [l.text, l.detail, ...(l.links ?? [])].join(" ")).join("\n");
    for (const value of [COMMIT, NEXT, "Private image", "sha256:aaa", "sha256:bbb", "worker", "history", "archive", "Changed a network.", "REMOVED", "MODE", "old.example.test", "own tab", "New journal"]) {
      expect(changes).toContain(value);
    }
    expect(review.changes.find((l) => l.detail === "CUSTOM")?.text).toContain("defines");
    expect(review.changes.find((l) => l.detail === "MODE")?.text).toContain("value");
    expect(JSON.stringify(review)).not.toContain("fixture-generated-secret");
    expect(runtime.calls.filter((c) => c.spec?.compose === updatedFile).every((c) => !JSON.stringify(c.spec).includes("fixture-generated-secret"))).toBe(true);
    expect(runtime.calls.map((c) => c.method)).toEqual(["check", "check"]);
    requests.length = 0;
    expect(await service.previewUpdate("journal", NEXT)).toEqual(review);
    expect(requests).toEqual([]);
    expect((await service.rowByName("journal"))).toEqual({ ...row, updateCheck: expect.objectContaining({ commit: NEXT }) });
    expect((await service.detail("journal")).outbound.map((h) => h.host)).toEqual(["old.example.test"]);
    expect((await service.list()).apps[0]?.updateAvailable).toBe(true);
  });

  it("keeps a limit explicitly saved at the kit value and reports a refused candidate", async () => {
    await install();
    const row = await service.rowByName("journal");
    await t.db.update(app).set({ limitOverrides: { web: { memory: true } }, publish: null }).where(eq(app.id, row.id));
    tip = NEXT;
    await service.checkUpdate("journal", false);
    runtime.refuse = (spec) => spec.compose === updatedFile ? [{ service: "web", setting: "image", reason: "The image is unavailable." }] : [];
    const review = await service.previewUpdate("journal", NEXT);
    expect(review.needsOk.some((line) => line.detail?.includes("128 MiB"))).toBe(false);
    expect(review.needsOk.some((line) => line.detail?.includes("web:81"))).toBe(false);
    expect(review.problems).toContain("The image is unavailable.");
  });
});
