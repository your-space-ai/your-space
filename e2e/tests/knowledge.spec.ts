import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { evidence } from "./helpers/evidence.ts";
import { createOwner, docker, resetStack, sql, up } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test.describe.configure({ mode: "serial" });

const PROJECT = "ys-e2e";
const kit = (app: string) => `https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/${app}.yaml`;
const ONE = "ys-notes-one-web-1";
const TWO = "ys-notes-two-web-1";
const LINK_LABEL = "Link to the app's kit";

let ownerCookies: Awaited<ReturnType<BrowserContext["cookies"]>> = [];

async function asOwner(page: Page): Promise<void> {
  // Your Space asks in its own modal, never in one of the browser's.
  page.on("dialog", (dialog) => {
    throw new Error(`The browser showed a ${dialog.type()} dialog: ${dialog.message()}`);
  });
  if (ownerCookies.length) return page.context().addCookies(ownerCookies);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  ownerCookies = await page.context().cookies();
}

async function waitForJob(page: Page): Promise<void> {
  const job = page.locator("section.job");
  await expect(job).toHaveAttribute("data-job-state", /succeeded|failed/, { timeout: 120_000 });
  expect(await job.getAttribute("data-job-state"), (await job.textContent()) ?? "").toBe("succeeded");
}

/** Runs a shell command in an app's container, as the user the app runs as; a command that fails fails the test. */
async function inApp(container: string, script: string): Promise<string> {
  return (await docker(["exec", container, "sh", "-c", script], false)).stdout.trim();
}

const containerId = async (container: string) => (await docker(["inspect", container, "--format", "{{.Id}}"], false)).stdout.trim();

/** A knowledge base's volume on the engine, by its labels: its name, or "" when there is none. */
async function knowledgeVolume(name: string): Promise<string> {
  const filters = [`label=ai.your-space.installation=${PROJECT}`, "label=ai.your-space.role=knowledge", `label=ai.your-space.knowledge=${name}`];
  return (await docker(["volume", "ls", "-q", ...filters.flatMap((f) => ["--filter", f])], false)).stdout.trim();
}

/**
 * Holds the page's requests of a method to a path until the function it returns lets them through.
 * The route stays, passing every request on, so none it holds is left to an unroute.
 */
async function holdRequests(page: Page, path: string, method: string): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === method) await released;
    await route.continue();
  });
  return release;
}

/** Waits for a job, through the API, and checks it succeeded. */
async function jobDone(page: Page, jobId: string): Promise<void> {
  await expect
    .poll(async () => ((await (await page.request.get(`/api/jobs/${jobId}`)).json()) as { state: string }).state, { timeout: 120_000 })
    .not.toBe("running");
  expect(((await (await page.request.get(`/api/jobs/${jobId}`)).json()) as { state: string }).state).toBe("succeeded");
}

