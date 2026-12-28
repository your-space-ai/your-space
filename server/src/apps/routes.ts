// The owner-only apps API (component I, FR-010, contracts/http-api.md).
import { and, eq } from "drizzle-orm";
import { Router, type NextFunction, type Request, type Response } from "express";
import { fromNodeHeaders } from "better-auth/node";
import { ensureHumanActor } from "../actors.ts";
import type { Auth } from "../auth.ts";
import type { Db } from "../db/client.ts";
import { member } from "../db/auth-schema.ts";
import { installation } from "../db/schema.ts";
import { safeReturn, type Handoffs } from "./gate.ts";
import { GoogleDrive, type SignInOutcome } from "./google-drive.ts";
import { KnowledgeSync } from "./knowledge-sync.ts";
import { KnowledgeBases } from "./knowledge.ts";
import { socketRcs } from "./rclone.ts";
import { AppError, type AppsService } from "./service.ts";

interface Owner {
  sessionId: string;
  actorId: string;
}

export async function ownerFor(auth: Auth, db: Db, req: Request): Promise<Owner | "signed_out" | "forbidden"> {
  const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!current) return "signed_out";
  const rows = await db
    .select({ id: member.id })
    .from(member)
    .innerJoin(installation, eq(member.organizationId, installation.workspaceId))
    .where(and(eq(installation.state,"claimed"), eq(member.userId, current.user.id), eq(member.role, "owner")))
    .limit(1);
  if (!rows[0]) return "forbidden";
  return { sessionId: current.session.id, actorId: await ensureHumanActor(db, current.user.id) };
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function blockedPage(url: string): string {
  const href = escapeHtml(url);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Open in its own tab</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;line-height:1.5">
<h1 style="font-size:1.3rem">This browser won't run the app here</h1>
<p>It blocks the app's cookies inside Your Space, so the app can't keep you signed in. It works in its own tab.</p>
<p><a href="${href}" target="_blank" rel="noopener" data-ys-own-tab>Open in its own tab</a></p></body></html>`;
}

/** What each end of a sign-in says to the owner. The Knowledge page says the same for a web sign-in. */
export const SIGN_IN_MESSAGE: Record<SignInOutcome, string> = {
  connected: "Google Drive is connected.",
  expired: "This sign-in has expired or was already used. Start it again from Your Space.",
  denied: "Google Drive wasn't connected, because access wasn't allowed on Google's page.",
  refused: "Google refused the sign-in. Check the client ID and secret, then start again from Your Space.",
  workers_unavailable: "Your Space could not stop the sync workers. Your previous Google connection is still in place. Start a fresh sign-in when the runtime is available.",
  no_drive: "Google Drive wasn't connected, because access to Drive wasn't ticked on Google's page.",
  no_account: "Google signed you in, but Drive didn't answer. Check that the Google Drive API is enabled in your Google project, then sign in again.",
  unreadable: "Your Space can't read the saved client secret. Save the client ID and secret again.",
};

/** The page the system browser shows after a sign-in started in the Mac app. It holds nothing from the sign-in. */
function signInPage(outcome: SignInOutcome): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Google Drive</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem" data-google="${outcome}">
<h1 style="font-size:1.25rem">${SIGN_IN_MESSAGE[outcome]}</h1>
<p>You can close this window and go back to Your Space.</p></body></html>`;
}

type Handler = (req: Request, res: Response, owner: Owner) => Promise<void>;

