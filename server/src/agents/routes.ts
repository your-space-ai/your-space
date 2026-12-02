import { Router, type Request, type Response, type NextFunction } from "express";
import type pg from "pg";
import type { Auth } from "../auth.ts";
import type { Db } from "../db/client.ts";
import { ownerFor } from "../apps/routes.ts";
import { AgentKitError } from "../apps/agent-kit.ts";
import {
  activity,
  AgencyError,
  dashboard,
  forbidden,
  hash,
  identity,
  invalid,
  object,
  setLimits,
  transaction,
  uuid,
  waitingCount,
} from "./store.ts";
import { createAgent, editAgent, manageKey, setAppKey } from "./owner.ts";
import { callApp, decide, discoverApps, requestOutcome } from "./call.ts";

function verifier(req: Request) {
  const value = req.get("Authorization");
  if (!value || !/^Bearer ysa_[A-Za-z0-9_-]{43}$/.test(value))
    throw new AgencyError(401, "invalid_credential", "A current agent key is required.");
  return hash(value.slice(7));
}
/** Marks a refusal as Your Space's own decision, in the JSON and in the first words of its message. */
const BY_YOUR_SPACE = { blockedBy: "your-space" };
const blocked = (reason: string) => "Your Space blocked this call. " + reason;
/** What each outcome that isn't a success tells the agent, and who stopped the call. */
const REFUSALS: Record<string, { message: string; blockedBy?: string }> = {
  denied: {
    ...BY_YOUR_SPACE,
    message: blocked("The owner hasn't given this agent that access to the app. Run `your-space agent apps` to see what this agent may do."),
  },
  stale: { ...BY_YOUR_SPACE, message: blocked("The owner changed this agent's access while the call was being sent, so it was not sent.") },
  refused: { blockedBy: "app", message: "Your Space sent the call and the app refused it." },
  rejected: { blockedBy: "owner", message: "The owner denied this write, so Your Space did not send it." },
  expired: { blockedBy: "owner", message: "The owner did not answer before this write expired, so Your Space did not send it." },
  pending: { message: "This write is waiting for the owner's approval. Read its outcome later with `your-space agent request` and this ID." },
  unknown: { message: "Your Space sent the call and the app gave no usable answer. A write may or may not have been made, so check in the app before sending it again." },
};
export function agentRoutes(auth: Auth, db: Db, dataKey: string) {
  const router = Router();
  // `forAgent` marks the routes an agent calls, whose refusals name Your Space. The owner's pages show
  // an owner route's message as it is.
  const route =
    (handler: (req: Request, res: Response) => Promise<void>, forAgent = false) =>
    async (req: Request, res: Response, next: NextFunction) => {
      res.set("Cache-Control", "no-store");
      try {
        await handler(req, res);
      } catch (err) {
        // A refusal by Your Space says so, so that an agent never takes it for a broken app or connection.
        // A stopped app is the one failure here that Your Space didn't choose.
        if (err instanceof AgencyError && (!forAgent || err.status === 503)) res.status(err.status).json({ error: err.code, message: err.message });
        else if (err instanceof AgencyError) res.status(err.status).json({ error: err.code, message: blocked(err.message), ...BY_YOUR_SPACE });
        else if (err instanceof AgentKitError)
          // The message names the rule the call broke, and nothing of the call or the app.
          res.status(400).json({ error: "invalid_input", message: blocked(err.message), ...BY_YOUR_SPACE });
        else next(err);
      }
    };
  const owner = async (req: Request) => {
    if (
      req.method !== "GET" &&
      (req.get("origin") !== new URL(auth.options.baseURL as string).origin || !req.is("application/json"))
    )
      forbidden();
    const who = await ownerFor(auth, db, req);
    if (who === "signed_out") throw new AgencyError(401, "signed_out", "Sign in to Your Space first.");
    if (who === "forbidden") forbidden();
    return who.actorId;
  };
  const ownerRoute = (handler: (c: pg.PoolClient, id: string, req: Request) => Promise<unknown>) =>
    route(async (req, res) => {
      const id = await owner(req);
      res.json(await transaction(db, (c) => handler(c, id, req)));
    });
  router.get(
    "/agents/dashboard",
    ownerRoute((c, id) => dashboard(c, id, dataKey)),
  );
  router.get(
    "/agents/waiting",
    // The count is a read on its own connection. The Agents link asks for it every few seconds, and it
    // must not take the policy lock or run the sweep that the owner's other routes do.
    route(async (req, res) => {
      res.json(await waitingCount(db.$client, await owner(req)));
    }),
  );
  router.put(
    "/agents/limits",
    ownerRoute((c, _id, r) => setLimits(c, object(r.body))),
  );
  router.get(
    "/agents/activity",
    ownerRoute((c, id, r) => activity(c, id, r.query.before === undefined ? undefined : uuid(r.query.before))),
  );
  router.post(
    "/agents",
    ownerRoute((c, id, r) => createAgent(c, id, object(r.body).name)),
  );
  router.patch(
    "/agents/:id",
    ownerRoute((c, id, r) => editAgent(c, id, uuid(r.params.id), object(r.body))),
  );
  router.post(
    "/agents/:id/keys",
    ownerRoute((c, id, r) => manageKey(c, id, uuid(r.params.id))),
  );
  router.post(
    "/agents/:id/keys/:keyId/rotate",
    ownerRoute((c, id, r) => manageKey(c, id, uuid(r.params.id), uuid(r.params.keyId))),
  );
  router.post(
    "/agents/:id/keys/:keyId/revoke",
    ownerRoute((c, id, r) => manageKey(c, id, uuid(r.params.id), uuid(r.params.keyId), true)),
  );
  router.put(
    "/agents/:id/apps/:installationId",
    ownerRoute((c, id, r) => setAppKey(c, id, uuid(r.params.id), uuid(r.params.installationId), object(r.body), dataKey)),
  );
  router.post(
    "/agents/requests/:id/decision",
    route(async (req, res) => {
      const id = await owner(req);
      res.json(await decide(db, dataKey, id, uuid(req.params.id), req.body));
    }),
  );
  router.get(
    "/agent/apps",
    route(async (r, res) => {
      const key = verifier(r);
      res.json(await transaction(db, async (c) => discoverApps(c, await identity(c, key))));
    }, true),
  );
  router.get(
    "/agent/requests/:id",
    route(async (r, res) => {
      const key = verifier(r);
      // A looked-up request that didn't succeed says who stopped it, as the call itself would have.
      const outcome = await requestOutcome(db, key, uuid(r.params.id), dataKey);
      res.json({ ...outcome, ...REFUSALS[outcome.status] });
    }, true),
  );
  router.post(
    "/agent/call",
    route(async (r, res) => {
      if (!r.is("application/json")) invalid();
      const outcome = await callApp(db, dataKey, verifier(r), r.body);
      const status = { pending: 202, denied: 403, refused: 422, stale: 409, unknown: 502 }[outcome.status] ?? 200;
      // A denied call has no request of its own to look up, so its ID is left out.
      const { id, ...denied } = outcome;
      const body = outcome.status === "denied" ? denied : outcome;
      res.status(status).json(status >= 400 ? { ...body, error: outcome.status, ...REFUSALS[outcome.status] } : { ...body, ...REFUSALS[outcome.status] });
    }, true),
  );
  return router;
}
