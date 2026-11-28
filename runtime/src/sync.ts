// Synced knowledge bases (journey 014, decision 2026-11-25 "Knowledge bases"): long-running
// containers of stock rclone's remote control (`rclone rcd`), one for each synced knowledge base, sync
// it with its Google Drive folder. The runtime manager only runs them: the official image pinned to its
// digest, with a read-only root, no engine socket and no FUSE, on a network whose only way out is a
// Squid of their own that lets through only Google's token and Drive hosts. rclone's configuration is
// in memory only (`--config ""`), and its remote control listens only on a Unix socket in a folder of
// its own of a volume that only the server mounts whole (ys-sync), owned by user 1000, the server's,
// with mode 0700. The server creates the knowledge base's remote there, with its
// client and token, and starts each bisync there (server/src/apps/knowledge-sync.ts): nothing secret
// passes through the runtime manager, and none is in a container's environment, command or files.
//
// A knowledge base's container mounts only that knowledge base, at /knowledge/<name>, its sync state,
// bisync's listings and the files syncs replaced, at /state/<name>, from a volume of Your Space's
// outside the knowledge base, and its own socket's folder. The server filters rclone’s link representations,
// never following one out of the knowledge base (server/src/apps/bisync.ts); the container is defence
// in depth besides, as whatever a run does reaches nothing of another knowledge base, its listings or
// its socket. Connecting or disconnecting a knowledge base adds or removes its container only. Each
// stops with SIGINT, bisync's graceful shutdown, so a run under way saves its state for the next one.
// Once Your Space is stopping (/stop-all), nothing here starts.
//
// Your Space owns a knowledge base's files and apps lease them (decision 2026-11-27): nothing an app
// sets, owner or mode, may stop the sync, and apps must be able to change what it writes. So rclone
// runs as root in its container with only DAC_OVERRIDE and FOWNER, every other capability dropped and
// no new privileges: it reads and writes every file and folder of its knowledge base, and sets their
// times, whoever made them, as a folder an app made 0755 or a file it made 0600. Docker makes the
// capabilities it adds effective only for root: as user 1000 they are in the bounding set alone
// (Docker 28.3.3 and 29). And with a umask of 0, so what it writes is readable and writable by every
// user (0666, 0777), whatever user an app runs as; never a file's owner or mode an app gave it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EGRESS_IMAGE, EGRESS_PORT, EGRESS_SERVICE, egressConfig, egressService, escapeDollars, knowledgeStateVolume, knowledgeSyncLabels, knowledgeVolume, pinnedImage } from "./adapter.ts";
import { deleteKnowledgeState, holdKnowledgeBases, imagePresent, isSyncContainer, rcloneService, syncProject, initKnowledge, installationContainer, INSTALLATION, isStopping, knowledgeOf, SpecError, validateKnowledgeName } from "./apps.ts";
import { docker, engine, engineInfo, engineJson, EngineError, inspectImage, listContainers, pullImage, withEngineSignal } from "./engine.ts";

export { rcloneService, syncProject } from "./apps.ts";

/** rclone 1.75.2's official image, for every processor it is published for, by its index digest. */
export const RCLONE_IMAGE = "rclone/rclone@sha256:2687085f718d3c628f7fdfb77c52a1d344332aed543110bb88088f2c70d43eb5";
const PINNED_RCLONE = /^rclone\/rclone(:[A-Za-z0-9._-]{1,64})?@sha256:[0-9a-f]{64}$/;

/**
 * The rclone image the sync runs: YS_SYNC_IMAGE, which the release's Compose file sets for the runtime
 * manager (deploy/stack.yaml) and no .env can change, or RCLONE_IMAGE without it, as in tests. Only the
 * stock image, pinned to a digest.
 */
export function rcloneImage(env: NodeJS.ProcessEnv = process.env): string {
  const image = env.YS_SYNC_IMAGE?.trim() || RCLONE_IMAGE;
  if (!PINNED_RCLONE.test(image)) throw new EngineError(`The sync's image must be rclone's own, pinned to its digest: ${image} isn't.`, 500);
  return image;
}

/**
 * The hosts the sync's proxy lets through: Google's token endpoint, where rclone refreshes the access
 * token, and the Drive API's, for its files, uploads and downloads. Your Space's server, not rclone,
 * signs in with Google.
 */
