// The Docker engine: its API over the socket for data, and the Docker CLI for Compose.
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { request } from "node:http";

export const ENGINE_SOCKET = process.env.YS_ENGINE_SOCKET_PATH ?? "/var/run/docker.sock";

export class EngineError extends Error {
  readonly status: number;
  /** `sign_in`: a registry asked for a sign-in to download an image, or refused the one given. */
  readonly code?: string;
  constructor(message: string, status = 502, code?: string) {
    super(message);
    this.name = "EngineError";
    this.status = status;
    this.code = code;
  }
}

interface Answer {
  status: number;
  body: string;
}

const requestSignal = new AsyncLocalStorage<AbortSignal>();

/** Cancels engine requests within one operation without interrupting unrelated callers. */
export function withEngineSignal<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return requestSignal.run(signal, work);
}

/** One engine API call. `onData` streams the body instead of collecting it. */
export function engine(method: string, path: string, body?: unknown, onData?: (chunk: string) => void, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath: ENGINE_SOCKET,
        signal: requestSignal.getStore(),
        method,
        path,
        headers: { ...headers, ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}) },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (onData ? onData(chunk) : (text += chunk)));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
        res.on("error", reject);
      },
    );
    req.on("error", (error) => reject(new EngineError(`The engine can't be reached (${(error as NodeJS.ErrnoException).code ?? "error"}).`, 503)));
    if (payload) req.write(payload);
    req.end();
  });
}

/** The engine's message for an answer it refused. */
function refusalMessage(answer: Answer): string {
  let message = answer.body;
  try {
    message = (JSON.parse(answer.body) as { message?: string }).message ?? answer.body;
  } catch {
    // not JSON
  }
  return message.trim() || `The engine answered ${answer.status}.`;
}

export async function engineJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const answer = await engine(method, path, body);
  if (answer.status >= 400) throw new EngineError(refusalMessage(answer), answer.status === 404 ? 404 : 502);
  return (answer.body ? JSON.parse(answer.body) : {}) as T;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs the Docker CLI with only the given environment, so nothing of the runtime manager's own
 * environment can be interpolated into an app's file.
 */
export function docker(args: string[], env: Record<string, string> = {}, cwd = "/tmp"): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd,
      env: { ...env, PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp", DOCKER_HOST: `unix://${ENGINE_SOCKET}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => (stdout += c));
    child.stderr.setEncoding("utf8").on("data", (c: string) => (stderr += c));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

/**
 * Removes setting values from text that may be shown, such as a Compose error. Every value of three
 * characters or more is hidden wherever it stands on its own, longest first. Shorter values, such as
 * a "1", can't be told apart from the rest of a message, and a value inside a longer word is left.
 */
export function scrub(text: string, env: Record<string, string>): string {
  const values = [...new Set(Object.values(env).filter((v) => v.length >= 3))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const value of values) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "g"), "[hidden]");
  }
  return out;
}

export interface EngineInfo {
  reachable: boolean;
  version?: string;
  os?: string;
  arch?: string;
  cpus?: number;
  memory?: number;
  connection: string;
}

const ARCH: Record<string, string> = { x86_64: "amd64", aarch64: "arm64" };

export async function engineInfo(): Promise<EngineInfo> {
  const connection = `unix://${ENGINE_SOCKET}`;
  try {
    const info = await engineJson<{ ServerVersion: string; OSType: string; Architecture: string; NCPU: number; MemTotal: number }>("GET", "/info");
    return {
      reachable: true,
      version: info.ServerVersion,
      os: info.OSType,
      arch: ARCH[info.Architecture] ?? info.Architecture,
      cpus: info.NCPU,
      memory: info.MemTotal,
      connection,
    };
  } catch {
    return { reachable: false, connection };
  }
}

export interface ImageCheck {
  ref: string;
  /** The registry the reference names, `docker.io` for one that names none. */
  registry: string;
  digest?: string;
  platforms: string[];
  runsHere: boolean;
  error?: string;
  /** Its registry gave it only with the registry credential: a private image (journey 015, R9). */
  private?: true;
  /**
   * Its registry won't give it without a sign-in: `needed` when the spec has no credential for it,
   * `refused` when the registry refused the one it has. The server says what to do.
   */
  signIn?: "needed" | "refused";
}