export function appRoutes(auth: Auth, db: Db, apps: AppsService, handoffs: Handoffs): Router {
  const router = Router();
  const publicOrigin = new URL(apps.config.publicUrl).origin;
  const knowledge = new KnowledgeBases(apps);
  const google = new GoogleDrive(db, apps.config, apps.config.google);
  // About once a minute for each synced knowledge base. The browser tests' Compose file shortens it.
  const interval = apps.config.syncIntervalMs ?? (Number(process.env.YS_E2E_SYNC_INTERVAL_S) > 0 ? Number(process.env.YS_E2E_SYNC_INTERVAL_S) * 1000 : 60_000);
  const sync = new KnowledgeSync(apps, google, apps.config.rclone ?? socketRcs(), interval);
  apps.sync = sync;
  knowledge.sync = sync;
  google.synced = () => sync.count();
  google.beforeCredentialCommit = () => sync.stopCredentialWorkers();

  const owner = (handler: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "no-store");
    try {
      const who = await ownerFor(auth, db, req);
      if (who === "signed_out") return void res.status(401).json({ error: "signed_out", message: "Sign in to Your Space first." });
      if (who === "forbidden") return void res.status(403).json({ error: "forbidden", message: "Only the owner can manage apps." });
      // Apps live under Your Space's host, so the browser sends the owner's session with a request
      // from an app's page too. A change counts only from Your Space's own pages, which browsers say
      // in the Origin header; a request without one is refused like any other.
      if (req.method !== "GET" && req.method !== "HEAD" && req.get("origin") !== publicOrigin) {
        return void res.status(403).json({ error: "forbidden", message: "Manage apps from Your Space itself." });
      }
      await handler(req, res, who);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.status).json({ error: error.code, message: error.message, details: error.details });
        return;
      }
      next(error);
    }
  };

  const name = (req: Request) => String(req.params.name);
  const body = (req: Request) => (req.body ?? {}) as Record<string, unknown>;

  router.get("/apps", owner(async (_req, res) => void res.json(await apps.list())));

  // An app is reviewed from its kit's link at POST /api/kits/preview (repositories/kits.ts), which
  // reads public GitHub, and a private kit or Compose file through the GitHub connection (journey 015).

  router.post(
    "/apps",
    owner(async (req, res, who) => {
      const { previewId, settings, reuseData, publish } = body(req);
      if (typeof previewId !== "string") throw new AppError(400, "preview_required", "Review the app before installing it.");
      if (settings !== undefined && (typeof settings !== "object" || settings === null || Array.isArray(settings))) {
        throw new AppError(400, "invalid_setting", "Settings must be names with text values.");
      }
      const values = (settings ?? {}) as Record<string, unknown>;
      for (const [key, value] of Object.entries(values)) {
        if (typeof value !== "string") throw new AppError(400, "invalid_setting", `${key} must be text.`);
      }
      const { name, jobId } = await apps.install(previewId, values as Record<string, string>, reuseData === true, who.actorId, publish ?? null);
      res.status(202).json({ name, jobId });
    }),
  );

  router.get("/apps/:name", owner(async (req, res) => void res.json(await apps.detail(name(req)))));
  router.get(
    "/apps/:name/logs",
    owner(async (req, res) => void res.json({ lines: await apps.logs(name(req), String(req.query.service ?? "")) })),
  );
  router.post("/apps/:name/start", owner(async (req, res) => void res.status(202).json(await apps.start(name(req)))));
  router.put(
    "/apps/:name/settings",
    owner(async (req, res, who) => {
      const values = body(req).values as Record<string, string | null> | undefined;
      if (!values || typeof values !== "object") throw new AppError(400, "values_required", "Send the settings to change.");
      res.status(202).json(await apps.updateSettings(name(req), values, who.actorId));
    }),
  );
  router.put(
    "/apps/:name/limits",
    owner(async (req, res, who) => {
      const limits = body(req).limits as Record<string, { memory?: number; cpus?: number }> | undefined;
      if (!limits || typeof limits !== "object") throw new AppError(400, "limits_required", "Send the limits to change.");
      res.status(202).json(await apps.updateLimits(name(req), limits, who.actorId));
    }),
  );
  router.put(
    "/apps/:name/publish",
    owner(async (req, res, who) => {
      const { publish } = body(req);
      if (publish === undefined) throw new AppError(400, "publish_required", "Send how to publish the app, or null to stop publishing it.");
      res.status(202).json(await apps.updatePublish(name(req), publish, who.actorId));
    }),
  );
  router.put(
    "/apps/:name/knowledge",
    owner(async (req, res, who) => {
      const { bases } = body(req);
      if (bases === undefined) throw new AppError(400, "knowledge_required", "Send the knowledge bases to give the app, as a list of their names.");
      res.status(202).json(await apps.updateKnowledge(name(req), bases, who.actorId));
    }),
  );
  router.post(
    "/apps/:name/outbound",
    owner(async (req, res, who) => {
      const host = body(req).host;
      if (typeof host !== "string") throw new AppError(400, "host_required", "Send the host to approve.");
      res.status(202).json(await apps.approve(name(req), host, who.actorId));
    }),
  );
  router.delete(
    "/apps/:name/outbound/:host",
    owner(async (req, res, who) => void res.status(202).json(await apps.removeOutbound(name(req), String(req.params.host), who.actorId))),
  );
  router.post(
    "/apps/:name/requests/:id/approve",
    owner(async (req, res, who) => void res.status(202).json(await apps.approveRequest(name(req), String(req.params.id), who.actorId))),
  );
  router.post(
    "/apps/:name/requests/:id/dismiss",
    owner(async (req, res, who) => {
      await apps.dismissRequest(name(req), String(req.params.id), who.actorId);
      res.status(204).end();
    }),
  );
  router.post("/apps/:name/remove", owner(async (req, res, who) => void res.status(202).json(await apps.remove(name(req), who.actorId))));
  router.delete(
    "/apps/:name/data",
    owner(async (req, res, who) => {
      await apps.deleteData(name(req), String(body(req).confirm ?? ""), who.actorId);
      res.status(204).end();
    }),
  );
  router.get("/jobs/:id", owner(async (req, res) => void res.json(await apps.job(String(req.params.id)))));

  // Knowledge bases (journey 014) are Your Space's own folders of files.
  router.get("/knowledge", owner(async (_req, res) => void res.json(await knowledge.list())));
  router.post(
    "/knowledge",
    owner(async (req, res, who) => {
      const { name: kb, title } = body(req);
      res.status(201).json(await knowledge.create({ name: kb, title }, who.actorId));
    }),
  );
  // A knowledge base's sync with a Drive folder. What a sync does is rclone's own behaviour.
  const done = (work: (req: Request, who: Owner) => Promise<void>) =>
    owner(async (req, res, who) => {
      await work(req, who);
      res.status(204).end();
    });
  router.put("/knowledge/:name/sync", done((req, who) => sync.connect(name(req), body(req).folder, who.actorId)));
  router.delete("/knowledge/:name/sync", done((req, who) => sync.disconnect(name(req), who.actorId)));
  router.post("/knowledge/:name/sync", done((req, who) => sync.request(name(req), body(req).resync === true, who.actorId)));
  router.patch("/knowledge/:name", owner(async (req, res, who) => void res.json(await knowledge.retitle(name(req), body(req).title, who.actorId))));
  router.delete("/knowledge/:name", owner(async (req, res, who) => void res.json(await knowledge.delete(name(req), body(req).confirm, body(req).deletionTag, who.actorId))));

  // The Google sign-in for synced knowledge bases (journey 014).
  router.get("/google-drive", owner(async (_req, res) => void res.json(await google.status())));
  router.put("/google-drive", owner(async (req, res, who) => void res.json(await sync.serialize(() => google.saveClient(body(req), who.actorId)))));
  router.delete(
    "/google-drive",
    owner(async (_req, res, who) => {
      await sync.serialize(() => google.forget(who.actorId));
      res.status(204).end();
    }),
  );
  router.post("/google-drive/authorize", owner(async (req, res, who) => void res.json(await google.authorize(who, body(req).native === true))));
  // Google sends the owner's browser back here. A web sign-in must come back in the session that
  // started it, and answers with a redirect to the Knowledge page. A native sign-in, started in the
  // Mac app, comes back in the system browser, which has no session, and answers with a short page.
  router.get("/google-drive/callback", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    res.set("Referrer-Policy", "no-referrer");
    try {
      const query = req.query as Record<string, unknown>;
      if (google.kindOf(query) === "native") return void res.type("html").send(signInPage(await sync.serialize(() => google.finishSignIn(query, undefined))));
      const who = await ownerFor(auth, db, req);
      if (who === "forbidden") return void res.status(403).type("text").send("Only the owner can connect Google Drive.");
      // A state that names no sign-in under way, in a browser with no session, is most likely a
      // native sign-in opened a second time, so it gets the short page and not Your Space's sign-in.
      if (who === "signed_out" && google.kindOf(query) === undefined) return void res.type("html").send(signInPage("expired"));
      const outcome = who === "signed_out" ? "expired" : await sync.serialize(() => google.finishSignIn(query, who.sessionId));
      res.redirect(302, `${apps.config.publicUrl}/knowledge?google=${outcome}`);
    } catch (error) {
      next(error);
    }
  });
  router.get("/engine", owner(async (_req, res) => void res.json(await apps.engine())));

  // Opening an app: a one-time code takes the owner's signed-in session to the app's own origin,
  // where the gate turns it into a pass. A browser follows this from the pane, so answers are
  // redirects and short pages rather than JSON.
  router.get("/apps/:name/open", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const who = await ownerFor(auth, db, req);
      if (who === "signed_out") return void res.redirect(302, `${apps.config.publicUrl}/`);
      if (who === "forbidden") return void res.status(403).type("text").send("Only the owner can open apps.");
      if (!(await apps.isInstalled(name(req)))) return void res.status(404).type("text").send("There is no app with that name.");
      const back = safeReturn(req.query.return);
      const origin = apps.address(name(req)).origin;
      // Only a pane can loop: browsers say so with Sec-Fetch-Dest, and an app's own tab always proceeds.
      if (req.get("sec-fetch-dest") === "iframe" && handoffs.looping(name(req), who.sessionId)) {
        // In a pane whose cookies the browser blocks, every request starts over. Its own tab works.
        res.status(200).type("html").send(blockedPage(`${origin}${back}`));
        return;
      }
      const code = handoffs.issue(name(req), who.sessionId);
      res.set("Referrer-Policy", "no-referrer");
      res.redirect(302, `${origin}/__ys/handoff?code=${code}&return=${encodeURIComponent(back)}`);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
