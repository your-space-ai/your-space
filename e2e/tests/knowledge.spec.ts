// Journey 014: the owner creates knowledge bases on the Knowledge page and shares them with installed
// apps on each app's page. Your Space keeps the files in volumes of its own, and the apps given a
// knowledge base read and write the same files.
import { expect, test, type Page } from "@playwright/test";
import { compose, createOwner, docker, resetStack, sql } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test.describe.configure({ mode: "serial" });

const PROJECT = "ys-e2e";
const kit = (app: string) => `https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/${app}.yaml`;
const ONE = "ys-notes-one-web-1";
const TWO = "ys-notes-two-web-1";
const TWO_WORKER = "ys-notes-two-worker-1";
const THREE = "ys-notes-three-web-1";

/** A knowledge base's volume on the engine, found by its labels. Its name, or "" when there is none. */
async function knowledgeVolume(name: string): Promise<string> {
  const filters = [`label=ai.your-space.installation=${PROJECT}`, "label=ai.your-space.role=knowledge", `label=ai.your-space.knowledge=${name}`];
  return (await docker(["volume", "ls", "-q", ...filters.flatMap((f) => ["--filter", f])], false)).stdout.trim();
}

/** Runs a shell command in an app's container, as the user the app runs as. A command that fails fails the test. */
async function inApp(container: string, script: string): Promise<string> {
  return (await docker(["exec", container, "sh", "-c", script], false)).stdout.trim();
}

const containerId = async (container: string) => (await docker(["inspect", container, "--format", "{{.Id}}"], false)).stdout.trim();

async function waitForJob(page: Page): Promise<void> {
  const job = page.locator("section.job");
  await expect(job).toHaveAttribute("data-job-state", /succeeded|failed/, { timeout: 120_000 });
  expect(await job.getAttribute("data-job-state"), (await job.textContent()) ?? "").toBe("succeeded");
}

async function createBase(page: Page, name: string, title: string): Promise<void> {
  await page.goto("/knowledge");
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Title").fill(title);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(`[data-knowledge="${name}"]`)).toContainText(title);
}

/** Installs a fixture app. The review says it can use knowledge bases and offers none to pick. */
async function install(page: Page, app: string): Promise<void> {
  await page.goto("/apps");
  await page.getByLabel("Link to the app's kit").fill(kit(app));
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await expect(knowledge).toContainText("can use the knowledge bases you share with it");
  await expect(knowledge.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Install" }).click();
  await waitForJob(page);
}

/** Gives the app exactly these knowledge bases on its page, by their titles. */
async function share(page: Page, app: string, titles: string[]): Promise<void> {
  await page.goto(`/apps/${app}`);
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  // The list of knowledge bases loads after the page, and `all` doesn't wait for it.
  await expect(knowledge.locator("[data-knowledge-choice]").first()).toBeVisible();
  for (const choice of await knowledge.locator("[data-knowledge-choice]").all()) {
    await choice.getByRole("checkbox").setChecked(titles.includes(((await choice.textContent()) ?? "").trim()));
  }
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await waitForJob(page);
}

test.beforeAll(async () => {
  // A reset removes every volume that carries the installation's label, so it removes the knowledge
  // bases an earlier run left too.
  await resetStack();
});

test("the owner creates a knowledge base, and Your Space keeps its files in a volume of its own", async ({ page }) => {
  const owner = await createOwner();
  await setPassword(page, owner.url);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);

  // Knowledge sits between Apps and Agents in the sidebar.
  const nav = page.getByRole("navigation", { name: "Your Space" });
  const links = await nav.getByRole("link").allTextContents();
  expect(links.slice(links.indexOf("Apps"), links.indexOf("Agents") + 1)).toEqual(["Apps", "Knowledge", "Agents"]);
  await nav.getByRole("link", { name: "Knowledge" }).click();
  await expect(page.getByRole("heading", { name: "Knowledge", level: 1 })).toBeVisible();
  await expect(page.getByText("No knowledge base yet.")).toBeVisible();

  // The name field turns what is typed into a folder's name.
  await page.getByLabel("Name").fill("Course Notes");
  await expect(page.getByLabel("Name")).toHaveValue("course-notes");
  await page.getByLabel("Title").fill("Course notes");
  await page.getByRole("button", { name: "Create" }).click();
  const list = page.getByRole("list", { name: "Knowledge bases" });
  await expect(list.locator('[data-knowledge="course-notes"]')).toContainText("Course notes");
  await expect(list.locator('[data-knowledge="course-notes"]')).toContainText("Not shared with any app yet.");
  await expect(page.getByLabel("Name")).toHaveValue("");

  // The same name again is refused, in words, and nothing is added.
  await page.getByLabel("Name").fill("course-notes");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("alert")).toContainText("already exists");
  await expect(list.getByRole("listitem")).toHaveCount(1);

  // The volume is Your Space's own. It carries no app's or Compose project's label.
  const volume = await knowledgeVolume("course-notes");
  expect(volume.startsWith(`ys-knowledge.${PROJECT}.course-notes.`)).toBe(true);
  const labels = JSON.parse((await docker(["volume", "inspect", volume, "--format", "{{json .Labels}}"], false)).stdout) as Record<string, string>;
  expect(Object.keys(labels).filter((key) => key.startsWith("com.docker.compose"))).toEqual([]);
  expect(labels["ai.your-space.app"]).toBeUndefined();

  // Its folder belongs to Your Space's user and group, is writable by everyone and gives new files
  // its group. The runtime manager's image is on the engine already, so it reads the folder here.
  const image = (await docker(["inspect", `${PROJECT}-runtime-1`, "--format", "{{.Image}}"], false)).stdout.trim();
  const stat = await docker(["run", "--rm", "--network", "none", "--entrypoint", "stat", "-v", `${volume}:/knowledge:ro`, image, "-c", "%u:%g %a", "/knowledge"], false);
  expect(stat.stdout.trim()).toBe("1000:1000 2777");
  // The container that set the folder up is gone.
  const left = await docker(["ps", "-aq", "--filter", `volume=${volume}`], false);
  expect(left.stdout.trim()).toBe("");

  // The creation is recorded against the owner, with the knowledge base's name.
  const recorded = await sql(
    "select a.kind || ' ' || k.name from event e join actor a on a.id = e.actor_id join event_knowledge_base k on k.event_id = e.id where e.type = 'knowledge.created'",
  );
  expect(recorded).toEqual(["human course-notes"]);
});