async function install(page: Page, app: string, pick: string[]): Promise<void> {
  await page.goto("/apps");
  await page.getByLabel(LINK_LABEL).fill(kit(app));
  await page.getByRole("button", { name: "Review" }).click();
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await expect(knowledge).toContainText("asks for knowledge bases");
  await expect(knowledge.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Install" }).click();
  await waitForJob(page);
  expect(await inApp(`ys-${app}-web-1`, "test ! -e /knowledge/course-notes && echo ungranted")).toBe("ungranted");
  if (!pick.length) return;
  await page.goto(`/apps/${app}`);
  for (const title of pick) await knowledge.getByLabel(title).check();
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await waitForJob(page);
}

test("the owner creates knowledge bases, and the apps given them share their files", async ({ page }, testInfo) => {
  await resetStack();
  const owner = await createOwner();
  await setPassword(page, owner.url);
  ownerCookies = [];
  await asOwner(page);

  await page.getByRole("navigation", { name: "Your Space" }).getByRole("link", { name: "Knowledge" }).click();
  await expect(page.getByRole("heading", { name: "Knowledge", exact: true })).toBeVisible();
  await expect(page.getByText("No knowledge base yet.")).toBeVisible();
  const create = page.getByRole("region", { name: "New knowledge base" });
  const name = create.getByRole("textbox", { name: /^Name\b/ });
  await name.fill("course--notes");
  await expect(name).toHaveValue("course--notes");
  // Spaces in a title-style name are converted to dashes.
  await name.fill("Course Notes");
  await expect(name).toHaveValue("course-notes");
  await create.getByLabel("Title").fill("Course notes");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(page.locator('li[data-knowledge="course-notes"]')).toContainText("Not given to any app yet.");
  // While one is being created, the form can't change, so nothing typed meanwhile is cleared when it is.
  const creating = await holdRequests(page, "/api/knowledge", "POST");
  await name.fill("recipes");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(name).toBeDisabled();
  await expect(create.getByLabel("Title")).toBeDisabled();
  creating();
  await expect(page.locator('li[data-knowledge="recipes"]')).toBeVisible();
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue("");
  // An error is about what was sent, so it goes once the form changes.
  await name.fill("recipes");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(create.getByRole("alert")).toContainText("already exists");
  await name.fill("soups");
  await expect(create.getByRole("alert")).toHaveCount(0);
  await name.fill("");

  // Each is a volume of Your Space's, labelled as knowledge and never as an app's Compose project.
  const notes = await knowledgeVolume("course-notes");
  expect(notes).not.toBe("");
  const labels = JSON.parse((await docker(["volume", "inspect", notes, "--format", "{{json .Labels}}"], false)).stdout) as Record<string, string>;
  expect(labels).toEqual({ "ai.your-space.installation": PROJECT, "ai.your-space.role": "knowledge", "ai.your-space.knowledge": "course-notes" });

  await evidence(page, testInfo, "014-local-knowledge");
  await install(page, "notes-one", ["Course notes"]);
  await install(page, "notes-two", ["Course notes", "recipes"]);
  await install(page, "notes-three", []);

  // A new knowledge base's folder belongs to user and group 1000, is writable by everyone, and gives
  // new files its group.
  expect(await inApp(ONE, "stat -c '%a %u:%g' /knowledge/course-notes")).toBe("2777 1000:1000");
  await inApp(ONE, "echo 'Week 1: cells' > /knowledge/course-notes/week-1.md");
  expect(await inApp(TWO, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  // The app running as another user writes there too, and its file has the folder's group.
  await inApp(TWO, "echo 'Week 2: tissues' > /knowledge/course-notes/week-2.md && echo 'Lentil soup' > /knowledge/recipes/soup.md");
  expect(await inApp(ONE, "cat /knowledge/course-notes/week-2.md")).toBe("Week 2: tissues");
  expect(await inApp(ONE, "stat -c '%u:%g' /knowledge/course-notes/week-2.md")).toBe("1234:1000");
  // The app given only the first doesn't have the second.
  expect(await inApp(ONE, "ls -1 /knowledge")).toBe("course-notes");
  expect(await inApp(TWO, "ls -1 /knowledge")).toBe("course-notes\nrecipes");

  await page.goto("/knowledge");
  await expect(page.locator('li[data-knowledge="course-notes"]')).toContainText("Used by Notes one, Notes two");
  await expect(page.locator('li[data-knowledge="recipes"]')).toContainText("Used by Notes two");
});

test("the app's page changes its knowledge bases, which recreates its interface service", async ({ page }, testInfo) => {
  await asOwner(page);
  const before = await containerId(ONE);
  await page.goto("/apps/notes-one");
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await expect(knowledge.getByLabel("Course notes")).toBeChecked();
  await expect(knowledge.getByRole("button", { name: "Save knowledge bases" })).toBeDisabled();
  await knowledge.getByLabel("recipes").check();
  await expect(knowledge).toContainText("Saving restarts the app's interface service");
  await evidence(page, testInfo, "014-1-app-knowledge");
  // While the save is under way, the picks can't change, so none made meanwhile is lost when it ends.
  const saving = await holdRequests(page, "/api/apps/notes-one/knowledge", "PUT");
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await expect(knowledge.getByLabel("Course notes")).toBeDisabled();
  await expect(knowledge.getByLabel("recipes")).toBeDisabled();
  // Once it is saved, the picks stay as saved, and can't change, until the app's details show them.
  const details = await holdRequests(page, "/api/apps/notes-one", "GET");
  saving();
  await expect(page.locator("section.job")).toBeVisible();
  await expect(knowledge.getByLabel("recipes")).toBeChecked();
  await expect(knowledge.getByLabel("recipes")).toBeDisabled();
  details();
  await waitForJob(page);
  await expect(knowledge.getByLabel("recipes")).toBeEnabled();
  await expect(knowledge.getByLabel("recipes")).toBeChecked();
  expect(await containerId(ONE)).not.toBe(before);
  expect(await inApp(ONE, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");
  // Files written before the change are still there.
  expect(await inApp(ONE, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");

  const origin = new URL(page.url()).origin;
  // One the app is given after the list was read stays given when the picks change.
  await page.reload();
  await expect(knowledge.getByLabel("recipes")).toBeChecked();
  expect((await page.request.post("/api/knowledge", { data: { name: "late" }, headers: { origin } })).status()).toBe(201);
  const given = await page.request.put("/api/apps/notes-one/knowledge", { data: { bases: ["course-notes", "late", "recipes"] }, headers: { origin } });
  expect(given.status()).toBe(202);
  await jobDone(page, ((await given.json()) as { jobId: string }).jobId);
  // The app's details show it from their next refresh; the list, read before it was created, doesn't.
  await page.waitForResponse(async (r) => r.url().endsWith("/api/apps/notes-one") && r.request().method() === "GET" && (await r.text()).includes('"late"'), { timeout: 15_000 });
  await expect(knowledge.getByLabel("late")).toHaveCount(0);
  await knowledge.getByLabel("recipes").uncheck();
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await waitForJob(page);
  const detail = (await (await page.request.get("/api/apps/notes-one")).json()) as { knowledge: { bases: { name: string }[] } };
  expect(detail.knowledge.bases.map((base) => base.name)).toEqual(["course-notes", "late"]);
});

for (const give of [false, true]) {
  test(`an interrupted ${give ? "grant" : "revocation"} finishes after a server and runtime restart`, async ({ page }) => {
    test.setTimeout(300_000);
    await asOwner(page);
    await page.goto("/apps/notes-one");
    const origin = new URL(page.url()).origin;
    const volume = await knowledgeVolume("course-notes");
    expect(volume).not.toBe("");
    const before = await containerId(ONE);
    const eventActors = () => sql(
      `select a.kind from event e join actor a on a.id = e.actor_id join event_knowledge_base k on k.event_id = e.id join app p on p.id = e.subject_app_id where e.type = 'knowledge.${give ? "granted" : "revoked"}' and p.name = 'notes-one' and k.name = 'course-notes' order by e.created_at`,
    );
    const previous = await eventActors();
    const runtime = `${PROJECT}-runtime-1`;
    await docker(["pause", runtime], false);
    try {
      const change = await page.request.put("/api/apps/notes-one/knowledge", { data: { bases: give ? ["course-notes"] : [] }, headers: { origin } });
      expect(change.status()).toBe(202);
      await docker(["kill", `${PROJECT}-server-1`], false);
    } finally {
      await docker(["kill", runtime], false);
    }
    expect(await sql("select count(*) from app_knowledge_base g join app a on a.id = g.app_id where a.name = 'notes-one'")).toEqual([give ? "1" : "0"]);
    expect(await containerId(ONE)).toBe(before);
    const mounts = (await docker(["inspect", ONE, "--format", "{{range .Mounts}}{{.Name}} {{end}}"], false)).stdout;
    expect(mounts.trim().split(/\s+/).includes(volume)).toBe(!give);
    await up();
    await expect.poll(async () => {
      const answer = (await docker(["inspect", ONE, "--format", "{{.State.Running}} {{range .Mounts}}{{.Name}} {{end}}"])).stdout.trim();
      const [running, ...names] = answer.split(/\s+/);
      return running === "true" && names.includes(volume) === give;
    }, { timeout: 120_000 }).toBe(true);
    expect(await containerId(ONE)).not.toBe(before);
    const expectedEvents = [...previous, give ? "human" : "operator"];
    await expect.poll(eventActors).toEqual(expectedEvents);
    const recovered = await containerId(ONE);
    await docker(["stop", `${PROJECT}-server-1`], false);
    // Give startup reconciliation a stale observed state to correct while keeping running intent.
    await sql("update app set state = 'stopped' where name = 'notes-one'");
    await up();
    await expect.poll(() => sql("select state from app where name = 'notes-one'")).toEqual(["running"]);
    expect(await containerId(ONE)).toBe(recovered);
    expect(await eventActors()).toEqual(expectedEvents);
    await page.goto("/apps/notes-one");
    await expect(page.getByRole("region", { name: "Knowledge", exact: true }).getByLabel("Course notes")).toBeChecked({ checked: give });
  });
}

test("removing an app and deleting its data keeps its knowledge bases' files", async ({ page }) => {
  await asOwner(page);
  await page.goto("/apps/notes-one");
  expect(await inApp(ONE, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  await page.reload();
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await page.getByRole("button", { name: "Delete data of notes-one" }).click();
  await page.getByRole("alertdialog").getByLabel("Type notes-one to confirm").fill("notes-one");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete data" }).click();
  await expect(page.getByRole("heading", { name: "Kept data" })).toHaveCount(0);
  expect((await docker(["volume", "ls", "-q", "--filter", "name=ys-notes-one_data"], false)).stdout.trim()).toBe("");

  expect(await knowledgeVolume("course-notes")).not.toBe("");
  expect(await knowledgeVolume("recipes")).not.toBe("");
  // The file the removed app wrote is still in the knowledge base.
  expect(await inApp(TWO, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  await page.goto("/knowledge");
  await expect(page.locator('li[data-knowledge="course-notes"]')).toContainText("Used by Notes two");
});
