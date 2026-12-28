// What the runtime manager does with apps: check, apply, stop, remove, and report.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import {
  adapt,
  DNS_SERVICE,
  EGRESS_IMAGE,
  EGRESS_SERVICE,
  envFiles,
  FRAME_ORIGIN_LABEL,
  imageRef,
  KNOWLEDGE_NAME,
  KNOWLEDGE_PREFIX,
  MAX_KNOWLEDGE_SERVICES,
  validKnowledgePath,
  knowledgeLabels,
  knowledgeVolume,
  LOOKUP_NETWORK,
  OWN_DEFINITION_LABEL,
  ownDefinitions,
  PUBLISH_SERVICE,
  PUBLISH_TARGET,
  resetFiles,
  runsOnce,
  UNRESOLVED,
  withLookups,
  type AppSpec,
  type CheckResult,
  type EnvFiles,
  type OwnCaddy,
} from "./adapter.ts";
import {
  connectNetwork,
  disconnectNetwork,
  docker,
  engine,
  engineInfo,
  engineJson,
  EngineError,
  inspectImage,
  listContainers,
  pullImage,
  registryOf,
  scrub,
  type CliResult,
  type ContainerSummary,
  type ImageCheck,
} from "./engine.ts";
import { inPool, lookupLayout, LookupPoolError, lookupPool, mergeDenials, parseLookupDenials, pickRange } from "./lookup.ts";

export const INSTALLATION = process.env.YS_INSTALLATION || "your-space";
const INSTALLATION_LABEL = `ai.your-space.installation=${INSTALLATION}`;

export class SpecError extends Error {
  readonly status = 400;
  constructor(message: string) {
    super(message);
    this.name = "SpecError";
  }
}

export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const PROJECT = /^ys-[a-z][a-z0-9-]{0,29}$/;

export function validateSpec(body: unknown): AppSpec {
  const spec = body as Partial<AppSpec>;
  if (!spec || typeof spec !== "object") throw new SpecError("The request needs an app.");
  if (typeof spec.project !== "string" || !PROJECT.test(spec.project)) throw new SpecError("The project name isn't valid.");
  if (typeof spec.app !== "string" || `ys-${spec.app}` !== spec.project) throw new SpecError("The app name doesn't match the project.");
  if (typeof spec.compose !== "string" || spec.compose.length > 512 * 1024) throw new SpecError("The app's file is missing or too large.");
  if (spec.appId !== undefined && (typeof spec.appId !== "string" || !UUID.test(spec.appId))) throw new SpecError("Invalid app installation ID.");
  const env = spec.env ?? {};
  if (typeof env !== "object" || Object.entries(env).some(([k, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== "string")) {
    throw new SpecError("Settings must be names with text values.");
  }
  if (spec.publish !== undefined && spec.publish !== null) {
    validatePublish(spec.publish);
    const { frame } = spec.publish as { frame?: unknown };
    if (frame !== undefined && typeof frame !== "boolean") throw new SpecError("Whether Your Space frames the published app must be true or false.");
  }
  if (spec.placeholders !== undefined && typeof spec.placeholders !== "boolean") throw new SpecError("Whether the check uses placeholders must be true or false.");
  if (spec.registryCredentials !== undefined) validateCredentials(spec.registryCredentials);
  if (spec.knowledge !== undefined && spec.knowledge !== null) validateKnowledge(spec.knowledge);
  return { ...spec, installation: INSTALLATION, env } as AppSpec;
}

const REGISTRY = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:\d{1,5})?$/;
const VISIBLE = /^[\x21-\x7e]{1,1024}$/;

/** Registry credentials: each for one registry, by its exact host, and the images it is for. */
function validateCredentials(credentials: unknown): void {
  const valid =
    Array.isArray(credentials) &&
    credentials.length <= 4 &&
    credentials.every((c: unknown) => {
      const { registry, username, secret, images } = (typeof c === "object" && c !== null ? c : {}) as Record<string, unknown>;
      return (
        typeof registry === "string" &&
        REGISTRY.test(registry) &&
        typeof username === "string" &&
        VISIBLE.test(username) &&
        typeof secret === "string" &&
        VISIBLE.test(secret) &&
        Array.isArray(images) &&
        images.length >= 1 &&
        images.length <= 64 &&
        images.every((i) => typeof i === "string" && VISIBLE.test(i))
      );
    });
  // Never repeats what it was given: a credential holds a secret.
  if (!valid) throw new SpecError("Each registry credential needs a registry, a user name, a secret and the images it is for.");
}

/** The most knowledge bases one app can be given. */
const MAX_KNOWLEDGE_BASES = 100;

/** The services that get an app's knowledge bases, each with its path, and the knowledge bases, each named once. */
function validateKnowledge(knowledge: unknown): void {
  const { mounts, bases } = (typeof knowledge === "object" && knowledge !== null ? knowledge : {}) as { mounts?: unknown; bases?: unknown };
  const valid =
    Array.isArray(mounts) &&
    mounts.length >= 1 &&
    mounts.length <= MAX_KNOWLEDGE_SERVICES &&
    mounts.every((mount) => {
      const { service, path } = (typeof mount === "object" && mount !== null ? mount : {}) as { service?: unknown; path?: unknown };
      return typeof service === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(service) && typeof path === "string" && validKnowledgePath(path);
    });
  if (!valid) throw new SpecError(`Knowledge needs 1 to ${MAX_KNOWLEDGE_SERVICES} services, each with an absolute folder other than /, like /knowledge.`);
  if (new Set((mounts as { service: string }[]).map((mount) => mount.service)).size !== (mounts as unknown[]).length) throw new SpecError("Each service can be listed for knowledge once.");
  if (!Array.isArray(bases) || bases.length > MAX_KNOWLEDGE_BASES || bases.some((name) => typeof name !== "string" || !KNOWLEDGE_NAME.test(name))) {
    throw new SpecError("Knowledge bases must be a list of their names.");
  }
  if (new Set(bases).size !== bases.length) throw new SpecError("Each knowledge base can be given to an app once.");
}

/** A knowledge base's name, as the server sends it. Only a string passes, never a value that reads as one. */
export function validateKnowledgeName(name: unknown): string {
  if (typeof name !== "string" || !KNOWLEDGE_NAME.test(name)) throw new SpecError("A knowledge base's name is lower-case letters, digits and dashes.");
  return name;
}

type Publish = { port: number; bind: string };

function validatePublish(publish: unknown): Publish {
  const { port, bind } = (typeof publish === "object" && publish !== null ? publish : {}) as { port?: unknown; bind?: unknown };
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) throw new SpecError("The published port must be from 1 to 65535.");
  if (typeof bind !== "string" || !isIP(bind)) throw new SpecError("The published port's address must be an IP address.");
  return { port: port as number, bind };
}

/** A port check's request: where the app would be published. */
export function validatePortCheck(body: unknown): Publish {
  const { publish } = (typeof body === "object" && body !== null ? body : {}) as { publish?: unknown };
  return validatePublish(publish);
}

let stopping = false;

export function isStopping(): boolean {
  return stopping;
}

interface Variable {
  name: string;
  required: boolean;
  default: string;
  /** It had no value and no default, so Compose used a blank string; the server refuses one its kit doesn't define. */
  unset: boolean;
}

interface Resolved {
  resolved: Record<string, unknown>;
  profiled: string[];
  variables: Variable[];
  /** The required settings the file was resolved with a placeholder for. */
  placeheld: string[];
  /** The settings and label files the file names, none of which Compose read. */
  files: EnvFiles;
}

/** Why Compose couldn't read the file, without the settings' values. */
function unreadable(stderr: string, env: Record<string, string>, placeheld: string[] = []): SpecError {
  const message = scrub(stderr, env)
    .split("\n")
    .filter((l) => l.trim() && !/level=warning/.test(l))
    .join(" ")
    .slice(0, 600);
  // A placeholder fits a setting used as text, not one used as a port or another typed value.
  const named = placeheld.length
    ? ` Your Space read it with a placeholder in place of ${placeheld.join(", ")}, which the file requires and which ${placeheld.length === 1 ? "has" : "have"} no value yet.`
    : "";
  return new SpecError(`The file isn't a Compose file Your Space can read: ${message || "Compose refused it."}${named}`);
}

