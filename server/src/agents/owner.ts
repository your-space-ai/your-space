import { randomBytes } from "node:crypto";
import type pg from "pg";
import { decrypt, encrypt } from "../apps/settings.ts";
import { AgencyError, forbidden, hash, installation, invalid, owned } from "./store.ts";

function name(input: unknown) {
  if (typeof input !== "string" || !input.trim() || input.trim().length > 80)
    invalid("Enter a name of up to 80 characters.");
  return input.trim();
}
export async function createAgent(client: pg.PoolClient, owner: string, input: unknown) {
  const label = name(input);
  const result = await client.query(
    `with new_actor as (insert into actor(kind) values ('agent') returning id)
    insert into external_agent(id,owner_id,workspace_id,name)
    select new_actor.id,$1,i.workspace_id,$2 from new_actor cross join installation i where i.state='claimed' returning id,name,disabled`,
    [owner, label],
  );
  if (!result.rowCount) forbidden();
  return result.rows[0];
}
export async function editAgent(client: pg.PoolClient, owner: string, id: string, body: Record<string, unknown>) {
  await owned(client, id, owner);
  if (body.disabled === true) {
    await client.query("update external_agent set disabled=true where id=$1", [id]);
    await client.query("update agent_key set revoked=true where agent_id=$1", [id]);
    // A disabled agent can't be enabled again, so its app keys go with it.
    await client.query("delete from agent_app_key where agent_id=$1", [id]);
  } else await client.query("update external_agent set name=$2 where id=$1", [id, name(body.name)]);
  return { id };
}
export async function manageKey(client: pg.PoolClient, owner: string, id: string, oldId?: string, revokeOnly = false) {
  await owned(client, id, owner);
  if (oldId) {
    const changed = await client.query(
      "update agent_key set revoked=true where agent_id=$1 and id=$2 and not revoked",
      [id, oldId],
    );
    if (!changed.rowCount) throw new AgencyError(409, "conflict", "The record changed. Refresh and try again.");
    if (revokeOnly) return { id: oldId };
  }
  const key = "ysa_" + randomBytes(32).toString("base64url");
  const result = await client.query("insert into agent_key(agent_id,verifier) values($1,$2) returning id", [
    id,
    hash(key),
  ]);
  return { id: result.rows[0].id, key };
}
/**
 * Saves, replaces or clears the app API key one agent uses for one installed app (spec 018), and sets
 * whether the agent may write there. A replacement gets a new ID, so a call admitted with the
 * old key isn't sent and its receipts stop being readable; saving the key already stored writes
 * nothing. `key: null` withdraws access. A new key starts read only, and a replacement keeps the
 * setting of the key it replaces, unless `writes` says otherwise.
 */
export async function setAppKey(
  client: pg.PoolClient,
  owner: string,
  id: string,
  appId: string,
  body: Record<string, unknown>,
  dataKey: string,
) {
  await owned(client, id, owner);
  if (Object.keys(body).some((k) => k !== "key" && k !== "writes") || !Object.keys(body).length) invalid();
  const { writes } = body;
  if (writes !== undefined && !["none", "ask", "ask_delete", "allow"].includes(writes as string))
    invalid("Choose what this agent may do in the app.");
  // A write waiting for the owner isn't sent once the answer becomes Read only. The database drops
  // the ones whose access is removed (the agent_app_key_gone trigger). A replaced key drops none.
  const dropWaiting = () =>
    client.query("update agent_request set status='stale',input=null where status='pending' and agent_id=$1 and app_id=$2", [id, appId]);
  // Clearing needs nothing of the app: a key is removable whatever its app offers now.
  if (body.key === null) {
    if (writes !== undefined) invalid();
    await client.query("delete from agent_app_key where agent_id=$1 and app_id=$2", [id, appId]);
    return { access: false };
  }
  const { access } = await installation(client, appId);
  if (!access)
    invalid("This app's kit is in a format that no longer gives agent access. Install the app again from a kit that names api and key.");
  const stored = (await client.query("select key from agent_app_key where agent_id=$1 and app_id=$2", [id, appId])).rows[0];
  if (body.key === undefined) {
    if (!stored) invalid("Save the app's API key first.");
    await client.query("update agent_app_key set writes=$3 where agent_id=$1 and app_id=$2", [id, appId, writes]);
    if (writes === "none") await dropWaiting();
    return { access: true };
  }
  if (typeof body.key !== "string" || !/^[\x21-\x7e]{1,4096}$/.test(body.key))
    invalid("Enter the app's API key, up to 4096 characters with no spaces.");
  let same = false;
  try {
    same = !!stored && decrypt(dataKey, stored.key) === body.key;
  } catch {
    // A stored key no data key here reads is replaced.
  }
  if (!same)
    await client.query(
      `insert into agent_app_key(agent_id,app_id,key) values ($1,$2,$3)
      on conflict(agent_id,app_id) do update set id=gen_random_uuid(),key=excluded.key`,
      [id, appId, encrypt(dataKey, body.key)],
    );
  if (writes !== undefined)
    await client.query("update agent_app_key set writes=$3 where agent_id=$1 and app_id=$2", [id, appId, writes]);
  if (writes === "none") await dropWaiting();
  return { access: true };
}
