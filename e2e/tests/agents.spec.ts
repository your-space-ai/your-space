// Real owner controls, without credentials in screenshots, traces, or console output.
import { expect, test } from "@playwright/test";
import { cliIn } from "./helpers/cli.ts";
import { createOwner, resetStack, serverCommand } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test("an owner issues, rotates and revokes a zero-grant agent's keys", async ({ page, playwright, baseURL }) => {
  await resetStack();
  const owner = await createOwner();
  await setPassword(page, owner.url);
  await signIn(page, "sam");
  await page.getByRole("link", { name: "Agents", exact: true }).click();

  await page.getByLabel("New agent name").fill("Fixture agent");
  await page.getByRole("button", { name: "Create agent" }).click();
  await expect(page.getByText("This agent has no app access.")).toBeVisible();
  await page.getByRole("button", { name: "Issue key" }).click();
  const key = page.getByLabel("New agent key", { exact: true });
  await expect(key).toHaveAttribute("type", "password");
  const original = await key.inputValue();
  await page.getByRole("button", { name: "Dismiss key" }).click();
  await expect(key).toHaveCount(0);

  const client = await playwright.request.newContext({ baseURL });
  const discovery = async (secret: string) =>
    (
      await client.get("/api/agent/apps", {
        headers: { Authorization: "Bearer " + secret },
      })
    ).status();
  try {
    expect(await discovery(original)).toBe(200);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Rotate", exact: true }).click();
    await expect(key).toHaveAttribute("type", "password");
    const replacement = await key.inputValue();
    expect(await discovery(original)).toBe(401);
    expect(await discovery(replacement)).toBe(200);
    await page.getByRole("button", { name: "Dismiss key" }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(page.getByText("Key revoked.", { exact: true })).toBeVisible();
    expect(await discovery(replacement)).toBe(401);

    await page.getByText("Identity settings", { exact: true }).click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Disable agent", exact: true }).click();
    await expect(page.getByText("This agent is disabled. Its keys cannot be used.")).toBeVisible();
  } finally {
    await client.dispose();
  }
});

test("an owner saves an app's API key for an agent, the agent reads the app, and removing the key withdraws it", async ({
  page,
  baseURL,
}) => {
  await resetStack();
  const owner = await createOwner();
  await setPassword(page, owner.url);
  await signIn(page, "sam");
  const installed = await serverCommand("install-app", [
    "https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/records.yaml",
  ]);
  expect(installed.json?.ok, installed.json?.error).toBe(true);
  await page.getByRole("link", { name: "Agents", exact: true }).click();
  await page.getByLabel("New agent name").fill("Records agent");
  await page.getByRole("button", { name: "Create agent" }).click();
  await page.getByRole("button", { name: "Issue key" }).click();
  const key = await page.getByLabel("New agent key", { exact: true }).inputValue();
  await page.getByRole("button", { name: "Dismiss key" }).click();
  const cli = cliIn(process.cwd(), { YOUR_SPACE_URL: baseURL!, YOUR_SPACE_AGENT_KEY: key });
  const run = (...args: string[]) => cli.run(["--json", "agent", ...args]);

  // There are no key types, shared app connections or approvals: one key, for this agent and this app.
  await expect(page.getByText("App connections")).toHaveCount(0);
  await expect(page.getByText("Pending approvals")).toHaveCount(0);
  expect((await run("apps")).json.apps).toEqual([]);

  // The owner opens the agent, picks the app and pastes a key made in the app.
  const settings = page.getByRole("region", { name: "Manage agents" });
  const access = settings.locator("details").filter({ has: page.locator("summary", { hasText: /records/i }) });
  await expect(access.locator("summary")).toContainText("No access");
  await access.locator("summary").click();
  await expect(access).toContainText("GET requests under /items");
  await access.getByLabel("API key", { exact: true }).fill("retired-fixture-key");
  await access.getByRole("button", { name: "Save key" }).click();
  await expect(access.locator("summary")).toContainText("Read access");
  const apps = (await run("apps")).json.apps;
  expect(apps).toEqual([{ installationId: expect.any(String), appName: expect.any(String), api: "/items" }]);
  const installationId: string = apps[0].installationId;

  // The app refuses the retired key. Pasting a new one for this agent and app replaces it.
  const retired = await run("call", installationId, "GET", "/items");
  expect(retired.json).toMatchObject({ error: "agent_request_failed", status: "refused" });
  const replacement = access.getByLabel("Replacement API key");
  await replacement.fill("local-fixture-key");
  await expect(access.getByText(/Revoke the replaced key/)).toBeVisible();
  await access.getByRole("button", { name: "Save key" }).click();
  await expect(replacement).toHaveValue("");
  await expect(access.getByRole("status")).toHaveText("Key saved.");

  // The agent discovers the app and reads it; the app's response comes back unchanged.
  const assignee = { firstName: "Sam" };
  const walk = { id: "3f8a2c1e-5b7d-4e9f-a1c3-6d2b8e4f7a90", revision: 1, title: "Morning walk", assignee };
  const plants = { id: "9c4e7b2a-1d3f-4a6e-b8c5-2f7a9d1e3b64", revision: 3, title: "Water the plants", assignee };
  const listed = await run("call", installationId, "GET", "/items");
  expect(listed.code, JSON.stringify(listed.json)).toBe(0);
  expect(listed.json).toMatchObject({ status: "succeeded", result: { data: { items: [walk, plants] }, totalCount: 2 } });
  const shown = await run("call", installationId, "GET", "/items/" + plants.id);
  expect(shown.json).toMatchObject({ status: "succeeded", result: plants });
  expect((await run("request", shown.json.id)).json).toMatchObject({ status: "succeeded", result: plants });
  // Only GET, and only under the path the kit declares.
  expect((await run("call", installationId, "GET", "/meta/fields")).json).toMatchObject({ error: "agent_request_failed", reason: "invalid_input" });
  expect((await run("call", installationId, "POST", "/items")).json.error).toBe("usage");
  // The owner sees what the agent called, and the key is nowhere on the page.
  await expect(page.getByRole("region", { name: "Agent activity" })).toContainText("GET /items/" + plants.id, { timeout: 15_000 });
  await expect(page.locator("body")).not.toContainText("local-fixture-key");

  // Removing the key withdraws the access, and the receipt with it.
  page.once("dialog", (dialog) => dialog.accept());
  await access.getByRole("button", { name: "Remove access" }).click();
  await expect(access.locator("summary")).toContainText("No access");
  expect((await run("apps")).json.apps).toEqual([]);
  expect((await run("call", installationId, "GET", "/items")).json).toMatchObject({ error: "agent_request_failed", reason: "denied" });
  expect((await run("request", shown.json.id)).json).toMatchObject({ error: "agent_request_failed", reason: "not_allowed" });
});
