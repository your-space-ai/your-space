// The Google sign-in for synced knowledge bases (journey 014, "The Google sign-in"). The owner saves
// their own OAuth client and signs in with one Google account, which serves the whole installation.
//
// Google's own library, google-auth-library, builds the sign-in link, makes the PKCE verifier and
// challenge, exchanges the code and signs the request that reads the connected account. Your Space
// keeps the rest: the single-use state with its kind, the redirect address for each setup, and the
// secret and token, encrypted with the data key.
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { recordEvent } from "../actors.ts";
import type { Db } from "../db/client.ts";
import { googleConnection } from "../db/schema.ts";
import { log } from "../log.ts";
import { AppError } from "./service.ts";
import { decrypt, encrypt } from "./settings.ts";

/** The full Drive scope. A sync covers a folder the owner already has, which the narrower `drive.file` scope can't see. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

export interface GoogleEndpoints {
  /** Where the browser signs in. */
  auth: string;
  /** Where the server exchanges the code. */
  token: string;
  /** Drive's `about` method, which names the signed-in account with the Drive scope alone. */
  about: string;
}

/** Google's endpoints, or the stand-ins the browser tests set. Only the tests' own Compose file sets them. */
export function googleEndpoints(env: NodeJS.ProcessEnv = process.env): GoogleEndpoints {
  return {
    auth: env.YS_E2E_GOOGLE_AUTH || "https://accounts.google.com/o/oauth2/v2/auth",
    token: env.YS_E2E_GOOGLE_TOKEN || "https://oauth2.googleapis.com/token",
    about: env.YS_E2E_GOOGLE_ABOUT || "https://www.googleapis.com/drive/v3/about",
  };
}

/**
 * The address Google sends the owner back to, which the owner registers with their client. Google
 * refuses names under `.localhost` and accepts plain HTTP only on loopback addresses, so a local
 * install uses 127.0.0.1 on its port. The local setup's Caddy forwards that address to
 * `space.localhost` with the path and query kept, where the owner's session is. RFC 8252, section
 * 8.3, prefers the loopback IP to the name `localhost`.
 */
export function redirectUri(publicUrl: string): string {
  const url = new URL(publicUrl);
  if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname.endsWith(".localhost"))) url.hostname = "127.0.0.1";
  return `${url.origin}/api/google-drive/callback`;
}

/**
 * Where a sign-in was started. A web sign-in must return in the owner session that started it. A
 * native sign-in, started in the Mac app, returns in the system browser, which has no session, so it
 * finishes on the state and PKCE alone.
 */
export type SignInKind = "web" | "native";

interface Pending {
  kind: SignInKind;
  verifier: string;
  sessionId: string;
  actorId: string;
  clientSecretVersion: string;
  expiresAt: number;
}

const SIGN_IN_MS = 10 * 60_000;

/** Sign-ins under way, by their state. Each works once, within ten minutes, and is kept in memory only. */
export class SignIns {
  private readonly pending = new Map<string, Pending>();

  start(entry: Omit<Pending, "expiresAt">, now = Date.now()): string {
    for (const [state, held] of this.pending) if (held.expiresAt <= now) this.pending.delete(state);
    const state = randomBytes(24).toString("base64url");
    this.pending.set(state, { ...entry, expiresAt: now + SIGN_IN_MS });
    return state;
  }

  /** Ends every sign-in under way, as when the client they were started for is saved again or forgotten. */
  clear(): void {
    this.pending.clear();
  }

  /** The kind of the sign-in a state names, without using it up. Nothing in Google's answer chooses the kind. */
  kindOf(state: string, now = Date.now()): SignInKind | undefined {
    const entry = this.pending.get(state);
    return entry && entry.expiresAt > now ? entry.kind : undefined;
  }

  /**
   * Uses up the sign-in a state names. A web sign-in is given only to the session that started it,
   * and a state another session presents is left for its own session.
   */
  finish(state: string, sessionId: string | undefined, now = Date.now()): Pending | undefined {
    const entry = this.pending.get(state);
    if (!entry) return undefined;
    if (entry.kind === "web" && entry.sessionId !== sessionId) return undefined;
    this.pending.delete(state);
    return entry.expiresAt > now ? entry : undefined;
  }
}

const CLIENT_ID = /^[A-Za-z0-9._-]{8,200}$/;
const CLIENT_SECRET = /^[\x21-\x7e]{8,200}$/;

/** How a sign-in ended, which the Knowledge page turns into a sentence. */
export type SignInOutcome = "connected" | "expired" | "denied" | "refused" | "no_drive" | "no_account" | "unreadable" | "workers_unavailable";

export class GoogleDrive {
  private readonly signIns = new SignIns();
  private readonly redirect: string;
  private readonly db: Db;
  private readonly config: { publicUrl: string; dataKey: string };
  private readonly endpoints: GoogleEndpoints;

