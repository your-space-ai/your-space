// Journey 014: a knowledge base kept in sync with a remote folder. The runtime manager runs stock
// rclone for it, and in these tests the remote is a test volume that stands in for a Google Drive
// folder, which only the tests' own Compose file selects. The cases cover Your Space's side: the
// container, the timer, the buttons and what the page shows. What a sync copies is rclone's own.
import { expect, test, type Page } from "@playwright/test";
import { compose, createOwner, docker, resetStack, sql } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test.describe.configure({ mode: "serial" });

const PROJECT = "ys-e2e";
const FOLDER = "1YsE2eFixtureFolder0000000000001";
const FIXTURE = `ys-sync-fixture.${PROJECT}`;
const SYNC = `${PROJECT}-sync-rclone-course-notes-1`;
const APP = "ys-notes-two-web-1";
const kit = (app: string) => `https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/${app}.yaml`;

/** Runs a shell command in the app's container, as the user the app runs as. */
const inApp = async (script: string) => (await docker(["exec", APP, "sh", "-c", script], false)).stdout.trim();

/** Runs a shell command on the fixture remote's folder, with the sync's own image, which is on the engine. */
async function inRemote(script: string): Promise<string> {
  const image = (await docker(["inspect", SYNC, "--format", "{{.Image}}"], false)).stdout.trim();
  return (await docker(["run", "--rm", "--network", "none", "--userns", "host", "--entrypoint", "/bin/sh", "-v", `${FIXTURE}:/remote`, image, "-c", `cd /remote/${FOLDER} && ${script}`], false)).stdout.trim();
}

const item = (page: Page) => page.locator('[data-knowledge="course-notes"]');
const listing = async (run: () => Promise<string>) => (await run().catch(() => "")).split("\n").filter(Boolean).sort().join(" ");

async function waitForJob(page: Page): Promise<void> {
  const job = page.locator("section.job");
  await expect(job).toHaveAttribute("data-job-state", /succeeded|failed/, { timeout: 120_000 });
  expect(await job.getAttribute("data-job-state"), (await job.textContent()) ?? "").toBe("succeeded");
}

test.beforeAll(async () => {
  await resetStack();
  await docker(["volume", "rm", "-f", FIXTURE]);
});

