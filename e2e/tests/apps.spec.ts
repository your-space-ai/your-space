// Journey 002: install apps from their kits, which name their own Compose files, and use them in Your
// Space (decision 2026-11-23). A stand-in for GitHub serves the fixture apps and their kits
// (e2e/github); Sure and Twenty run by hand (verification record).
import { Agent, request } from "node:http";
import { createServer } from "node:net";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { fixtureCommit } from "../github/commits.mjs";
import { compose, createOwner, docker, resetStack, serverCommand, up } from "./helpers/stack.ts";
import { setPassword, signIn } from "./helpers/ui.ts";

test.describe.configure({ mode: "serial" });

const kit = (app: string) => `https://github.com/ys-fixtures/catalog/blob/main/apps/ys-fixtures/${app}.yaml`;
const WHOAMI = kit("whoami");
const PROBE = kit("probe");
const NOFRAME = kit("noframe");
const FULLADDRESS = kit("fulladdress");
const REQUIRED = kit("required");
const ENVFILE = kit("envfile");
const HOSTFILES = kit("hostfiles");
// A bare Compose file's link, which Your Space no longer installs from.
const WHOAMI_COMPOSE = "https://github.com/ys-fixtures/whoami/blob/main/compose.yaml";
const LINK_LABEL = "Link to the app's kit";

// The owner signs in once: sign-in allows three attempts per address in 10 seconds (journey 001).
let ownerCookies: Awaited<ReturnType<BrowserContext["cookies"]>> = [];

async function asOwner(page: Page): Promise<void> {
  if (ownerCookies.length) return page.context().addCookies(ownerCookies);
  await signIn(page, "sam");
  await expect(page).toHaveURL(/\/$/);
  ownerCookies = await page.context().cookies();
}

/** What a pane's frame hands to the app at this origin: asking for a passkey and creating one. */
const passkeysFor = (origin: string) => `publickey-credentials-get ${origin}; publickey-credentials-create ${origin}`;
const PASSKEYS_ALLOWED = { get: true, create: true, others: [] as string[] };

/**
 * Whether the page in the pane may use passkeys, as the browser itself answers there, and which of
 * the other features a frame must be handed it may use. Chromium only: it alone has `featurePolicy`.
 */
async function passkeysIn(page: Page): Promise<typeof PASSKEYS_ALLOWED> {
  const frame = await (await page.locator('[data-testid="app-pane"]').elementHandle())!.contentFrame();
  return frame!.evaluate(() => {
    const policy = (document as unknown as { featurePolicy: { allowsFeature(name: string): boolean } }).featurePolicy;
    return {
      get: policy.allowsFeature("publickey-credentials-get"),
      create: policy.allowsFeature("publickey-credentials-create"),
      others: ["camera", "microphone", "geolocation", "display-capture"].filter((name) => policy.allowsFeature(name)),
    };
  });
}

async function waitForJob(page: Page): Promise<void> {
  const job = page.locator("section.job");
  await expect(job).toHaveAttribute("data-job-state", /succeeded|failed/, { timeout: 120_000 });
  // On failure, the job's own steps and error say why.
  expect(await job.getAttribute("data-job-state"), (await job.textContent()) ?? "").toBe("succeeded");
}

async function inspect(container: string, format: string): Promise<string> {
  return (await docker(["inspect", container, "--format", format], false)).stdout.trim();
}

/** What busybox's nslookup prints for a name it resolved: the name, then an address of it. */
const ANSWERED = /Name:\s+\S+\s+Address(?: \d+)?: [0-9a-f.:]+/;

async function inspectNetwork(network: string, format: string): Promise<string> {
  return (await docker(["network", "inspect", network, "--format", format], false)).stdout.trim();
}

/** Runs a shell command inside an app's container. */
async function inApp(container: string, script: string): Promise<string> {
  return (await docker(["exec", container, "sh", "-c", script])).stdout.trim();
}

/** A GET on a connection of its own, or on one of `agent`'s: the status, and whether it reused a connection. */
function get(url: string, agent: Agent | false = false): Promise<{ status: number; reused: boolean }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { agent, timeout: 30_000 }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, reused: req.reusedSocket }));
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end();
  });
}

