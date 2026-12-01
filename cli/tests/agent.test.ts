import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const credential = "synthetic-agent-key-for-test";
async function cli(url: string, args: string[], stdin?: string) {
  const proc = spawn(process.execPath, [fileURLToPath(new URL("../src/index.ts", import.meta.url)), "agent", ...args, "--json"], {
    env: { PATH: process.env.PATH, YOUR_SPACE_URL: url, YOUR_SPACE_AGENT_KEY: credential },
  });
  let out = "", err = "";
  proc.stdout.on("data", chunk => { out += chunk; });
  proc.stderr.on("data", chunk => { err += chunk; });
  proc.stdin.end(stdin);
  const [code] = await once(proc, "close");
  expect(out + err).not.toContain(credential);
  return { code, json: JSON.parse(out) };
}

it("uses the agent key without an installation folder and passes the exact path", async () => {
  let sent: unknown;
  let authorization: string | undefined;
  const apps = { apps: [{ installationId: "installation-id", appName: "Example", api: "/items" }] };
  const server = createServer(async (req, res) => {
    authorization = req.headers.authorization;
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/api/agent/apps") {
      res.end(JSON.stringify(apps));
      return;
    }
    if (req.method === "GET" && req.url === "/api/agent/requests/request") {
      res.end(JSON.stringify({ id: "request", status: "succeeded", result: { saved: true } }));
      return;
    }
    if (req.method === "POST" && req.url === "/api/agent/call") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      sent = JSON.parse(Buffer.concat(chunks).toString());
      if ((sent as { path: string }).path === "/blocked") {
        res.statusCode = 403;
        res.end(JSON.stringify({ error: "denied", status: "denied", blockedBy: "your-space", message: "Your Space blocked this call. Synthetic reason." }));
        return;
      }
      if ((sent as { path: string }).path === "/refused") {
        res.statusCode = 422;
        res.end(JSON.stringify({ id: "0a0a0a0a-0000-4000-8000-000000000000", error: "refused", status: "refused", blockedBy: "app", message: "Your Space sent the call and the app refused it." }));
        return;
      }
      res.end(JSON.stringify({ id: "request", status: "succeeded", result: { data: [] } }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  try {
    expect((await cli(url, ["apps"])).json).toEqual({ ok: true, ...apps });
    expect(authorization).toBe("Bearer " + credential);
    const read = await cli(url, ["call", "install", "GET", "/items?limit=2&tag=a%20b"]);
    expect(read.json).toEqual({ ok: true, id: "request", status: "succeeded", result: { data: [] } });
    expect(sent).toEqual({ installationId: "install", method: "GET", path: "/items?limit=2&tag=a%20b" });
    expect(authorization).toBe("Bearer " + credential);
    expect((await cli(url, ["request", "request"])).json.result).toEqual({ saved: true });
    // A write sends the JSON on stdin as its body, whatever JSON that is.
    await cli(url, ["call", "install", "POST", "/items", "--body-stdin"], '{"name":{"firstName":"Ada"}}');
    expect(sent).toEqual({ installationId: "install", method: "POST", path: "/items", body: { name: { firstName: "Ada" } } });
    await cli(url, ["call", "install", "PUT", "/items/1/tags", "--body-stdin"], '["a"]');
    expect(sent).toEqual({ installationId: "install", method: "PUT", path: "/items/1/tags", body: ["a"] });
    await cli(url, ["call", "install", "DELETE", "/items/1"]);
    expect(sent).toEqual({ installationId: "install", method: "DELETE", path: "/items/1" });
    // A refusal says who stopped the call, in the message and in a field, with the same exit status either way.
    const blocked = await cli(url, ["call", "install", "POST", "/blocked"]);
    expect(blocked.code).toBe(2);
    expect(blocked.json).toEqual({ ok: false, error: "agent_request_failed", message: "Your Space blocked this call. Synthetic reason.", reason: "denied", httpStatus: 403, status: "denied", blockedBy: "your-space" });
    const refused = await cli(url, ["call", "install", "GET", "/refused"]);
    expect(refused.code).toBe(2);
    expect(refused.json).toMatchObject({ message: "Your Space sent the call and the app refused it.", reason: "refused", blockedBy: "app", requestId: "0a0a0a0a-0000-4000-8000-000000000000" });
    sent = undefined;
    expect((await cli(url, ["call", "install", "HEAD", "/items"])).json.error).toBe("usage");
    expect((await cli(url, ["call", "install", "GET", "/items", "--body-stdin"], "{}")).json.error).toBe("usage");
    expect((await cli(url, ["call", "install", "POST", "/items", "--body-stdin"], "not json")).json.error).toBe("invalid_input");
    expect((await cli(url, ["call", "install", "POST", "/items", "--body-stdin"], JSON.stringify("x".repeat(61 * 1024)))).json.error).toBe("invalid_input");
    expect(sent).toBeUndefined();
  } finally { server.close(); }
});

it("rejects insecure remote origins before sending the key", async () => {
  expect((await cli("http://example.test", ["apps"])).json.error).toBe("usage");
});
