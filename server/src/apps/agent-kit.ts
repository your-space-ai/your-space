// The declaration lives in the pinned installation kit: the path of the app's API that an agent may call,
// and the header the app's API key is sent in. The owner saves one key per agent and app (spec 018).
// Only this module turns an agent's call into an upstream request and checks what the app returns.
// A write's body passes to the app as it is. The app checks it, and only its size is limited here.
// The app's JSON response reaches the agent unchanged (decision 2026-11-24).
export interface KeyPlacement {
  header: string;
  scheme?: "Bearer";
}
export interface AgentAccess {
  api: string;
  key: KeyPlacement;
}
/** The largest app result, in bytes of JSON, that an agent gets; the transport stops reading past it. */
export const AGENT_RESULT_LIMIT = 256 * 1024;
/** The largest body, in bytes of JSON, that a write sends to the app. */
export const AGENT_BODY_LIMIT = 32 * 1024;
/** The methods an agent's call may use. A GET reads, and each of the others is a write. */
export const APP_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type AppMethod = (typeof APP_METHODS)[number];
export interface AppCall {
  method: AppMethod;
  path: string;
  /** A write's body, as JSON text. */
  body?: string;
}
export class AgentKitError extends Error {}
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new AgentKitError(message);
}
const FORM =
  "agentAccess takes api, the path of the app's API that an agent may call, and key, the header the app's API key is sent in, such as key: {header: Authorization, scheme: Bearer}.";