test("the owner installs an app from its link, after a review and a trust warning", async ({ page, browser }) => {
  await resetStack();
  const owner = await createOwner();
  await setPassword(page, owner.url);
  ownerCookies = [];
  await asOwner(page);

  await page.goto("/apps");
  await expect(page.getByRole("heading", { name: "Apps", exact: true })).toBeVisible();
  await expect(page.locator("li[data-app]")).toHaveCount(0);

  // A bare Compose file's link gets an explanation of kits, and nothing to install.
  await page.getByLabel(LINK_LABEL).fill(WHOAMI_COMPOSE);
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("alert")).toContainText("That's a Compose file, not a Your Space kit.");
  await expect(page.getByRole("alert")).toContainText("Give the link to the app's kit instead.");
  await expect(page.getByRole("heading", { name: "Review" })).toHaveCount(0);

  await page.getByLabel(LINK_LABEL).fill(WHOAMI);
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Review" })).toBeVisible();
  // The review names the kit at the commit its main link resolves to now, and the Compose file at the
  // exact commit the kit pins.
  await expect(page.getByRole("link", { name: "ys-fixtures/catalog/apps/ys-fixtures/whoami.yaml" })).toHaveAttribute("href", new RegExp(`/blob/${fixtureCommit("ys-fixtures/catalog")}/`));
  await expect(page.getByRole("link", { name: "ys-fixtures/whoami/compose.yaml" })).toHaveAttribute("href", new RegExp(`/blob/${fixtureCommit("ys-fixtures/whoami")}/`));
  await expect(page.getByText("Published ports removed")).toBeVisible();
  await expect(page.getByText(/trusts it with everything/)).toBeVisible();
  await expect(page.getByText("example.com")).toBeVisible();
  // The generated secret replaces the published default, and neither is shown (FR-006).
  await expect(page.locator("body")).not.toContainText("published-default-token");

  await page.getByRole("button", { name: "Install" }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await expect(page.locator('li[data-app="whoami"]')).toHaveAttribute("data-app-state", "running");

  // Nobody else can list or install apps (FR-010).
  const stranger = await browser.newContext();
  const refused = await stranger.request.get("/api/apps");
  expect(refused.status()).toBe(401);
  expect((await stranger.request.post("/api/kits/preview", { headers: { origin: "http://space.localhost" }, data: { kitUrl: PROBE } })).status()).toBe(401);
  await stranger.close();

  // The container publishes no port of its own (FR-015).
  expect(await inspect("ys-whoami-web-1", "{{json .HostConfig.PortBindings}}")).toBe("{}");
});

test("the app opens in a pane on its own origin, only for the signed-in owner", async ({ page, browser, browserName }) => {
  await asOwner(page);
  await page.goto("/open/whoami");
  const pane = page.frameLocator('[data-testid="app-pane"]');
  // The pane hands passkeys to the app's own origin, and nothing else to anyone (decision 2026-11-29).
  await expect(page.locator('[data-testid="app-pane"]')).toHaveAttribute("allow", passkeysFor("http://whoami.space.localhost"));
  let echoed: string;
  if (browserName === "webkit") {
    // WebKit treats each *.localhost name as its own site and blocks the app's cookies in a pane,
    // so on this setup the app opens in its own tab instead (FR-016).
    await expect(pane.getByRole("heading", { name: "This browser won't run the app here" })).toBeVisible({ timeout: 30_000 });
    const [tab] = await Promise.all([page.context().waitForEvent("page"), pane.getByRole("link", { name: "Open in its own tab" }).click()]);
    await expect(tab.locator("body")).toContainText("Hostname", { timeout: 30_000 });
    echoed = (await tab.locator("body").textContent()) ?? "";
    await tab.close();
  } else {
    await expect(pane.locator("body")).toContainText("Hostname", { timeout: 30_000 });
    echoed = (await pane.locator("body").textContent()) ?? "";
    if (browserName === "chromium") expect(await passkeysIn(page)).toEqual(PASSKEYS_ALLOWED);
  }
  // whoami echoes the request it received: its own host, and none of Your Space's cookies.
  expect(echoed).toContain("Host: whoami.space.localhost");
  expect(echoed).not.toMatch(/ys-pass|session_token/);

  // Only Your Space may frame the app.
  const direct = await page.request.get("http://whoami.space.localhost/");
  expect(direct.headers()["content-security-policy"]).toContain("frame-ancestors http://space.localhost:*");
  expect(direct.headers()["content-security-policy"]).not.toContain("'self'");
  expect(direct.headers()["x-frame-options"]).toBeUndefined();
  // And only Your Space may frame its own pages, so an app's page can't show them to steer the owner.
  for (const path of ["/", "/apps", "/api/apps"]) {
    const own = await page.request.get(path);
    expect(own.headers()["content-security-policy"], path).toBe("frame-ancestors 'self'");
    expect(own.headers()["x-frame-options"], path).toBe("SAMEORIGIN");
  }

  // The browser sends the owner's session with a request from an app's page too, but not Your
  // Space's origin, so it changes nothing. Your Space's own pages approve, dismiss and remove below.
  const appOrigin = new URL(page.url()).origin.replace("://space.", "://whoami.");
  const forged = await page.request.post("/api/apps/whoami/remove", { headers: { origin: appOrigin } });
  expect(forged.status()).toBe(403);
  expect(await forged.json()).toMatchObject({ error: "forbidden" });
  expect(await (await page.request.get("/api/apps/whoami")).json()).toMatchObject({ state: "running", desired: "running" });

  // Someone who isn't signed in reaches no part of the app (SC-005).
  const stranger = await browser.newContext();
  const visitor = await stranger.newPage();
  await visitor.goto("http://whoami.space.localhost/anything");
  await expect(visitor).toHaveURL(/^http:\/\/space\.localhost(:\d+)?\/sign-in/);
  await expect(visitor.locator("body")).not.toContainText("Hostname");
  await stranger.close();
});

