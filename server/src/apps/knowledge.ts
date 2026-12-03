// Knowledge bases (journey 014): named folders of files that belong to Your Space, not to any app,
// kept in volumes the runtime manager makes. The owner creates them on the Knowledge page.
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { recordEvent } from "../actors.ts";
import { app, appKnowledgeBase, knowledgeBase } from "../db/schema.ts";
import { log } from "../log.ts";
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
  /** Names being created right now. The storage is made before the record, so the record can't guard it. */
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
    return { knowledgeBases: rows.map((r) => ({ name: r.name, title: r.title, createdAt: r.createdAt, apps: users.get(r.id) ?? [] })) };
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