test("a knowledge base syncs both ways with a remote folder, through a container of its own", async ({ page }) => {
  test.setTimeout(480_000);
  const owner = await createOwner();
  await setPassword(page, owner.url);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);

  // A knowledge base that an app running as another user than the sync's writes into.
  await page.goto("/knowledge");
  await page.getByLabel("Name").fill("course-notes");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(item(page)).toBeVisible();
  await page.goto("/apps");
  await page.getByLabel("Link to the app's kit").fill(kit("notes-two"));
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("button", { name: "Install" }).click();
  await waitForJob(page);
  await page.goto("/apps/notes-two");
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await knowledge.getByLabel("course-notes").check();
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await waitForJob(page);
  expect(await inApp("id -u")).toBe("1234");
  // A folder and a file only the app's user can read, made with a umask of 022.
  await inApp("umask 022 && cd /knowledge/course-notes && echo 'Week 1: cells' > week-1.md && mkdir private && chmod 700 private && echo secret > private/draft.md && chmod 600 private/draft.md");

  // Connect it to the folder. Nothing synced before the owner gave a folder.
  await page.goto("/knowledge");
  await item(page).getByRole("button", { name: "Sync with Google Drive" }).click();
  await item(page).getByLabel("Link of the Google Drive folder").fill(`https://drive.google.com/drive/folders/${FOLDER}`);
  await item(page).getByRole("button", { name: "Connect" }).click();
  await expect(item(page).locator("[data-sync]")).toHaveAttribute("data-sync", "synced", { timeout: 180_000 });
  await expect(item(page)).toContainText("Syncs with a Google Drive folder.");

  // The app's files reached the remote, also the ones only the app's user could read.
  await expect.poll(() => listing(() => inRemote("find . -type f")), { timeout: 60_000 }).toBe("./private/draft.md ./week-1.md");
  expect(await inRemote("cat private/draft.md")).toBe("secret");

  // A file added in the remote reaches the app on the next timed run, with no button pressed, and
  // the app can still change a file the sync wrote.
  await inRemote("echo 'From Drive' > from-drive.md && echo 'more' > private/added.md");
  await expect.poll(() => inApp("cat /knowledge/course-notes/from-drive.md 2>/dev/null").catch(() => ""), { timeout: 60_000 }).toBe("From Drive");
  await expect.poll(() => inApp("cat /knowledge/course-notes/private/added.md 2>/dev/null").catch(() => ""), { timeout: 60_000 }).toBe("more");
  await inApp("echo 'edited in the app' >> /knowledge/course-notes/from-drive.md");
  await expect.poll(() => inRemote("cat from-drive.md").catch(() => ""), { timeout: 60_000 }).toBe("From Drive\nedited in the app");

  // The sync container is Your Space's own. It has two capabilities, a read-only root, no published
  // port, only its own knowledge base, working files and socket folder, and no secret in its environment.
  const config = JSON.parse((await docker(["inspect", SYNC, "--format", "{{json .}}"], false)).stdout) as {
    HostConfig: { CapAdd: string[]; CapDrop: string[]; ReadonlyRootfs: boolean; PortBindings: Record<string, unknown> | null };
    Config: { Env: string[]; User: string; StopSignal: string };
    Mounts: { Name?: string; Destination: string }[];
    NetworkSettings: { Networks: Record<string, unknown>; Ports: Record<string, unknown> };
  };
  // The engine reports a capability with or without its CAP_ prefix, depending on its version.
  expect(config.HostConfig.CapAdd.map((cap) => cap.replace(/^CAP_/, "")).sort()).toEqual(["DAC_OVERRIDE", "FOWNER"]);
  expect(config.HostConfig.CapDrop).toEqual(["ALL"]);
  expect(config.HostConfig.ReadonlyRootfs).toBe(true);
  expect(Object.keys(config.HostConfig.PortBindings ?? {})).toEqual([]);
  expect(Object.keys(config.NetworkSettings.Ports ?? {})).toEqual([]);
  expect(Object.keys(config.NetworkSettings.Networks)).toEqual([`${PROJECT}-sync_sync`]);
  expect(config.Config.StopSignal).toBe("SIGINT");
  expect(config.Mounts.map((mount) => mount.Destination).sort()).toEqual(["/knowledge/course-notes", "/remote", "/run/ys-sync", "/state"]);
  expect(config.Config.Env.filter((entry) => /token|secret|client/i.test(entry))).toEqual([]);
  // No app is on the sync's network.
  const onNetwork = (await docker(["network", "inspect", `${PROJECT}-sync_sync`, "--format", "{{range .Containers}}{{.Name}} {{end}}"], false)).stdout.trim();
  expect(onNetwork).toBe(SYNC);
});

test("a run that rclone stops shows rclone's message, and Resync brings the files back", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge");
  await expect(item(page).locator("[data-sync]")).toHaveAttribute("data-sync", "synced", { timeout: 60_000 });

  // Over half the files are deleted on one side. rclone stops the run and deletes nothing on the other.
  await inApp("cd /knowledge/course-notes && rm -rf private from-drive.md");
  await expect(item(page).locator("[data-sync]")).toHaveAttribute("data-sync", "failed", { timeout: 60_000 });
  await expect(item(page).locator("[data-sync-message]")).toContainText("too many deletes");
  expect(await listing(() => inRemote("find . -type f"))).toBe("./from-drive.md ./private/added.md ./private/draft.md ./week-1.md");

  // Resync says what it does first, and brings the deleted files back.
  for (const label of ["Resync", "Disconnect from Drive"]) {
    const trigger = item(page).getByRole("button", { name: label, exact: true });
    await trigger.click();
    const cancel = item(page).getByRole("alertdialog").getByRole("button", { name: "Cancel" });
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(trigger).toBeFocused();
  }
  await item(page).getByRole("button", { name: "Resync", exact: true }).click();
  const dialog = item(page).getByRole("alertdialog");
  await expect(dialog).toContainText("the newer copy replaces the older one");
  await dialog.getByRole("button", { name: "Resync", exact: true }).click();
  await expect(item(page).locator("[data-sync]")).toHaveAttribute("data-sync", "synced", { timeout: 60_000 });
  await expect.poll(() => listing(() => inApp("cd /knowledge/course-notes && find . -type f")), { timeout: 60_000 }).toBe("./from-drive.md ./private/added.md ./private/draft.md ./week-1.md");

  // Sync now starts a run at once, and the owner's actions are recorded.
  // The run the button asked for is the one waited for, by its start time, not the result before it.
  const lastRun = async () => ((await (await page.request.get("/api/knowledge")).json()) as { knowledgeBases: { name: string; sync: { lastRunAt: string; running: boolean; result: string } }[] }).knowledgeBases.find((base) => base.name === "course-notes")!.sync;
  // The manual run has its own window before the next timed run can start.
  await compose(["up", "-d", "--wait", "--no-deps", "server"], { env: { YS_E2E_SYNC_INTERVAL_S: "3600" } });
  await expect.poll(async () => (await lastRun()).running).toBe(false);
  const before = (await lastRun()).lastRunAt;
  await Promise.all([page.waitForResponse((r) => r.url().endsWith("/api/knowledge/course-notes/sync") && r.request().method() === "POST"), item(page).getByRole("button", { name: "Sync now" }).click()]);
  await expect.poll(async () => { const now = await lastRun(); return now.lastRunAt > before && !now.running ? now.result : "waiting"; }, { timeout: 60_000 }).toBe("synced");
  const recorded = await sql(
    `with actions as (
       select a.kind, e.type, e.created_at from event e join event_knowledge_base k on k.event_id = e.id join actor a on a.id = e.actor_id
       union all values ('operator', 'knowledge.connected', now())
     )
     select type from actions where kind = 'human' and (type like 'knowledge.%sync%' or type = 'knowledge.connected') order by created_at`,
  );
  expect(recorded).toEqual(["knowledge.connected", "knowledge.resync_requested", "knowledge.sync_requested"]);

  await compose(["up", "-d", "--wait", "--no-deps", "server"]);

  // After its container restarts, it syncs again.
  await docker(["restart", SYNC], false);
  await inApp("echo 'after a restart' > /knowledge/course-notes/later.md");
  await expect.poll(() => inRemote("cat later.md").catch(() => ""), { timeout: 120_000 }).toBe("after a restart");
});