test("apps given a knowledge base share its files, in every service their kit lists", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await createBase(page, "recipes", "Recipes");

  // An install gives no knowledge base.
  await install(page, "notes-one");
  expect(await inApp(ONE, "ls /knowledge 2>/dev/null | wc -l")).toBe("0");
  await install(page, "notes-two");
  await install(page, "notes-three");

  // The first and third get Course notes. The second gets both.
  await share(page, "notes-one", ["Course notes"]);
  await share(page, "notes-two", ["Course notes", "Recipes"]);
  await share(page, "notes-three", ["Recipes"]);

  // A file one app writes is in the other, which runs as another user, and that app's file is here.
  await inApp(ONE, "echo 'Week 1: cells' > /knowledge/course-notes/week-1.md");
  expect(await inApp(TWO, "id -u")).toBe("1234");
  expect(await inApp(TWO, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  await inApp(TWO, "echo 'Week 2: tissues' > /knowledge/course-notes/week-2.md && echo 'Lentil soup' > /knowledge/recipes/soup.md");
  expect(await inApp(ONE, "cat /knowledge/course-notes/week-2.md")).toBe("Week 2: tissues");

  // The worker service the second app's kit lists has the same files, at its own path.
  expect(await inApp(TWO_WORKER, "cat /data/knowledge/course-notes/week-1.md /data/knowledge/recipes/soup.md")).toBe("Week 1: cells\nLentil soup");
  // The first app's kit lists no worker, so its worker gets nothing.
  expect(await inApp("ys-notes-one-worker-1", "ls /knowledge /data/knowledge 2>/dev/null | wc -l")).toBe("0");

  // An app has only the knowledge bases it was given.
  expect(await inApp(ONE, "ls /knowledge")).toBe("course-notes");
  expect(await inApp(THREE, "ls /knowledge")).toBe("recipes");
  expect(await inApp(THREE, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");

  // The app's page says where the folders are, behind the info icon, for each listed service.
  await page.goto("/apps/notes-two");
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await expect(knowledge.getByLabel("Course notes")).toBeChecked();
  await knowledge.getByRole("button", { name: "Where the app gets knowledge bases" }).click();
  await expect(knowledge.locator('[data-knowledge-mount="web"]')).toContainText("/knowledge");
  await expect(knowledge.locator('[data-knowledge-mount="worker"]')).toContainText("/data/knowledge");

  // The Knowledge page names the apps each knowledge base is shared with.
  await page.goto("/knowledge");
  await expect(page.locator('[data-knowledge="course-notes"]')).toContainText("Shared with Notes one, Notes two");
  await expect(page.locator('[data-knowledge="recipes"]')).toContainText("Shared with Notes three, Notes two");

  // Taking one away recreates only the services that had the folder, and the files stay for the others.
  const workerBefore = await containerId("ys-notes-one-worker-1");
  const webBefore = await containerId(ONE);
  await share(page, "notes-one", []);
  expect(await inApp(ONE, "ls /knowledge 2>/dev/null | wc -l")).toBe("0");
  expect(await containerId(ONE)).not.toBe(webBefore);
  expect(await containerId("ys-notes-one-worker-1")).toBe(workerBefore);
  expect(await inApp(TWO, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");

  // Each change is recorded against the owner.
  const granted = await sql(
    "select a.kind || ' ' || p.name || ' ' || k.name from event e join actor a on a.id = e.actor_id join app p on p.id = e.subject_app_id join event_knowledge_base k on k.event_id = e.id where e.type = 'knowledge.granted' order by p.name, k.name",
  );
  expect(granted).toEqual(["human notes-one course-notes", "human notes-three recipes", "human notes-two course-notes", "human notes-two recipes"]);
  const revoked = await sql(
    "select a.kind || ' ' || p.name || ' ' || k.name from event e join actor a on a.id = e.actor_id join app p on p.id = e.subject_app_id join event_knowledge_base k on k.event_id = e.id where e.type = 'knowledge.revoked'",
  );
  expect(revoked).toEqual(["human notes-one course-notes"]);

  // Removing an app and deleting its data leaves the knowledge bases and their files.
  await page.goto("/apps/notes-three");
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  expect(await knowledgeVolume("recipes")).not.toBe("");
  expect(await inApp(TWO, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");
});

/** What an app's container lists at a path, or "" while the container is being recreated. */
async function listed(container: string, path: string): Promise<string> {
  try {
    return (await inApp(container, `ls ${path}`)).split("\n").join(" ");
  } catch {
    return "";
  }
}

/** Changes the app's knowledge bases on its page while the runtime manager is stopped, so the apply fails. */
async function changeWithoutRuntime(page: Page, app: string, title: string, on: boolean): Promise<void> {
  await compose(["stop", "runtime"]);
  await page.goto(`/apps/${app}`);
  const knowledge = page.getByRole("region", { name: "Knowledge", exact: true });
  await knowledge.getByLabel(title).setChecked(on);
  await knowledge.getByRole("button", { name: "Save knowledge bases" }).click();
  await expect(page.locator("section.job")).toHaveAttribute("data-job-state", "failed", { timeout: 120_000 });
}

test("a change that couldn't be applied finishes once the runtime manager is back", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);

  // Taking a knowledge base away is saved, and the app keeps the folder while nothing can apply it.
  await changeWithoutRuntime(page, "notes-two", "Recipes", false);
  await compose(["start", "runtime"]);
  // The regular check runs about every 15 seconds, and applies the app again with only its grants.
  await expect.poll(() => listed(TWO, "/knowledge"), { timeout: 180_000 }).toBe("course-notes");
  await expect.poll(() => listed(TWO_WORKER, "/data/knowledge"), { timeout: 60_000 }).toBe("course-notes");
  // Your Space finished it, so the record is against Your Space and not the owner.
  const revoked = () =>
    sql(
      "select a.kind from event e join actor a on a.id = e.actor_id join app p on p.id = e.subject_app_id join event_knowledge_base k on k.event_id = e.id where e.type = 'knowledge.revoked' and p.name = 'notes-two' and k.name = 'recipes'",
    );
  await expect.poll(revoked, { timeout: 60_000 }).toEqual(["operator"]);

  // Giving one is finished the same way, and recorded once, against the owner who gave it.
  await changeWithoutRuntime(page, "notes-two", "Recipes", true);
  await compose(["start", "runtime"]);
  await expect.poll(() => listed(TWO, "/knowledge"), { timeout: 180_000 }).toBe("course-notes recipes");
  await expect.poll(() => listed(TWO_WORKER, "/data/knowledge"), { timeout: 60_000 }).toBe("course-notes recipes");
  const granted = () =>
    sql(
      "select a.kind from event e join actor a on a.id = e.actor_id join app p on p.id = e.subject_app_id join event_knowledge_base k on k.event_id = e.id where e.type = 'knowledge.granted' and p.name = 'notes-two' and k.name = 'recipes' order by e.created_at",
    );
  await expect.poll(granted, { timeout: 60_000 }).toEqual(["human", "human"]);
  // The files written before are still there.
  expect(await inApp(TWO, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");

  // Once the containers match, the check leaves the app alone.
  const id = await containerId(TWO);
  await page.waitForTimeout(35_000);
  expect(await containerId(TWO)).toBe(id);
});

test("the owner renames a knowledge base, and deletes one after it is taken from its apps", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge");

  // Renaming changes the title everywhere Your Space shows it, and nothing in the apps.
  const recipes = page.locator('[data-knowledge="recipes"]');
  const webBefore = await containerId(TWO);
  await recipes.getByRole("button", { name: "Rename" }).click();
  await recipes.getByLabel("New title").fill("Family recipes");
  await recipes.getByRole("button", { name: "Save title" }).click();
  await expect(recipes.getByRole("strong")).toHaveText("Family recipes");
  expect(await containerId(TWO)).toBe(webBefore);
  expect(await inApp(TWO, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");
  await page.goto("/apps/notes-two");
  await expect(page.getByRole("region", { name: "Knowledge", exact: true }).getByLabel("Family recipes")).toBeChecked();

  // Deleting asks first, names the apps that use it, and needs its name typed.
  await page.goto("/knowledge");
  await page.route("**/api/knowledge", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const base = body.knowledgeBases.find((entry: { name: string }) => entry.name === "course-notes");
    base.deletionTag = "outdated-confirmation";
    await route.fulfill({ response, json: body });
  }, { times: 1 });
  await page.reload();
  const notes = page.locator('[data-knowledge="course-notes"]');
  await notes.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = notes.getByRole("alertdialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(notes.getByRole("button", { name: "Delete", exact: true })).toBeFocused();
  await notes.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toContainText("can't be brought back");
  await expect(dialog).toContainText("It is shared with Notes two");
  const confirm = dialog.getByRole("button", { name: "Delete knowledge base" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Type course-notes to confirm").fill("course-notes");

  const refreshed = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/knowledge" && res.request().method() === "GET");
  await confirm.click();
  await refreshed;
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText("The knowledge base changed. Refresh and confirm the current base.");
  await notes.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Type course-notes to confirm").fill("course-notes");

  // While nothing can restart the app without the folder, nothing is deleted, and the page says why.
  await compose(["stop", "runtime"]);
  await confirm.click();
  await expect(dialog.getByRole("alert")).toBeVisible({ timeout: 60_000 });
  expect(await knowledgeVolume("course-notes")).not.toBe("");
  expect(await inApp(TWO, "cat /knowledge/course-notes/week-1.md")).toBe("Week 1: cells");
  await compose(["start", "runtime"]);
  // The runtime manager's socket is back a moment after its container starts.
  await expect.poll(async () => ((await (await page.request.get("/api/engine")).json()) as { reachable?: boolean }).reachable, { timeout: 60_000 }).toBe(true);

  // With the runtime manager back, the knowledge base leaves its app and is deleted with its files.
  await confirm.click();
  await expect(notes).toHaveCount(0, { timeout: 180_000 });
  expect(await knowledgeVolume("course-notes")).toBe("");
  expect(await listed(TWO, "/knowledge")).toBe("recipes");
  expect(await listed(TWO_WORKER, "/data/knowledge")).toBe("recipes");
  expect(await inApp(TWO, "cat /knowledge/recipes/soup.md")).toBe("Lentil soup");
  const deleted = await sql(
    "select a.kind || ' ' || k.name from event e join actor a on a.id = e.actor_id join event_knowledge_base k on k.event_id = e.id where e.type in ('knowledge.deleted', 'knowledge.retitled') order by e.created_at",
  );
  expect(deleted).toEqual(["human recipes", "human course-notes"]);
  // The app's page no longer offers it.
  await page.goto("/apps/notes-two");
  await expect(page.getByRole("region", { name: "Knowledge", exact: true }).getByRole("checkbox")).toHaveCount(1);
});