test("the owner changes a setting, and secrets show only as set", async ({ page }) => {
  await asOwner(page);
  await page.goto("/apps/whoami");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("published-default-token");
  await page.getByLabel("GREETING").fill("hi there");
  await page.getByRole("button", { name: "Save settings" }).click();
  await waitForJob(page);
  await expect(page.getByLabel("GREETING")).toHaveValue("hi there");
  const env = await inspect("ys-whoami-web-1", "{{json .Config.Env}}");
  expect(env).toContain("GREETING=hi there");
});

test("an app can't reach Your Space, other apps, the host or the internet", async () => {
  const installed = await serverCommand("install-app", [PROBE]);
  expect(installed.code, installed.stderr).toBe(0);
  // The network itself: -Y off bypasses the app's outbound proxy.
  const blocked = await inApp(
    "ys-probe-web-1",
    `t(){ if timeout 4 "$@" >/dev/null 2>&1; then echo reached; else echo blocked; fi; }
     t wget -Y off -qO- http://server:3000/api/health
     t wget -Y off -qO- http://ys-e2e-server-1:3001/gate
     t nc -z ys-e2e-postgres-1 5432
     t wget -Y off -qO- http://ys-whoami-web-1/
     t wget -Y off -qO- http://ys-whoami-ui/
     t nc -z 172.17.0.1 2375
     t nc -z 1.1.1.1 443
     t test -S /var/run/docker.sock`,
  );
  expect(blocked.split("\n")).toEqual(Array(8).fill("blocked"));
  // The outbound proxy refuses private addresses, so it is no way around the network either.
  const viaProxy = await inApp(
    "ys-probe-web-1",
    `for u in http://ys-e2e-server-1:3000/api/health http://172.17.0.1:2375/ http://127.0.0.1:8080/; do
       if timeout 6 wget -qO- "$u" >/dev/null 2>&1; then echo reached; else echo blocked; fi; done`,
  );
  expect(viaProxy.split("\n")).toEqual(Array(3).fill("blocked"));
  // A sanity check that the probe itself works: its own service answers.
  expect(await inApp("ys-probe-web-1", "wget -Y off -qO- http://web:8080/")).toBe("ok");
});

test("blocked hosts become access requests the owner approves or dismisses", async ({ page }) => {
  await asOwner(page);
  // Two attempts the egress proxy refuses.
  await inApp("ys-probe-web-1", "http_proxy=http://ys-egress:3128 wget -T5 -qO- http://approve-me.example/ ; http_proxy=http://ys-egress:3128 wget -T5 -qO- http://dismiss-me.example/ ; true");
  await page.goto("/apps/probe");
  const requests = page.locator("section", { has: page.getByRole("heading", { name: "Access requests" }) });
  await expect(async () => {
    await page.reload();
    await expect(requests).toContainText("approve-me.example", { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });

  await page.getByRole("button", { name: "Dismiss dismiss-me.example" }).click();
  // The list refreshes after a dismissal; approve once it has.
  await expect(page.getByRole("button", { name: "Dismiss dismiss-me.example" })).toHaveCount(0);
  const [approval] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/requests/") && r.url().endsWith("/approve")),
    page.getByRole("button", { name: "Approve approve-me.example" }).click(),
  ]);
  expect(approval.status(), await approval.text()).toBe(202);
  await waitForJob(page);
  await page.reload();
  const outbound = page.locator("section", { has: page.getByRole("heading", { name: "Outbound access" }) });
  await expect(outbound).toContainText("approve-me.example");
  const config = await inApp("ys-probe-ys-egress-1", "cat /etc/squid/squid.conf");
  expect(config).toContain("acl approved dstdomain approve-me.example");
  expect(config).not.toContain("dismiss-me.example");

  // A dismissed host stays dismissed when the app tries again.
  await inApp("ys-probe-web-1", "http_proxy=http://ys-egress:3128 wget -T5 -qO- http://dismiss-me.example/ ; true");
  await page.waitForTimeout(16_000);
  await page.reload();
  await expect(page.getByRole("button", { name: "Approve dismiss-me.example" })).toHaveCount(0);
});

