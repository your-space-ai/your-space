// The sync containers (journey 014, "Synced knowledge bases"). Each synced knowledge base has a
// long-running container of its own that runs stock rclone's remote control, which the server
// drives over a Unix socket. The runtime manager only runs the containers. What a sync copies or
// deletes is rclone's own behaviour, set by the options the server sends.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { escapeDollars } from "./adapter.ts";
import { imagePresent, initKnowledge, INSTALLATION, installationContainer, isStopping, SpecError, UUID, validateKnowledgeName, verifyKnowledge } from "./apps.ts";
import { docker, engine, engineJson, EngineError, listContainers, pullImage } from "./engine.ts";

/** rclone 1.75.2's official image, by its index digest, so it is the same for every processor it is published for. */
export const RCLONE_IMAGE = "rclone/rclone@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5";
const PINNED_RCLONE = /^rclone\/rclone(:[A-Za-z0-9._-]{1,64})?@sha256:[0-9a-f]{64}$/;

/**
 * The image the sync runs. The release's Compose file sets YS_SYNC_IMAGE for the runtime manager, and
 * no `.env` changes it. Only the stock image pinned to a digest is accepted.
 */
export function rcloneImage(env: NodeJS.ProcessEnv = process.env): string {
  const image = env.YS_SYNC_IMAGE?.trim() || RCLONE_IMAGE;
  if (!PINNED_RCLONE.test(image)) throw new EngineError(`The sync's image must be rclone's own, pinned to its digest, and ${image} isn't.`, 500);
  return image;
}

/** The Compose project that holds the sync containers. It is not an app's, so nothing that lists apps finds it. */
export const syncProject = () => `${INSTALLATION}-sync`;
/** Where a sync container has its socket's folder. The server mounts the whole volume at the same path. */
const SOCKET_DIR = "/run/ys-sync";
const RC_SOCKET = `${SOCKET_DIR}/rc.sock`;
/** The socket volume's name in Your Space's own Compose file. */
const SOCKET_VOLUME_KEY = "ys-sync";
/** How long a stop gives bisync's graceful shutdown, which wraps up in 30 seconds, then cancels and waits up to 60. */
const STOP_GRACE_S = 100;
/** The most knowledge bases that sync at once, a container each. */
const MAX_SYNCED = 100;
/**
 * The only capabilities a sync container has. DAC_OVERRIDE reads and writes any file whatever its
 * mode, and FOWNER sets the times of files other users own. Docker makes them effective only for
 * the container's root user, so no owner or permission an app sets stops a sync (decision 2026-11-27).
 */
export const SYNC_CAPABILITIES = ["DAC_OVERRIDE", "FOWNER"];
const STOPPING = "Your Space is stopping, so nothing syncs until it starts again.";

/** The volume that holds rclone's own working files for a knowledge base, which must survive restarts. */
export const syncStateVolume = (name: string) => `ys-sync-state.${INSTALLATION}.${name}`;
const stateLabels = (name: string, generation: string) => ({ "ai.your-space.knowledge-generation": generation, "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge-sync-state", "ai.your-space.knowledge": name });
const syncLabels = () => ({ "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge-sync" });
const service = (name: string) => `rclone-${name}`;

/**
 * The browser tests' remote. Only the tests' own Compose file sets YS_E2E_SYNC_FIXTURE for the
 * runtime manager, whose environment never comes from the owner's `.env`. A test volume is then
 * mounted at /remote, and its folders stand in for Drive folders. Nothing the server or the owner
 * sends selects it.
 */
export const fixtureEnabled = (env: NodeJS.ProcessEnv = process.env) => env.YS_E2E_SYNC_FIXTURE === "1";
const fixtureVolume = () => `ys-sync-fixture.${INSTALLATION}`;

/**
 * rclone's remote control and nothing else. The umask of 0 makes what a sync writes readable and
 * writable by every app, whatever user the app runs as. A socket an earlier container left is removed
 * first, because rclone doesn't replace one. `--config ''` keeps the configuration, and so the
 * remote's token, in memory only. `--rc-no-auth` is needed because rclone refuses to create a remote
 * over a remote control without authentication. The socket's folder is the authentication, since
 * only the server's user opens it.
 */
export function rcloneCommand(): string {
  return ["umask 0", `rm -rf ${RC_SOCKET}`, `exec rclone rcd --config '' --rc-addr unix://${RC_SOCKET} --rc-no-auth --rc-job-expire-duration 1h --color NEVER`].join(" && ");
}

