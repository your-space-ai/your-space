// Synced knowledge bases (journey 014, "Synced knowledge bases"). Everything about how files sync
// with Drive is rclone's job (decision 2026-12-02). Your Space only manages the rclone instance. It
// runs one rclone for each synced knowledge base, gives it the sign-in and the folder, starts a run
// on a timer and on Sync now, keeps the last result with rclone's own message, and offers Resync and
// Disconnect.
import { and, asc, eq, sql } from "drizzle-orm";
import { recordEvent } from "../actors.ts";
import { knowledgeBase, knowledgeSync } from "../db/schema.ts";
import { errorFields, log } from "../log.ts";
import type { GoogleDrive } from "./google-drive.ts";
import { RcError, type RcFor, type RcJob } from "./rclone.ts";
import { RuntimeError } from "./runtime-client.ts";
import { AppError, type AppsService } from "./service.ts";

/**
 * The options of every run, each rclone's own (spec 014, "What rclone does"). The Drive folder is
 * bisync's path1 and the knowledge base its path2, so `conflictResolve: path2` keeps the knowledge
 * base's copy under its name and renames Drive's copy with `.conflict1`. The deletion limit, the
 * stop on an empty side and the comparison by size and time are rclone's defaults and need no option.
 */
export const BISYNC_OPTIONS = {
  conflictResolve: "path2",
  resilient: true,
  recover: true,
  maxLock: "2m",
  createEmptySrcDirs: true,
  // Links are skipped in both directions. The local backend's `links` option, in path2 below, keeps
  // rclone from writing through one.
  _filter: { ExcludeRule: ["*.rclonelink"] },
} as const;

/** The name of a knowledge base's Drive remote in its own rclone. Each rclone has one. */
const REMOTE = "drive";
const FOLDER_ID = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * The folder ID in a Drive folder's link, as Drive's address bar or Share gives it, or a folder ID on
 * its own. Anything else, such as a file's link, is refused, because a sync covers one folder.
 */
export function folderIdOf(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const text = input.trim();
  if (FOLDER_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname !== "drive.google.com") return undefined;
  const id = /^\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1] ?? (url.pathname === "/open" ? url.searchParams.get("id") : undefined);
  return id && FOLDER_ID.test(id) ? id : undefined;
}

export interface SyncStatus {
  folderId: string;
  /** Whether a run is under way. */
  running: boolean;
  lastSyncedAt: Date | null;
  lastRunAt: Date | null;
  /** How the last run ended. Null before the first one ends. */
  result: "synced" | "failed" | null;
  /** rclone's own message for a run that failed. It can name files, so it is shown to the owner only. */
  message: string | null;
}

type Row = typeof knowledgeSync.$inferSelect & { name: string };

export class KnowledgeSync {
  /**
   * Knowledge bases whose rclone may hold a remote made with an earlier sign-in. Their remote is
   * deleted and made again before their next run, and a run doesn't start until that worked. It is
   * every synced one when the server starts, since the server can't know what rclone holds.
   */
  private readonly stale = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private pending: Promise<void> | undefined;
  /** Whether the runtime manager syncs with the tests' fixture remote. It says so itself. */
  private fixture: boolean | undefined;
  private readonly apps: AppsService;
  private readonly google: GoogleDrive;
  private readonly rcFor: RcFor;
  readonly intervalMs: number;

  constructor(apps: AppsService, google: GoogleDrive, rcFor: RcFor, intervalMs: number) {
    this.apps = apps;
    this.google = google;
    this.rcFor = rcFor;
    this.intervalMs = intervalMs;
  }

  private get db() {
    return this.apps.db;
  }