test("an app looks up the hosts approved for it, and no others", async ({ page }) => {
  await asOwner(page);
  const look = (name: string) => inApp("ys-probe-web-1", `nslookup ${name} 2>&1`);
  // The lookup service sits at the last usable address of the app's second sealed network, and the
  // app's own container uses that address as its DNS server.
  // The network's name carries its range, so it is found by the labels Compose gives it.
  const lookup = (await docker(["network", "ls", "--filter", "label=com.docker.compose.project=ys-probe", "--filter", "label=com.docker.compose.network=lookup", "--format", "{{.Name}}"])).stdout.trim();
  expect(lookup).toMatch(/^ys-probe_lookup_10\.201\.\d+\.0-24$/);
  const address = `{{(index .NetworkSettings.Networks "${lookup}").IPAddress}}`;
  const resolver = await inspect("ys-probe-ys-dns-1", address);
  expect(resolver).toMatch(/^10\.201\.\d+\.254$/);
  expect(await inspect("ys-probe-web-1", "{{json .HostConfig.Dns}}")).toBe(JSON.stringify([resolver]));
  expect(await inspect("ys-probe-ys-dns-1", "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}")).toBe(`ys-probe_egress ${lookup}`);
  // Both networks are sealed the same way: neither has an address on the machine.
  for (const network of ["ys-probe_app", lookup]) {
    expect(await inspectNetwork(network, "{{.Internal}} {{index .Options \"com.docker.network.bridge.gateway_mode_ipv4\"}}")).toBe("true isolated");
  }
  // Service names resolve as before, the machine's search domains don't reach the app, and a real
  // host that isn't approved gets "no such name" from the lookup service itself.
  // An answer is a name with an address under it. The resolver's own line above it has neither form.
  expect(await look("web")).toMatch(ANSWERED);
  expect(await look("ys-egress")).toMatch(ANSWERED);
  expect(await inApp("ys-probe-web-1", "grep -c '^search' /etc/resolv.conf; true")).toBe("0");
  expect(await look("example.com")).toContain("NXDOMAIN");
  expect(await look("www.approve-me.example")).toContain("NXDOMAIN");

  // That refused lookup alone, with no request through the proxy, shows the owner the host. The
  // owner approves it. Only Your Space's own two services are recreated, the lookup service keeps
  // its address, and the app's container goes on running and can now look the host up.
  const web = await inspect("ys-probe-web-1", "{{.Id}}");
  expect(await inApp("ys-probe-ys-egress-1", "grep -c 'example[.]com' /var/log/squid/access.log; true")).toBe("0");
  await page.goto("/apps/probe");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Approve example.com" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await page.getByRole("button", { name: "Approve example.com" }).click();
  await waitForJob(page);
  expect(await inspect("ys-probe-web-1", "{{.Id}}")).toBe(web);
  expect(await inspect("ys-probe-ys-dns-1", address)).toBe(resolver);
  await expect(async () => {
    const answer = await look("example.com");
    expect(answer).not.toContain("NXDOMAIN");
    expect(answer).toMatch(ANSWERED);
  }).toPass({ timeout: 30_000 });
  // A subdomain of an approved host is still another name.
  expect(await look("www.example.com")).toContain("NXDOMAIN");
  // Knowing the address opens no way out: the app's networks still have no route, so not even a
  // connection opens, to the host by name or to a public address.
  const direct = await inApp(
    "ys-probe-web-1",
    `t(){ if timeout 4 "$@" >/dev/null 2>&1; then echo reached; else echo blocked; fi; }
     t nc -z example.com 80
     t nc -z 1.1.1.1 443`,
  );
  expect(direct.split("\n")).toEqual(["blocked", "blocked"]);
});

test("an app installed before lookups says so, and restarting it turns them on", async ({ page }) => {
  await asOwner(page);
  await page.goto("/apps/probe");
  const note = page.getByTestId("lookups-off");
  // An app that has its lookup service shows no note.
  await expect(page.getByRole("heading", { name: "Outbound access" })).toBeVisible();
  await expect(note).toHaveCount(0);
  // Without the lookup service, the app is as one installed before Your Space answered lookups.
  await docker(["rm", "-f", "ys-probe-ys-dns-1"]);
  await expect(async () => {
    await page.reload();
    await expect(note).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  // The note says only that the app needs a restart. The reason is behind the icon beside it, which
  // opens on a click or a tap, and with the keyboard.
  await expect(note.locator("p")).toContainText("probe needs a restart.");
  await expect(note).not.toContainText("lookups");
  const why = note.getByRole("button", { name: "Why probe needs a restart" });
  const detail = note.getByRole("tooltip", { includeHidden: true });
  await expect(detail).toBeHidden();
  await why.focus();
  await page.keyboard.press("Enter");
  await expect(detail).toBeVisible();
  await expect(detail).toHaveText("probe was installed before Your Space let apps look up their approved hosts. A restart turns that on, and probe keeps its data.");
  await expect(why).toHaveAttribute("aria-expanded", "true");
  await note.scrollIntoViewIfNeeded();
  // Escape hides it, though the focus is still on the icon.
  await page.keyboard.press("Escape");
  await expect(why).toHaveAttribute("aria-expanded", "false");
  await expect(detail).toBeHidden();
  await note.getByRole("button", { name: "Restart probe" }).click();
  await waitForJob(page);
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: "Outbound access" })).toBeVisible();
    await expect(note).toHaveCount(0, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  expect(await inspect("ys-probe-ys-dns-1", "{{.State.Running}}")).toBe("true");
  await expect(async () => {
    expect(await inApp("ys-probe-web-1", "nslookup example.com 2>&1")).toMatch(ANSWERED);
  }).toPass({ timeout: 30_000 });
});

