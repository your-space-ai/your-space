// Knowledge bases (journey 014): named folders of files that belong to Your Space, not to any app,
// kept in volumes the runtime manager makes. The owner creates them on the Knowledge page.
import { and, asc, eq, gte, inArray, ne } from "drizzle-orm";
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
    return { knowledgeBases: rows.map((r) => ({ name: r.name, title: r.title, createdAt: r.createdAt, apps: users.get(r.id) ?? [], sync: syncs.get(r.name) ?? null })) };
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

  /**
   * Deletes a knowledge base with its files (journey 014, "Deleting a knowledge base"). The owner
   * confirms by typing its name, because the files can't be brought back.
   *
   * It is first taken from every app that has it or whose containers still mount it, running or not.
   * When an app can't let go of it, nothing is deleted, that app keeps it, and the refusal names the
   * app. The volume is deleted before the record. If Your Space stops in between, the record remains
   * and deleting again finishes, since a volume that is gone counts as deleted. No pending deletion
   * is saved.
   */
  async delete(name: string, confirm: unknown, actorId: string) {
    const row = await this.rowOf(name);
    if (confirm !== name) throw new AppError(400, "confirm", `Type ${name} to confirm.`);
    if (this.creating.has(name)) throw new AppError(409, "busy", `The knowledge base ${name} is being changed right now. Try again when that finishes.`);
    this.creating.add(name);
    try {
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
      const started = new Date();
      for (const target of involved) {
        const grant = grants.find((held) => held.appId === target.id);
        let removed = false;
        const failure = await this.apps.releaseKnowledge(target, name, actorId, async (tx) => {
          const gone = await tx.delete(appKnowledgeBase).where(and(eq(appKnowledgeBase.appId, target.id), eq(appKnowledgeBase.knowledgeBaseId, row.id))).returning({ id: appKnowledgeBase.appId });
          removed = gone.length > 0;
        });
        if (failure) {
          // The app keeps it, with the grant this deletion took, so its page shows what its containers
          // have. A grant the owner had already taken away on the app's page is not brought back.
          if (grant && removed) await this.db.insert(appKnowledgeBase).values(grant).onConflictDoNothing();
          throw new AppError(409, "in_use", `${target.title} couldn't let go of ${row.title}, so nothing was deleted and ${target.title} keeps it. ${failure}`);
        }
        // A running app's apply records what it took away. An app that wasn't running had no apply.
        // The same goes for an app that only mounted it, as after a change that couldn't be applied.
        if ((grant || mounting.includes(target.name)) && !(await this.revokedSince(target.id, row.id, grant?.createdAt ?? started))) {
          await recordEvent(this.db, "knowledge.revoked", actorId, null, target.id, { id: row.id, name });
        }
      }
      // Its sync container mounts the volume too, so the sync ends first. The Drive folder is left as it is.
      await this.sync?.disconnect(name, actorId);
      await this.apps.runtime.deleteKnowledge(name).catch(refused);
      await this.db.transaction(async (tx) => {
        await recordEvent(tx, "knowledge.deleted", actorId, null, null, { id: row.id, name });
        await tx.delete(knowledgeBase).where(eq(knowledgeBase.id, row.id));
      });
    } finally {
      this.creating.delete(name);
    }
    log("info", "knowledge.deleted", { name });
    return { name };
  }

  private async idsOf(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    return (await this.db.select({ id: app.id }).from(app).where(and(inArray(app.name, names), ne(app.state, "removed")))).map((found) => found.id);
  }

  /** Whether taking the knowledge base from the app was recorded since the app was given it. */
  private async revokedSince(appId: string, baseId: string, since: Date): Promise<boolean> {
    const found = await this.db
      .select({ id: event.id })
      .from(event)
      .innerJoin(eventKnowledgeBase, eq(eventKnowledgeBase.eventId, event.id))
      .where(and(eq(event.type, "knowledge.revoked"), eq(event.subjectAppId, appId), eq(eventKnowledgeBase.knowledgeBaseId, baseId), gte(event.createdAt, since)))
      .limit(1);
    return found.length > 0;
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
      await this.apps.runtime.createKnowledge(name).catch(refused);
      await this.db.transaction(async (tx) => {
        const inserted = await tx.insert(knowledgeBase).values({ name, title, createdBy: actorId }).onConflictDoNothing().returning({ id: knowledgeBase.id });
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
