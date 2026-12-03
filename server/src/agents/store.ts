// Short transactions serialize policy changes with admission. Upstream I/O is always outside them.
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Db } from "../db/client.ts";
import { storedAgentAccess } from "../apps/agent-kit.ts";

export class AgencyError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function invalid(message = "The request is invalid."): never {
  throw new AgencyError(400, "invalid_request", message);
}
export function conflict(message = "The record changed. Refresh and try again."): never {
  throw new AgencyError(409, "conflict", message);
}
export function forbidden(): never {
  throw new AgencyError(403, "not_allowed", "Access is not permitted.");
}
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");
export function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid();
  return input as Record<string, unknown>;
}
export function uuid(value: unknown) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    invalid();
  return value;
}
/** The choices the owner has for how long Activity is kept, in days. Null keeps it forever. */
export const ACTIVITY_DAYS = [30, 90, 365, null] as const;
/** A workspace that has chosen nothing keeps Activity this many days. */
const DEFAULT_ACTIVITY_DAYS = 90;
/** The owner's time limits, or the defaults where the owner has chosen none. */
export async function limits(executor: pg.Pool | pg.PoolClient): Promise<{ activityDays: number | null }> {
  const row = (
    await executor.query("select l.activity_days from agent_limits l join installation i on i.workspace_id=l.workspace_id")
  ).rows[0];
  return { activityDays: row ? (row.activity_days as number | null) : DEFAULT_ACTIVITY_DAYS };
}
/**
 * Saves the owner's Activity limit. A shorter limit deletes Activity for good, so the save names the
 * limit the owner's page showed and is refused when another page has changed the limit since.
 */
export async function setLimits(client: pg.PoolClient, input: Record<string, unknown>) {
  if (Object.keys(input).some((k) => k !== "activityDays" && k !== "seenActivityDays") ||
      !ACTIVITY_DAYS.includes(input.activityDays as never) || !ACTIVITY_DAYS.includes(input.seenActivityDays as never))
    invalid("Choose how long to keep Activity.");
  if ((await limits(client)).activityDays !== input.seenActivityDays)
    conflict("The time limit was changed in another window. Check it here and save again.");
  const saved = await client.query(
    `insert into agent_limits(workspace_id,activity_days) select workspace_id,$1 from installation where state='claimed'
    on conflict(workspace_id) do update set activity_days=excluded.activity_days`,
    [input.activityDays],
  );
  if (!saved.rowCount) forbidden();
  return limits(client);
}
export async function expireRequests(executor: pg.Pool | pg.PoolClient) {
  // Activity older than the owner's limit is deleted. A call still being sent is never that old. One
  // statement reads the limit and deletes, so a limit the owner saves meanwhile is never applied late.
  // In the subquery, -1 stands for an owner who keeps Activity forever.
  await executor.query(
    `delete from agent_request r using (
      select coalesce((select coalesce(l.activity_days, -1) from agent_limits l join installation i on i.workspace_id=l.workspace_id), $1) as days
    ) d where d.days >= 0 and r.status<>'dispatching' and r.created_at < now() - make_interval(days => d.days)`,
    [DEFAULT_ACTIVITY_DAYS],
  );
  // The edge transport times out after 15 seconds. A stale claim can follow a crashed server.
  await executor.query("update agent_request set status='unknown' where status='dispatching' and expires_at <= now()");
}
export const AGENT_POLICY_LOCK = 507006;
export async function transaction<T>(db: Db, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.$client.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [AGENT_POLICY_LOCK]);
    await expireRequests(client);
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
/**
 * An installed app whose kit declares agent access. `access` is unset for a kit stored in the
 * route-based form removed on 2026-11-29: the app has no agent access until it runs a kit that
 * names `api` and `key`.
 */
export async function installation(client: pg.PoolClient, id: string) {
  const row = (
    await client.query(
      `select id,name,title,kit,kit_source,interface,state from app
    where id=$1 and desired<>'removed' and jsonb_typeof(kit->'agentAccess')='object' and jsonb_typeof(interface)='object' for share`,
      [id],
    )
  ).rows[0];
  if (!row) forbidden();
  return { row, access: storedAgentAccess(row.kit.agentAccess) };
}
export async function owned(client: pg.PoolClient, id: string, owner: string, active = true) {
  const row = (await client.query("select * from external_agent where id=$1 and owner_id=$2", [id, owner])).rows[0];
  if (!row || (active && row.disabled)) forbidden();
  return row;
}
export async function identity(client: pg.PoolClient, verifier: string) {
  const row = (
    await client.query(
      `select a.id as agent,a.owner_id as owner,k.id as key from agent_key k
    join external_agent a on a.id=k.agent_id join installation i on i.workspace_id=a.workspace_id
    where not k.revoked and not a.disabled and k.verifier=$1`,
      [verifier],
    )
  ).rows[0];
  if (!row) throw new AgencyError(401, "invalid_credential", "A current agent key is required.");
  return { agent: String(row.agent), key: String(row.key), owner: String(row.owner) };
}
export async function activity(client: pg.PoolClient, owner: string, before?: string) {
  const rows = (
    await client.query(
      `select r.id,r.agent_id as "agentId",a.owner_id as "ownerId",r.app_id as "installationId",r.route as "call",r.status,r.created_at as "createdAt"
    from agent_request r join external_agent a on a.id=r.agent_id where a.owner_id=$1
    and ($2::uuid is null or (r.created_at,r.id)<(select created_at,id from agent_request where id=$2)) order by r.created_at desc,r.id desc limit 51`,
      [owner, before ?? null],
    )
  ).rows;
  const events = rows.slice(0, 50);
  return { events, nextCursor: rows.length > 50 ? events.at(-1)?.id : null };
}
/** What the owner sees: which apps each agent has a key for and whether it may write there, never a key's value. */
export async function dashboard(client: pg.PoolClient, owner: string) {
  const agents = (
    await client.query(
      `select a.id,a.name,a.disabled,
    coalesce((select json_agg(json_build_object('id',k.id,'revoked',k.revoked)) from agent_key k where k.agent_id=a.id),'[]') as keys,
    coalesce((select json_agg(p.app_id) from agent_app_key p where p.agent_id=a.id),'[]') as apps,
    coalesce((select json_object_agg(p.app_id,p.writes) from agent_app_key p where p.agent_id=a.id),'{}') as access
    from external_agent a where owner_id=$1 order by name,id`,
      [owner],
    )
  ).rows;
  const apps = (
    await client.query(
      `select id,name,title,kit,kit_source from app
    where desired<>'removed' and jsonb_typeof(kit->'agentAccess')='object' and jsonb_typeof(interface)='object' order by name`,
    )
  ).rows;
  const installations = apps.map((row) => {
    const access = storedAgentAccess(row.kit.agentAccess);
    return { id: row.id, name: row.name, title: row.title, source: row.kit_source, ...(access ? { api: access.api } : {}) };
  });
  return { agents, installations, limits: await limits(client), ...(await activity(client, owner)) };
}
