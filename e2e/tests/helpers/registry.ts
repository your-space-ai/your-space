// The browser tests' registry that stands in for GitHub's container registry (compose.e2e.yaml):
// puts an image in it through the engine's API, signed in with X-Registry-Auth on that request alone,
// so nothing writes a Docker config file on this machine, as `docker login` would.
import { request } from "node:http";
import { compose, docker } from "./stack.ts";

/** The engine's socket, the one the Docker CLI uses: DOCKER_HOST's, or else its current context's. */
async function engineSocket(): Promise<string> {
  const host = (await docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], false)).stdout.trim();
  if (!host.startsWith("unix://")) throw new Error(`Pushing to the test registry needs the engine's Unix socket; the Docker CLI uses ${host}.`);
  return host.slice("unix://".length);
}

function push(socketPath: string, name: string, tag: string, auth: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      { socketPath, method: "POST", path: `/images/${encodeURIComponent(name)}/push?tag=${encodeURIComponent(tag)}`, headers: { "X-Registry-Auth": auth } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        // A connection the engine closes mid-push ends the response with an error, not "end".
        res.once("error", reject);
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => {
          const events = body.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { error?: string; status?: string; aux?: { Digest?: string } });
          const failed = res.statusCode !== 200 ? body : events.find((e) => e.error)?.error;
          // The classic image store reports the digest in its result; the containerd image store only in
          // the "<tag>: digest: <digest> size: <n>" line both print.
          const printed = (e: { status?: string }) => /^\S+: digest: (sha256:[0-9a-f]{64}) size: \d+$/.exec(e.status ?? "")?.[1];
          const digest = events.find((e) => e.aux?.Digest)?.aux?.Digest ?? events.map(printed).find(Boolean);
          if (failed || !digest) reject(new Error(`Pushing ${name}:${tag} failed: ${failed ?? body}`));
          else resolve(digest);
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/**
 * Puts `source` in the registry as `image` (`host:port/name:tag`), signed in as `username`, and
 * removes it from the engine again, `source` and an earlier install's copy included, so an install
 * has to download all of it from the registry. Returns its digest.
 */
export async function pushPrivateImage(source: string, image: string, username: string, password: string): Promise<string> {
  const colon = image.lastIndexOf(":");
  const [name, tag] = [image.slice(0, colon), image.slice(colon + 1)];
  const registry = name.slice(0, name.indexOf("/"));
  const auth = Buffer.from(JSON.stringify({ username, password, serveraddress: registry })).toString("base64").replaceAll("+", "-").replaceAll("/", "_");
  const socketPath = await engineSocket();
  await docker(["pull", source], false);
  await docker(["tag", source, image], false);
  // The registry starts with the stack; give it a moment to listen.
  let digest = "";
  for (let attempt = 0; ; attempt++) {
    try {
      digest = await push(socketPath, name, tag, auth);
      break;
    } catch (error) {
      if (attempt >= 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  // Every name the image has goes, so no layer of it stays on the engine. An earlier journey's
  // install pulled it by its digest in the registry. On the classic image store that pull has this
  // image's ID; on the containerd image store its ID is that digest and `source`'s is its index's, so
  // it goes by name.
  const id = (await docker(["image", "inspect", image, "--format", "{{.Id}}"], false)).stdout.trim();
  const pinned = `${name}@${digest}`;
  await docker(["image", "rm", "--force", id]);
  await docker(["image", "rm", "--force", pinned]);
  for (const ref of [id, pinned]) {
    if ((await docker(["image", "inspect", ref])).code === 0) throw new Error(`${source} is still on the engine as ${ref}: a container uses it.`);
  }
  return digest;
}

/**
 * The blobs the registry served, from its log: each GET of a blob it completed. It asks every request
 * for a password and knows one account (e2e/registry/htpasswd), so each was signed in as that account.
 * A lookup reads an image's manifest and config; only a pull reads its layers.
 */
export async function blobsServed(): Promise<Set<string>> {
  const { stdout, stderr } = await compose(["logs", "--no-color", "--no-log-prefix", "registry"]);
  const served = new Set<string>();
  for (const line of `${stdout}\n${stderr}`.split("\n")) {
    const field = (key: string) => new RegExp(`(?:^|\\s)${key.replaceAll(".", "\\.")}="?([^"\\s]*)`).exec(line)?.[1];
    const blob = /^\/v2\/.+\/blobs\/(sha256:[0-9a-f]{64})$/.exec(field("http.request.uri") ?? "")?.[1];
    if (blob && line.includes('msg="response completed"') && field("http.request.method") === "GET" && field("http.response.status") === "200") served.add(blob);
  }
  return served;
}