export interface SyncFile {
  rclone: string;
  socketVolume: string;
  volumes: ReadonlyMap<string, string>;
  fixture: boolean;
  usernsHost: boolean;
}

/** The sync's Compose file, with one rclone service for each synced knowledge base. */
export function syncFile(spec: SyncFile): Record<string, unknown> {
  const volumes: Record<string, unknown> = { socket: { external: true, name: spec.socketVolume } };
  const services: Record<string, unknown> = {};
  for (const [name, physicalVolume] of spec.volumes) {
    volumes[`kb-${name}`] = { external: true, name: physicalVolume };
    volumes[`state-${name}`] = { external: true, name: syncStateVolume(name) };
    services[service(name)] = {
      image: spec.rclone,
      entrypoint: ["/bin/sh", "-c"],
      command: [rcloneCommand()],
      user: "0:0",
      read_only: true,
      tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"],
      cap_drop: ["ALL"],
      cap_add: SYNC_CAPABILITIES,
      security_opt: ["no-new-privileges:true"],
      // No secret is in the environment. The server creates the remote over the socket. rclone keeps
      // its working files, such as bisync's listings, under its cache folder, which is the state volume.
      environment: { HOME: "/tmp", XDG_CACHE_HOME: "/state" },
      // The sync runs in the server's user name space, because root's capabilities reach only the
      // files of users its own name space maps.
      ...(spec.usernsHost ? { userns_mode: "host" } : {}),
      networks: { sync: {} },
      // Only this knowledge base, its working files and its own socket's folder.
      volumes: [
        { type: "volume", source: "socket", target: SOCKET_DIR, volume: { nocopy: true, subpath: name } },
        { type: "volume", source: `kb-${name}`, target: `/knowledge/${name}`, volume: { nocopy: true } },
        { type: "volume", source: `state-${name}`, target: "/state", volume: { nocopy: true } },
        ...(spec.fixture ? [{ type: "volume", source: "fixture", target: "/remote", volume: { nocopy: true } }] : []),
      ],
      restart: "unless-stopped",
      // SIGINT starts bisync's own graceful shutdown, which saves its state for the next run.
      stop_signal: "SIGINT",
      stop_grace_period: `${STOP_GRACE_S}s`,
      healthcheck: { test: ["CMD", "rclone", "rc", "--unix-socket", RC_SOCKET, "rc/noop"], interval: "30s", timeout: "5s", retries: 3, start_period: "30s", start_interval: "1s" },
      logging: { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } },
      mem_limit: "1g",
      cpus: 1,
      pids_limit: 256,
      labels: { ...syncLabels(), "ai.your-space.knowledge": name },
    };
  }
  if (spec.fixture) volumes.fixture = { external: true, name: fixtureVolume() };
  return {
    name: syncProject(),
    services: escapeDollars(services),
    // An ordinary network of the sync's own (decision 2026-12-01). The sync containers are Your
    // Space's, so they reach the remote straight out through the engine. No app is on this network,
    // and no sync container listens on it, so turning off traffic between its containers costs nothing.
    networks: { sync: { driver: "bridge", driver_opts: { "com.docker.network.bridge.enable_icc": "false" }, labels: syncLabels() } },
    volumes,
  };
}

export interface SyncService {
  /** The knowledge bases whose sync container runs now. */
  knowledgeBases: string[];
  fixture: boolean;
}

async function containers(): Promise<Map<string, string>> {
  const found = await listContainers([`com.docker.compose.project=${syncProject()}`, "ai.your-space.role=knowledge-sync", "ai.your-space.knowledge"]);
  const states = new Map<string, string>();
  for (const c of found) {
    const name = c.Labels["ai.your-space.knowledge"];
    if (name && (states.get(name) !== "running")) states.set(name, c.State);
  }
  return states;
}

export async function syncService(): Promise<SyncService> {
  const states = await containers();
  return { knowledgeBases: [...states].filter(([, state]) => state === "running").map(([name]) => name).sort(), fixture: fixtureEnabled() };
}

interface SyncBase { name: string; generation: string }

export function validateSyncService(body: unknown): SyncBase[] {
  const { knowledgeBases } = (typeof body === "object" && body !== null ? body : {}) as { knowledgeBases?: unknown };
  if (!Array.isArray(knowledgeBases) || knowledgeBases.length > MAX_SYNCED) throw new SpecError(`Name the knowledge bases to sync, at most ${MAX_SYNCED}.`);
  const seen = new Set<string>();
  return knowledgeBases.map((base: Partial<SyncBase> | null) => {
    const name = validateKnowledgeName(base?.name);
    if (typeof base?.generation !== "string" || !UUID.test(base.generation) || seen.has(name)) throw new SpecError("Each sync needs one name and its original generation.");
    seen.add(name);
    return { name, generation: base.generation };
  });
}

