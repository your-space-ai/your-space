import type pg from "pg";
import { sql } from "drizzle-orm";
import { sampleDenial } from "./denials.ts";
import type { Db } from "../db/client.ts";
import { decrypt, encrypt } from "../apps/settings.ts";
import { AgentKitError, APP_METHODS, agentKeyHeader, passAgentResult, renderAppCall, storedAgentAccess, type AppMethod } from "../apps/agent-kit.ts";
import { dispatchAppAction, resolveAppTarget } from "./transport.ts";
import { AGENT_POLICY_LOCK, AgencyError, conflict, forbidden, identity, installation, invalid, limits, object, transaction, uuid } from "./store.ts";

type Who = Awaited<ReturnType<typeof identity>>;
/** The installed app and the key the owner saved for this agent to use with it, if any. */
async function appAccess(client: pg.PoolClient, who: Who, id: string) {
  const install = await installation(client, id);
  const key: { id: string; key: string; writes: string } | undefined = (
    await client.query("select id,key,writes from agent_app_key where agent_id=$1 and app_id=$2", [who.agent, id])
  ).rows[0];
  return install.access && key ? { row: install.row, access: install.access, key } : undefined;
}
/** The apps this agent has a key for, including stopped ones, and whether it may write to each. */
export async function discoverApps(client: pg.PoolClient, who: Who) {
  const rows = (
    await client.query(
      `select a.id,a.title,a.kit,p.writes from agent_app_key p join app a on a.id=p.app_id
    where p.agent_id=$1 and a.desired<>'removed' and jsonb_typeof(a.kit->'agentAccess')='object'
      and jsonb_typeof(a.interface)='object' order by a.title,a.id`,
      [who.agent],
    )
  ).rows;
  const apps = [];
  for (const row of rows) {
    const access = storedAgentAccess(row.kit.agentAccess);
    if (access) apps.push({ installationId: row.id, appName: row.title, api: access.api, writes: row.writes });
  }
  return { apps };
}
interface Outcome {
  id: string;
  status: string;
  result?: unknown;
}
/**
 * A request's status, for the agent that made it. The reply to a direct call is not kept, so only the
 * call's own answer carries it.
 */
export async function requestOutcome(db: Db, verifier: string, id: string, dataKey: string): Promise<Outcome> {
  return transaction(db, async (client) => {
    const who = await identity(client, verifier);
    const row = (await client.query("select id,status,reply from agent_request where id=$1 and agent_id=$2", [id, who.agent])).rows[0];
    if (!row) forbidden();
    // The reply to a write the owner approved is kept for the owner's set time, and belongs to the
    // agent that asked, whichever keys have changed since (spec 018, decisions 20 and 22).
    return { id: row.id, status: row.status, ...(row.reply ? { result: JSON.parse(decrypt(dataKey, row.reply)) } : {}) };
  });
}
interface Admission {
  outcome: Outcome;
  dispatch?: {
    args: Parameters<typeof dispatchAppAction>[0];
    who: Who;
    appKey: string;
    /** The owner approved this exact request, so an answer that asks no longer holds it. */
    approved: boolean;
    /** Every key saved for the app at admission, the one sent among them. */
    secrets: string[];
  };
}
interface Call {
  installationId: string;
  method: AppMethod;
  path: string;
  body?: unknown;
}
/** How many writes one agent may have waiting for the owner, so an agent can't bury the queue. */
const WAITING_LIMIT = 20;
/**
 * What the owner's answer for an agent and app says to do with a call, which is to send it, hold it
 * for the owner or deny it. Anything but a GET is a write.
 */
function verdict(writes: string, method: AppMethod): "send" | "ask" | "deny" {
  if (method === "GET" || writes === "allow") return "send";
  if (writes === "ask") return "ask";
  if (writes === "ask_delete") return method === "DELETE" ? "ask" : "send";
  return "deny";
}
/**
 * Admits a call. `approved` is the waiting request the owner just approved. It is sent as the request
 * the agent made, with the app's API key saved now, and goes stale if the agent's access no longer
 * admits it.
 */