/**
 * What a check gives a setting the file requires, with `${NAME:?…}` or `${NAME?…}`, when the spec
 * has no value for it, so the owner can review the file before filling the setting in. Only a check
 * that asks for placeholders uses it; an apply never does, so it never reaches a running app.
 */
export const PLACEHOLDER = "ys-placeholder";

/** The settings, with the placeholder for each required one that has no value. */
export function withPlaceholders(env: Record<string, string>, variables: Variable[]): Record<string, string> {
  const filled = { ...env };
  for (const { name, required } of variables) if (required && !(Object.hasOwn(filled, name) && filled[name])) filled[name] = PLACEHOLDER;
  return filled;
}

/** `docker compose config --variables --format json`, or none when Compose couldn't list them. */
function variablesOf(listed: CliResult): Variable[] {
  if (listed.code !== 0) return [];
  return Object.values(JSON.parse(listed.stdout) as Record<string, { Name: string; DefaultValue: string; Required: boolean }>).map((v) => ({
    name: v.Name,
    required: v.Required,
    default: v.DefaultValue,
    unset: false,
  }));
}

/**
 * The variables Compose warned it had no value and no default for, and so left blank. `config
 * --variables` lists `${NAME}` and `${NAME:-}` alike, with an empty default; only the warning tells
 * a variable without a default from one whose default is empty.
 */
export function blankedVariables(stderr: string): Set<string> {
  return new Set([...stderr.matchAll(/The \\?"([A-Za-z_][A-Za-z0-9_]*)\\?" variable is not set\. Defaulting to a blank string\./g)].map((m) => m[1]!));
}