/** What a kit declared for route-based access, removed on 2026-11-29. */
const REMOVED = ["roles", "routes", "credential", "credentials"];
function mapping(value: unknown): Record<string, unknown> {
  check(
    value && typeof value === "object" && [null, Object.prototype].includes(Object.getPrototypeOf(value)),
    FORM,
  );
  return value as Record<string, unknown>;
}
function parseKey(value: unknown): KeyPlacement {
  const key = mapping(value);
  check(Object.keys(key).every((k) => k === "header" || k === "scheme") && typeof key.header === "string", FORM);
  // ASCII before folding case: some other letters, such as the Kelvin sign, lower-case to ASCII ones.
  const name = /^[A-Za-z-]+$/.test(key.header) ? key.header.toLowerCase() : "";
  check(
    name === "authorization"
      ? key.scheme === "Bearer"
      : ["x-api-key", "api-key", "secretkey"].includes(name) && key.scheme === undefined,
    "The key header is Authorization with scheme: Bearer, or X-API-Key, API-Key or SecretKey with no scheme.",
  );
  return { header: key.header, ...(name === "authorization" ? { scheme: "Bearer" as const } : {}) };
}
/** An API root is a literal origin-relative path. Normalize a trailing slash for discovery. */
function apiRoot(value: unknown): string {
  check(typeof value === "string" && value.startsWith("/") && value.length <= 256, "Expected an API path starting with /.");
  const parts = value.slice(1).split("/");
  if (parts.at(-1) === "") parts.pop();
  check(parts.every((part) => /^[A-Za-z0-9._~!$&'()*+,=:@-]+$/.test(part) && part !== "." && part !== ".."),
    "Expected a literal API path.");
  return "/" + parts.join("/");
}

/**
 * The upstream request for an agent's call. Each decoded path segment is checked before the encoded
 * path goes to the installed interface. A GET takes no body, and a write's body is optional.
 */
export function renderAppCall(api: string, method: unknown, raw: unknown, json?: unknown): AppCall {
  check(APP_METHODS.includes(method as AppMethod), "The method is GET, POST, PATCH, PUT or DELETE.");
  let body: string | undefined;
  if (json !== undefined) {
    check(method !== "GET", "A GET takes no body.");
    try {
      body = JSON.stringify(json);
    } catch {
      // A cycle or a BigInt isn't JSON.
    }
    check(typeof body === "string", "The body must be JSON.");
    check(Buffer.byteLength(body) <= AGENT_BODY_LIMIT, "The body is larger than 32 KiB.");
  }
  check(typeof raw === "string", "Expected an API path.");
  check(raw.startsWith("/") && raw.length <= 2048 && !/[#\x00-\x1f\x7f]/.test(raw), "Expected a bounded API path.");
  const mark = raw.indexOf("?");
  const path = mark < 0 ? raw : raw.slice(0, mark);
  check(/^(?:[/A-Za-z0-9._~!$&'()*+,=:@-]|%[\da-fA-F]{2})+$/.test(path), "Invalid path character or escape.");
  const parts = path.slice(1).split("/");
  if (parts.at(-1) === "") parts.pop();
  const decoded = parts.map((part) => {
    // API roots and path delimiters are ASCII. Compare octets without interpreting the app's text encoding.
    const text = part.replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    check(text.length && text !== "." && text !== ".." && !/[/\\%;\0]/.test(text), "Invalid path segment.");
    return text;
  });
  const root = api === "/" ? [] : api.slice(1).split("/");
  check(root.every((part, i) => part === decoded[i]), "The path is outside the app API.");
  // URLSearchParams drops one leading "?", the delimiter; a second one belongs to the first name.
  const query = mark < 0 ? "" : new URLSearchParams(raw.slice(mark)).toString();
  return { method: method as AppMethod, path: query ? path + "?" + query : path, ...(body === undefined ? {} : { body }) };
}

export function parseAgentAccess(value: unknown): AgentAccess {
  const declared = mapping(value);
  check(
    !REMOVED.some((name) => Object.hasOwn(declared, name)),
    "Agent access through roles, routes and named credentials is no longer supported. " + FORM,
  );
  check(Object.keys(declared).every((k) => k === "api" || k === "key") && Object.hasOwn(declared, "api") && Object.hasOwn(declared, "key"), FORM);
  return { api: apiRoot(declared.api), key: parseKey(declared.key) };
}
/** A stored kit's declaration, or nothing for one stored in the route-based form: its app has no agent access. */
export function storedAgentAccess(value: unknown): AgentAccess | undefined {
  try {
    return parseAgentAccess(value);
  } catch {
    return undefined;
  }
}
export function agentKeyHeader(placement: KeyPlacement, secret: string): Record<string, string> {
  check(typeof secret === "string" && /^[\x21-\x7e]{1,4096}$/.test(secret), "Invalid app key.");
  const { header, scheme } = placement;
  return { [header]: scheme ? scheme + " " + secret : secret };
}
const JSON_ESCAPE = /\\(?:u([\da-fA-F]{4})|(["\\/bfnrt]))/g;
const ESCAPED: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
/**
 * A JSON writer doubles the backslashes of each escape it nests, so undoing the escapes of a result
 * within AGENT_RESULT_LIMIT takes at most log2(AGENT_RESULT_LIMIT) = 18 passes. A result that still
 * changes after this many was escaped some other way, such as \ for each backslash, and is
 * refused, so a crafted one can't make the check run a pass per character.
 */
const ESCAPE_PASSES = 32;
/** Undoes one level of JSON string escaping wherever it appears in the text. */
function unescapeJson(text: string): string {
  return text.replace(JSON_ESCAPE, (_, hex: string | undefined, char: string) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : (ESCAPED[char] ?? char),
  );
}
/**
 * The app's response, for the agent, as it came: any JSON the app returns, of at most
 * AGENT_RESULT_LIMIT bytes, and never one that contains an app key.
 */
export function passAgentResult(data: unknown, secrets: readonly string[]): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(data);
  } catch {
    // A cycle or a BigInt isn't JSON.
  }
  check(typeof text === "string", "Unsupported app result.");
  check(Buffer.byteLength(text) <= AGENT_RESULT_LIMIT, "App result is too large.");
  // Upstreams can echo a token anywhere: in a value or a key, in a diagnostic string, or in JSON
  // encoded as text, with any of JSON's escapes. Each pass undoes one level of escaping, so a secret
  // escaped as text inside text shows once the passes reach its level.
  let view = text;
  for (let pass = 0; ; pass++) {
    check(!secrets.some((secret) => secret && view.includes(secret)), "Unsafe app result.");
    const next = unescapeJson(view);
    if (next === view) break;
    check(pass < ESCAPE_PASSES, "Unsafe app result.");
    view = next;
  }
  // What the agent gets is exactly the JSON that was checked.
  return JSON.parse(text);
}