async function admit(client: pg.PoolClient, who: Who, v: Call, dataKey: string, approved?: { id: string }): Promise<Admission> {
  const stale = async (id: string): Promise<Admission> => {
    await client.query("update agent_request set status='stale',input=null where id=$1", [id]);
    return { outcome: { id, status: "stale" } };
  };
  let current;
  try {
    current = await appAccess(client, who, v.installationId);
  } catch (error) {
    if (!(error instanceof AgencyError) || error.status !== 403) throw error;
  }
  const say = current ? verdict(current.key.writes, v.method) : "deny";
  if (approved && (!current || say === "deny")) return stale(approved.id);
  // A denied attempt is recorded before its path is checked, so only its method is kept.
  if (!current || say === "deny")
    return { outcome: { id: await sampleDenial(client, who, v.installationId, v.method), status: "denied" } };
  const { row, access, key } = current;
  if (row.state !== "running") throw new AgencyError(503, "app_unavailable", "The app is not running, so Your Space did not send the call.");
  let request;
  try {
    request = renderAppCall(access.api, v.method, v.path, v.body);
  } catch (error) {
    // A kit change since the agent asked can leave the request outside the app's API.
    if (approved && error instanceof AgentKitError) return stale(approved.id);
    throw error;
  }
  // Activity records the method and path, without the query.
  const route = request.method + " " + request.path.split("?", 1)[0];
  if (say === "ask" && !approved) {
    const held = await client.query("select count(*)::int as n from agent_request where agent_id=$1 and status='pending'", [who.agent]);
    if (held.rows[0].n >= WAITING_LIMIT)
      throw new AgencyError(429, "too_many_waiting", "Too many of this agent's writes are waiting for the owner.");
    // The owner approves the request as the agent made it, so it is kept until then and no longer.
    const input = encrypt(dataKey, JSON.stringify({ method: v.method, path: v.path, ...(v.body === undefined ? {} : { body: v.body }) }));
    const { writeWaitHours } = await limits(client);
    const waitingRow = await client.query(
      `insert into agent_request(agent_id,key_id,app_id,app_key_id,route,status,input,expires_at)
      values ($1,$2,$3,$4,$5,'pending',$6,now()+make_interval(hours => $7)) returning id`,
      [who.agent, who.key, row.id, key.id, route, input, writeWaitHours],
    );
    return { outcome: { id: waitingRow.rows[0].id, status: "pending" } };
  }
  const secret = decrypt(dataKey, key.key);
  // A key another agent has for this app may be cleared while the app answers and still be valid there.
  const saved = await client.query("select key from agent_app_key where app_id=$1", [row.id]);
  let id: string;
  if (approved) {
    id = approved.id;
    await client.query(
      "update agent_request set status='dispatching',decision='approved',input=null,app_key_id=$2,expires_at=now()+interval '1 minute' where id=$1",
      [id, key.id],
    );
  } else {
    const result = await client.query(
      `insert into agent_request(agent_id,key_id,app_id,app_key_id,route,status,expires_at)
      values ($1,$2,$3,$4,$5,'dispatching',now()+interval '1 minute') returning id`,
      [who.agent, who.key, row.id, key.id, route],
    );
    id = result.rows[0].id;
  }
  return {
    outcome: { id, status: "dispatching" },
    dispatch: {
      args: {
        installation: { id: row.id, name: row.name, interfaceService: row.interface.service, interfacePort: row.interface.port },
        ...request,
        headers: agentKeyHeader(access.key, secret),
      },
      who,
      appKey: key.id,
      approved: !!approved,
      secrets: [secret, ...saved.rows.map((other) => decrypt(dataKey, other.key))],
    },
  };
}
async function run(db: Db, dataKey: string, admission: Admission): Promise<Outcome> {
  const { outcome, dispatch } = admission;
  if (!dispatch) return outcome;
  let status = "unknown";
  let result: unknown;
  try {
    const target = await resolveAppTarget(dispatch.args);
    const delivery = await db.transaction(async (tx) => {
      // Owner edits take the exclusive policy lock, and removing the app deletes its keys. The shared
      // lock and row lock keep this agent's key, its Your Space key, the owner's leave to write
      // and the app through the handoff.
      await tx.execute(sql`select pg_advisory_xact_lock_shared(${AGENT_POLICY_LOCK})`);
      // A write the owner approved belongs to the agent, so it doesn't depend on which of the agent's
      // keys asked (spec 018, decision 22). A direct call needs the key it came with.
      const active = await tx.execute(sql`select p.writes from agent_app_key p join external_agent a on a.id=p.agent_id
        where p.id=${dispatch.appKey} and not a.disabled and (${dispatch.approved}
          or exists (select 1 from agent_key k where k.id=${dispatch.who.key} and k.agent_id=a.id and not k.revoked)) for share of p`);
      const say = active.rows.length ? verdict(String(active.rows[0]!.writes), dispatch.args.method as AppMethod) : "deny";
      if (say === "deny" || (say === "ask" && !dispatch.approved)) {
        await tx.execute(sql`update agent_request set status='stale' where id=${outcome.id} and status='dispatching'`);
        return;
      }
      // The sweep reports a claim older than a minute as unknown. Renewing the claim here means a
      // request the sweep already reported is not sent afterwards.
      const claimed = await tx.execute(sql`update agent_request set expires_at=now()+interval '1 minute'
        where id=${outcome.id} and status='dispatching' returning id`);
      if (!claimed.rows.length) return { lost: true as const };
      // Start the request under the lock, then release it before waiting for the app to answer.
      return { response: dispatchAppAction(dispatch.args, target).catch(() => null) };
    });
    if (!delivery) return { id: outcome.id, status: "stale" };
    if ("lost" in delivery) return { id: outcome.id, status: "unknown" };
    const response = await delivery.response;
    if (!response) throw new Error("App transport unavailable");
    if (response.status >= 200 && response.status < 300 && response.status !== 202) {
      // The app applied a write it answered this way, so the write succeeded even when its response
      // can't be passed on, and the agent has no reason to send it again.
      if (dispatch.args.method !== "GET") status = "succeeded";
      // The app's JSON response, unchanged, unless it is too large, isn't JSON or contains a key saved
      // for this app by any agent: at admission, so one cleared or replaced since is still caught, or
      // while the app answered.
      if (response.usable) {
        const saved = await db.$client.query("select key from agent_app_key where app_id=$1", [dispatch.args.installation.id]);
        result = passAgentResult(response.body, [...dispatch.secrets, ...saved.rows.map((row) => decrypt(dataKey, row.key))]);
        status = "succeeded";
      }
    } else if (response.status >= 400 && response.status < 500 && response.status !== 408) status = "refused";
  } catch {
    // The app didn't answer in time, or answered with something unusable.
  }
  // The agent gets the reply to a direct call in this answer, and no copy of it is kept (spec 018,
  // decision 19). The agent isn't connected when an approved write is sent, so that one reply is kept
  // for the owner's set time (decision 20).
  const keep = dispatch.approved && result !== undefined;
  const { replyHours } = await limits(db.$client);
  const sealed = keep ? encrypt(dataKey, JSON.stringify(result)) : null;
  await db.transaction(async (tx) => {
    // The reply is kept only while the agent still has access to the app. The row lock orders this
    // with a removal of the access: a removal that came first leaves no row and no reply is kept, and
    // one that comes after deletes the reply through the trigger.
    const access = sealed
      ? await tx.execute(sql`select 1 from agent_app_key where agent_id=${dispatch.who.agent} and app_id=${dispatch.args.installation.id} for share`)
      : { rows: [] };
    const reply = access.rows.length ? sealed : null;
    await tx.execute(sql`update agent_request set status=${status},reply=${reply},
      reply_until=case when ${reply}::text is null then null else now()+make_interval(hours => ${replyHours}) end
      where id=${outcome.id} and status='dispatching'`);
  });
  return { id: outcome.id, status, ...(result === undefined ? {} : { result }) };
}
/**
 * A call under the app's declared API path, sent with the key saved for this agent and app. Your Space
 * sends a write once and keeps no copy of its body.
 */