export const SYNC_HOSTS = ["oauth2.googleapis.com", "www.googleapis.com"];
/**
 * Where a knowledge base's rclone has its socket's folder, the folder of the ys-sync volume named after
 * the knowledge base; the server mounts the whole volume there too (deploy/stack.yaml), and reaches it
 * at /run/ys-sync/<name>/rc.sock.
 */
export const SOCKET_DIR = "/run/ys-sync";
export const RC_SOCKET = `${SOCKET_DIR}/rc.sock`;
/** The socket volume's name in Your Space's own Compose file. */
export const SOCKET_VOLUME_KEY = "ys-sync";
/** How long rclone keeps a finished run's result, so a server that restarts meanwhile can read it. */
export const JOB_EXPIRY = "1h";
/** How long a stop gives bisync's graceful shutdown: it wraps up in 30 seconds, then cancels and waits up to 60. */
export const STOP_GRACE_S = 100;
/** The most knowledge bases that sync at once: a container each. */
export const MAX_SYNCED = 100;
/**
 * The only capabilities rclone's container has: reading and writing any file and folder whatever its
 * mode (DAC_OVERRIDE), and setting the times of, or deleting in a sticky folder, those other users own
 * (FOWNER). Effective only as root: Docker gives a container's other users none of them.
 */
export const SYNC_CAPABILITIES = ["DAC_OVERRIDE", "FOWNER"];
const STOPPING = "Your Space is stopping, so nothing syncs until it starts again.";
const SYNC_MEMORY = "1g";

/**
 * rclone's remote control, and only that, with a umask of 0: the files and folders it writes in the
 * knowledge base are for every app to change, whatever user the app runs as. A socket an earlier
 * container left behind is removed first: rclone doesn't replace one, and wouldn't start; so is
 * anything else there, as a folder of that name. `--rc-no-auth` because rclone refuses to create a
 * remote over a remote control without authentication, and the socket's folder is its
 * authentication: the socket is root's and writable by everyone, and only user 1000, the server's,
 * opens its folder. `-v`, JSON and no colour: the server reads each bisync's log from its result.
 */
export function rcloneCommand(): string {
  return [
    "umask 0",
    `rm -rf ${RC_SOCKET}`,
    `exec rclone rcd --config '' --rc-addr unix://${RC_SOCKET} --rc-no-auth --rc-job-expire-duration ${JOB_EXPIRY} -v --use-json-log --color NEVER`,
  ].join(" && ");
}

/**
 * The browser tests' remote (YS_E2E_SYNC_FIXTURE=1 in the runtime manager's environment, which only
 * e2e/compose.e2e.yaml sets; the runtime's environment comes from Compose files alone, never from the
 * owner's .env): a test volume mounted at /remote, whose folders stand in for Drive folders. Only then
 * does the container mount it, and only then does the runtime manager tell the server to use it, so
 * nothing the server or the owner sends selects it.
 */
export function fixtureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.YS_E2E_SYNC_FIXTURE === "1";
}

/** The browser tests' stand-in for Drive: a volume with a folder for each Drive folder ID. */
export function fixtureVolume(): string {
  return `ys-sync-fixture.${INSTALLATION}`;
}

/** The sealed network rclone joins, whose only way out is the proxy. */
export function syncNetwork(): string {
  return `${syncProject()}_sync`;
}