/** One change to the sync containers at a time. */
let changing: Promise<unknown> = Promise.resolve();
function queued<T>(work: () => Promise<T>): Promise<T> {
  const next = changing.catch(() => undefined).then(work);
  changing = next;
  return next;
}

async function compose(file: Record<string, unknown> | undefined, args: string[]): Promise<void> {
  const dir = mkdtempSync("/tmp/ys-sync-");
  try {
    if (file) writeFileSync(join(dir, "compose.json"), JSON.stringify(file), { mode: 0o600 });
    const ran = await docker(["compose", "-p", syncProject(), ...(file ? ["--project-directory", dir, "-f", join(dir, "compose.json")] : []), ...args], {}, dir);
    if (ran.code !== 0) throw new EngineError(`Changing the sync failed: ${ran.stderr.split("\n").filter((line) => line.trim()).slice(-3).join(" ").slice(0, 600)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Your Space's own socket volume, which the server mounts too. It exists only on the engine Your Space's server runs on. */
async function socketVolume(): Promise<string> {
  if (!(await installationContainer("server"))) {
    throw new EngineError("Knowledge bases sync only when apps run on the engine Your Space's server runs on, and YS_ENGINE_SOCKET points at another.", 503);
  }
  const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${INSTALLATION}`, `com.docker.compose.volume=${SOCKET_VOLUME_KEY}`] }));
  const { Volumes } = await engineJson<{ Volumes: { Name: string }[] | null }>("GET", `/volumes?filters=${filters}`);
  const volume = Volumes?.[0]?.Name;
  if (!volume) throw new EngineError(`Your Space's Compose files have no ${SOCKET_VOLUME_KEY} volume, so knowledge bases can't sync. Update Your Space's files.`, 503);
  return volume;
}

/** Whether the server runs in the engine's own user name space, as on an engine that remaps users with the server left out. */
async function serverUserns(): Promise<boolean> {
  const id = await installationContainer("server");
  if (!id) return false;
  const detail = await engineJson<{ HostConfig?: { UsernsMode?: string } }>("GET", `/containers/${encodeURIComponent(id)}/json`);
  return detail.HostConfig?.UsernsMode === "host";
}

async function checkVolume(volume: string, labels: Record<string, string>): Promise<boolean> {
  const found = await engine("GET", `/volumes/${encodeURIComponent(volume)}`);
  const own = (existing: Record<string, string> | null | undefined) => Object.entries(labels).every(([key, value]) => existing?.[key] === value);
  if (found.status === 200) {
    if (!own((JSON.parse(found.body) as { Labels: Record<string, string> | null }).Labels)) throw new EngineError(`A volume named ${volume} exists on the engine, but Your Space didn't make it, so the sync doesn't use it.`, 409);
    return true;
  }
  if (found.status !== 404) throw new EngineError(`Your Space could not inspect the volume ${volume}.`);
  return false;
}

async function ensureVolume(volume: string, labels: Record<string, string>): Promise<void> {
  if (await checkVolume(volume, labels)) return;
  const created = await engineJson<{ Name: string; Labels?: Record<string, string> }>("POST", "/volumes/create", { Name: volume, Driver: "local", Labels: labels });
  if (created.Name !== volume || !Object.entries(labels).every(([key, value]) => created.Labels?.[key] === value)) throw new EngineError(`The volume ${volume} changed during creation.`, 409);
}

/**
 * Runs a sync container for exactly these knowledge bases. Adding or removing one leaves the others
 * running. A removed one is stopped with SIGINT first, so a run under way saves its state.
 */
