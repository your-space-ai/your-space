// Knowledge bases (journey 014): named folders of files that belong to Your Space, not to any app,
// kept in volumes the runtime manager makes. The owner creates them on the Knowledge page.
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { recordEvent } from "../actors.ts";
import { app, appKnowledgeBase, event, eventKnowledgeBase, knowledgeBase } from "../db/schema.ts";
import { log } from "../log.ts";
import type { KnowledgeSync } from "./knowledge-sync.ts";
import { RuntimeError } from "./runtime-client.ts";
import { AppError, type AppsService } from "./service.ts";

/** A knowledge base's name, which becomes its folder in apps. */
export const KNOWLEDGE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const MAX_TITLE = 80;

function titleOf(input: unknown, fallback: string): string {
  if (input === undefined || input === "") return fallback;
  // A control character, such as the NUL the database refuses in text, is refused before anything is made.
  if (typeof input !== "string" || !input.trim() || input.trim().length > MAX_TITLE || /[\u0000-\u001f\u007f]/.test(input)) {
    throw new AppError(400, "bad_title", `A knowledge base's title is 1 to ${MAX_TITLE} characters, on one line.`);
  }
  return input.trim();
}

/** A runtime manager's refusal, as the owner sees it. */
function refused(error: unknown): never {
  if (error instanceof RuntimeError) throw new AppError(error.status === 400 || error.status === 409 ? error.status : 503, error.code, error.message);
  throw error;
}

/** A stale confirmation cannot authorize another base that reused the name. */
function deletionTag(row: { id: string; createdAt: Date }): string {
  return createHash("sha256").update(row.id + row.createdAt.toISOString()).digest("hex");
}

export class KnowledgeBases {
  readonly apps: AppsService;
  /** The sync, when there is one. A synced knowledge base is disconnected before it is deleted. */
  sync: KnowledgeSync | undefined;
  /** Names being created or deleted right now. The storage changes apart from the record, so the record can't guard it. */
  private readonly creating = new Set<string>();

  constructor(apps: AppsService) {
    this.apps = apps;
  }

  private get db() {
    return this.apps.db;
  }

  /** The installed apps given each knowledge base. A removed app has none. */
  private async users(ids: string[]): Promise<Map<string, { name: string; title: string }[]>> {
    const users = new Map<string, { name: string; title: string }[]>();
    if (ids.length === 0) return users;
    const rows = await this.db
      .select({ knowledgeBaseId: appKnowledgeBase.knowledgeBaseId, name: app.name, title: app.title })
      .from(appKnowledgeBase)
      .innerJoin(app, eq(appKnowledgeBase.appId, app.id))
      .where(and(inArray(appKnowledgeBase.knowledgeBaseId, ids), ne(app.state, "removed")))
      .orderBy(asc(app.title));
    for (const row of rows) users.set(row.knowledgeBaseId, [...(users.get(row.knowledgeBaseId) ?? []), { name: row.name, title: row.title }]);
    return users;
  }

  async list() {
    const rows = await this.db.select().from(knowledgeBase).orderBy(asc(knowledgeBase.title), asc(knowledgeBase.name));
    const users = await this.users(rows.map((r) => r.id));
    const syncs = (await this.sync?.statuses()) ?? new Map();
    return { knowledgeBases: rows.map((r) => ({ name: r.name, title: r.title, createdAt: r.createdAt, deletionTag: deletionTag(r), apps: users.get(r.id) ?? [], sync: syncs.get(r.name) ?? null })) };
  }

  private async rowOf(name: string) {
    const [row] = KNOWLEDGE_NAME.test(name) ? await this.db.select().from(knowledgeBase).where(eq(knowledgeBase.name, name)) : [];
    if (!row) throw new AppError(404, "not_found", `There is no knowledge base called ${name}.`);
    return row;
  }

  /** Changes a knowledge base's title. Its name, which is its folder in apps, never changes. */
  async retitle(name: string, input: unknown, actorId: string) {
    const row = await this.rowOf(name);
    if (input === undefined || input === "") throw new AppError(400, "bad_title", `A knowledge base's title is 1 to ${MAX_TITLE} characters, on one line.`);
    const title = titleOf(input, row.title);
    if (title !== row.title) {
      await this.db.transaction(async (tx) => {
        await tx.update(knowledgeBase).set({ title }).where(eq(knowledgeBase.id, row.id));
        await recordEvent(tx, "knowledge.retitled", actorId, null, null, { id: row.id, name });
      });
    }
    return { name, title };
  }

  /** A dispatch record survives a lost response. Only an acknowledged removal can release the row. */
  private async deletionState(row: { id: string; name: string }, dispatch?: { id: string; actorId: string }) {
    return this.db.transaction(async (tx) => {
      const [present] = await tx.select({ id: knowledgeBase.id }).from(knowledgeBase).where(eq(knowledgeBase.id, row.id)).for("update");
      if (!present) return "finished";
      const receipts = await tx.select({ type: event.type }).from(eventKnowledgeBase)
        .innerJoin(event, eq(event.id, eventKnowledgeBase.eventId))
        .where(and(eq(eventKnowledgeBase.knowledgeBaseId, row.id), inArray(event.type, ["knowledge.removal_requested", "knowledge.deleted"])));
      if (receipts.some((receipt) => receipt.type === "knowledge.deleted")) {
        await tx.delete(knowledgeBase).where(eq(knowledgeBase.id, row.id));
        return "finished";
      }
      if (receipts.length) throw new AppError(409, "removal_unverified", "Your Space could not verify that the original volume was removed. Ask the operator to verify the original storage. Your Space will keep this entry.");
      if (dispatch) await recordEvent(tx, "knowledge.removal_requested", dispatch.actorId, null, null, row, dispatch.id);
      return "present";
    });
  }