test("the owner sees each service, its logs and limits, and the engine", async ({ page }) => {
  await asOwner(page);
  await page.goto("/apps/whoami");
  await page.getByText("Advanced").click();
  await page.getByRole("button", { name: "Show logs" }).click();
  await expect(page.getByLabel("Logs")).not.toBeEmpty({ timeout: 15_000 });
  await page.getByLabel("Memory limit for web in MiB").fill("96");
  await page.getByRole("button", { name: "Save limits" }).click();
  await waitForJob(page);
  expect(await inspect("ys-whoami-web-1", "{{.HostConfig.Memory}}")).toBe(String(96 * 1024 * 1024));
  // Apps go first when memory runs out (FR-D06).
  expect(await inspect("ys-whoami-web-1", "{{.HostConfig.OomScoreAdj}}")).toBe("500");

  await page.goto("/engine");
  await expect(page.getByRole("heading", { name: "Engine" })).toBeVisible();
  await expect(page.locator("[data-field=reachable]")).toHaveText("Reachable");
  await expect(page.locator('tr[data-app="whoami"]')).toBeVisible();
});

test("the owner publishes an app on a port of this machine, for their own proxy or tunnel", async ({ page, browserName }) => {
  await asOwner(page);
  await page.goto("/apps/whoami");
  const publishing = page.locator("section", { has: page.getByRole("heading", { name: "Publishing" }) });
  await publishing.getByLabel(/^Publish on a port/).check();

  // A port another program on this machine uses is refused when the owner saves, not when the app starts.
  const program = createServer();
  await new Promise<void>((resolve) => program.listen(18782, "127.0.0.1", resolve));
  try {
    await publishing.getByLabel(/^Port/).fill("18782");
    await publishing.getByRole("button", { name: "Save publishing" }).click();
    await expect(publishing.getByRole("alert")).toHaveText("Port 18782 on 127.0.0.1 is already used by another program on this machine. Choose another port.", {
      timeout: 60_000,
    });
  } finally {
    await new Promise((resolve) => program.close(resolve));
  }

  await publishing.getByLabel(/^Port/).fill("18781");
  await publishing.getByLabel(/^Link/).fill("http://127.0.0.1:18781");
  await publishing.getByRole("button", { name: "Save publishing" }).click();
  await waitForJob(page);

  // Your Space's Caddy passes each request on to the app with the proxy's own headers, and no gate in
  // between. It starts with the app, so the first request may come before it listens.
  let echoed = "";
  await expect(async () => {
    const answer = await page.request.get("http://127.0.0.1:18781/inbox", { headers: { "X-Forwarded-Proto": "https" }, maxRedirects: 0, timeout: 5_000 });
    expect(answer.status()).toBe(200);
    echoed = await answer.text();
  }).toPass({ timeout: 30_000 });
  expect(echoed).toContain("GET /inbox");
  expect(echoed).toContain("Host: 127.0.0.1:18781");
  expect(echoed).toContain("X-Forwarded-Proto: https");
  // Only Your Space's Caddy publishes the port; the app's own container still publishes none (FR-015).
  expect(await inspect("ys-whoami-web-1", "{{json .HostConfig.PortBindings}}")).toBe("{}");
  expect(await inspect("ys-whoami-ys-publish-1", "{{json .HostConfig.PortBindings}}")).toContain('"HostIp":"127.0.0.1","HostPort":"18781"');

  // A browser's first visit through the owner's proxy asks for many files at once: every request is
  // answered.
  const burst = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => get(`http://127.0.0.1:18781/file-${i}`)));
  const failed = burst.flatMap((r, i) => (r.status === "fulfilled" && r.value.status === 200 ? [] : [`${i}: ${r.status === "fulfilled" ? r.value.status : String(r.reason)}`]));
  expect(failed).toEqual([]);

  // Your Space shows it in its pane, which frames the link (decision 2026-11-20).
  await page.goto("/apps");
  await expect(page.locator('li[data-app="whoami"]').getByRole("link", { name: /^Open/ })).toHaveAttribute("href", /\/open\/whoami$/);
  expect(((await (await page.request.get("/api/apps/whoami")).json()) as { origin: string }).origin).toBe("http://127.0.0.1:18781");
  await page.goto("/apps/whoami");
  await expect(page.getByRole("region", { name: "Status" }).getByRole("link", { name: "Open", exact: true })).toHaveAttribute("href", /\/open\/whoami$/);
  await page.goto("/open/whoami");
  const pane = page.locator('section[data-pane="whoami"]');
  // At the app's plain address, with nothing of Your Space's added to it.
  await expect(pane.locator('[data-testid="app-pane"]')).toHaveAttribute("src", "http://127.0.0.1:18781/");
  await expect(page.frameLocator('[data-testid="app-pane"]').locator("body")).toContainText("Host: 127.0.0.1:18781", { timeout: 30_000 });
  // At its link the app is on another origin again, and passkeys go to that one.
  await expect(pane.locator('[data-testid="app-pane"]')).toHaveAttribute("allow", passkeysFor("http://127.0.0.1:18781"));
  if (browserName === "chromium") expect(await passkeysIn(page)).toEqual(PASSKEYS_ALLOWED);
  await expect(pane.getByRole("link", { name: "Open in its own tab" })).toHaveAttribute("href", "http://127.0.0.1:18781");

  // An app that refuses to be framed shows in its pane too: its Caddy lets only Your Space's origin
  // frame it, and leaves the rest of the app's policy alone.
  const installed = await serverCommand("install-app", [NOFRAME, "--publish", "--port", "18783", "--link", "http://127.0.0.1:18783"]);
  expect(installed.code, installed.stderr).toBe(0);
  const headersOf = async (): Promise<(name: string) => string[]> => {
    let headers: { name: string; value: string }[] = [];
    await expect(async () => {
      const answer = await page.request.get("http://127.0.0.1:18783/", { timeout: 5_000 });
      expect(answer.status()).toBe(200);
      headers = answer.headersArray();
    }).toPass({ timeout: 30_000 });
    return (name) => headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);
  };
  const values = await headersOf();
  expect(values("x-frame-options")).toEqual([]);
  expect(values("content-security-policy")).toEqual(["default-src 'self'; frame-ancestors http://space.localhost:*", "frame-ancestors http://space.localhost:*"]);
  await page.goto("/open/noframe");
  await expect(page.frameLocator('[data-testid="app-pane"]').getByRole("heading", { name: "Refuses to be framed" })).toBeVisible({ timeout: 30_000 });

  // An app whose page builds a request's address from the page's full address works in its pane as it
  // does in its own tab. With anything after the path of the pane's address, the request would reach
  // the app's front page instead, and the page would report wrong credentials.
  const full = await serverCommand("install-app", [FULLADDRESS, "--publish", "--port", "18784", "--link", "http://127.0.0.1:18784"]);
  expect(full.code, full.stderr).toBe(0);
  await page.goto("/open/fulladdress");
  await expect(page.locator('section[data-pane="fulladdress"] [data-testid="app-pane"]')).toHaveAttribute("src", "http://127.0.0.1:18784/", { timeout: 30_000 });
  await expect(page.frameLocator('[data-testid="app-pane"]').getByRole("heading", { name: "Signed in" })).toBeVisible({ timeout: 30_000 });

  // No switch takes it out of the pane: "Show inside Your Space" left with the alpha scope (decision
  // 2026-11-23), and Your Space frames a published app wherever it can.
  await page.goto("/apps/noframe");
  await expect(publishing.getByLabel(/^Show inside Your Space/)).toHaveCount(0);
  const listed = (await serverCommand("list-apps")).json as { apps: { name: string; publish: { inPane: boolean } | null }[] };
  expect(listed.apps.find((a) => a.name === "noframe")!.publish).toMatchObject({ inPane: true });
  expect(listed.apps.find((a) => a.name === "noframe")!.publish).not.toHaveProperty("frame");

  // This app closes its connection after each answer. Caddy still keeps the visitor's connection open,
  // and it works after a pause.
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    expect((await get("http://127.0.0.1:18783/", agent)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await get("http://127.0.0.1:18783/", agent)).toEqual({ status: 200, reused: true });
  } finally {
    agent.destroy();
  }

  // Later journeys expect both published fixtures and their data to be gone.
  for (const name of ["noframe", "fulladdress"]) {
    await page.goto(`/apps/${name}`);
    await page.getByRole("button", { name: "Remove app", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
    await waitForJob(page);
    await page.goto("/apps");
    await page.getByRole("button", { name: `Delete data of ${name}` }).click();
    await page.getByRole("alertdialog").getByLabel(`Type ${name} to confirm`).fill(name);
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete data" }).click();
    await expect(page.getByRole("heading", { name: "Kept data" })).toHaveCount(0);
  }

  // Stopping publishing closes the port, and the app is still at its own address.
  await page.goto("/apps/whoami");
  await publishing.getByLabel(/^Publish on a port/).uncheck();
  await publishing.getByRole("button", { name: "Save publishing" }).click();
  await waitForJob(page);
  const closed = await page.request.get("http://127.0.0.1:18781/", { timeout: 5_000 }).then(
    () => false,
    () => true,
  );
  expect(closed).toBe(true);
  await page.goto("/apps");
  await expect(page.locator('li[data-app="whoami"]').getByRole("link", { name: /^Open/ })).toHaveAttribute("href", /\/open\/whoami$/);
});

