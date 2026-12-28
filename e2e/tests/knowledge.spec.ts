// Journey 014: the owner creates a knowledge base on the Knowledge page, and Your Space makes a
// volume of its own for it, with a folder set up for any app to write in.
import { expect, test } from "@playwright/test";
import { createOwner, docker, resetStack, sql } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

const PROJECT = "ys-e2e";

/** A knowledge base's volume on the engine, found by its labels. Its name, or "" when there is none. */
async function knowledgeVolume(name: string): Promise<string> {
  const filters = [`label=ai.your-space.installation=${PROJECT}`, "label=ai.your-space.role=knowledge", `label=ai.your-space.knowledge=${name}`];
  return (await docker(["volume", "ls", "-q", ...filters.flatMap((f) => ["--filter", f])], false)).stdout.trim();
}

// A reset removes every volume that carries the installation's label, so it removes the knowledge
// bases an earlier run left too.
test.beforeAll(async () => {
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
  await expect(page.getByLabel("Name")).toHaveValue("");

  // The same name again is refused, in words, and nothing is added.
  await page.getByLabel("Name").fill("course-notes");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("alert")).toContainText("already exists");
  await expect(list.getByRole("listitem")).toHaveCount(1);

  // The volume is Your Space's own. It carries no app's or Compose project's label.
  const volume = await knowledgeVolume("course-notes");
  expect(volume).toBe(`ys-knowledge.${PROJECT}.course-notes`);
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

  // A knowledge base is still there after a reload.
  await page.reload();
  await expect(list.locator('[data-knowledge="course-notes"]')).toBeVisible();
});