  constructor(db: Db, config: { publicUrl: string; dataKey: string }, endpoints: GoogleEndpoints = googleEndpoints()) {
    this.db = db;
    this.config = config;
    this.endpoints = endpoints;
    this.redirect = redirectUri(config.publicUrl);
  }

  /** The one connection. Only the row the unique column allows a save to write is ever read. */
  private async connection() {
    return (await this.db.select().from(googleConnection).where(eq(googleConnection.single, true)).limit(1))[0];
  }

  /** Whether the saved secret, and the token when there is one, can be read with the data key. */
  private readable(row: { clientSecret: string; token: string | null }): boolean {
    try {
      decrypt(this.config.dataKey, row.clientSecret);
      if (row.token) decrypt(this.config.dataKey, row.token);
      return true;
    } catch {
      return false;
    }
  }

  private client(clientId: string, clientSecret: string): OAuth2Client {
    return new OAuth2Client({
      clientId,
      clientSecret,
      redirectUri: this.redirect,
      endpoints: { oauth2AuthBaseUrl: this.endpoints.auth, oauth2TokenUrl: this.endpoints.token },
    });
  }

  /** What the Knowledge page shows. It never holds the secret or the token. */
  async status() {
    const row = await this.connection();
    // After the data key was lost and replaced, the saved secret and token can't be read. The page
    // then says so and asks for the client again, and doesn't show an account as connected.
    const unreadable = row ? !this.readable(row) : false;
    const connected = Boolean(row?.token) && !unreadable;
    return {
      redirectUri: this.redirect,
      clientId: row?.clientId ?? null,
      state: !row ? ("not_set_up" as const) : unreadable ? ("unreadable" as const) : connected ? ("connected" as const) : ("signed_out" as const),
      account: connected && row?.accountEmail ? { email: row.accountEmail, name: row.accountName } : null,
      connectedAt: connected ? (row?.connectedAt ?? null) : null,
    };
  }

  /**
   * Saves the owner's OAuth client. The secret is encrypted with the data key and never shown again.
   * A token belongs to its client, so the owner signs in again after any change.
   */
  async saveClient(input: Record<string, unknown>, actorId: string) {
    const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
    const clientSecret = typeof input.clientSecret === "string" ? input.clientSecret.trim() : "";
    if (!CLIENT_ID.test(clientId)) throw new AppError(400, "bad_client_id", "Paste the client ID of the OAuth client, like 1234-abcd.apps.googleusercontent.com.");
    if (!CLIENT_SECRET.test(clientSecret)) throw new AppError(400, "bad_client_secret", "Paste the client secret of the OAuth client.");
    const secret = encrypt(this.config.dataKey, clientSecret);
    await this.db.transaction(async (tx) => {
      const signedOut = { clientId, clientSecret: secret, token: null, accountEmail: null, accountName: null, connectedAt: null, updatedAt: new Date() };
      await tx.insert(googleConnection).values({ ...signedOut, createdBy: actorId }).onConflictDoUpdate({ target: googleConnection.single, set: signedOut });
      await recordEvent(tx, "google.client_saved", actorId, null);
      await this.beforeCredentialCommit?.();
    });
    // A sign-in under way was started for the client as it was, so it ends here.
    this.signIns.clear();
    log("info", "google.client_saved", {});
    return this.status();
  }

  /** The client and the token, for the remote the server creates in a knowledge base's rclone. Undefined until signed in. */
  async credentials(): Promise<{ clientId: string; clientSecret: string; token: string } | undefined> {
    const row = await this.connection();
    if (!row?.token) return undefined;
    try {
      return { clientId: row.clientId, clientSecret: decrypt(this.config.dataKey, row.clientSecret), token: decrypt(this.config.dataKey, row.token) };
    } catch {
      return undefined;
    }
  }

  /** Set once a new sign-in is saved, so each knowledge base's rclone takes the new token. */
  beforeCredentialCommit: (() => Promise<void>) | undefined;
  /** How many knowledge bases sync through this sign-in. */
  synced: (() => Promise<number>) | undefined;

  /** Forgets the client, the secret, the token and the account. Refused while a knowledge base syncs through them. */
  async forget(actorId: string): Promise<void> {
    if (((await this.synced?.()) ?? 0) > 0) throw new AppError(409, "in_use", "A knowledge base still syncs with Google Drive. Disconnect it first.");
    await this.db.transaction(async (tx) => {
      const removed = await tx.delete(googleConnection).returning({ id: googleConnection.id });
      if (removed.length) await recordEvent(tx, "google.removed", actorId, null);
    });
    this.signIns.clear();
    log("info", "google.removed", {});
  }

