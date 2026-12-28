// Journey 014: the owner connects Google Drive with their own Google client. Google's sign-in page is
// answered by the test's browser, and a stand-in answers for Google's token endpoint and for Drive.
// No request reaches Google.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createOwner, logs, resetStack, sql } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test.describe.configure({ mode: "serial" });

// The stand-in's synthetic client and tokens (e2e/google/server.mjs).
const CLIENT_ID = "ys-e2e-client.apps.googleusercontent.com";
const CLIENT_SECRET = "ys-e2e-client-secret";
const ACCESS_TOKEN = "ya29.ys-e2e-access-token";
const REFRESH_TOKEN = "1//ys-e2e-refresh-token";
const REDIRECT = "http://127.0.0.1/api/google-drive/callback";

/** The sign-in links Google's page was opened with. */
const opened: URL[] = [];

/** Answers Google's sign-in page as Google does after the owner allows access, by sending the browser back with a code. */
async function answerGoogle(context: BrowserContext): Promise<void> {
  await context.route("http://accounts.google.test/**", async (route) => {
    const url = new URL(route.request().url());
    opened.push(url);
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", url.searchParams.get("state")!);
    back.searchParams.set("code", `ok.${url.searchParams.get("code_challenge")}`);
    back.searchParams.set("scope", "https://www.googleapis.com/auth/drive");
    await route.fulfill({ status: 302, headers: { location: back.toString() } });
  });
}

const section = (page: Page) => page.getByRole("region", { name: "Google Drive", exact: true });

test.beforeAll(async () => {
  await resetStack();
});

test("the owner saves a Google client, signs in in a new window and sees the connected account", async ({ page, context }) => {
  await answerGoogle(context);
  const owner = await createOwner();
  await setPassword(page, owner.url);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge?google=__proto__");
  await expect(page).toHaveURL(/\/knowledge$/);

  // On a local install the address to register is the loopback address, which Google accepts.
  const google = section(page);
  await expect(google.locator("[data-google-redirect]")).toHaveText(REDIRECT);
  await google.getByLabel("Client ID").fill(CLIENT_ID);
  await google.getByLabel("Client secret").fill(CLIENT_SECRET);
  await google.getByRole("button", { name: "Save client" }).click();
  await expect(google).toContainText("Your Google client is saved.");
  // The secret is not on the page again.
  await expect(google.getByLabel("Client secret")).toHaveCount(0);

  // The sign-in opens in a new window, comes back through the loopback address, and ends on Knowledge.
  const [popup] = await Promise.all([page.waitForEvent("popup"), google.getByRole("button", { name: "Sign in with Google" }).click()]);
  await expect(popup).toHaveURL(/\/knowledge$/, { timeout: 30_000 });
  await expect(section(popup).getByRole("status")).toHaveText("Google Drive is connected.");
  const sent = opened.at(-1)!;
  expect(sent.searchParams.get("redirect_uri")).toBe(REDIRECT);
  expect(sent.searchParams.get("code_challenge_method")).toBe("S256");
  expect(sent.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive");
  expect(sent.searchParams.get("access_type")).toBe("offline");
  await popup.close();

  // Back on the first window, the page shows which Google account is connected.
  await page.bringToFront();
  await page.reload();
  await expect(google.locator("[data-google-account]")).toHaveText("Connected as Sam Rivera (sam.rivera@example.com).");

  // The secret and the token are encrypted in the database, and nothing of them is in any log.
  const [stored] = await sql("select client_id, client_secret, token, account_email from google_connection");
  expect(stored).toContain(CLIENT_ID);
  expect(stored).toContain("sam.rivera@example.com");
  for (const secret of [CLIENT_SECRET, ACCESS_TOKEN, REFRESH_TOKEN]) expect(stored).not.toContain(secret);
  const output = await logs();
  for (const secret of [CLIENT_SECRET, ACCESS_TOKEN, REFRESH_TOKEN, "sam.rivera@example.com"]) expect(output.includes(secret), `logs must not contain ${secret.slice(0, 6)}…`).toBe(false);
  expect(output).not.toMatch(/code=ok\./);
});

test("a sign-in started in a browser finishes only in the session that started it", async ({ page, context, browser }) => {
  await answerGoogle(context);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge");
  // The page asks for the sign-in link as its button does, and the test keeps Google's answer.
  const url = await page.evaluate(async () => ((await (await fetch("/api/google-drive/authorize", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as { url: string }).url);
  const sent = new URL(url);
  const back = `${REDIRECT}?state=${sent.searchParams.get("state")}&code=ok.${sent.searchParams.get("code_challenge")}`;

  // Another browser, with no Your Space session, can't finish it, and is asked to sign in.
  const stranger = await browser.newContext();
  const elsewhere = await stranger.newPage();
  await elsewhere.goto(back);
  await expect(elsewhere).toHaveURL(/\/sign-in/);
  await stranger.close();
  // The owner's own browser still can.
  await page.goto(back);
  await expect(section(page).getByRole("status")).toHaveText("Google Drive is connected.");
  await expect(page).toHaveURL(/\/knowledge$/);
});

test("a sign-in started in the Mac app finishes in a browser with no session, once", async ({ page, browser }) => {
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/knowledge");
  // The Mac app's page says it runs in the app when it asks for the link.
  const url = await page.evaluate(
    async () => ((await (await fetch("/api/google-drive/authorize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ native: true }) })).json()) as { url: string }).url,
  );
  const sent = new URL(url);
  const back = `${REDIRECT}?state=${sent.searchParams.get("state")}&code=ok.${sent.searchParams.get("code_challenge")}`;

  // The system browser has no Your Space session. It gets a short page and no way into Your Space.
  const system = await browser.newContext();
  const outside = await system.newPage();
  await outside.goto(back);
  await expect(outside).toHaveURL(/^http:\/\/space\.localhost\/api\/google-drive\/callback/);
  await expect(outside.getByRole("heading")).toHaveText("Google Drive is connected.");
  await expect(outside.locator("body")).toContainText("go back to Your Space");
  // The same link a second time does nothing.
  await outside.goto(back);
  await expect(outside.getByRole("heading")).toContainText("expired or was already used");
  await system.close();

  // The owner's page shows the account when they come back to it.
  await page.reload();
  await expect(section(page).locator("[data-google-account]")).toContainText("sam.rivera@example.com");

  // Forgetting the sign-in removes the client, the secret, the token and the account.
  await section(page).getByRole("button", { name: "Forget this sign-in" }).click();
  await expect(section(page).getByLabel("Client ID")).toBeVisible();
  expect(await sql("select count(*) from google_connection")).toEqual(["0"]);
});