  async delete(name: string, confirm: unknown, tag: unknown, actorId: string) {
    const row = await this.rowOf(name);
    if (confirm !== name) throw new AppError(400, "confirm", `Type ${name} to confirm.`);
    if (tag !== deletionTag(row)) throw new AppError(409, "stale_confirmation", "The knowledge base changed. Refresh and confirm the current base.");
    if (this.creating.has(name)) throw new AppError(409, "busy", `The knowledge base ${name} is being changed right now. Try again when that finishes.`);
    this.creating.add(name);
    this.apps.deletingKnowledge.add(name);
    try {
      // Grant transactions hold a shared row lock. Their commits must precede this inventory.
      if (await this.deletionState(row) === "finished") return { name };
      const identity = await this.apps.runtime.verifyKnowledge(name, row.id).catch(refused);
      if (identity.verified !== true) throw new AppError(409, "removal_unverified", "Your Space cannot verify the original volume. Ask the operator to check the original storage.");
      let reports;
      try {
        reports = await this.apps.runtime.apps();
      } catch (error) {
        refused(error);
      }
      const mounting = reports.filter((report) => report.services.some((service) => service.knowledge?.includes(name))).map((report) => report.app);
      const grants = await this.db.select().from(appKnowledgeBase).where(eq(appKnowledgeBase.knowledgeBaseId, row.id));
      const ids = [...new Set([...grants.map((grant) => grant.appId), ...(await this.idsOf(mounting))])];
      const involved = ids.length ? await this.db.select().from(app).where(and(ne(app.state, "removed"), inArray(app.id, ids))).orderBy(asc(app.title)) : [];
      const busy = involved.filter((target) => this.apps.isBusy(target.id));
      if (busy.length) throw new AppError(409, "busy", `${busy.map((target) => target.title).join(", ")} ${busy.length === 1 ? "is" : "are"} busy with another change. Try again when it finishes.`);
      for (const target of involved) await this.apps.releaseKnowledge(target, row, actorId);
      await this.sync?.disconnect(name, actorId);
      const requestId = randomUUID();
      if (await this.deletionState(row, { id: requestId, actorId }) === "finished") return { name };
      const removal = await this.apps.runtime.deleteKnowledge(name, row.id, requestId).catch(() => {
        throw new AppError(503, "removal_unverified", "The volume removal outcome is unknown. Your Space will keep the entry. Ask the operator to verify the original storage.");
      });
      const matches = removal?.requestId === requestId && removal.generation === row.id;
      if (matches && removal.deleted === false) {
        await this.db.update(event).set({ type: "knowledge.removal_refused" }).where(and(eq(event.id, requestId), eq(event.type, "knowledge.removal_requested")));
        throw new AppError(409, "in_use", removal.message);
      }
      if (!matches || removal.deleted !== true) throw new AppError(409, "removal_unverified", "The runtime could not confirm removal of the original volume. Ask the operator to verify the original storage.");
      await this.db.transaction((tx) => recordEvent(tx, "knowledge.deleted", actorId, null, null, row));
      await this.deletionState(row);
    } finally {
      this.apps.deletingKnowledge.delete(name);
      this.creating.delete(name);
    }
    log("info", "knowledge.deleted", { name });
    return { name };
  }

  private async idsOf(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    return (await this.db.select({ id: app.id }).from(app).where(and(inArray(app.name, names), ne(app.state, "removed")))).map((found) => found.id);
  }

  /**
   * Creates a knowledge base. Its storage comes first and its record second, so a failure in between
   * leaves a volume without a record, which the next try with the same name keeps and finishes.
   */
  async create(input: { name?: unknown; title?: unknown }, actorId: string) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!KNOWLEDGE_NAME.test(name)) {
      throw new AppError(400, "bad_name", "A knowledge base's name is 1 to 40 lower-case letters, digits and dashes, starting and ending with a letter or digit, like course-notes.");
    }
    const title = titleOf(input.title, name);
    if (this.creating.has(name)) throw new AppError(409, "busy", `The knowledge base ${name} is being created right now. Try again when that finishes.`);
    this.creating.add(name);
    try {
      if ((await this.db.select({ id: knowledgeBase.id }).from(knowledgeBase).where(eq(knowledgeBase.name, name)))[0]) {
        throw new AppError(409, "already_exists", `A knowledge base called ${name} already exists.`);
      }
      const { generation } = await this.apps.runtime.createKnowledge(name).catch(refused);
      await this.db.transaction(async (tx) => {
        const inserted = await tx.insert(knowledgeBase).values({ id: generation, name, title, createdBy: actorId }).onConflictDoNothing().returning({ id: knowledgeBase.id });
        if (!inserted[0]) throw new AppError(409, "already_exists", `A knowledge base called ${name} already exists.`);
        await recordEvent(tx, "knowledge.created", actorId, null, null, { id: inserted[0].id, name });
      });
    } finally {
      this.creating.delete(name);
    }
    log("info", "knowledge.created", { name });
    return { name, title };
  }
}