async function resolve(spec: AppSpec, placeholders: boolean): Promise<Resolved> {
  const dir = mkdtempSync("/tmp/ys-check-");
  try {
    writeFileSync(join(dir, "compose.yaml"), spec.compose, { mode: 0o600 });
    const base = ["compose", "-p", spec.project, "--project-directory", dir, "-f", join(dir, "compose.yaml")];
    // First Compose reads the file as written, every service's included, before it reads any file the
    // file names, so a settings or label file can be checked before Compose would read it. A file
    // Compose can't read this way is refused, since its files couldn't be checked.
    const unresolved = await docker([...base, "--profile", "*", "config", ...UNRESOLVED, "--format", "json"], {}, dir);
    if (unresolved.code !== 0) throw unreadable(unresolved.stderr, spec.env);
    const files = envFiles(JSON.parse(unresolved.stdout) as Record<string, unknown>);
    if (Object.keys(files.reset).length > 0) {
      // Names only, never a setting's value: the settings reach Compose as its environment, as before.
      writeFileSync(join(dir, "unread.yaml"), resetFiles(files.reset), { mode: 0o600 });
      base.push("-f", join(dir, "unread.yaml"));
    }
    // Compose lists the file's settings without resolving it, so a required one without a value doesn't stop it.
    const listed = docker([...base, "config", "--variables", "--format", "json"], {}, dir).then(variablesOf);
    const env = placeholders ? withPlaceholders(spec.env, await listed) : spec.env;
    const placeheld = Object.keys(env).filter((name) => env[name] !== spec.env[name]);
    const [plain, all, vars] = await Promise.all([
      docker([...base, "config", "--format", "json"], env, dir),
      docker([...base, "--profile", "*", "config", "--format", "json"], env, dir),
      listed,
    ]);
    if (plain.code !== 0) throw unreadable(plain.stderr, spec.env, placeheld);
    const resolved = JSON.parse(plain.stdout) as Record<string, unknown>;
    const allServices = all.code === 0 ? Object.keys((JSON.parse(all.stdout) as { services?: object }).services ?? {}) : [];
    const running = Object.keys((resolved.services as object) ?? {});
    // Compose fills in the whole file, every profile's services included, before it leaves any out.
    const blanked = blankedVariables(all.code === 0 ? all.stderr : plain.stderr);
    const variables = vars.map((v) => ({ ...v, unset: blanked.has(v.name) }));
    return { resolved, profiled: allServices.filter((s) => !running.includes(s)), variables, placeheld, files };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface CheckAnswer extends Omit<CheckResult, "adapted"> {
  ok: boolean;
  variables: Resolved["variables"];
  images: ImageCheck[];
}

async function checkWithImages(spec: AppSpec, waitForCaddy = 0, placeholders = false): Promise<{ answer: CheckAnswer; adapted: CheckResult["adapted"] }> {
  const { resolved, profiled, variables, placeheld, files } = await resolve(spec, placeholders);
  const info = await engineInfo();
  if (!info.reachable) throw new EngineError("The engine can't be reached.", 503);
  const caddy = spec.publish ? await ownCaddy(waitForCaddy) : undefined;
  const refs = [...new Set(Object.values((resolved.services as Record<string, { image?: string }>) ?? {}).map((s) => s.image).filter((i): i is string => !!i).map(imageRef))];
  refs.push(`${EGRESS_IMAGE}:latest`);
  const pins: Record<string, string> = { ...(spec.pins ?? {}) };
  const images = await Promise.all(
    refs.map(async (ref) => {
      // An image named with a placeholder is looked up once the owner gives the setting: the install
      // checks the file again whenever its review used one.
      if (placeheld.length > 0 && ref.includes(PLACEHOLDER)) return { ref, registry: registryOf(ref), platforms: [], runsHere: true } satisfies ImageCheck;
      if (pins[ref]) return { ref, registry: registryOf(ref), digest: pins[ref], platforms: [], runsHere: true } satisfies ImageCheck;
      const image = await inspectImage(ref, info.arch ?? "amd64", spec.registryCredentials);
      if (image.digest) pins[ref] = image.digest;
      return image;
    }),
  );
  const result = adapt({ ...spec, pins }, resolved, profiled, caddy, files);
  for (const image of images) {
    // An image its registry won't give without a sign-in is the server's to word: what to do
    // depends on the credentials it holds (journey 015).
    if (image.signIn) continue;
    if (image.error) result.refusals.push({ service: "", setting: "image", reason: `${image.ref} can't be found in its registry: ${image.error}` });
    else if (!image.runsHere) result.refusals.push({ service: "", setting: "image", reason: `${image.ref} isn't published for this machine's processor (linux/${info.arch}).` });
  }
  const ok = result.refusals.length === 0 && !images.some((image) => image.signIn);
  return {
    answer: { ok, services: result.services, adaptations: result.adaptations, refusals: result.refusals, variables, images },
    adapted: ok ? result.adapted : null,
  };
}

export async function check(spec: AppSpec): Promise<CheckAnswer> {
  return (await checkWithImages(spec, 0, spec.placeholders === true)).answer;
}

export async function installationContainer(service: string, signal?: AbortSignal): Promise<string | undefined> {
  const found = await listContainers([`com.docker.compose.project=${INSTALLATION}`, `com.docker.compose.service=${service}`], signal);
  return found.find((c) => c.State === "running")?.Id ?? found[0]?.Id;
}

/** How long an app's start waits for Your Space's Caddy, which Compose starts after the server. */
const CADDY_WAIT_MS = 120_000;

/**
 * Your Space's own Caddy: its image's ID, which a published app's Caddy runs too, and its origin, the
 * only one a published app's Caddy lets frame the app. Waits up to `waitMs` for the container, as when
 * Your Space and its apps start together.
 */
export async function ownCaddy(waitMs = 0): Promise<OwnCaddy | undefined> {
  const until = Date.now() + waitMs;
  for (;;) {
    const id = await installationContainer("caddy");
    // Compose can remove the container between the list and the inspection while it recreates Caddy.
    const detail = id
      ? await engineJson<{ Image: string; Config: { Env?: string[] | null } }>("GET", `/containers/${id}/json`).catch((error: unknown) => {
          if (error instanceof EngineError && error.status === 404) return undefined;
          throw error;
        })
      : undefined;
    if (detail?.Image) {
      const origin = (detail.Config.Env ?? []).find((e) => e.startsWith("YS_ORIGIN="))?.slice("YS_ORIGIN=".length);
      return { image: detail.Image, ...(origin ? { origin } : {}) };
    }
    if (Date.now() >= until) return undefined;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
}

export async function imagePresent(image: string): Promise<boolean> {
  const answer = await engine("GET", `/images/${encodeURIComponent(image)}/json`);
  return answer.status === 200;
}

export type Emit = (event: Record<string, unknown>) => void;

// The server can restart while the runtime is still applying the previous set of mounts.
const applyingProjects = new Map<string, readonly string[]>();

/** Pulls what is missing, starts the app, and connects Your Space's proxy to its network. */
export async function apply(spec: AppSpec, emit: Emit): Promise<void> {
  if (applyingProjects.has(spec.project) || removing.has(spec.project)) throw new EngineError("The app is busy with another change. Try again.", 409);
  if (spec.knowledge?.bases.some((name) => volumeChanges.has(name))) throw new EngineError("A knowledge base is being changed. Try again.", 409);
  applyingProjects.set(spec.project, spec.knowledge?.bases ?? []);
  try {
    await applyProject(spec, emit);
  } finally {
    applyingProjects.delete(spec.project);
  }
}

async function applyProject(spec: AppSpec, emit: Emit): Promise<void> {
  if (stopping) throw new EngineError("Your Space is stopping, so no app starts until it starts again.", 409);
  emit({ step: "check" });
  const { answer, adapted } = await checkWithImages(spec, CADDY_WAIT_MS);
  if (!adapted) {
    const signIn = answer.images.filter((i) => i.signIn).map((i) => `${i.ref}: its registry asks for a sign-in, as for a private image.`);
    throw new SpecError([...answer.refusals.map((r) => `${r.service ? `${r.service}: ` : ""}${r.reason}`), ...signIn].join(" "));
  }
  // Compose mounts a knowledge base by its volume's name, so each must be this installation's own.
  for (const name of spec.knowledge?.bases ?? []) {
    const volume = await knowledgeOf(name);
    if (!volume) throw new EngineError(`The knowledge base ${name} isn't on this machine's engine, so ${spec.app} can't mount it. Take it away from the app on its page.`, 409);
    const volumes = adapted.volumes as Record<string, { external: boolean; name: string }>;
    volumes[knowledgeVolume(INSTALLATION, name)]!.name = volume.Name;
  }
  // The app's lookup network needs its range before the file can be written (journey 020).
  const own = Object.keys(adapted.services as object).filter((name) => name !== EGRESS_SERVICE && name !== PUBLISH_SERVICE);
  let lookup = await lookupRange(spec.project, own.length);
  let file = withLookups(adapted, spec, lookup.range);
  const services = file.services as Record<string, { image: string; restart?: string }>;
  const images = [...new Set(Object.values(services).map((s) => s.image))];
  for (const image of images) {
    if (await imagePresent(image)) continue;
    emit({ step: "pull", image, progress: 0 });
    await pullImage(image, (progress) => emit({ step: "pull", image, progress: Math.round(progress * 100) / 100 }), spec.registryCredentials);
    emit({ step: "pull", image, progress: 1 });
  }
  emit({ step: "start" });
  const dir = mkdtempSync(`/tmp/ys-${randomUUID().slice(0, 8)}-`);
  try {
    // The file without the lookup additions, as `adapt` built it. Compose hashes a one-time service
    // from it, to recognise a container from before the additions existed (`finishedServices`).
    writeFileSync(join(dir, "own.json"), JSON.stringify(adapted), { mode: 0o600 });
    const compose = ["compose", "-p", spec.project, "--project-directory", dir, "-f", join(dir, "compose.json")];
    const ownCompose = ["compose", "-p", spec.project, "--project-directory", dir, "-f", join(dir, "own.json")];
    // Compose starts every stopped container, a finished one-time service too, unless the others are
    // named without it.
    // The lookup service takes no part in telling whether the app is running, so adding it changes
    // nothing about which one-time services an apply leaves alone. Every other service counts as it
    // did before lookups existed.
    const counted = Object.fromEntries(Object.entries(services).filter(([name]) => name !== DNS_SERVICE));
    const done = await finishedServices(spec.project, counted, ownCompose, dir, ownDefinitions(adapted));
    const only = done.length > 0 ? ["--no-deps", ...Object.keys(services).filter((s) => !done.includes(s))] : [];
    let up: CliResult;
    const refused: string[] = [];
    for (let attempt = 1; ; attempt += 1) {
      writeFileSync(join(dir, "compose.json"), JSON.stringify(file), { mode: 0o600 });
      up = await docker([...compose, "up", "-d", "--remove-orphans", "--pull", "never", ...only], {}, dir);
      // Another network took the range between the choice and the start, as when two apps start at
      // once. Docker refuses the network before Compose touches a container, so the app is as it
      // was, and the next free range is tried.
      if (up.code === 0 || !lookup.fresh || attempt >= LOOKUP_TRIES || !rangeTaken(up.stderr)) break;
      refused.push(lookup.range);
      lookup = await lookupRange(spec.project, own.length, refused);
      file = withLookups(adapted, spec, lookup.range);
    }
    if (up.code !== 0) {
      // Checked when the owner saved; something can still have taken the port since.
      if (spec.publish && portTaken(up.stderr)) {
        throw new EngineError(
          `Port ${spec.publish.port} on ${spec.publish.bind} is already in use on this machine, so ${spec.app} can't be published there. Choose another port for it.`,
          409,
        );
      }
      throw new EngineError(`Starting the app failed: ${scrub(up.stderr, spec.env).split("\n").filter((l) => l.trim()).slice(-3).join(" ").slice(0, 600)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // The app runs on its lookup range now, so a network it had on another range can go. This runs
  // after every start, so a network an earlier apply couldn't remove is removed by a later one.
  await removeOldLookupNetworks(spec.project, lookup.range);
  await connectProxy(spec.project);
  emit({ step: "started" });
}

/** How many ranges an apply tries when another network takes the one it chose. */
const LOOKUP_TRIES = 3;

/** Docker's refusal of a network whose range another network holds, in both of its wordings. */
export function rangeTaken(message: string): boolean {
  return /pool overlaps|overlapping ipv4/i.test(message);
}

interface NetworkSummary {
  Id: string;
  Name: string;
  Labels?: Record<string, string> | null;
  IPAM?: { Config?: { Subnet?: string }[] | null } | null;
}

/**
 * Whether Compose made this network as the lookup network of this app in this installation. The
 * labels decide, never the name, so a network someone else made is never taken for the app's, and
 * two installations on one engine never touch each other's.
 */
function isLookupNetwork(network: NetworkSummary, project: string): boolean {
  const labels = network.Labels ?? {};
  return labels["com.docker.compose.project"] === project && labels["com.docker.compose.network"] === LOOKUP_NETWORK && labels["ai.your-space.installation"] === INSTALLATION;
}

/**
 * The range of the app's lookup network (journey 020), and whether this apply chose it.
 *
 * An app whose lookup network exists keeps its range, so nothing has to be stored and the app's
 * containers aren't recreated. Every other app gets the lowest free /24 of the pool: a new app, an
 * app installed before lookups existed, and one whose range lies outside the pool because the owner
 * changed `YS_LOOKUP_POOL`. The network's name carries its range (`withLookups`), so that last app
 * gets a new network beside the old one. Compose creates it before it touches a container, the
 * app's containers move to it, and the old one is removed only after the start has succeeded
 * (`removeOldLookupNetworks`). A move that fails part way therefore never leaves the app without
 * the network its running containers use.
 *
 * The ranges of every network Docker has are read first, so the choice overlaps none of them. The
 * runtime has no network of its own and can't see the machine's LAN or VPN, so it doesn't check those.
 * A sealed network puts no address and no route on the machine, so that overlap does no harm, except
 * when the machine's own DNS server has an address inside the range. The owner then names another
 * pool. When no range is free, or the app has more containers than a range holds, the apply stops
 * here, before it changes anything.
 */
async function lookupRange(project: string, containers: number, skip: string[] = []): Promise<{ range: string; fresh: boolean }> {
  let pool: string;
  try {
    pool = lookupPool(process.env.YS_LOOKUP_POOL);
  } catch (error) {
    if (error instanceof LookupPoolError) throw new EngineError(error.message, 409);
    throw error;
  }
  const networks = await engineJson<NetworkSummary[]>("GET", "/networks");
  const ranges = (network: NetworkSummary) => (network.IPAM?.Config ?? []).map((c) => c.Subnet).filter((r): r is string => !!r);
  const own = networks.filter((n) => isLookupNetwork(n, project)).flatMap(ranges);
  const kept = own.find((range) => inPool(pool, range) && !skip.includes(range));
  const range = kept ?? pickRange(pool, [...networks.flatMap(ranges), ...skip]);
  if (!range) {
    throw new EngineError(
      `Your Space found no free address range for this app's lookups in ${pool}. Set YS_LOOKUP_POOL in Your Space's settings to another private range, such as 10.202.0.0/16, and start the app again.`,
      409,
    );
  }
  const { capacity } = lookupLayout(range);
  if (containers > capacity) {
    throw new EngineError(`This app has ${containers} services, and the address range Your Space gives an app's lookups holds ${capacity}.`, 409);
  }
  return { range, fresh: !kept };
}

/**
 * Removes the lookup networks the app no longer uses, after it has started on another range. They
 * are the app's own by Compose's labels, each is removed by its ID, and Docker refuses to remove one
 * that still has a running container, so nothing in use can be taken away. A network that can't be
 * removed is left for the next apply, since it does no harm beyond holding its range.
 */
async function removeOldLookupNetworks(project: string, range: string): Promise<void> {
  const networks = await engineJson<NetworkSummary[]>("GET", "/networks").catch(() => []);
  for (const network of networks) {
    if (!isLookupNetwork(network, project)) continue;
    if ((network.IPAM?.Config ?? []).some((c) => c.Subnet === range)) continue;
    await engine("DELETE", `/networks/${encodeURIComponent(network.Id)}`).catch(() => undefined);
  }
}

/**
 * A container of an app's service: its state, its exit code once exited, Compose's hash of its
 * definition, and the hash of its definition without the lookup additions, if it was labelled with one.
 */
export interface ServiceRun {
  service: string;
  state: string;
  exitCode?: number;
  hash?: string;
  own?: string;
}

/**
 * The one-time services an apply leaves as they are (2026-11-20): while the app runs, each that
 * finished with exit code 0 and that Compose wouldn't recreate, because its image, command and
 * settings are the same (`hashes`, from `docker compose config --hash`). A stopped app starts every
 * service, since a service that was stopped with it can't be told from one that finished.
 *
 * A one-time service is judged by its definition without Your Space's lookup additions (journey 020),
 * so it doesn't run again because the lookup service's address was added or changed. A container made
 * since lookups exist carries a hash of that definition as a label (`own`), compared with `owns`. A
 * container from before was made from the file without the additions, so Compose's hash of it
 * (`hash`) is compared with Compose's hash of that file (`hashes`). A service is unchanged when
 * either comparison holds.
 */
export function finishedOnce(restarts: Record<string, string>, runs: ServiceRun[], hashes: Record<string, string>, owns: Record<string, string> = {}): string[] {
  const own = (service: string) => Object.hasOwn(restarts, service);
  const once = (service: string) => own(service) && runsOnce(restarts[service]!);
  const running = runs.some((r) => own(r.service) && !once(r.service) && (r.state === "running" || r.state === "restarting"));
  if (!running) return [];
  // Either match is enough. A container from before lookups can carry a label of that name that the
  // app's own file set, which says nothing, so Compose's hash still decides for it.
  const unchanged = (r: ServiceRun) => (r.own !== undefined && r.own === owns[r.service]) || (r.hash !== undefined && r.hash === hashes[r.service]);
  const finished = runs.filter((r) => once(r.service) && r.state === "exited" && r.exitCode === 0 && unchanged(r));
  return [...new Set(finished.map((r) => r.service))];
}

/** The app's one-time services that `finishedOnce` leaves as they are. */
async function finishedServices(project: string, services: Record<string, { restart?: string }>, compose: string[], dir: string, owns: Record<string, string>): Promise<string[]> {
  const restarts = Object.fromEntries(Object.entries(services).map(([name, s]) => [name, s.restart ?? ""]));
  const once = Object.keys(restarts).filter((name) => runsOnce(restarts[name]!));
  if (once.length === 0) return [];
  const runs = await Promise.all(
    (await projectContainers(project)).map(async (c): Promise<ServiceRun> => {
      const run: ServiceRun = { service: c.Labels["com.docker.compose.service"] ?? "", state: c.State, hash: c.Labels["com.docker.compose.config-hash"] };
      if (c.Labels[OWN_DEFINITION_LABEL]) run.own = c.Labels[OWN_DEFINITION_LABEL];
      if (c.State === "exited" && once.includes(run.service)) {
        const detail = await engineJson<{ State: { ExitCode: number } }>("GET", `/containers/${c.Id}/json`).catch(() => undefined);
        run.exitCode = detail?.State.ExitCode;
      }
      return run;
    }),
  );
  if (!runs.some((r) => r.exitCode === 0)) return [];
  const hashed = await docker([...compose, "config", "--hash", once.join(",")], {}, dir);
  // Without the hashes, every service starts, as Compose would.
  if (hashed.code !== 0) return [];
  const hashes = Object.fromEntries(hashed.stdout.split("\n").map((line) => line.trim().split(/\s+/)).filter((parts) => parts.length === 2));
  return finishedOnce(restarts, runs, hashes, owns);
}

/**
 * Docker says "port is already allocated" for another container's port, and "address already in use"
 * for anything else on the machine.
 */
export function portTaken(message: string): boolean {
  return /port is already allocated|address already in use/i.test(message);
}

/** Two listening addresses share a port when they are the same, or either is every address. */
function overlaps(a: string, b: string): boolean {
  const every = (ip: string) => ip === "" || ip === "0.0.0.0" || ip === "::";
  return a === b || every(a) || every(b);
}

/**
 * The running container that publishes the port, if one does. Another project's is named first; the
 * app's own (its Caddy, before the app restarts with the owner's new choice) means the port is the
 * app's already.
 */
export function portHolder(containers: ContainerSummary[], project: string, publish: Publish): { container: string; own: boolean } | undefined {
  const holders = containers.filter((c) => (c.Ports ?? []).some((p) => p.Type === "tcp" && p.PublicPort === publish.port && overlaps(p.IP ?? "", publish.bind)));
  const own = (c: ContainerSummary) => c.Labels["ai.your-space.installation"] === INSTALLATION && c.Labels["com.docker.compose.project"] === project;
  const holder = holders.find((c) => !own(c)) ?? holders[0];
  return holder && { container: holder.Names[0]?.replace(/^\//, "") ?? holder.Id.slice(0, 12), own: own(holder) };
}

/**
 * A container of a published app's Caddy's image, hardened like it, that publishes the port the way
 * that Caddy would and exits at once. It has no app's labels, so nothing counts it as part of an app.
 */
export function portProbe(image: string, publish: Publish): Record<string, unknown> {
  const port = `${PUBLISH_TARGET}/tcp`;
  return {
    Image: image,
    Cmd: ["true"],
    User: "65534:65534",
    Labels: { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "port-check" },
    ExposedPorts: { [port]: {} },
    HostConfig: {
      PortBindings: { [port]: [{ HostIp: publish.bind, HostPort: String(publish.port) }] },
      NetworkMode: "bridge",
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Memory: 32 * 1024 * 1024,
      NanoCpus: 250_000_000,
    },
  };
}

/**
 * Whether the app can be published on the port. A container that publishes it is named, unless it is
 * the app's own. Anything else, such as a program on this machine, shows when a short-lived container
 * tries to publish it: the runtime manager has no network of its own, and can't see the machine's.
 */
export async function checkPort(project: string, publish: Publish): Promise<{ inUse: boolean; by?: string }> {
  const holder = portHolder(await engineJson<ContainerSummary[]>("GET", "/containers/json"), project, publish);
  if (holder) return holder.own ? { inUse: false } : { inUse: true, by: `the container ${holder.container}` };
  const caddy = await ownCaddy();
  if (!caddy) throw new EngineError("Your Space's Caddy isn't running, so the port can't be checked.", 503);
  const { Id } = await engineJson<{ Id: string }>("POST", "/containers/create", portProbe(caddy.image, publish));
  try {
    await engineJson("POST", `/containers/${Id}/start`);
    return { inUse: false };
  } catch (error) {
    if (error instanceof EngineError && portTaken(error.message)) return { inUse: true };
    throw error;
  } finally {
    await engine("DELETE", `/containers/${Id}?force=1`).catch(() => {});
  }
}

async function connectProxy(project: string): Promise<void> {
  const caddy = await installationContainer("caddy");
  if (caddy) await connectNetwork(`${project}_app`, caddy);
}

export async function stop(project: string): Promise<void> {
  const result = await docker(["compose", "-p", project, "stop"]);
  if (result.code !== 0) throw new EngineError(`Stopping the app failed: ${result.stderr.trim().slice(0, 400)}`);
}

/** Apps being removed, whose networks Your Space's proxy doesn't join again. */
const removing = new Set<string>();
/** The proxy's reconnection under way, if one is (`connectProxyToAll`). */
let reconnecting: Promise<void> | undefined;

/**
 * Removes the app's containers, networks and anonymous volumes; its named volumes stay (FR-023). An
 * anonymous volume isn't the app's data (FR-024): no new container gets it back. The proxy leaves the
 * app's network and doesn't join it again meanwhile, so Compose can remove the network.
 */
export async function down(project: string): Promise<void> {
  if (applyingProjects.has(project) || removing.has(project)) throw new EngineError("The app is busy with another change. Try again.", 409);
  removing.add(project);
  try {
    // A reconnection already under way can still join the network, so it finishes first.
    await reconnecting?.catch(() => undefined);
    const anonymous = anonymousVolumes(await projectContainers(project), await anonymousVolumeNames());
    const caddy = await installationContainer("caddy");
    if (caddy) await disconnectNetwork(`${project}_app`, caddy);
    const result = await docker(["compose", "-p", project, "down", "--remove-orphans"]);
    if (result.code !== 0) throw new EngineError(`Removing the app failed: ${result.stderr.trim().slice(0, 400)}`);
    for (const name of anonymous) {
      const answer = await engine("DELETE", `/volumes/${encodeURIComponent(name)}`);
      if (answer.status >= 400 && answer.status !== 404) throw new EngineError(`Deleting ${name} failed: ${answer.body.trim()}`);
    }
  } finally {
    removing.delete(project);
  }
}

/**
 * The anonymous volumes the containers mount: those the engine created for a path the image or the
 * file names without a volume. A named volume, the app's data, is never one of them.
 */
export function anonymousVolumes(containers: ContainerSummary[], anonymous: Set<string>): string[] {
  const names = new Set<string>();
  for (const c of containers) {
    for (const mount of c.Mounts ?? []) if (mount.Type === "volume" && mount.Name && anonymous.has(mount.Name)) names.add(mount.Name);
  }
  return [...names];
}

interface VolumeList {
  Volumes: { Name: string; Labels: Record<string, string> | null }[] | null;
}

/** The engine labels each volume it creates without a name. */
async function anonymousVolumeNames(): Promise<Set<string>> {
  const filters = encodeURIComponent(JSON.stringify({ label: ["com.docker.volume.anonymous"] }));
  const list = await engineJson<VolumeList>("GET", `/volumes?filters=${filters}`);
  return new Set((list.Volumes ?? []).map((v) => v.Name));
}

/**
 * The app's own volumes, which are those Compose made for its project. A knowledge base's volume
 * never is one. It has no project's label and a name no project's volume has, and it is left out
 * even if it had one, so deleting an app's data can't delete a knowledge base.
 */
async function appVolumes(project: string): Promise<string[]> {
  const filters = encodeURIComponent(JSON.stringify({ label: [INSTALLATION_LABEL, `com.docker.compose.project=${project}`] }));
  const list = await engineJson<VolumeList>("GET", `/volumes?filters=${filters}`);
  return (list.Volumes ?? []).filter((v) => !isKnowledge(v)).map((v) => v.Name);
}

/** Whether a volume is a knowledge base's, by its name or its labels, whichever installation's it is. */
export function isKnowledge(volume: { Name: string; Labels: Record<string, string> | null }): boolean {
  return volume.Name.startsWith(KNOWLEDGE_PREFIX) || volume.Labels?.["ai.your-space.role"] === "knowledge";
}


export async function deleteVolumes(project: string): Promise<void> {
  const running = await listContainers([INSTALLATION_LABEL, `com.docker.compose.project=${project}`]);
  if (running.length > 0) throw new EngineError("The app still has containers; remove it first.", 409);
  for (const name of await appVolumes(project)) {
    const answer = await engine("DELETE", `/volumes/${encodeURIComponent(name)}`);
    if (answer.status >= 400 && answer.status !== 404) throw new EngineError(`Deleting ${name} failed: ${answer.body.trim()}`);
  }
}

// Knowledge bases (journey 014) are volumes that belong to Your Space and not to any app. Removing
// an app, or deleting its data, never deletes one.

/** Your Space's user and group, which own a new knowledge base's folder, because Your Space owns the files and apps lease them. */
export const KNOWLEDGE_OWNER = "1000:1000";

const GENERATION_LABEL = "ai.your-space.knowledge-generation";
const KNOWLEDGE_ENGINE_TIMEOUT_MS = 30_000;

/** This installation's knowledge base volume, or undefined when there is none or it isn't Your Space's. */
export async function knowledgeOf(name: string): Promise<{ Name: string; Labels: Record<string, string> | null } | undefined> {
  const logical = knowledgeVolume(INSTALLATION, name);
  const filters = encodeURIComponent(JSON.stringify({ label: Object.entries(knowledgeLabels(INSTALLATION, name)).map(([key, value]) => `${key}=${value}`) }));
  const list = await engineJson<VolumeList>("GET", `/volumes?filters=${filters}`, undefined, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
  const matches = list.Volumes ?? [];
  if (matches.length > 1) throw new EngineError(`More than one volume claims the knowledge base ${name}. Ask the operator to verify the original storage.`, 409);
  const volume = matches[0]?.Name ?? logical;
  const answer = await engine("GET", `/volumes/${encodeURIComponent(volume)}`, undefined, undefined, {}, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
  if (answer.status === 404) return undefined;
  if (answer.status >= 400) throw new EngineError(`Reading the knowledge base ${name} failed: ${answer.body.trim().slice(0, 300)}`);
  const found = JSON.parse(answer.body) as { Name: string; Labels: Record<string, string> | null };
  checkKnowledgeVolume(name, found);
  const generation = found.Labels?.[GENERATION_LABEL];
  if (found.Name !== volume || (volume !== logical && (!generation || !UUID.test(generation) || volume !== `${logical}.${generation}`))) {
    throw new EngineError("The volume name and its knowledge generation do not match. Ask the operator to verify the original storage.", 409);
  }
  return found;
}

function checkKnowledgeVolume(name: string, found: { Labels: Record<string, string> | null }): void {
  const expected = knowledgeLabels(INSTALLATION, name);
  if (!Object.entries(expected).every(([key, value]) => found.Labels?.[key] === value)) {
    throw new EngineError(`A volume named ${knowledgeVolume(INSTALLATION, name)} exists on the engine, but Your Space didn't make it, so it can't be a knowledge base.`, 409);
  }
}

/**
 * A short-lived container that gives a new knowledge base's folder to user and group 1000, writable by
 * everyone and with the setgid bit, so files any app writes there get group 1000. It runs the runtime
 * manager's own image, which is on the engine already, with no network and only the capabilities
 * changing the folder's owner and mode needs.
 */
export function knowledgeInit(image: string, volume: string, script?: string, usernsHost = false): Record<string, unknown> {
  // The sync's own volumes are set up with a script of theirs, which also makes folders.
  const own = script !== undefined;
  script ??= `chown ${KNOWLEDGE_OWNER} /knowledge && chmod 2777 /knowledge`;
  return {
    Image: image,
    Entrypoint: ["/bin/sh", "-c"],
    Cmd: [script],
    User: "0:0",
    Labels: { "ai.your-space.installation": INSTALLATION, "ai.your-space.role": "knowledge-init" },
    NetworkDisabled: true,
    HostConfig: {
      NetworkMode: "none",
      Mounts: [{ Type: "volume", Source: volume, Target: "/knowledge", VolumeOptions: { NoCopy: true } }],
      ReadonlyRootfs: true,
      // The sync's volumes are set up in the server's user name space, which is the engine's own
      // when the server runs there, so the server and the sync see the same owners.
      ...(usernsHost ? { UsernsMode: "host" } : {}),
      CapDrop: ["ALL"],
      // Root changes the folder's owner, then its mode, keeping the setgid bit, on a folder it no
      // longer owns. Making folders in a folder it doesn't own needs DAC_OVERRIDE too.
      CapAdd: own ? ["CHOWN", "FOWNER", "FSETID", "DAC_OVERRIDE"] : ["CHOWN", "FOWNER", "FSETID"],
      SecurityOpt: ["no-new-privileges:true"],
      Memory: 32 * 1024 * 1024,
      NanoCpus: 250_000_000,
    },
  };
}

/** The image the runtime manager runs, `sha256:…`, which the knowledge bases' helper runs too. */
async function ownImage(): Promise<string> {
  const id = await installationContainer("runtime", AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
  const detail = id ? await engineJson<{ Image: string }>("GET", `/containers/${id}/json`, undefined, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS)) : undefined;
  if (!detail?.Image) throw new EngineError("The runtime manager can't find its own container, so it can't set up the knowledge base.", 503);
  return detail.Image;
}

/**
 * Runs `knowledgeInit` on the volume and waits for it to finish. A helper the engine couldn't remove
 * still mounts the volume, so the setup fails, and retrying creation removes that helper first.
 */
export async function initKnowledge(volume: string, script?: string, usernsHost = false): Promise<void> {
  const { Id } = await engineJson<{ Id: string }>("POST", "/containers/create", knowledgeInit(await ownImage(), volume, script, usernsHost), AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
  let failed: unknown;
  try {
    await engineJson("POST", `/containers/${Id}/start`, undefined, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
    const { StatusCode } = await engineJson<{ StatusCode: number }>("POST", `/containers/${Id}/wait`, undefined, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
    if (StatusCode !== 0) throw new EngineError(`Setting up the knowledge base's folder failed (exit code ${StatusCode}).`);
  } catch (error) {
    failed = error;
  }
  const removed = await engine("DELETE", `/containers/${Id}?force=1`, undefined, undefined, {}, AbortSignal.timeout(5_000)).catch(() => undefined);
  if (failed) throw failed;
  if (!removed || (removed.status >= 400 && removed.status !== 404)) {
    throw new EngineError("The knowledge base's folder was set up, but the container that set it up couldn't be removed. Try again.");
  }
}

/**
 * Removes this installation's knowledge-base setup containers left on the volume, as when the engine
 * couldn't remove one. It never removes an app's container. An app's container keeps the labels its
 * own file gives it, which can include this role, so a setup container is one with the role and no app.
 */
async function removeLeftInits(volume: string): Promise<void> {
  for (const left of await mountedBy(volume)) {
    if (left.Labels["ai.your-space.installation"] !== INSTALLATION || left.Labels["ai.your-space.role"] !== "knowledge-init" || "ai.your-space.app" in left.Labels) continue;
    const answer = await engine("DELETE", `/containers/${left.Id}?force=1`, undefined, undefined, {}, AbortSignal.timeout(5_000));
    if (answer.status >= 400 && answer.status !== 404) throw new EngineError(`Removing the knowledge base's setup container failed: ${answer.body.trim().slice(0, 300)}`);
  }
}

/** Serialize creation and removal of each named volume. */
const volumeChanges = new Map<string, Promise<unknown>>();

function changeVolume<T>(name: string, change: () => Promise<T>): Promise<T> {
  const run = (volumeChanges.get(name) ?? Promise.resolve()).catch(() => {}).then(change);
  volumeChanges.set(name, run);
  return run.finally(() => {
    if (volumeChanges.get(name) === run) volumeChanges.delete(name);
  });
}

/**
 * Creates a knowledge base's volume, labelled as Your Space's and as knowledge, never as an app's or a
 * Compose project's, and sets up its folder. One that is this installation's already is kept, with its
 * files, as after Your Space's own data was reset. A volume of that name that isn't is refused.
 *
 * A kept one's folder is set up again too. The engine can't change a volume's labels, so nothing on
 * the volume says whether an earlier try set it up, as when that try's volume couldn't be deleted or
 * the runtime manager stopped in between. Setting up only gives the folder its owner and mode, so a
 * folder set up already stays as it is, and its files are never touched.
 */
export function createKnowledge(name: string): Promise<{ created: boolean; generation?: string }> {
  return changeVolume(name, () => createKnowledgeNow(name));
}

async function createKnowledgeNow(name: string): Promise<{ created: boolean; generation?: string }> {
  const existing = await knowledgeOf(name);
  const kept = Boolean(existing);
  const generation = existing ? existing.Labels?.[GENERATION_LABEL] : randomUUID();
  const volume = existing?.Name ?? `${knowledgeVolume(INSTALLATION, name)}.${generation}`;
  if (kept) await removeLeftInits(volume);
  else {
    const found = await engineJson<{ Labels: Record<string, string> | null }>("POST", "/volumes/create", { Name: volume, Driver: "local", Labels: { ...knowledgeLabels(INSTALLATION, name), [GENERATION_LABEL]: generation } }, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
    checkKnowledgeVolume(name, found);
    if (found.Labels?.[GENERATION_LABEL] !== generation) throw new EngineError("The volume changed during creation. Refresh and try again.", 409);
  }
  try {
    await initKnowledge(volume);
  } catch (error) {
    // A new knowledge base without its folder set up isn't kept, so the next try starts over. A kept
    // one keeps its files.
    // The engine may have made the setup container and lost its answer, so the container is looked
    // for by the volume it mounts and removed, or it would keep the volume from being deleted.
    if (!kept) await removeLeftInits(volume).catch(() => {});
    if (!kept) await engine("DELETE", `/volumes/${encodeURIComponent(volume)}`, undefined, undefined, {}, AbortSignal.timeout(5_000)).catch(() => {});
    throw error;
  }
  return { created: !kept, ...(generation && UUID.test(generation) ? { generation } : {}) };
}

/** The immutable generation identifies the volume even when the owner reuses a folder name. */
export async function verifyKnowledge(name: string, generation: unknown): Promise<string> {
  if (typeof generation !== "string" || !UUID.test(generation)) throw new SpecError("The request needs the original volume generation.");
  const volume = await knowledgeOf(name);
  if (!volume || volume.Name !== `${knowledgeVolume(INSTALLATION, name)}.${generation}` || volume.Labels?.[GENERATION_LABEL] !== generation) {
    throw new EngineError("Your Space cannot verify the original knowledge volume. Check the original storage with the operator.", 409);
  }
  return volume.Name;
}

/**
 * Deletes a knowledge base's volume, with its files. The server first takes the knowledge base from
 * every app, so nothing should mount it. A container that still does keeps the volume, and the
 * refusal names the apps, so nothing is deleted from under an app. A setup container left on the
 * volume is removed first. Only the engine’s positive removal acknowledgement confirms deletion.
 */
export function deleteKnowledge(name: string, generation: unknown, requestId: unknown) {
  if (typeof requestId !== "string" || !UUID.test(requestId)) throw new SpecError("Deletion needs its dispatch ID.");
  if (typeof generation !== "string" || !UUID.test(generation)) throw new SpecError("Deletion needs the original volume generation.");
  return changeVolume(name, async () => {
    await verifyKnowledge(name, generation);
    if ([...applyingProjects.values()].some((bases) => bases.includes(name))) {
      return { deleted: false as const, requestId, generation, message: `An app is still applying ${name}. Try again when it finishes.` };
    }
    const volume = `${knowledgeVolume(INSTALLATION, name)}.${generation}`;
    await removeLeftInits(volume);
    const users = await mountedBy(volume);
    if (users.length > 0) {
      const apps = [...new Set(users.map((c) => c.Labels["ai.your-space.app"]).filter((app): app is string => !!app))].sort();
      return { deleted: false as const, requestId, generation, message: `The knowledge base ${name} is still mounted${apps.length ? ` by ${apps.join(", ")}` : " by a container that isn't an app of Your Space"}, so it wasn't deleted.` };
    }
    await verifyKnowledge(name, generation);
    const answer = await engine("DELETE", `/volumes/${encodeURIComponent(volume)}`, undefined, undefined, {}, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
    if (answer.status === 409) return { deleted: false as const, requestId, generation, message: `Docker refused to remove the volume for ${name} because it is in use.` };
    if (answer.status !== 204) throw new EngineError(`Deleting the knowledge base ${name} failed: ${answer.body.trim().slice(0, 300)}`);
    return { deleted: true as const, requestId, generation };
  });
}

/** The containers that mount a volume, running or not. The engine keeps a volume that any of them uses. */
async function mountedBy(volume: string): Promise<ContainerSummary[]> {
  const filters = encodeURIComponent(JSON.stringify({ volume: [volume] }));
  return engineJson<ContainerSummary[]>("GET", `/containers/json?all=1&filters=${filters}`, undefined, AbortSignal.timeout(KNOWLEDGE_ENGINE_TIMEOUT_MS));
}

/** The roles of Your Space's own services in an app: its outbound proxy, its Caddy and its lookup service. */
const ROLES = ["egress", "publish", "dns"] as const;

/**
 * A container's role. An app's file keeps the labels it sets, so the label alone can't make a
 * container the lookup service: it must also be the service of that name, which an app's file can't
 * use. Otherwise an app's only service, labelled `dns`, would stop counting as the app.
 */
export function ownRole(labels: Record<string, string>): ServiceState["role"] {
  const role = ROLES.find((known) => known === labels["ai.your-space.role"]) ?? "app";
  if (role === "dns" && labels["com.docker.compose.service"] !== DNS_SERVICE) return "app";
  return role;
}

/** What the name of each of this installation's knowledge base volumes starts with. */
const OWN_KNOWLEDGE = `${KNOWLEDGE_PREFIX}${INSTALLATION}.`;

export interface ServiceState {
  name: string;
  /** The knowledge bases the service's container mounts, by name. Absent when it mounts none. */
  knowledge?: string[];
  role: "app" | "egress" | "publish" | "dns";
  state: string;
  health?: string;
  exitCode?: number;
  oomKilled?: boolean;
  /** A service that runs once, such as a migration, and finished. */
  completed?: boolean;
  /**
   * A published app's Caddy that doesn't run Your Space's own Caddy's image, as after Your Space is
   * updated, or the port forwarder an earlier Your Space ran, or that lets another origin than Your
   * Space's frame the app, as after Your Space moves to another address; the app's next start renews it.
   */
  outdated?: boolean;
  /**
   * A published app's Caddy that runs and lets Your Space's current origin frame the app: its
   * container's ID, shortened. Compose gives it a new one whenever it recreates the Caddy.
   */
  framing?: string;
}

/**
 * Whether a published app's Caddy runs another image than Your Space's own Caddy does now, or lets
 * another origin frame the app. One that lets no origin frame it doesn't depend on the origin.
 */
export function proxyOutdated(container: ContainerSummary, caddy: OwnCaddy): boolean {
  const framedBy = container.Labels[FRAME_ORIGIN_LABEL];
  return container.ImageID !== caddy.image || (framedBy !== undefined && framedBy !== caddy.origin);
}

/**
 * The short ID of a published app's Caddy that runs and lets Your Space's current origin frame the
 * app, or undefined. Its image doesn't matter: an outdated Caddy still frames the app until it is renewed.
 */
export function framingOf(container: ContainerSummary, caddy: OwnCaddy): string | undefined {
  const framedBy = container.Labels[FRAME_ORIGIN_LABEL];
  return container.State === "running" && framedBy !== undefined && framedBy === caddy.origin ? container.Id.slice(0, 12) : undefined;
}

export async function listApps(): Promise<{ project: string; app: string; services: ServiceState[] }[]> {
  const containers = await listContainers([INSTALLATION_LABEL]);
  const caddy = containers.some((c) => c.Labels["ai.your-space.role"] === "publish") ? await ownCaddy() : undefined;
  const byProject = new Map<string, { project: string; app: string; services: ServiceState[] }>();
  for (const c of containers) {
    const project = c.Labels["com.docker.compose.project"];
    const app = c.Labels["ai.your-space.app"];
    if (!project || !app) continue;
    const entry = byProject.get(project) ?? { project, app, services: [] };
    const service: ServiceState = {
      name: c.Labels["com.docker.compose.service"] ?? c.Names[0] ?? c.Id,
      // Only a container without a role is the app's own: the server counts those to tell whether
      // the app runs, so the lookup service must never be taken for one.
      role: ownRole(c.Labels),
      state: c.State,
    };
    // The knowledge bases this container mounts, running or not, by name (journey 014). The server
    // compares them with what the owner gave the app.
    const knowledge = (c.Mounts ?? [])
      .filter((mount) => mount.Type === "volume" && mount.Name?.startsWith(OWN_KNOWLEDGE))
      .map((mount) => mount.Name!.slice(OWN_KNOWLEDGE.length).split(".")[0]!)
      .sort();
    if (knowledge.length) service.knowledge = knowledge;
    const health = /\((healthy|unhealthy|health: starting)\)/.exec(c.Status)?.[1];
    if (health) service.health = health.replace("health: ", "");
    if (service.role === "publish" && caddy) {
      if (proxyOutdated(c, caddy)) service.outdated = true;
      const framing = framingOf(c, caddy);
      if (framing) service.framing = framing;
    }
    if (c.State === "exited" || c.State === "dead" || c.State === "restarting") {
      const detail = await engineJson<{ State: { ExitCode: number; OOMKilled: boolean }; HostConfig?: { RestartPolicy?: { Name?: string } } }>(
        "GET",
        `/containers/${c.Id}/json`,
      );
      service.exitCode = detail.State.ExitCode;
      service.oomKilled = detail.State.OOMKilled;
      // Every other service is restarted until it is stopped, so only one that runs once can finish.
      const policy = detail.HostConfig?.RestartPolicy?.Name ?? "";
      if (c.State === "exited" && detail.State.ExitCode === 0 && (policy === "no" || policy === "" || policy === "on-failure")) service.completed = true;
    }
    entry.services.push(service);
    byProject.set(project, entry);
  }
  return [...byProject.values()];
}

async function projectContainers(project: string) {
  return listContainers([INSTALLATION_LABEL, `com.docker.compose.project=${project}`]);
}

interface AppNetwork {
  Name: string;
  Driver: string;
  Internal: boolean;
  Labels: Record<string, string>;
  Containers: Record<string, { IPv4Address: string }> | null;
}

/** Select a single engine-observed interface on this exact app's sealed bridge. */
export function interfaceTarget(
  project: string,
  appId: string,
  service: string,
  port: number,
  containers: ContainerSummary[],
  network: AppNetwork,
): { address: string; legacy: boolean } {
  const app = project.slice(3);
  const expected = {
    "ai.your-space.installation": INSTALLATION,
    "ai.your-space.app": app,
    "com.docker.compose.project": project,
  };
  const matches = (labels: Record<string, string>) =>
    Object.entries(expected).every(([key, value]) => labels?.[key] === value);
  const refused = () => new EngineError("The installed app has no verified running interface.", 503);
  if (
    !PROJECT.test(project) ||
    !UUID.test(appId) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(service) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw refused();
  if (
    network.Name !== project + "_app" ||
    !network.Internal ||
    network.Driver !== "bridge" ||
    !matches(network.Labels) ||
    network.Labels["com.docker.compose.network"] !== "app"
  )
    throw refused();
  const candidates = containers.filter(
    (c) =>
      c.State === "running" &&
      matches(c.Labels) &&
      c.Labels["com.docker.compose.service"] === service,
  );
  if (candidates.length !== 1) throw refused();
  const target = candidates[0]!;
  const recordedId = target.Labels["ai.your-space.app-id"];
  const recordedPort = target.Labels["ai.your-space.interface-port"];
  const legacy = recordedId === undefined && recordedPort === undefined;
  if (!legacy && (recordedId !== appId || recordedPort !== String(port))) throw refused();
  const address = network.Containers?.[target.Id]?.IPv4Address?.split("/")[0];
  if (!address || isIP(address) !== 4) throw refused();
  return { address, legacy };
}

export function interfaceAddress(...args: Parameters<typeof interfaceTarget>): string {
  const target = interfaceTarget(...args);
  if (target.legacy) throw new EngineError("This app was installed before Your Space labelled app interfaces. In Apps, remove it and keep its data, then install it again with Reuse kept data, which applies it with its labels.", 503);
  return target.address;
}

async function inspectInterface(project: string) {
  const [containers, network] = await Promise.all([
    projectContainers(project),
    engineJson<AppNetwork>("GET", "/networks/" + encodeURIComponent(project + "_app")),
  ]);
  return { containers, network };
}

export async function resolveInterface(project: string, appId: string, service: string, port: number) {
  const { containers, network } = await inspectInterface(project);
  return { address: interfaceAddress(project, appId, service, port, containers, network) };
}

export async function logs(project: string, service: string, tail: number): Promise<string[]> {
  const container = (await projectContainers(project)).find((c) => c.Labels["com.docker.compose.service"] === service);
  if (!container) throw new EngineError("No such service.", 404);
  const result = await docker(["logs", "--tail", String(Math.min(Math.max(tail, 1), 1000)), "--timestamps", container.Id]);
  return `${result.stdout}${result.stderr}`.split("\n").filter((l) => l.length > 0).sort();
}

interface Stats {
  memory_stats: { usage?: number; limit?: number; stats?: { inactive_file?: number } };
  cpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats: { cpu_usage: { total_usage: number }; system_cpu_usage?: number };
}

export async function stats(project: string) {
  const containers = (await projectContainers(project)).filter((c) => c.State === "running");
  const services = await Promise.all(
    containers.map(async (c) => {
      const s = await engineJson<Stats>("GET", `/containers/${c.Id}/stats?stream=false`);
      const memory = (s.memory_stats.usage ?? 0) - (s.memory_stats.stats?.inactive_file ?? 0);
      const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
      const systemDelta = (s.cpu_stats.system_cpu_usage ?? 0) - (s.precpu_stats.system_cpu_usage ?? 0);
      const cpuPercent = systemDelta > 0 ? (cpuDelta / systemDelta) * (s.cpu_stats.online_cpus ?? 1) * 100 : 0;
      return {
        name: c.Labels["com.docker.compose.service"] ?? c.Id,
        memory,
        memoryLimit: s.memory_stats.limit ?? 0,
        cpuPercent: Math.round(cpuPercent * 10) / 10,
      };
    }),
  );
  return { services };
}

/** The hosts the app was refused, from its egress proxy's access log and its lookup service's log. */
export async function denials(project: string) {
  const containers = await projectContainers(project);
  // By `ownRole`, so a container of the app's own that sets the label is never read as the lookup service.
  const running = (role: string) => containers.find((c) => ownRole(c.Labels) === role && c.State === "running");
  const egress = running("egress");
  const dns = running("dns");
  // The proxy's refusals, and the lookup service's (journey 020): a host the app only looked up
  // never reaches the proxy, so the two logs together are everything the app was refused.
  const [proxied, looked] = await Promise.all([
    egress ? docker(["exec", egress.Id, "tail", "-n", "5000", "/var/log/squid/access.log"]) : undefined,
    dns ? docker(["logs", "--timestamps", "--tail", "5000", dns.Id]) : undefined,
  ]);
  return { hosts: mergeDenials(proxied ? parseDenials(proxied.stdout) : [], looked ? parseLookupDenials(`${looked.stdout}\n${looked.stderr}`) : []) };
}

export function parseDenials(log: string): { host: string; attempts: number; lastSeen: string }[] {
  const hosts = new Map<string, { host: string; attempts: number; lastSeen: number }>();
  for (const line of log.split("\n")) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 7 || !fields[3]?.startsWith("TCP_DENIED")) continue;
    const time = Number(fields[0]) * 1000;
    const target = fields[6]!;
    let host: string;
    if (fields[5] === "CONNECT") host = target.replace(/:\d+$/, "");
    else {
      try {
        host = new URL(target).hostname;
      } catch {
        continue;
      }
    }
    host = host.toLowerCase();
    if (!host || /^[\d.:[\]]+$/.test(host)) continue;
    const entry = hosts.get(host) ?? { host, attempts: 0, lastSeen: 0 };
    entry.attempts += 1;
    entry.lastSeen = Math.max(entry.lastSeen, time);
    hosts.set(host, entry);
  }
  return [...hosts.values()].map((h) => ({ host: h.host, attempts: h.attempts, lastSeen: new Date(h.lastSeen).toISOString() }));
}

/** Stops every app this installation manages, and refuses to start any until restarted. */
export async function stopAll(): Promise<string[]> {
  stopping = true;
  const projects = (await listApps()).map((a) => a.project);
  for (const project of projects) await stop(project);
  return projects;
}

/**
 * Keeps Your Space's proxy connected to every app's network, for example after Caddy is recreated,
 * except an app's that is being removed. One reconnection runs at a time.
 */
export function connectProxyToAll(): Promise<void> {
  reconnecting ??= reconnect().finally(() => {
    reconnecting = undefined;
  });
  return reconnecting;
}

async function reconnect(): Promise<void> {
  const caddy = await installationContainer("caddy");
  if (!caddy) return;
  const detail = await engineJson<{ NetworkSettings: { Networks: Record<string, unknown> } }>("GET", `/containers/${caddy}/json`);
  const joined = new Set(Object.keys(detail.NetworkSettings.Networks));
  const filters = encodeURIComponent(JSON.stringify({ label: [INSTALLATION_LABEL] }));
  const networks = await engineJson<{ Name: string }[]>("GET", `/networks?filters=${filters}`);
  for (const network of networks) {
    if (!network.Name.endsWith("_app") || joined.has(network.Name)) continue;
    // Checked just before connecting: a removal can start while this runs.
    if (removing.has(network.Name.slice(0, -"_app".length))) continue;
    await connectNetwork(network.Name, caddy);
  }
}