  /** Worker inventory, credentials and rclone calls use the same queue because they address sockets by name. */
  serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = (this.pending ?? Promise.resolve()).then(work);
    const settled = next.then(() => undefined, () => undefined);
    this.pending = settled;
    void settled.then(() => {
      if (this.pending === settled) this.pending = undefined;
    });
    return next;
  }

  private async rows(): Promise<Row[]> {
    return this.db
      .select({ ...knowledgeSyncColumns, name: knowledgeBase.name })
      .from(knowledgeSync)
      .innerJoin(knowledgeBase, eq(knowledgeSync.knowledgeBaseId, knowledgeBase.id))
      .orderBy(asc(knowledgeBase.name));
  }

  /** The sync of each knowledge base that has one, by name. */
  async statuses(): Promise<Map<string, SyncStatus>> {
    return new Map(
      (await this.rows()).map((row) => [
        row.name,
        { folderId: row.folderId, running: row.jobId !== null, lastSyncedAt: row.lastSyncedAt, lastRunAt: row.lastRunAt, result: row.result as SyncStatus["result"], message: row.message },
      ]),
    );
  }

  async count(): Promise<number> {
    return (await this.db.select({ id: knowledgeSync.knowledgeBaseId }).from(knowledgeSync)).length;
  }

  /** A targeted apply leaves sibling workers and their storage alone. */
  private async ensureContainers(target?: { name: string; id: string } | "stop"): Promise<void> {
    try {
      const service = target && target !== "stop"
        ? await this.apps.runtime.ensureSyncWorker(target.name, target.id)
        : await this.apps.runtime.ensureSync(target === "stop" ? [] : (await this.rows()).map((row) => ({ name: row.name, generation: row.knowledgeBaseId })));
      this.fixture = service.fixture;
    } catch (error) {
      if (error instanceof RuntimeError) throw new AppError(error.status === 409 || error.status === 404 ? error.status : 503, error.code, error.message);
      throw error;
    }
  }

  private async base(name: string) {
    const [row] = await this.db.select().from(knowledgeBase).where(eq(knowledgeBase.name, name));
    if (!row) throw new AppError(404, "not_found", `There is no knowledge base called ${name}.`);
    return row;
  }

  /**
   * Connects a knowledge base to a Drive folder. Nothing syncs before this, so the signed-in owner
   * choosing a folder is what starts a sync with the connected Google account. The first run is a
   * resync, which bisync requires, and copies both ways without deleting.
   */
  connect(name: string, folder: unknown, actorId: string): Promise<void> {
    return this.serialize(() => this.connectNow(name, folder, actorId));
  }

  private async connectNow(name: string, folder: unknown, actorId: string): Promise<void> {
    const base = await this.base(name);
    const folderId = folderIdOf(folder);
    if (!folderId) throw new AppError(400, "bad_folder", "Paste the link of a Google Drive folder, as Drive's address bar or Share shows it.");
    this.fixture ??= (await this.apps.runtime.syncService().catch(() => ({ fixture: false }))).fixture;
    if (!this.fixture && !(await this.google.credentials())) throw new AppError(409, "not_connected", "Sign in to Google first, under Google Drive.");
    if (this.apps.deletingKnowledge.has(name) || await this.apps.removalDispatched(this.db, [base.id])) throw new AppError(409, "busy", "The knowledge base is being deleted.");
    const names = (await this.rows()).map((row) => row.name);
    if (names.includes(name)) throw new AppError(409, "already_connected", `${base.title} already syncs with a Drive folder. Disconnect it first.`);
    this.stale.add(name);
    if (names.length >= 100) throw new AppError(409, "limit", "At most 100 knowledge bases can sync.");
    try {
      await this.ensureContainers(base);
      await this.db.transaction(async (tx) => {
        await tx.insert(knowledgeSync).values({ knowledgeBaseId: base.id, folderId, connectedBy: actorId });
        await recordEvent(tx, "knowledge.connected", actorId, null, null, { id: base.id, name });
      });
    } catch (error) {
      try {
        // A lost commit response can leave a valid connection. Its worker must stay.
        const [connected] = await this.db.select({ id: knowledgeSync.knowledgeBaseId }).from(knowledgeSync).where(eq(knowledgeSync.knowledgeBaseId, base.id));
        if (!connected) await this.apps.runtime.removeSyncState(name, base.id);
      } catch (cleanupError) {
        log("warn", "knowledge.sync_cleanup_unverified", { name, ...errorFields(cleanupError) });
      }
      throw error;
    }
    log("info", "knowledge.connected", { name });
  }

  /**
   * Stops and removes a knowledge base's rclone and its working files, and forgets the folder. The
   * files here and in Drive stay as they are.
   */
  disconnect(name: string, actorId: string): Promise<void> {
    return this.serialize(() => this.disconnectNow(name, actorId));
  }

  private async disconnectNow(name: string, actorId: string): Promise<void> {
    const base = await this.base(name);
    const names = (await this.rows()).map((row) => row.name);
    if (!names.includes(name)) return;
    try {
      await this.apps.runtime.removeSyncState(name, base.id);
    } catch (error) {
      if (error instanceof RuntimeError) throw new AppError(error.status === 409 ? 409 : 503, error.code, error.message);
      throw error;
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(knowledgeSync).where(eq(knowledgeSync.knowledgeBaseId, base.id));
      await recordEvent(tx, "knowledge.disconnected", actorId, null, null, { id: base.id, name });
    });
    this.stale.delete(name);
    log("info", "knowledge.disconnected", { name });
  }

  /** Asks for a run now. `resync` makes it rclone's own recovery, which copies both ways. */
  request(name: string, resync: boolean, actorId: string): Promise<void> {
    return this.serialize(() => this.requestNow(name, resync, actorId));
  }

  private async requestNow(name: string, resync: boolean, actorId: string): Promise<void> {
    const base = await this.base(name);
    const changed = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(knowledgeSync)
        .set({ requested: true, ...(resync ? { resync: true } : {}) })
        .where(eq(knowledgeSync.knowledgeBaseId, base.id))
        .returning({ id: knowledgeSync.knowledgeBaseId });
      if (updated.length) await recordEvent(tx, resync ? "knowledge.resync_requested" : "knowledge.sync_requested", actorId, null, null, { id: base.id, name });
      return updated.length > 0;
    });
    if (!changed) throw new AppError(409, "not_connected", `${base.title} doesn't sync with a Drive folder.`);
    void this.tick();
  }

  /** After a new sign-in, each rclone forgets its remote, so its next run makes it with the new token. */
  async forgetRemotes(): Promise<void> {
    for (const row of await this.rows()) this.stale.add(row.name);
  }

  async stopCredentialWorkers(): Promise<void> {
    if ((await this.count()) === 0) return;
    try {
      await this.ensureContainers("stop");
    } catch (error) {
      if (error instanceof AppError) throw new AppError(503, "workers_unavailable", "Your Space could not stop the sync workers. Try again when the runtime is available.");
      throw error;
    }
    await this.forgetRemotes();
  }

  /** Starts the timer. Each tick follows the run under way of each knowledge base, or starts its next one. */
  start(): void {
    void this.serialize(async () => {
      await this.forgetRemotes();
      await this.ensureContainers();
    }).catch((error: unknown) => log("warn", "knowledge.sync_unavailable", errorFields(error)));
    // The timer starts no pass while one is under way, so passes never queue up behind a slow one.
    this.timer = setInterval(() => void (this.pending ?? this.tick()), Math.max(250, Math.min(5_000, Math.floor(this.intervalMs / 4))));
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One pass over the synced knowledge bases. Different knowledge bases don't wait for each other.
   * A pass asked for while one is under way waits for that one and then runs, so it sees what was
   * saved just before it was asked for.
   */
  tick(): Promise<void> {
    return this.serialize(() => this.pass());
  }

  private async pass(): Promise<void> {
    try {
      const rows = await this.rows();
      const results = await Promise.allSettled(rows.map((row) => this.step(row)));
      for (const result of results) {
        if (result.status === "rejected" && !(result.reason instanceof RcError)) log("warn", "knowledge.sync_step_failed", errorFields(result.reason));
      }
      // A sync container that isn't there, as after a restart of the engine, is started again.
      for (const [index, result] of results.entries()) {
        if (result.status === "rejected" && result.reason instanceof RcError && result.reason.status === 503) {
          const row = rows[index]!;
          await this.ensureContainers({ name: row.name, id: row.knowledgeBaseId }).catch((error: unknown) => log("warn", "knowledge.sync_unavailable", errorFields(error)));
        }
      }
    } catch (error) {
      log("warn", "knowledge.sync_tick_failed", errorFields(error));
    }
  }

  /**
   * Saves what a step learned, for the connection the step read. A knowledge base disconnected and
   * connected again meanwhile is another connection, and a step of the earlier one writes nothing to it.
   */
  private async save(row: Row, values: Partial<typeof knowledgeSync.$inferInsert> | Record<string, unknown>): Promise<void> {
    await this.db
      .update(knowledgeSync)
      .set(values)
      // The database keeps the time to the microsecond and the row read here holds it to the millisecond.
      .where(and(eq(knowledgeSync.knowledgeBaseId, row.knowledgeBaseId), sql`date_trunc('milliseconds', ${knowledgeSync.connectedAt}) = ${row.connectedAt.toISOString()}::timestamptz`));
  }

  /** Follows a knowledge base's run under way, or starts its next one when it is due. Runs of one knowledge base never overlap. */
  private async step(row: Row): Promise<void> {
    const rc = this.rcFor(row.name);
    let dispatched = false;
    try {
      const due = row.requested || !row.lastRunAt || Date.now() - row.lastRunAt.getTime() >= this.intervalMs;
      if (row.jobId === null && !due) return;
      const worker = await this.apps.runtime.syncWorker(row.name, row.knowledgeBaseId);
      if (worker.running !== true) throw new RcError("The sync for this knowledge base isn't running.", 503);
      if (row.jobId !== null) {
        let job: RcJob;
        try {
          job = await rc.call<RcJob>("job/status", { jobid: row.jobId });
        } catch (error) {
          // rclone restarted and forgot the job. bisync recovers an interrupted run at the next one.
          if (error instanceof RcError && error.status !== 503 && error.status !== 504) return void (await this.save(row, { jobId: null, result: "failed", message: "The sync was interrupted. The next sync carries on." }));
          throw error;
        }
        if (job.group !== "knowledge-bisync") {
          await this.save(row, { jobId: null, result: "failed", message: "The sync was interrupted. The next sync carries on." });
          return;
        }
        if (!job.finished) return;
        const now = new Date();
        // A Resync the owner asked for while this run was under way is kept for the next run.
        if (job.success) await this.save(row, { jobId: null, result: "synced", message: null, lastSyncedAt: now, resync: sql`case when ${knowledgeSync.requested} then ${knowledgeSync.resync} else false end` });
        else await this.save(row, { jobId: null, result: "failed", message: job.error.slice(0, 1000) || "The sync failed." });
        log("info", "knowledge.sync_ended", { name: row.name, result: job.success ? "synced" : "failed" });
        return;
      }
      // A lost response can leave a bisync running before its job ID reaches the database.
      const { runningIds } = await rc.call<{ runningIds: number[] }>("job/list");
      for (const id of runningIds) {
        const active = await rc.call<{ group: string; finished: boolean }>("job/status", { jobid: id });
        if (!active.finished && active.group === "knowledge-bisync") {
          await this.save(row, { jobId: id });
          return;
        }
      }
      const path1 = await this.remote(row);
      dispatched = true;
      const started = await rc.call<{ jobid: number }>("sync/bisync", {
        path1,
        path2: `:local,links:/knowledge/${row.name}`,
        ...BISYNC_OPTIONS,
        // The first run and the owner's Resync copy both ways, and the newer of two different copies wins.
        ...(row.resync ? { resync: true, resyncMode: "newer" } : {}),
        _async: true,
        _group: "knowledge-bisync",
      });
      await this.save(row, { jobId: started.jobid, requested: false, lastRunAt: new Date() });
    } catch (error) {
      if (!(error instanceof RcError || error instanceof AppError || error instanceof RuntimeError)) throw error;
      const unavailable = (error instanceof RcError || error instanceof RuntimeError) && (error.status === 503 || error.status === 504);
      await this.save(row, { requested: row.requested && unavailable && !dispatched, lastRunAt: new Date(), result: "failed", message: error.message.slice(0, 1000) });
      if (error instanceof RcError && error.status === 503) throw error;
    }
  }

  /**
   * The remote folder of a run, as rclone names it. The server creates the knowledge base's Drive
   * remote in its rclone's memory when it is missing, as after that container started, with the
   * client and the token. The chosen folder is the remote's root, so a sync never reaches outside it.
   */
  private async remote(row: Row): Promise<string> {
    const rc = this.rcFor(row.name);
    this.fixture ??= (await this.apps.runtime.syncService()).fixture;
    if (this.fixture) {
      await rc.call("operations/mkdir", { fs: `/remote/${row.folderId}`, remote: "" });
      return `/remote/${row.folderId}`;
    }
    if (this.stale.has(row.name)) {
      await rc.call("config/delete", { name: REMOTE });
      this.stale.delete(row.name);
    }
    const { remotes } = await rc.call<{ remotes?: string[] }>("config/listremotes");
    if (!remotes?.includes(REMOTE)) {
      const credentials = await this.google.credentials();
      if (!credentials) throw new AppError(409, "not_connected", "Google Drive isn't connected. Sign in to Google again, under Google Drive.");
      await rc.call("config/create", {
        name: REMOTE,
        type: "drive",
        parameters: { client_id: credentials.clientId, client_secret: credentials.clientSecret, token: credentials.token, scope: "drive", root_folder_id: row.folderId, skip_gdocs: true, skip_shortcuts: true },
        opt: { nonInteractive: true },
      });
    }
    return `${REMOTE}:`;
  }
}

const knowledgeSyncColumns = {
  knowledgeBaseId: knowledgeSync.knowledgeBaseId,
  folderId: knowledgeSync.folderId,
  connectedBy: knowledgeSync.connectedBy,
  connectedAt: knowledgeSync.connectedAt,
  resync: knowledgeSync.resync,
  requested: knowledgeSync.requested,
  jobId: knowledgeSync.jobId,
  lastRunAt: knowledgeSync.lastRunAt,
  lastSyncedAt: knowledgeSync.lastSyncedAt,
  result: knowledgeSync.result,
  message: knowledgeSync.message,
};