/**
 * A registry credential (journey 015): signs the engine in to `registry` for the `images` named, as
 * Docker's `X-Registry-Auth` on that request alone. Nothing is written to a Docker config file.
 */
export interface RegistryCredential {
  registry: string;
  username: string;
  secret: string;
  images: string[];
}

/** The registry an image reference names: its first part when that is a host, else Docker Hub. */
export function registryOf(ref: string): string {
  const slash = ref.indexOf("/");
  const first = slash === -1 ? "" : ref.slice(0, slash);
  return first.includes(".") || first.includes(":") || first === "localhost" ? first.toLowerCase() : "docker.io";
}

/** An image reference without its digest and tag: the repository a sign-in is for. */
export function repositoryOf(ref: string): string {
  const at = ref.indexOf("@");
  const base = at === -1 ? ref : ref.slice(0, at);
  const lastSlash = base.lastIndexOf("/");
  const colon = base.indexOf(":", lastSlash + 1);
  return colon === -1 ? base : base.slice(0, colon);
}

/**
 * The `X-Registry-Auth` header for an image, when a credential is for it: for exactly the registry
 * the image names, and for that image. An app's file is the app author's, so a credential never
 * reaches a registry or an image it wasn't given for.
 */
export function signInFor(ref: string, credentials: RegistryCredential[] = []): Record<string, string> | undefined {
  const registry = registryOf(ref);
  const repository = repositoryOf(ref);
  const credential = credentials.find((c) => c.registry === registry && c.images.some((image) => registryOf(image) === registry && repositoryOf(image) === repository));
  if (!credential) return undefined;
  const auth = JSON.stringify({ username: credential.username, password: credential.secret, serveraddress: credential.registry });
  // URL-safe base64, as the engine reads it.
  return { "X-Registry-Auth": Buffer.from(auth).toString("base64").replaceAll("+", "-").replaceAll("/", "_") };
}

/**
 * A registry's own words for a sign-in, as the engine passes them on: GHCR's `…: denied`, Docker Hub's
 * `denied: requested access to the resource is denied`, Quay's `unauthorized: …`, and a registry with a
 * password's `no basic auth credentials`. An engine on the containerd image store words a refused pull
 * `pull access denied for …`. Not the engine's own `permission denied` or an authorization plugin's
 * `authorization denied by plugin`, which a sign-in doesn't fix.
 */
const SIGN_IN = /(^|: )(denied|unauthorized)(:|$)|requested access to the resource is denied|pull access denied|authentication required|no basic auth credentials/im;

/**
 * Whether a registry, through the engine, wants a sign-in for an image or refused the one given: the
 * engine's 401, which only a registry's answer gives, or a registry's words for it with any status.
 */
export function wantsSignIn(status: number, message: string): boolean {
  return status === 401 || SIGN_IN.test(message);
}

/**
 * The image's index digest and platforms, from its registry, without downloading it. An image a
 * credential is for is looked up with it: the engine's distribution lookup takes `X-Registry-Auth`.
 */
export async function inspectImage(ref: string, arch: string, credentials: RegistryCredential[] = []): Promise<ImageCheck> {
  const registry = registryOf(ref);
  const signIn = signInFor(ref, credentials);
  let message: string;
  try {
    const answer = await engine("GET", `/distribution/${encodeURI(ref)}/json`, undefined, undefined, signIn);
    if (answer.status < 400) {
      const found = JSON.parse(answer.body) as { Descriptor: { digest: string }; Platforms: { os: string; architecture: string }[] };
      const platforms = (found.Platforms ?? []).filter((p) => p.os !== "unknown").map((p) => `${p.os}/${p.architecture}`);
      return {
        ref,
        registry,
        digest: found.Descriptor.digest,
        platforms,
        runsHere: platforms.length === 0 || platforms.includes(`linux/${arch}`),
        ...(signIn ? { private: true as const } : {}),
      };
    }
    message = refusalMessage(answer);
    // The registry wants a sign-in: never an image already on the engine, which would hide that.
    if (wantsSignIn(answer.status, message)) return { ref, registry, platforms: [], runsHere: false, error: message, signIn: signIn ? "refused" : "needed" };
  } catch (error) {
    message = (error as Error).message;
  }
  // The registry can't answer (offline, or a rate limit): an image already on the engine is used.
  const local = await localImage(ref, arch);
  return local ? { ...local, registry } : { ref, registry, platforms: [], runsHere: false, error: message };
}

