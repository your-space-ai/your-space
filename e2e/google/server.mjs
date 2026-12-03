// A stand-in for Google in the browser tests (journey 014). It answers for Google's token endpoint,
// where the server exchanges the code it gets back from a sign-in, and for Drive's `about` method,
// which names the signed-in account. The test's browser answers Google's sign-in page itself and
// returns the code `ok.<code_challenge>`, so this checks the PKCE verifier against it, as Google
// does, and the test client's secret. Every value here is synthetic.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

export const CLIENT_ID = "ys-e2e-client.apps.googleusercontent.com";
export const CLIENT_SECRET = "ys-e2e-client-secret";
export const ACCESS_TOKEN = "ya29.ys-e2e-access-token";
export const REFRESH_TOKEN = "1//ys-e2e-refresh-token";
const DRIVE = "https://www.googleapis.com/auth/drive";

const json = (res, status, body) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));

createServer(async (req, res) => {
  const url = new URL(req.url, "http://google");
  if (req.method === "GET" && url.pathname === "/about") {
    if (req.headers.authorization !== `Bearer ${ACCESS_TOKEN}`) return json(res, 401, { error: { message: "Unauthorized" } });
    return json(res, 200, { user: { emailAddress: "sam.rivera@example.com", displayName: "Sam Rivera" } });
  }
  if (req.method !== "POST" || url.pathname !== "/token") return res.writeHead(404).end();
  let text = "";
  for await (const chunk of req) text += chunk;
  const form = new URLSearchParams(text);
  if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) return json(res, 401, { error: "invalid_client", error_description: "Unauthorized" });
  if (form.get("grant_type") !== "authorization_code" || !form.get("redirect_uri")?.endsWith("/api/google-drive/callback")) return json(res, 400, { error: "invalid_request" });
  const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
  if (form.get("code") !== `ok.${challenge}`) return json(res, 400, { error: "invalid_grant", error_description: "Bad Request" });
  json(res, 200, { access_token: ACCESS_TOKEN, expires_in: 3599, refresh_token: REFRESH_TOKEN, scope: DRIVE, token_type: "Bearer" });
}).listen(8080);
