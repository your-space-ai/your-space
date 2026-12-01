import type pg from "pg";
import { sql } from "drizzle-orm";
import { sampleDenial } from "./denials.ts";
import type { Db } from "../db/client.ts";
import { decrypt, encrypt } from "../apps/settings.ts";
import { APP_METHODS, agentKeyHeader, passAgentResult, renderAppCall, storedAgentAccess, type AppMethod } from "../apps/agent-kit.ts";
import { dispatchAppAction, resolveAppTarget } from "./transport.ts";
import { AGENT_POLICY_LOCK, AgencyError, forbidden, identity, installation, invalid, object, transaction, uuid } from "./store.ts";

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
/** A request's outcome, for the agent that made it, while the app key it was sent with is still the one saved. */
export async function requestOutcome(db: Db, verifier: string, id: string, dataKey: string): Promise<Outcome> {
  return transaction(db, async (client) => {
    const who = await identity(client, verifier);
    const row = (await client.query("select * from agent_request where id=$1 and agent_id=$2", [id, who.agent])).rows[0];
    if (!row) forbidden();
    const current = await appAccess(client, who, row.app_id);
    if (!current || current.key.id !== row.app_key_id) forbidden();
    return { id: row.id, status: row.status, ...(row.result ? { result: JSON.parse(decrypt(dataKey, row.result)) } : {}) };
  });
}
interface Admission {
  outcome: Outcome;
  dispatch?: {
    args: Parameters<typeof dispatchAppAction>[0];
    who: Who;
    appKey: string;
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
async function admit(client: pg.PoolClient, who: Who, v: Call, dataKey: string): Promise<Admission> {
  let current;
  try {
    current = await appAccess(client, who, v.installationId);
  } catch (error) {
    if (!(error instanceof AgencyError) || error.status !== 403) throw error;
  }
  // Anything but a GET is a write, which the owner allows per agent and app. A denied attempt is
  // recorded before its path is checked, so only its method is kept.
  if (!current || (v.method !== "GET" && current.key.writes !== "allow"))
    return { outcome: { id: await sampleDenial(client, who, v.installationId, v.method), status: "denied" } };
  const { row, access, key } = current;
  if (row.state !== "running") throw new AgencyError(503, "app_unavailable", "The app is not running, so Your Space did not send the call.");
  const request = renderAppCall(access.api, v.method, v.path, v.body);
  const secret = decrypt(dataKey, key.key);
  // A key another agent has for this app may be cleared while the app answers and still be valid there.
  const saved = await client.query("select key from agent_app_key where app_id=$1", [row.id]);
  // Activity records the method and path, without the query.
  const result = await client.query(
    `insert into agent_request(agent_id,key_id,app_id,app_key_id,route,status,expires_at)
    values ($1,$2,$3,$4,$5,'dispatching',now()+interval '1 minute') returning id`,
    [who.agent, who.key, row.id, key.id, request.method + " " + request.path.split("?", 1)[0]],
  );
  return {
    outcome: { id: result.rows[0].id, status: "dispatching" },
    dispatch: {
      args: {
        installation: { id: row.id, name: row.name, interfaceService: row.interface.service, interfacePort: row.interface.port },
        ...request,
        headers: agentKeyHeader(access.key, secret),
      },
      who,
      appKey: key.id,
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
      const active = await tx.execute(sql`select 1 from agent_app_key p
        join external_agent a on a.id=p.agent_id join agent_key k on k.agent_id=a.id
        where p.id=${dispatch.appKey} and k.id=${dispatch.who.key} and not k.revoked and not a.disabled
          and (${dispatch.args.method === "GET"} or p.writes='allow') for share of p`);
      if (!active.rows.length) {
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
  const stored = result === undefined ? null : encrypt(dataKey, JSON.stringify(result));
  await db.$client.query("update agent_request set status=$1,result=$2 where id=$3 and status='dispatching'", [
    status,
    stored,
    outcome.id,
  ]);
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
