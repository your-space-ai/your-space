import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const credential = "synthetic-agent-key-for-test";
async function cli(url: string, args: string[]) {
  const proc = spawn(process.execPath, [fileURLToPath(new URL("../src/index.ts", import.meta.url)), "agent", ...args, "--json"], {
    env: { PATH: process.env.PATH, YOUR_SPACE_URL: url, YOUR_SPACE_AGENT_KEY: credential },
  });
  let out = "", err = "";
  proc.stdout.on("data", chunk => { out += chunk; });
  proc.stderr.on("data", chunk => { err += chunk; });
  proc.stdin.end();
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
    // Only reads, and the route-based commands are gone.
    sent = undefined;
    expect((await cli(url, ["call", "install", "POST", "/items"])).json.error).toBe("usage");
    expect(sent).toBeUndefined();
  } finally { server.close(); }
});

it("rejects insecure remote origins before sending the key", async () => {
  expect((await cli("http://example.test", ["apps"])).json.error).toBe("usage");
});
