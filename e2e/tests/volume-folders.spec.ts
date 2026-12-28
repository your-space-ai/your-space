import { expect, test } from "@playwright/test";
import { compose, createOwner, docker, resetStack, serverCommand } from "./helpers/stack.ts";
import { reviewKit, setPassword, signIn } from "./helpers/ui.ts";

const kit = "https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/volume-app.yaml";

test("the install reviews show who can read and change each declared volume", async ({ page }) => {
  await resetStack();
  await setPassword(page, (await createOwner()).url);
  await signIn(page, "sam");
  const refusedKit = kit.replace("volume-app.yaml", "volume-refused.yaml");
  await reviewKit(page, refusedKit);
  await page.getByText("Storage", { exact: true }).click();
  await expect(page.getByRole("region", { name: "repositories" })).toContainText("reader can read files in public at /mirror.");
  await expect(page.getByRole("alert")).toContainText("can't be mounted");
  await expect(page.getByRole("button", { name: "Install", exact: true })).toBeDisabled();
  const refused = await serverCommand("install-app", [refusedKit]);
  expect(refused.code).toBe(2);
  expect(refused.json).toMatchObject({ ok: false, error: "refused" });
  expect(refused.json).not.toHaveProperty("volumes");
  expect(refused.stderr).not.toContain("Volume repositories");

  const previewResponse = page.waitForResponse((r) => r.url().endsWith("/api/kits/preview"));
  await reviewKit(page, kit);
  const review = await (await previewResponse).json();
  expect(review.volumes).toHaveLength(2);
  const repos = review.volumes.find((volume: { name: string }) => volume.name === "repositories");
  expect(repos.consumers).toHaveLength(2);
  expect(repos.consumers).toEqual(expect.arrayContaining([
    { service: "reader", target: "/mirror", readOnly: true },
    { service: "writer", target: "/repos", readOnly: false },
  ]));
  expect(review.volumes.map((volume: { name: string }) => volume.name)).not.toContain("maintenance-cache");
  await page.getByText("Storage", { exact: true }).click();
  const repositories = page.getByRole("region", { name: "repositories" });
  await expect(repositories).toContainText("writer can read, create, change and delete files at /repos.");
  await expect(repositories).toContainText("reader can read files at /mirror.");
  await expect(page.getByRole("region", { name: "data" })).toContainText("writer");
  await expect(page.getByRole("button", { name: "Install", exact: true })).toBeEnabled();

  const installed = await compose(["exec", "-T", "server", "install-app", kit]);
  expect(installed.stderr.match(/Volume repositories/g)).toHaveLength(1);
  expect(installed.stderr).toContain("reader can read files at /mirror.");
  expect(installed.stderr).toContain("writer can read, create, change and delete files at /repos.");
  expect(installed.stderr).toContain("Delete data permanently erases their contents.");
  expect(installed.stderr).not.toContain("Volume maintenance-cache");
  expect(installed.stderr).not.toContain("files at /archive");
  await docker(["exec", "ys-volume-app-writer-1", "touch", "/repos/example", "/data/config"], false);
  await docker(["exec", "ys-volume-app-reader-1", "test", "-f", "/mirror/example"], false);
  expect((await docker(["exec", "ys-volume-app-reader-1", "touch", "/mirror/another"])).code).not.toBe(0);
});
