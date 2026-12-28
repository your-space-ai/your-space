import { expect, test } from "@playwright/test";
import { compose, createOwner, docker, resetStack } from "./helpers/stack.ts";
import { reviewKit, setPassword, signIn } from "./helpers/ui.ts";

const kit = "https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/volume-app.yaml";

test("the install reviews show who can read and change each declared volume", async ({ page }) => {
  await resetStack();
  await setPassword(page, (await createOwner()).url);
  await signIn(page, "sam");
  await reviewKit(page, kit);
  await page.getByText("Storage", { exact: true }).click();
  const repositories = page.getByRole("region", { name: "repositories" });
  await expect(repositories).toContainText("writer can read, create, change and delete files at /repos.");
  await expect(repositories).toContainText("reader can read files at /mirror.");
  await expect(page.getByRole("region", { name: "data" })).toContainText("writer");
  await expect(page.getByRole("button", { name: "Install", exact: true })).toBeEnabled();

  const installed = await compose(["exec", "-T", "server", "install-app", kit]);
  expect(installed.stderr).toContain("reader can read files at /mirror.");
  await docker(["exec", "ys-volume-app-writer-1", "touch", "/repos/example", "/data/config"], false);
  await docker(["exec", "ys-volume-app-reader-1", "test", "-f", "/mirror/example"], false);
  expect((await docker(["exec", "ys-volume-app-reader-1", "touch", "/mirror/another"])).code).not.toBe(0);
});