/** The labels of the sync's containers and networks. */
function syncLabels(): Record<string, string> {
  return { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge-sync" };
}

export interface SyncServiceSpec {
  squid: string;
  rclone: string;
  /** The ys-sync volume, which the server mounts too; each rclone mounts only its own folder of it. */
  socketVolume: string;
  /** The synced knowledge bases, by name: a container each. */
  knowledgeBases: string[];
  fixture: boolean;
  /** The server runs in the engine's own user name space, so rclone does too (`serverUserns`). */
  usernsHost?: boolean;
}

/** One knowledge base's rclone: its remote control, which mounts that knowledge base, its state and its socket's folder only. */
function rcloneServiceOf(spec: SyncServiceSpec, name: string, proxy: string): Record<string, unknown> {
  const mounts: Record<string, unknown>[] = [
    { type: "volume", source: "socket", target: SOCKET_DIR, volume: { nocopy: true, subpath: name } },
    { type: "volume", source: `kb-${name}`, target: `/knowledge/${name}`, volume: { nocopy: true } },
    // A volume of its own, outside the knowledge base: rclone moves a replaced file into the backups
    // only within one mount, and such a move can leave neither the link nor the Drive file that
    // replaced it here (journey 014, Links).
    { type: "volume", source: `state-${name}`, target: `/state/${name}`, volume: { nocopy: true } },
  ];
  if (spec.fixture) mounts.push({ type: "volume", source: "fixture", target: "/remote", volume: { nocopy: true } });
  return {
    image: spec.rclone,
    entrypoint: ["/bin/sh", "-c"],
    command: [rcloneCommand()],
    // Root in its container, with only the two capabilities that let it read, write and set the times of
    // any file of its knowledge base: an app's owner or mode never stops a sync (decision 2026-11-27).
    user: "0:0",
    read_only: true,
    tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"],
    cap_drop: ["ALL"],
    cap_add: SYNC_CAPABILITIES,
    security_opt: ["no-new-privileges:true"],
    // No secret: the server creates the remote over the socket.
    environment: { HOME: "/tmp", HTTPS_PROXY: proxy, HTTP_PROXY: proxy },
    ...(spec.usernsHost ? { userns_mode: "host" } : {}),
    networks: { sync: {} },
    volumes: mounts,
    restart: "unless-stopped",
    // bisync's graceful shutdown: a run under way saves its state.
    stop_signal: "SIGINT",
    stop_grace_period: `${STOP_GRACE_S}s`,
    healthcheck: {
      test: ["CMD", "rclone", "rc", "--unix-socket", RC_SOCKET, "rc/noop"],
      interval: "30s",
      timeout: "5s",
      retries: 3,
      start_period: "30s",
      start_interval: "1s",
    },
    // A run's log is written once more to the container's: rotated, as a run a minute adds up.
    logging: { driver: "json-file", options: { "max-size": "10m", "max-file": "3" } },
    mem_limit: SYNC_MEMORY,
    cpus: 1,
    pids_limit: 256,
    // Its own knowledge base only, so adding or removing another's container leaves this one running.
    labels: { ...syncLabels(), "ai.your-space.knowledge": name },
  };
}

/** The sync's Compose file: a remote control for each knowledge base, and the proxy they reach Google through. */
export function syncServiceFile(spec: SyncServiceSpec): Record<string, unknown> {
  const labels = syncLabels();
  const config = egressConfig(SYNC_HOSTS);
  const proxy = `http://${EGRESS_SERVICE}:${EGRESS_PORT}`;
  const volumes: Record<string, unknown> = { socket: { external: true, name: spec.socketVolume } };
  const services: Record<string, unknown> = { [EGRESS_SERVICE]: egressService(spec.squid, labels, config, ["sync", "egress"]) };
  for (const name of spec.knowledgeBases) {
    volumes[`kb-${name}`] = { external: true, name: knowledgeVolume(INSTALLATION, name) };
    volumes[`state-${name}`] = { external: true, name: knowledgeStateVolume(INSTALLATION, name) };
    services[rcloneService(name)] = rcloneServiceOf(spec, name, proxy);
  }
  if (spec.fixture) volumes.fixture = { external: true, name: fixtureVolume() };
  return {
    name: syncProject(),
    services: escapeDollars(services),
    networks: {
      sync: { internal: true, driver: "bridge", driver_opts: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" }, labels },
      egress: { driver: "bridge", labels },
    },
    volumes,
    configs: { egress: { content: escapeDollars(config) } },
  };
}

export interface SyncService {
  /** The knowledge bases that have an rclone container, running or not. */
  knowledgeBases: string[];
  /** Those whose container runs now. */
  running: string[];
  /** The browser tests' remote: the server creates each remote on a folder of /remote instead of Drive. */
  fixture: boolean;
}

/** The knowledge bases' rclone containers, by knowledge base. */
async function rcloneContainers() {
  const found = await listContainers([`com.docker.compose.project=${syncProject()}`, "ai.your-space.role=knowledge-sync", "ai.your-space.knowledge"]);
  const byName = new Map<string, (typeof found)[number]>();
  for (const c of found) {
    const name = c.Labels["ai.your-space.knowledge"];
    if (name && isSyncContainer(c, name) && (!byName.has(name) || c.State === "running")) byName.set(name, c);
  }
  return byName;
}

/** The sync's containers as they are now. */
export async function syncService(): Promise<SyncService> {
  const containers = await rcloneContainers();
  const names = [...containers.keys()].sort();
  return { knowledgeBases: names, running: names.filter((n) => containers.get(n)!.State === "running"), fixture: fixtureEnabled() };
}

/** Validates the server's request: the knowledge bases to sync, by name, and nothing else. */
export function validateSyncService(body: unknown): string[] {
  const { knowledgeBases, ...rest } = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as { knowledgeBases?: unknown };
  if (Object.keys(rest).length > 0) throw new SpecError(`The sync service takes knowledge bases only: ${Object.keys(rest).join(", ")} isn't a field.`);
  if (!Array.isArray(knowledgeBases)) throw new SpecError("Name the knowledge bases to sync.");
  if (knowledgeBases.length > MAX_SYNCED) throw new SpecError(`At most ${MAX_SYNCED} knowledge bases sync at once.`);
  if (knowledgeBases.some((name) => typeof name !== "string")) throw new SpecError("Knowledge bases must be a list of their names.");
  return [...new Set((knowledgeBases as string[]).map((name) => validateKnowledgeName(name)))].sort();
}

/** One change to the sync's containers at a time. */
let changing: Promise<unknown> = Promise.resolve();
function queued<T>(work: () => Promise<T>): Promise<T> {
  const next = changing.catch(() => undefined).then(work);
  changing = next;
  return next;
}

let preparingImages: AbortController | undefined;

async function ensureImage(image: string): Promise<void> {
  if (!(await imagePresent(image))) await pullImage(image, () => {});
}

/**
 * Whether the server runs in the engine's own user name space, as it may on an engine that remaps
 * containers' users: the folders only the server and rclone open then
 * belong to user 1000 there too, so they mean the same user to both, and rclone runs there with them,
 * as root's capabilities reach only files of users its own name space maps.
 */
async function serverUserns(): Promise<boolean> {
  const id = await installationContainer("server");
  if (!id) return false;
  // A failed read stops the change rather than guess: the volumes' owners follow the answer.
  const detail = await engineJson<{ HostConfig?: { UsernsMode?: string } }>("GET", `/containers/${encodeURIComponent(id)}/json`);
  return detail.HostConfig?.UsernsMode === "host";
}

/**
 * Creates a volume of Your Space's, set up for user 1000, unless it is there with its labels already.
 * One that is there is set up again with `again`, as before a knowledge base's container first mounts
 * it: nothing on it says whether an earlier try set it up, as when that try's volume couldn't be
 * deleted. Setting up only gives the folder its owner and mode, so the files on it stay as they are.
 */
async function ensureVolume(volume: string, labels: Record<string, string>, mode: "2777" | "0700", usernsHost = false, again = false): Promise<void> {
  const found = await engine("GET", `/volumes/${encodeURIComponent(volume)}`);
  function checkLabels(existing: Record<string, string> | null | undefined) {
    if (!Object.entries(labels).every(([key, value]) => existing?.[key] === value)) {
      throw new EngineError(`A volume named ${volume} exists on the engine, but Your Space didn't make it, so the sync doesn't use it.`, 409);
    }
  }
  if (found.status === 200) {
    checkLabels((JSON.parse(found.body) as { Labels: Record<string, string> | null }).Labels);
    if (again) await initKnowledge(volume, mode, usernsHost);
    return;
  }
  if (found.status !== 404) throw new EngineError(`Reading ${volume} failed: ${found.body.trim().slice(0, 300)}`);
  const created = await engineJson<{ Labels: Record<string, string> | null }>("POST", "/volumes/create", { Name: volume, Driver: "local", Labels: labels });
  checkLabels(created.Labels);
  try {
    await initKnowledge(volume, mode, usernsHost);
  } catch (error) {
    await engine("DELETE", `/volumes/${encodeURIComponent(volume)}`).catch(() => {});
    throw error;
  }
}

/**
 * The ys-sync volume of Your Space's own Compose project, which the server mounts too. Only on the
 * engine Your Space's server runs on: with apps on another engine (YS_ENGINE_SOCKET), a volume there
 * isn't the server's, so knowledge bases can't sync.
 */
export async function socketVolume(): Promise<string> {
  if (!(await installationContainer("server"))) {
    throw new EngineError("Knowledge bases sync only when apps run on the engine Your Space's server runs on, and YS_ENGINE_SOCKET points at another.", 503);
  }
  const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${INSTALLATION}`, `com.docker.compose.volume=${SOCKET_VOLUME_KEY}`] }));
  const { Volumes } = await engineJson<{ Volumes: { Name: string }[] | null }>("GET", `/volumes?filters=${filters}`);
  const volume = Volumes?.[0]?.Name;
  if (!volume) throw new EngineError(`Your Space's Compose files have no ${SOCKET_VOLUME_KEY} volume, so knowledge bases can't sync. Update Your Space's files.`, 503);
  return volume;
}

let squid: string | undefined;

/** Squid's image that apps' proxies use, pinned to the digest its registry gives when it is first needed. */
async function squidImage(): Promise<string> {
  if (!squid) {
    const info = await engineInfo();
    if (!info.reachable) throw new EngineError("The engine can't be reached.", 503);
    const image = await inspectImage(`${EGRESS_IMAGE}:latest`, info.arch ?? "amd64");
    if (!image.digest) throw new EngineError(`The sync's proxy image ${EGRESS_IMAGE} can't be found: ${image.error ?? "no digest"}`);
    squid = pinnedImage(EGRESS_IMAGE, image.digest);
  }
  return squid;
}

async function compose(file: Record<string, unknown> | undefined, args: string[]): Promise<void> {
  if (!file) {
    const ran = await docker(["compose", "-p", syncProject(), ...args]);
    if (ran.code !== 0) throw new EngineError(`Changing the sync failed: ${ran.stderr.split("\n").filter((l) => l.trim()).slice(-3).join(" ").slice(0, 600)}`);
    return;
  }
  const dir = mkdtempSync("/tmp/ys-sync-");
  try {
    writeFileSync(join(dir, "compose.json"), JSON.stringify(file), { mode: 0o600 });
    const ran = await docker(["compose", "-p", syncProject(), "--project-directory", dir, "-f", join(dir, "compose.json"), ...args], {}, dir);
    if (ran.code !== 0) throw new EngineError(`Starting the sync failed: ${ran.stderr.split("\n").filter((l) => l.trim()).slice(-3).join(" ").slice(0, 600)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function projectExists(): Promise<boolean> {
  return (await listContainers([`com.docker.compose.project=${syncProject()}`])).length > 0;
}

/** Stops these knowledge bases' rclone as Ctrl+C stops it, together, with time for bisync to finish. */
async function stopRclones(names: string[]): Promise<void> {
  if (names.length > 0) await compose(undefined, ["stop", "-t", String(STOP_GRACE_S), ...names.map(rcloneService)]);
}

/**
 * Runs an rclone container for exactly each of these knowledge bases, and their proxy. A knowledge
 * base no longer named has its rclone stopped first, as Ctrl+C stops it, then removed; one already
 * running is left as it is, unless its container changes, as when the image does; one stopped, as after
 * Your Space stopped, is started again. Answers once each new one's remote control answers. With none,
 * all are removed. The knowledge bases are held meanwhile, so none of them, or its sync state, is
 * deleted under it.
 */
export function ensureSyncService(knowledgeBases: string[]): Promise<SyncService> {
  return queued(async () => {
    if (isStopping()) throw new EngineError(STOPPING, 409);
    const names = [...new Set(knowledgeBases)].sort();
    const before = await rcloneContainers();
    const gone = [...before.keys()].filter((n) => !names.includes(n));
    if (names.length === 0) {
      await stopRclones(gone);
      if (await projectExists()) {
        const down = await docker(["compose", "-p", syncProject(), "down", "--remove-orphans"]);
        if (down.code !== 0) throw new EngineError(`Stopping the sync failed: ${down.stderr.trim().slice(-600)}`);
      }
      return syncService();
    }
    // Held and checked before any rclone stops.
    const release = holdKnowledgeBases(names);
    try {
      for (const name of names) if (!(await knowledgeOf(name))) throw new EngineError(`The knowledge base ${name} isn't on this machine's engine.`, 404);
      const rclone = rcloneImage();
      if (isStopping()) throw new EngineError(STOPPING, 409);
      preparingImages = new AbortController();
      let proxy: string;
      try {
        proxy = await withEngineSignal(preparingImages.signal, async () => {
          const image = await squidImage();
          await ensureImage(rclone);
          await ensureImage(image);
          return image;
        });
      } finally {
        preparingImages = undefined;
      }
      if (isStopping()) throw new EngineError(STOPPING, 409);
      const usernsHost = await serverUserns();
      // A knowledge base without a container yet has its state set up, even one kept from before; the
      // others' containers run with theirs.
      for (const name of names) await ensureVolume(knowledgeStateVolume(INSTALLATION, name), knowledgeSyncLabels(INSTALLATION, name), "0700", usernsHost, !before.has(name));
      const socket = await socketVolume();
      // Only user 1000, the server's, and rclone's root reach the sockets, each in a folder of its own.
      await initKnowledge(socket, "0700", usernsHost, names);
      const fixture = fixtureEnabled();
      if (fixture) await ensureVolume(fixtureVolume(), { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "sync-fixture" }, "2777");
      // Checked again once the images and volumes are ready, which can take long: a stop may have begun.
      if (isStopping()) throw new EngineError(STOPPING, 409);
      // Only now, with everything ready, so a change that fails before leaves the running ones as
      // they are; then Compose removes them.
      await stopRclones(gone);
      // And again once they stopped: a stop of Your Space that began meanwhile starts nothing.
      if (isStopping()) throw new EngineError(STOPPING, 409);
      const file = syncServiceFile({ squid: proxy, rclone, socketVolume: socket, knowledgeBases: names, fixture, usernsHost });
      const added = names.filter((n) => !before.has(n));
      try {
        // Every container as the file says, without waiting for the others: one that doesn't answer, as
        // one hung, never holds up another knowledge base's.
        await compose(file, ["up", "-d", "--remove-orphans", "--pull", "never"]);
        if (isStopping()) throw new EngineError(STOPPING, 409);
        if (added.length > 0) await compose(file, ["up", "-d", "--wait", "--wait-timeout", "150", "--no-recreate", "--pull", "never", ...added.map(rcloneService)]);
      } catch (error) {
        // The new ones are removed, even those a first start that failed made, so the next try makes
        // them again and waits for them: one left would pass as ready.
        if (added.length > 0) await compose(file, ["rm", "-f", "-s", ...added.map(rcloneService)]).catch(() => {});
        throw error;
      }
    } finally {
      release();
    }
    return syncService();
  });
}

/**
 * Stops a knowledge base's rclone as Ctrl+C stops it, so a bisync under way shuts down gracefully and
 * saves its state, and starts it again; one stopped is started. The server asks for this when a run is
 * past its time, or rclone hasn't answered for a while, as one hung. The server creates its remote again.
 */
export function restartSyncService(name: string): Promise<SyncService> {
  return queued(async () => {
    if (isStopping()) throw new EngineError(STOPPING, 409);
    if (!(await rcloneContainers()).has(name)) throw new EngineError(`The knowledge base ${name} doesn't sync, so its sync can't be restarted.`, 404);
    // Checked again after the engine answered: a stop of Your Space that began meanwhile restarts nothing.
    if (isStopping()) throw new EngineError(STOPPING, 409);
    const restarted = await docker(["compose", "-p", syncProject(), "restart", "-t", String(STOP_GRACE_S), rcloneService(name)]);
    if (restarted.code !== 0) throw new EngineError(`Restarting the sync failed: ${restarted.stderr.trim().slice(-600)}`);
    return syncService();
  });
}

/**
 * Stops the sync as Your Space's apps are stopped (`stop-apps`), once Your Space is stopping: each
 * rclone stops with SIGINT, together, so a bisync under way shuts down gracefully, saving its state for
 * the next run, which resumes with `--recover`; then their proxy. A change under way finishes first.
 */
export async function stopSyncs(): Promise<void> {
  if (!isStopping()) throw new Error("The syncs stop only once Your Space is stopping.");
  preparingImages?.abort();
  await queued(async () => {
    // Only a project the engine says isn't there is left alone: when it can't tell, the stops are tried.
    if (!(await projectExists().catch(() => true))) return;
    // rclone first, with time for bisync to finish; then the proxy, as an app's is stopped. That stops
    // any rclone still running too, so only its failure says the sync didn't stop, even when listing
    // the rclones failed.
    await rcloneContainers()
      .then((found) => stopRclones([...found.keys()]))
      .catch(() => {});
    const stopped = await docker(["compose", "-p", syncProject(), "stop"]);
    if (stopped.code !== 0) throw new EngineError(`Stopping the sync failed: ${stopped.stderr.trim().slice(-600)}`);
  });
}

/**
 * Removes a knowledge base's sync state, bisync's listings and the files syncs replaced; it and the
 * remote folder keep their files, and its next connection starts with a first run that deletes
 * nothing. Refused while it has an rclone container: the server takes it out of the sync first.
 */
export function removeSync(name: string): Promise<void> {
  return queued(async () => {
    if ((await rcloneContainers()).has(name)) throw new EngineError(`The knowledge base ${name} is still synced, so its sync can't be removed yet.`, 409);
    await deleteKnowledgeState(name);
  });
}