/** The digest of an image already on the engine, from the registry it was pulled from. */
async function localImage(ref: string, arch: string): Promise<Omit<ImageCheck, "registry"> | undefined> {
  try {
    const image = await engineJson<{ RepoDigests?: string[]; Os: string; Architecture: string }>("GET", `/images/${encodeURIComponent(ref)}/json`);
    const base = ref.split("@")[0]!;
    const name = base.slice(base.lastIndexOf("/") + 1).includes(":") ? base.slice(0, base.lastIndexOf(":")) : base;
    const digest = image.RepoDigests?.map((d) => d.split("@")).find(([n]) => n === name || n === `docker.io/library/${name}` || n === `docker.io/${name}`)?.[1];
    if (!digest) return undefined;
    const platform = `${image.Os}/${image.Architecture}`;
    return { ref, digest, platforms: [platform], runsHere: platform === `linux/${arch}` };
  } catch {
    return undefined;
  }
}

/**
 * Downloads one image, reporting progress as a fraction of bytes, signed in with the credential for
 * it, if there is one, for this pull alone.
 */
export async function pullImage(image: string, onProgress: (fraction: number) => void, credentials: RegistryCredential[] = []): Promise<void> {
  const signIn = signInFor(image, credentials);
  const at = image.indexOf("@");
  const from = at === -1 ? image : image.slice(0, at);
  const tag = at === -1 ? undefined : image.slice(at + 1);
  const query = new URLSearchParams({ fromImage: from, ...(tag ? { tag } : {}) });
  const layers = new Map<string, { current: number; total: number }>();
  let failure: string | undefined;
  let buffer = "";
  let lastReport = 0;
  // A refused pull answers with an error status and the engine's message as its body.
  let start = "";
  const answer = await engine("POST", `/images/create?${query}`, undefined, (chunk) => {
    if (start.length < 4096) start += chunk;
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      try {
        const event = JSON.parse(line) as { id?: string; error?: string; progressDetail?: { current?: number; total?: number } };
        if (event.error) failure = event.error;
        if (event.id && event.progressDetail?.total) {
          layers.set(event.id, { current: event.progressDetail.current ?? 0, total: event.progressDetail.total });
        }
      } catch {
        // partial line
      }
    }
    const now = Date.now();
    if (now - lastReport > 1000 && layers.size > 0) {
      lastReport = now;
      let current = 0;
      let total = 0;
      for (const layer of layers.values()) {
        current += layer.current;
        total += layer.total;
      }
      onProgress(total ? current / total : 0);
    }
  }, signIn);
  if (answer.status >= 400) failure = refusalMessage({ status: answer.status, body: start });
  if (failure && wantsSignIn(answer.status, failure)) {
    const refused = signIn ? ", and refused the sign-in Your Space gave" : "";
    throw new EngineError(`Downloading ${image} failed: its registry asks for a sign-in, as for a private image${refused}.`, 502, "sign_in");
  }
  if (failure) throw new EngineError(`Downloading ${image} failed: ${failure}`);
}

export interface ContainerSummary {
  Id: string;
  Names: string[];
  State: string;
  Status: string;
  Labels: Record<string, string>;
  /** The ID of the image it runs, `sha256:…`. */
  ImageID?: string;
  /** The machine's ports a running container publishes. */
  Ports?: { IP?: string; PrivatePort: number; PublicPort?: number; Type: string }[];
  /** What the container mounts; a volume's `Name` is set. */
  Mounts?: { Type: string; Name?: string }[];
}

export function listContainers(labels: string[]): Promise<ContainerSummary[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: labels }));
  return engineJson<ContainerSummary[]>("GET", `/containers/json?all=1&filters=${filters}`);
}

export async function connectNetwork(network: string, container: string): Promise<void> {
  const answer = await engine("POST", `/networks/${encodeURIComponent(network)}/connect`, {
    Container: container,
    EndpointConfig: {},
  });
  if (answer.status >= 400 && !/already exists|already attached/i.test(answer.body)) {
    throw new EngineError(`Connecting to the app's network failed: ${answer.body.trim()}`);
  }
}

export async function disconnectNetwork(network: string, container: string): Promise<void> {
  await engine("POST", `/networks/${encodeURIComponent(network)}/disconnect`, { Container: container, Force: true });
}