export function ensureSyncService(bases: SyncBase[], onlyRequested = false): Promise<SyncService> {
  return queued(async () => {
    if (isStopping()) throw new EngineError(STOPPING, 409);
    const names = bases.map((base) => base.name);
    const before = await containers();
    if (onlyRequested && new Set([...before.keys(), ...names]).size > MAX_SYNCED) throw new EngineError(`At most ${MAX_SYNCED} knowledge bases can sync.`, 409);
    const gone = onlyRequested ? [] : [...before.keys()].filter((name) => !names.includes(name));
    if (names.length === 0) {
      if (before.size > 0) await compose(undefined, ["down", "--remove-orphans", "-t", String(STOP_GRACE_S)]);
      return syncService();
    }
    const volumes = new Map<string, string>();
    for (const { name, generation } of bases) {
      const physical = await verifyKnowledge(name, generation);
      await mountedWorker(name, physical);
      volumes.set(name, physical);
    }
    const rclone = rcloneImage();
    if (!(await imagePresent(rclone))) await pullImage(rclone, () => {});
    const usernsHost = await serverUserns();
    const socket = await socketVolume();
    // Each sync container mounts only its own folder of the socket volume. The server's user owns
    // the volume's top folder and is the only one that opens it, which keeps the sockets to the server.
    const folders = names.map((name) => `/knowledge/${name}`).join(" ");
    await initKnowledge(socket, `chown 1000:1000 /knowledge && chmod 0700 /knowledge && mkdir -p ${folders} && chown 1000:1000 ${folders}`, usernsHost);
    for (const { name, generation } of bases) await ensureVolume(syncStateVolume(name), stateLabels(name, generation));
    const fixture = fixtureEnabled();
    if (fixture) {
      await ensureVolume(fixtureVolume(), { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "sync-fixture" });
      await initKnowledge(fixtureVolume(), "chmod 0777 /knowledge", usernsHost);
    }
    if (gone.length > 0) await compose(undefined, ["stop", "-t", String(STOP_GRACE_S), ...gone.map(service)]);
    const file = syncFile({ rclone, socketVolume: socket, volumes, fixture, usernsHost });
    await compose(file, ["up", "-d", ...(onlyRequested ? ["--no-deps"] : ["--remove-orphans"]), "--pull", "never", "--wait", "--wait-timeout", "150"]);
    for (const { name, generation } of bases) {
      if (!(await syncWorker(name, generation)).running) throw new EngineError(`The sync worker for ${name} did not start.`, 503);
    }
    return syncService();
  });
}

/** A socket can receive credentials only when its one worker mounts the expected physical volume. */
async function mountedWorker(name: string, physical: string) {
  const workers = await listContainers([`com.docker.compose.project=${syncProject()}`, `ai.your-space.installation=${INSTALLATION}`, "ai.your-space.role=knowledge-sync", `ai.your-space.knowledge=${name}`]);
  const worker = workers[0];
  if (!worker) return undefined;
  const mounts = worker.Mounts?.filter((mount) => mount.Destination === "/knowledge" || mount.Destination?.startsWith("/knowledge/"));
  if (workers.length !== 1 || mounts?.length !== 1 || mounts[0]?.Type !== "volume" || mounts[0].Name !== physical || mounts[0].Destination !== `/knowledge/${name}`) {
    throw new EngineError(`Your Space cannot verify the sync worker's mount for ${name}.`, 409);
  }
  return worker;
}

export async function syncWorker(name: string, generation: unknown) {
  const physical = await verifyKnowledge(name, generation);
  return { running: (await mountedWorker(name, physical))?.State === "running" };
}

/** Deletes rclone's working files of a knowledge base that no longer syncs. */
export function removeSyncState(name: string, generation: string): Promise<void> {
  return queued(async () => {
    const physical = await verifyKnowledge(name, generation);
    const worker = await mountedWorker(name, physical);
    const state = syncStateVolume(name);
    const hasState = await checkVolume(state, stateLabels(name, generation));
    if (worker) {
      const path = `/containers/${encodeURIComponent(worker.Id)}`;
      const stop = await engine("POST", `${path}/stop?t=${STOP_GRACE_S}`);
      if (stop.status !== 204 && stop.status !== 304) throw new EngineError(`The sync worker for ${name} could not stop.`);
      const removed = await engine("DELETE", path);
      if (removed.status !== 204) throw new EngineError(`The stopped sync worker for ${name} could not be removed.`);
    }
    if (!hasState || !(await checkVolume(state, stateLabels(name, generation)))) return;
    const answer = await engine("DELETE", `/volumes/${encodeURIComponent(syncStateVolume(name))}`);
    if (answer.status >= 400 && answer.status !== 404) throw new EngineError(`Deleting the sync's working files of ${name} failed: ${answer.body.trim().slice(0, 300)}`);
  });
}

/** Stops every sync container with SIGINT, when Your Space stops. */
export async function stopSyncs(): Promise<void> {
  await queued(async () => {
    if ((await containers()).size === 0) return;
    await compose(undefined, ["stop", "-t", String(STOP_GRACE_S)]);
  });
}