test("disconnecting removes the sync and leaves the files on both sides", async ({ page }) => {
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge");
  const before = await listing(() => inRemote("find . -type f"));
  const image = (await docker(["inspect", SYNC, "--format", "{{.Image}}"], false)).stdout.trim();
  await page.getByLabel("Name").fill("other-notes");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const other = page.locator('[data-knowledge="other-notes"]');
  await other.getByRole("button", { name: "Sync with Google Drive" }).click();
  await other.getByLabel("Link of the Google Drive folder").fill("second-fixture-folder");
  await other.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(other.getByRole("button", { name: "Disconnect from Drive" })).toBeVisible({ timeout: 180_000 });
  for (const base of ["course-notes", "other-notes"]) {
    const container = `${PROJECT}-sync-rclone-${base}-1`;
    const mounts = JSON.parse((await docker(["inspect", container, "--format", "{{json .Mounts}}"], false)).stdout) as { Name: string; Destination: string }[];
    const generation = (await sql(`select id from knowledge_base where name = '${base}'`))[0];
    expect(mounts.filter((mount) => mount.Destination.startsWith("/knowledge/"))).toEqual([
      expect.objectContaining({ Name: `ys-knowledge.${PROJECT}.${base}.${generation}`, Destination: `/knowledge/${base}` }),
    ]);
    expect(mounts.find((mount) => mount.Destination === "/state")?.Name).toBe(`ys-sync-state.${PROJECT}.${base}`);
  }
  await item(page).getByRole("button", { name: "Disconnect from Drive" }).click();
  const dialog = item(page).getByRole("alertdialog");
  await expect(dialog).toContainText("The files here and in Drive stay as they are.");
  await dialog.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(item(page).getByRole("button", { name: "Sync with Google Drive" })).toBeVisible({ timeout: 180_000 });

  // The container and its working files are gone. The files are where they were.
  expect((await docker(["ps", "-aq", "--filter", `name=${SYNC}`], false)).stdout.trim()).toBe("");
  expect((await docker(["volume", "ls", "-q", "--filter", `name=ys-sync-state.${PROJECT}.course-notes`], false)).stdout.trim()).toBe("");
  const remote = await docker(["run", "--rm", "--network", "none", "--userns", "host", "--entrypoint", "/bin/sh", "-v", `${FIXTURE}:/remote`, image, "-c", `cd /remote/${FOLDER} && find . -type f`], false);
  expect(remote.stdout.trim().split("\n").sort().join(" ")).toBe(before);
  expect(await inApp("cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  expect((await docker(["inspect", `${PROJECT}-sync-rclone-other-notes-1`, "--format", "{{.State.Running}}"], false)).stdout.trim()).toBe("true");
});