export async function callApp(db: Db, dataKey: string, verifier: string, raw: unknown) {
  const data = object(raw);
  const { method, path } = data;
  if (Object.keys(data).some((k) => !["installationId", "method", "path", "body"].includes(k)) ||
      !APP_METHODS.includes(method as AppMethod) || typeof path !== "string")
    invalid("An app call takes GET, POST, PATCH, PUT or DELETE, a path and, for a write, a JSON body.");
  const v: Call = { installationId: uuid(data.installationId), method: method as AppMethod, path, body: data.body };
  return run(db, dataKey, await transaction(db, async (c) => admit(c, await identity(c, verifier), v, dataKey)));
}
/**
 * The owner's answer to a write that asked. A denial ends the request. An approval sends the exact
 * request the agent made, once, if the agent's keys and the owner's answer for the app still admit it.
 */
export async function decide(db: Db, dataKey: string, owner: string, id: string, raw: unknown) {
  const body = object(raw);
  if (Object.keys(body).some((k) => k !== "approve") || typeof body.approve !== "boolean") invalid();
  const admission = await transaction(db, async (client): Promise<Admission> => {
    const row = (
      await client.query(
        `select r.id,r.status,r.input,r.app_id,r.app_key_id,r.key_id from agent_request r join external_agent a on a.id=r.agent_id
        where r.id=$1 and a.owner_id=$2 for update of r`,
        [id, owner],
      )
    ).rows[0];
    if (!row) forbidden();
    if (row.status !== "pending" || !row.input) conflict("This request is no longer waiting.");
    if (!body.approve) {
      await client.query("update agent_request set status='rejected',decision='denied',input=null where id=$1", [id]);
      return { outcome: { id, status: "rejected" } };
    }
    // The write belongs to the agent, so the key it was asked with may have been rotated since.
    const who = (
      await client.query(
        `select a.id as agent,a.owner_id as owner,r.key_id as key from agent_request r join external_agent a on a.id=r.agent_id
        where r.id=$1 and not a.disabled`,
        [id],
      )
    ).rows[0];
    if (!who) {
      await client.query("update agent_request set status='stale',input=null where id=$1", [id]);
      return { outcome: { id, status: "stale" } };
    }
    const asked = JSON.parse(decrypt(dataKey, row.input)) as Pick<Call, "method" | "path" | "body">;
    return admit(client, who, { installationId: row.app_id, ...asked }, dataKey, row);
  });
  return run(db, dataKey, admission);
}
