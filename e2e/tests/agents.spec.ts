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

test("an owner saves an app's API key for an agent, the agent reads the app, writes to it once allowed and asks when told to, and removing the key withdraws it", async ({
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
  await expect(page.getByRole("region", { name: "Waiting for you" })).toHaveCount(0);
  expect((await run("apps")).json.apps).toEqual([]);

  // The owner opens the agent, picks the app and pastes a key made in the app.
  const settings = page.getByRole("region", { name: "Manage agents" });
  const access = settings.locator("details").filter({ has: page.locator("summary", { hasText: /records/i }) });
  await expect(access.locator("summary")).toContainText("No access");
  await access.locator("summary").click();
  await expect(access).toContainText("requests under /items");
  await access.getByLabel("API key", { exact: true }).fill("retired-fixture-key");
  await expect(access.getByRole("radio", { name: "Read only" })).toBeChecked();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.locator("summary")).toContainText("Read only");
  const apps = (await run("apps")).json.apps;
  expect(apps).toEqual([{ installationId: expect.any(String), appName: expect.any(String), api: "/items", writes: "none" }]);
  const installationId: string = apps[0].installationId;

  // The app refuses the retired key. Pasting a new one for this agent and app replaces it.
  const retired = await run("call", installationId, "GET", "/items");
  expect(retired.json).toMatchObject({ error: "agent_request_failed", status: "refused" });
  const replacement = access.getByLabel("Replacement API key");
  await replacement.fill("local-fixture-key");
  await expect(access.getByText(/Revoke the replaced key/)).toBeVisible();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(replacement).toHaveValue("");
  await expect(access.getByRole("status")).toHaveText("Saved.");

  // The agent discovers the app and reads it; the app's response comes back unchanged.
  const assignee = { firstName: "Sam" };
  const walk = { id: "3f8a2c1e-5b7d-4e9f-a1c3-6d2b8e4f7a90", revision: 1, title: "Morning walk", assignee };
  const plants = { id: "9c4e7b2a-1d3f-4a6e-b8c5-2f7a9d1e3b64", revision: 3, title: "Water the plants", assignee };
  const listed = await run("call", installationId, "GET", "/items");
  expect(listed.code, JSON.stringify(listed.json)).toBe(0);
  expect(listed.json).toMatchObject({ status: "succeeded", result: { data: { items: [walk, plants] }, totalCount: 2 } });
  const shown = await run("call", installationId, "GET", "/items/" + plants.id);
  expect(shown.json).toMatchObject({ status: "succeeded", result: plants });
  // Your Space keeps no copy of the app's reply, so a later lookup gives the status alone.
  const lookedUp = (await run("request", shown.json.id)).json;
  expect(lookedUp).toMatchObject({ status: "succeeded" });
  expect(lookedUp).not.toHaveProperty("result");
  // Only under the path the kit declares, and only reads while the owner's answer is Read only.
  expect((await run("call", installationId, "GET", "/meta/fields")).json).toMatchObject({ error: "agent_request_failed", reason: "invalid_input" });
  const write = (method: string, path: string, body?: unknown) =>
    cli.run(["--json", "agent", "call", installationId, method, path, ...(body === undefined ? [] : ["--body-stdin"])], body === undefined ? {} : { input: JSON.stringify(body) });
  // A write under Read only is blocked by Your Space, and says so, while the app's own refusal names the app.
  expect((await write("POST", "/items", { title: "Buy stamps" })).json).toMatchObject({
    error: "agent_request_failed", reason: "denied", blockedBy: "your-space", message: expect.stringMatching(/^Your Space blocked this call\./),
  });
  expect(retired.json).toMatchObject({ blockedBy: "app", message: "Your Space sent the call and the app refused it." });
  expect((await run("call", installationId, "GET", "/items")).json.result.totalCount).toBe(2);

  // The owner lets this agent write to this app. The agent creates, edits and deletes a record.
  await access.getByRole("radio", { name: "Read and write without asking" }).check();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.locator("summary")).toHaveText(/Read and write$/);
  expect((await run("apps")).json.apps[0].writes).toBe("allow");
  const created = await write("POST", "/items", { title: "Buy stamps", assignee });
  expect(created.code, JSON.stringify(created.json)).toBe(0);
  expect(created.json).toMatchObject({ status: "succeeded", result: { revision: 1, title: "Buy stamps", assignee } });
  const stamps: string = created.json.result.id;
  expect((await write("PATCH", "/items/" + stamps, { title: "Buy ten stamps" })).json).toMatchObject({ status: "succeeded", result: { id: stamps, revision: 2, title: "Buy ten stamps" } });
  expect((await run("call", installationId, "GET", "/items/" + stamps)).json.result.title).toBe("Buy ten stamps");
  // The app refuses a body it doesn't accept, and a write stays under the kit's path.
  expect((await write("POST", "/items", { name: "No title" })).json).toMatchObject({ error: "agent_request_failed", status: "refused" });
  expect((await write("POST", "/meta/fields", { title: "x" })).json).toMatchObject({ error: "agent_request_failed", reason: "invalid_input" });
  expect((await write("DELETE", "/items/" + stamps)).json).toMatchObject({ status: "succeeded" });
  expect((await run("call", installationId, "GET", "/items")).json.result.totalCount).toBe(2);
  // The owner sees what the agent called, and neither the key nor a write's body is on the page.
  const activity = page.getByRole("region", { name: "Agent activity" });
  await expect(activity).toContainText("GET /items/" + plants.id, { timeout: 15_000 });
  await expect(activity).toContainText("DELETE /items/" + stamps, { timeout: 15_000 });
  await expect(page.locator("body")).not.toContainText("local-fixture-key");
  await expect(page.locator("body")).not.toContainText("Buy ten stamps");

  // The owner asks to be asked before every write. The agent's write waits, with the exact request shown.
  await access.getByRole("radio", { name: "Read and write, and ask me before every write" }).check();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.locator("summary")).toContainText("asks first");
  const asked = await write("POST", "/items", { title: "Call the plumber", assignee });
  expect(asked.code, JSON.stringify(asked.json)).toBe(0);
  expect(asked.json).toMatchObject({ status: "pending" });
  expect((await run("call", installationId, "GET", "/items")).json.result.totalCount).toBe(2);
  const queue = page.getByRole("region", { name: "Waiting for you" });
  await expect(queue).toContainText("Records agent wants to write", { timeout: 15_000 });
  await expect(queue).toContainText("Create · POST /items");
  await expect(queue.getByLabel("What the agent sends")).toContainText('"title": "Call the plumber"');
  await expect(page.getByRole("link", { name: /Agents/ }).getByTitle("Writes waiting for you")).toHaveText("1", { timeout: 20_000 });
  expect((await run("request", asked.json.id)).json).toMatchObject({ status: "pending" });
  // Approving sends that request once, and the agent reads the app's answer by the request's ID.
  await queue.getByRole("button", { name: "Approve once" }).click();
  await expect(queue.getByRole("status")).toHaveText("Approved and sent. The app accepted the write.", { timeout: 15_000 });
  await expect(queue.getByRole("button", { name: "Approve once" })).toHaveCount(0, { timeout: 15_000 });
  const approved = (await run("request", asked.json.id)).json;
  expect(approved).toMatchObject({ status: "succeeded", result: { title: "Call the plumber" } });
  await expect(activity).toContainText("POST /items · succeeded · approved by you", { timeout: 15_000 });
  // A denied write is never sent.
  const refused = await write("DELETE", "/items/" + walk.id);
  expect(refused.json).toMatchObject({ status: "pending" });
  await expect(queue).toContainText("Delete · DELETE /items/" + walk.id, { timeout: 15_000 });
  await queue.getByRole("button", { name: "Deny" }).click();
  await expect(queue.getByRole("status")).toHaveText("Denied. Nothing was sent.", { timeout: 15_000 });
  await expect(queue.getByRole("button", { name: "Deny" })).toHaveCount(0, { timeout: 15_000 });
  expect((await run("request", refused.json.id)).json).toMatchObject({ status: "rejected" });
  expect((await run("call", installationId, "GET", "/items/" + walk.id)).json).toMatchObject({ status: "succeeded", result: walk });
  // Asked only before a delete, the agent's other writes run, and its delete waits and is approved.
  await access.getByRole("radio", { name: "Read and write, and ask me before it deletes" }).check();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.locator("summary")).toContainText("asks before deleting");
  const plumber: string = approved.result.id;
  expect((await write("PATCH", "/items/" + plumber, { title: "Call the plumber today" })).json).toMatchObject({ status: "succeeded" });
  const removal = await write("DELETE", "/items/" + plumber);
  expect(removal.json).toMatchObject({ status: "pending" });
  await queue.getByRole("button", { name: "Approve once" }).click();
  await expect(queue.getByRole("status")).toHaveText("Approved and sent. The app accepted the write.", { timeout: 15_000 });
  await expect(queue.getByRole("button", { name: "Approve once" })).toHaveCount(0, { timeout: 15_000 });
  expect((await run("request", removal.json.id)).json).toMatchObject({ status: "succeeded" });
  expect((await run("call", installationId, "GET", "/items")).json.result.totalCount).toBe(2);

  // Back to Read only, the agent's writes stop and its reads go on.
  await access.getByRole("radio", { name: "Read only" }).check();
  await access.getByRole("button", { name: "Save", exact: true }).click();
  await expect(access.locator("summary")).toContainText("Read only");
  expect((await write("DELETE", "/items/" + walk.id)).json).toMatchObject({ error: "agent_request_failed", reason: "denied" });
  expect((await run("call", installationId, "GET", "/items")).json.result.totalCount).toBe(2);

  // The owner chooses how long Activity is kept. A new installation starts at 90 days.
  const records = page.getByRole("region", { name: "Records and time limits" });
  const keepFor = records.getByLabel("Keep Activity for");
  await expect(keepFor).toHaveValue("90");
  await keepFor.selectOption({ label: "Forever" });
  await records.getByRole("button", { name: "Save" }).click();
  await expect(records.getByRole("status")).toHaveText("Saved.");
  await expect(keepFor).toHaveValue("null");
  await expect(activity).toContainText("GET /items/" + plants.id);

  // Removing the key withdraws the access. The status of an earlier call stays readable.
  page.once("dialog", (dialog) => dialog.accept());
  await access.getByRole("button", { name: "Remove access" }).click();
  await expect(access.locator("summary")).toContainText("No access");
  expect((await run("apps")).json.apps).toEqual([]);
  expect((await run("call", installationId, "GET", "/items")).json).toMatchObject({ error: "agent_request_failed", reason: "denied" });
  expect((await run("request", shown.json.id)).json).toMatchObject({ status: "succeeded" });
});