test("two apps side by side on a large screen, one at a time on a phone", async ({ page }) => {
  await asOwner(page);
  await page.goto("/open/whoami?with=probe");
  await expect(page.locator('[data-testid="app-pane"]')).toHaveCount(2);
  const [first, second] = await Promise.all([page.locator('[data-testid="app-pane"]').nth(0).boundingBox(), page.locator('[data-testid="app-pane"]').nth(1).boundingBox()]);
  expect(second!.x).toBeGreaterThan(first!.x + first!.width - 1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/open/whoami");
  const pane = page.locator('[data-testid="app-pane"]');
  await expect(pane).toHaveCount(1);
  expect((await pane.boundingBox())!.width).toBeGreaterThan(370);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("link", { name: "probe" }).click();
  await expect(page).toHaveURL(/\/open\/probe$/);
});

test("restarting Your Space leaves apps running; stopping it stops them, and starting brings them back", async ({ page }) => {
  const started = await inspect("ys-whoami-web-1", "{{.State.StartedAt}}");
  await compose(["restart", "server", "runtime", "caddy"], { timeout: 120_000 });
  await up();
  expect(await inspect("ys-whoami-web-1", "{{.State.StartedAt}}")).toBe(started);
  await asOwner(page);
  await page.goto("/apps");
  await expect(page.locator('li[data-app="whoami"]')).toHaveAttribute("data-app-state", "running");

  // The documented stop: the runtime manager stops the apps, then Compose stops Your Space.
  await compose(["exec", "-T", "runtime", "stop-apps"]);
  expect(await inspect("ys-whoami-web-1", "{{.State.Running}}")).toBe("false");
  await compose(["stop"], { timeout: 120_000 });
  await up();
  await expect(async () => {
    expect(await inspect("ys-whoami-web-1", "{{.State.Running}}")).toBe("true");
  }).toPass({ timeout: 60_000 });
});

test("removing an app keeps its data, which a reinstall reuses or the owner deletes", async ({ page }) => {
  await asOwner(page);
  // The journey before this one stops and starts every app, and this app may still be starting, so
  // the note is written until it is there.
  await expect(async () => {
    await inApp("ys-probe-web-1", "echo kept > /data/note");
    expect(await inApp("ys-probe-web-1", "cat /data/note")).toBe("kept");
  }).toPass({ timeout: 60_000 });
  await page.goto("/apps/probe");
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await expect(page.getByRole("heading", { name: "Kept data" })).toBeVisible();
  expect((await docker(["ps", "-aq", "--filter", "name=ys-probe-"])).stdout.trim()).toBe("");
  expect((await docker(["volume", "ls", "-q", "--filter", "name=ys-probe_data"])).stdout.trim()).toBe("ys-probe_data");

  await page.getByLabel(LINK_LABEL).fill(PROBE);
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByLabel("Reuse kept data").check();
  await page.getByRole("button", { name: "Install" }).click();
  await waitForJob(page);
  expect(await inApp("ys-probe-web-1", "cat /data/note")).toBe("kept");

  await page.goto("/apps/probe");
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await page.getByRole("button", { name: "Delete data of probe" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("This can't be undone");
  await dialog.getByLabel("Type probe to confirm").fill("probe");
  await dialog.getByRole("button", { name: "Delete data" }).click();
  await expect(page.getByRole("heading", { name: "Kept data" })).toHaveCount(0);
  expect((await docker(["volume", "ls", "-q", "--filter", "name=ys-probe_data"])).stdout.trim()).toBe("");
});

test("an app whose file requires settings is reviewed, and installs once the owner fills them in", async ({ page }) => {
  // The command installs only from a kit: a bare Compose file's link is refused, and says why.
  const bare = await serverCommand("install-app", [WHOAMI_COMPOSE]);
  expect(bare.code, bare.stderr).not.toBe(0);
  expect(bare.json).toMatchObject({ ok: false, error: "kit_required", message: expect.stringMatching(/not a Your Space kit/) });
  // A kit that isn't in its public repository is missing; nothing more is tried.
  const missing = await serverCommand("install-app", [kit("nope")]);
  expect(missing.json).toMatchObject({ ok: false, error: "file_missing", message: "There is no file apps/ys-fixtures/nope.yaml in ys-fixtures/catalog at main." });
  // The command gives no values, so the install it reviews is refused.
  const refused = await serverCommand("install-app", [REQUIRED]);
  expect(refused.code, refused.stderr).not.toBe(0);
  expect(refused.json).toMatchObject({ ok: false, error: "settings_required", message: "These settings need a value: ADMIN_EMAIL, SECRET_KEY_BASE." });

  await asOwner(page);
  await page.goto("/apps");
  await page.getByLabel(LINK_LABEL).fill(REQUIRED);
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Review" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Refusals" })).toHaveCount(0);
  const install = page.getByRole("button", { name: "Install" });
  await expect(install).toBeDisabled();
  await page.getByLabel("SECRET_KEY_BASE").fill("a-real-secret-value");
  await expect(install).toBeDisabled();
  await page.getByLabel("ADMIN_EMAIL").fill("owner@example.com");
  await install.click();
  await waitForJob(page);
  // The app runs with the owner's values, never the placeholders its review used.
  const env = await inspect("ys-required-web-1", "{{json .Config.Env}}");
  expect(env).toContain("SECRET_KEY_BASE=a-real-secret-value");
  expect(env).toContain("ADMIN_EMAIL=owner@example.com");
  expect(env).not.toContain("ys-placeholder");

  await page.goto("/apps/required");
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await page.getByRole("button", { name: "Delete data of required" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByLabel("Type required to confirm").fill("required");
  await dialog.getByRole("button", { name: "Delete data" }).click();
  await expect(page.getByRole("heading", { name: "Kept data" })).toHaveCount(0);
});

test("an app whose file loads its settings from .env gets its kit's env from Your Space, and no other file on the machine is read", async ({ page }) => {
  // Compose reads none of the files the file names: a read of ../x, which isn't there, would have
  // stopped the review with Compose's own error instead of these refusals. The file also needs a
  // variable its kit doesn't define.
  const refused = await serverCommand("install-app", [HOSTFILES]);
  expect(refused.code, refused.stderr).not.toBe(0);
  expect(refused.json).toMatchObject({ ok: false, error: "refused" });
  expect(refused.json.refusals.map((r: { setting: string; reason: string }) => `${r.setting}: ${r.reason.split(/ can't|,/)[0]}`)).toEqual([
    "env_file: Settings file /etc/passwd",
    "env_file: Settings file ../x",
    "label_file: Label file /etc/hostname",
    "env: The kit doesn't define TOKEN",
  ]);

  await asOwner(page);
  await page.goto("/apps");
  await page.getByLabel(LINK_LABEL).fill(ENVFILE);
  await page.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("heading", { name: "Review" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Refusals" })).toHaveCount(0);
  await expect(page.getByText(/Settings file \.env replaced/)).toBeVisible();
  // The kit asks for a value the file never reads, so the owner gives it before installing.
  const install = page.getByRole("button", { name: "Install" });
  await expect(install).toBeDisabled();
  await page.getByLabel("OWNER_NAME").fill("Sam Rivera");
  await install.click();
  await waitForJob(page);
  const env = await inspect("ys-envfile-web-1", "{{json .Config.Env}}");
  expect(env).toContain("OWNER_NAME=Sam Rivera");
  expect(env).toContain("MODE=production");
  expect(env).toMatch(/"SESSION_SECRET=[\w-]{22}"/);
  // The file's own environment wins over the kit's, as it would over .env.
  expect(env).toContain("GREETING=from-the-file");
  expect(env).not.toContain("from-the-kit");

  await page.goto("/apps/envfile");
  await page.getByRole("button", { name: "Remove app", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove app", exact: true }).click();
  await waitForJob(page);
  await page.goto("/apps");
  await page.getByRole("button", { name: "Delete data of envfile" }).click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByLabel("Type envfile to confirm").fill("envfile");
  await dialog.getByRole("button", { name: "Delete data" }).click();
  await expect(page.getByRole("heading", { name: "Kept data" })).toHaveCount(0);
});

// Last in this file, so the app it installs is in no other journey's pages.
test("a finished one-time service stays finished when the app is applied again, and the app's first network isn't touched", async ({ page }) => {
  await asOwner(page);
  const installed = await serverCommand("install-app", ["https://github.com/ys-fixtures/once-kit/blob/main/once.yaml"]);
  expect(installed.code, installed.stderr).toBe(0);
  const runs = () => inApp("ys-once-web-1", "cat /data/runs");
  await expect(async () => expect(await runs()).toBe("1")).toPass({ timeout: 60_000 });
  // The migration carries a label of its definition without the lookup additions, which is how
  // the runtime knows it again once those additions change.
  expect(await inspect("ys-once-migrate-1", `{{index .Config.Labels "ai.your-space.own-definition"}}`)).toMatch(/^[0-9a-f]{32}$/);
  const before = {
    migration: await inspect("ys-once-migrate-1", "{{.Id}} {{.State.Status}} {{.State.ExitCode}}"),
    network: await inspectNetwork("ys-once_app", "{{.Id}}"),
    caddy: await inspect("ys-e2e-caddy-1", `{{(index .NetworkSettings.Networks "ys-once_app").EndpointID}}`),
  };
  expect(before.migration).toMatch(/ exited 0$/);
  expect(before.caddy).not.toBe("");

  // An apply while the app runs: the owner approves a host the app tried.
  await inApp("ys-once-web-1", "http_proxy=http://ys-egress:3128 wget -T5 -qO- http://once.example.org/ ; true");
  await page.goto("/apps/once");
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("button", { name: "Approve once.example.org" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  await page.getByRole("button", { name: "Approve once.example.org" }).click();
  await waitForJob(page);

  expect(await runs()).toBe("1");
  expect(await inspect("ys-once-migrate-1", "{{.Id}} {{.State.Status}} {{.State.ExitCode}}")).toBe(before.migration);
  expect(await inspectNetwork("ys-once_app", "{{.Id}}")).toBe(before.network);
  expect(await inspect("ys-e2e-caddy-1", `{{(index .NetworkSettings.Networks "ys-once_app").EndpointID}}`)).toBe(before.caddy);
});