  /** Google's sign-in page for the owner's session. `native` is set by Your Space's own page in the Mac app. */
  async authorize(who: { sessionId: string; actorId: string }, native: boolean): Promise<{ url: string }> {
    const row = await this.connection();
    if (!row) throw new AppError(409, "not_set_up", "Save the OAuth client's ID and secret first.");
    const client = this.client(row.clientId, "");
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    const state = this.signIns.start({ kind: native ? "native" : "web", verifier: codeVerifier, sessionId: who.sessionId, actorId: who.actorId, clientSecretVersion: row.clientSecret });
    const url = client.generateAuthUrl({
      // Offline access makes Google give a refresh token, and asking for consent makes it give one again on a later sign-in.
      access_type: "offline",
      prompt: "consent",
      scope: [DRIVE_SCOPE],
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });
    return { url };
  }

  /** The kind of sign-in Google's answer belongs to, read from the state the server issued. */
  kindOf(query: Record<string, unknown>): SignInKind | undefined {
    return typeof query.state === "string" ? this.signIns.kindOf(query.state) : undefined;
  }

  /**
   * Google sent the owner back. The server exchanges the code with the PKCE verifier, reads which
   * account signed in, and keeps the token encrypted with the data key. `sessionId` is the session of
   * the returning browser, which a web sign-in needs and a native sign-in doesn't have.
   */
  async finishSignIn(query: Record<string, unknown>, sessionId: string | undefined): Promise<SignInOutcome> {
    const pending = this.signIns.finish(typeof query.state === "string" ? query.state : "", sessionId);
    if (!pending) return "expired";
    if (query.error !== undefined) return query.error === "access_denied" ? "denied" : "refused";
    const code = typeof query.code === "string" ? query.code : "";
    const row = await this.connection();
    // A client saved or forgotten since the sign-in started makes this the sign-in of a client that is gone.
    if (!row || !code || row.clientSecret !== pending.clientSecretVersion) return "expired";
    let clientSecret: string;
    try {
      clientSecret = decrypt(this.config.dataKey, row.clientSecret);
    } catch {
      return "unreadable";
    }
    const client = this.client(row.clientId, clientSecret);
    let token: string;
    let account: { email: string; name: string | null };
    try {
      const { tokens } = await client.getToken({ code, codeVerifier: pending.verifier });
      if (!tokens.access_token || !tokens.refresh_token) return "refused";
      // With granular consent the owner can leave Drive unticked on Google's screen.
      if (typeof tokens.scope === "string" && !tokens.scope.split(" ").includes(DRIVE_SCOPE)) return "no_drive";
      client.setCredentials(tokens);
    } catch (error) {
      // Google's own code names the problem, such as invalid_grant. It holds no secret.
      const response = (error as { response?: { status?: number; data?: { error?: unknown } } }).response;
      const reason = response?.data?.error;
      log("warn", "google.sign_in_refused", { status: response?.status, reason: typeof reason === "string" && /^[a-z_]{1,60}$/.test(reason) ? reason : "unknown" });
      return "refused";
    }
    // Reading the account is a second request, to Drive. It fails for other reasons than the sign-in,
    // such as the Drive API not being enabled in the owner's Google project, so it has its own answer.
    // Nothing is saved without it, because the page must show which account is connected.
    try {
      const tokens = client.credentials;
      const about = await client.request<{ user?: { emailAddress?: string; displayName?: string } }>({ url: `${this.endpoints.about}?fields=user(displayName,emailAddress)` });
      const email = about.data.user?.emailAddress?.trim();
      if (!email) {
        log("warn", "google.account_unread", { status: about.status });
        return "no_account";
      }
      account = { email, name: about.data.user?.displayName ?? null };
      // The token as rclone reads one, which is the JSON of Go's oauth2.Token with an expiry time.
      token = JSON.stringify({
        access_token: tokens.access_token,
        token_type: tokens.token_type ?? "Bearer",
        refresh_token: tokens.refresh_token,
        expiry: new Date(tokens.expiry_date ?? Date.now() + 3600_000).toISOString(),
      });
    } catch (error) {
      log("warn", "google.account_unread", { status: (error as { response?: { status?: number } }).response?.status });
      return "no_account";
    }
    // The token is kept only for the client it was signed in with. A client saved or forgotten during
    // the exchange leaves no row that matches, and then nothing is saved or recorded.
    const saved = await this.db.transaction(async (tx) => {
      const updated = await tx
        .update(googleConnection)
        .set({ token: encrypt(this.config.dataKey, token), accountEmail: account.email, accountName: account.name, connectedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(googleConnection.id, row.id), eq(googleConnection.clientId, row.clientId), eq(googleConnection.clientSecret, row.clientSecret)))
        .returning({ id: googleConnection.id });
      if (updated.length === 0) return false;
      await recordEvent(tx, "google.connected", pending.actorId, null);
      await this.beforeCredentialCommit?.();
      return true;
    }).catch((error: unknown) => {
      if (error instanceof AppError && error.code === "workers_unavailable") return "workers_unavailable" as const;
      throw error;
    });
    if (saved === "workers_unavailable") return saved;
    if (!saved) return "expired";
    log("info", "google.connected", { kind: pending.kind });
    return "connected";
  }
}
