// Short transactions serialize policy changes with admission. Upstream I/O is always outside them.
import { createHash } from "node:crypto";
import type pg from "pg";
import type { Db } from "../db/client.ts";
import { storedAgentAccess } from "../apps/agent-kit.ts";
import { decrypt } from "../apps/settings.ts";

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
/** The choices the owner has for each time limit. A null for Activity keeps it forever. */
export const LIMIT_CHOICES = {
  activityDays: [30, 90, 365, null],
  writeWaitHours: [1, 24, 72, 168],
  replyHours: [1, 24, 168],
} as const;
/** What a workspace that has chosen nothing uses. */
const DEFAULT_LIMITS = { activityDays: 90 as number | null, writeWaitHours: 24, replyHours: 24 };
export type Limits = typeof DEFAULT_LIMITS;
/** The owner's time limits, or the defaults where the owner has chosen none. */
export async function limits(executor: pg.Pool | pg.PoolClient): Promise<Limits> {
  const row = (
    await executor.query(
      `select l.activity_days,l.write_wait_hours,l.reply_hours from agent_limits l join installation i on i.workspace_id=l.workspace_id`,
    )
  ).rows[0];
  return row ? { activityDays: row.activity_days, writeWaitHours: row.write_wait_hours, replyHours: row.reply_hours } : DEFAULT_LIMITS;
}
/**
 * Saves the limits the owner sent and keeps the others. A shorter Activity limit deletes Activity for
 * good, so a save of that limit names the one the owner's page showed and is refused when another page
 * has changed it since.
 */
export async function setLimits(client: pg.PoolClient, input: Record<string, unknown>) {
  const { seenActivityDays, ...sent } = input;
  const names = Object.keys(sent) as (keyof Limits)[];
  if (!names.length || names.some((name) => !Object.hasOwn(LIMIT_CHOICES, name) || !(LIMIT_CHOICES[name] as readonly unknown[]).includes(sent[name])))
    invalid("Choose each time limit from its list.");
  const current = await limits(client);
  if (Object.hasOwn(sent, "activityDays")) {
    if (!(LIMIT_CHOICES.activityDays as readonly unknown[]).includes(seenActivityDays)) invalid("Choose each time limit from its list.");
    if (current.activityDays !== seenActivityDays) conflict("The time limit was changed in another window. Check it here and save again.");
  } else if (seenActivityDays !== undefined) invalid("Choose each time limit from its list.");
  const next = { ...current, ...sent } as Limits;
  const saved = await client.query(
    `insert into agent_limits(workspace_id,activity_days,write_wait_hours,reply_hours)
    select workspace_id,$1,$2,$3 from installation where state='claimed'
    on conflict(workspace_id) do update set activity_days=excluded.activity_days,
      write_wait_hours=excluded.write_wait_hours,reply_hours=excluded.reply_hours`,
    [next.activityDays, next.writeWaitHours, next.replyHours],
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
    [DEFAULT_LIMITS.activityDays],
  );
  // A write nobody answered in the owner's set time is never sent. The clock is read here, after any
  // wait for the policy lock, so an approval that waited past the deadline finds the request expired.
  await executor.query("update agent_request set status='expired',input=null where status='pending' and expires_at <= clock_timestamp()");
  // The reply to an approved write is deleted when its time is up.
  await executor.query("update agent_request set reply=null,reply_until=null where reply is not null and reply_until <= clock_timestamp()");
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
      `select r.id,r.agent_id as "agentId",a.owner_id as "ownerId",r.app_id as "installationId",r.route as "call",r.status,r.decision,r.created_at as "createdAt"
    from agent_request r join external_agent a on a.id=r.agent_id where a.owner_id=$1
    and ($2::uuid is null or (r.created_at,r.id)<(select created_at,id from agent_request where id=$2)) order by r.created_at desc,r.id desc limit 51`,
      [owner, before ?? null],
    )
  ).rows;
  const events = rows.slice(0, 50);
  return { events, nextCursor: rows.length > 50 ? events.at(-1)?.id : null };
}
/**
 * The writes waiting for the owner, each with the exact request the agent wants sent.
 */
async function waiting(client: pg.PoolClient, owner: string, dataKey: string) {
  const rows = (
    await client.query(
      `select r.id,r.agent_id as "agentId",r.app_id as "installationId",r.input,r.created_at as "createdAt",r.expires_at as "expiresAt"
    from agent_request r join external_agent a on a.id=r.agent_id
    where a.owner_id=$1 and r.status='pending' and r.input is not null order by r.created_at,r.id`,
      [owner],
    )
  ).rows;
  return rows.map(({ input, ...row }) => ({ ...row, ...(JSON.parse(decrypt(dataKey, input)) as { method: string; path: string; body?: unknown }) }));
}
/** How many writes wait for the owner, for the count beside the Agents link. */
export async function waitingCount(executor: pg.Pool | pg.PoolClient, owner: string) {
  // A write past its deadline that the sweep hasn't reached yet no longer waits.
  const result = await executor.query(
    `select count(*)::int as count from agent_request r join external_agent a on a.id=r.agent_id
    where a.owner_id=$1 and r.status='pending' and r.expires_at > now()`,
    [owner],
  );
  return { count: result.rows[0].count as number };
}
/** What the owner sees. It names the apps each agent has a key for and what the agent may write there, never a key's value, and lists the writes waiting for an answer. */
export async function dashboard(client: pg.PoolClient, owner: string, dataKey: string) {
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
  return { agents, installations, limits: await limits(client), waiting: await waiting(client, owner, dataKey), ...(await activity(client, owner)) };
}
