import { describe, expect, it } from "vitest";
import { parseKit, KitError } from "../src/apps/kits.ts";
import { AGENT_BODY_LIMIT, AGENT_RESULT_LIMIT, agentKeyHeader, passAgentResult, renderAppCall, storedAgentAccess } from "../src/apps/agent-kit.ts";

const key = { header: "Authorization", scheme: "Bearer" };
const parse = (agentAccess: unknown) => parseKit(JSON.stringify({ kit: 2, agentAccess }));

describe("a kit's agent access", () => {
  it("names the API path and where the app's key is sent, and nothing else", () => {
    expect(parse({ api: "/rest/", key }).agentAccess).toEqual({ api: "/rest", key });
    expect(parse({ api: "/", key: { header: "X-API-Key" } }).agentAccess).toEqual({ api: "/", key: { header: "X-API-Key" } });
    expect(parse({ api: "/", key: { header: "x-Api-Key" } }).agentAccess).toEqual({ api: "/", key: { header: "x-Api-Key" } });
    expect(parseKit("kit: 1\n").agentAccess).toBeUndefined();
    expect(() => parseKit(JSON.stringify({ kit: 1, agentAccess: { api: "/", key } }))).toThrow(KitError);
    expect(() => parseKit("kit: 2\n")).toThrow(KitError);
    for (const api of ["https://example.test", "/rest//", "/rest/../other", "/rest?q=x", "/rest/%61", 7])
      expect(() => parse({ api, key }), String(api)).toThrow(KitError);
    for (const declared of [
      { api: "/rest" },
      { key },
      { api: "/rest", key, vetted: true },
      { api: "/rest", key: { header: "Host" } },
      { api: "/rest", key: { header: "Cookie" } },
      // The Kelvin sign lower-cases to k, and isn't a header name.
      { api: "/rest", key: { header: "X-API-\u212Aey" } },
      { api: "/rest", key: { header: "Authorization" } },
      { api: "/rest", key: { header: "Authorization", scheme: "Basic" } },
      { api: "/rest", key: { header: "X-API-Key", scheme: "Bearer" } },
      { api: "/rest", key: { header: "X-API-Key", name: "records" } },
      { api: "/rest", key: "Authorization" },
      [],
    ])
      expect(() => parse(declared), JSON.stringify(declared)).toThrow(KitError);
  });

  it("refuses roles, routes and named credentials, naming the form to use", () => {
    const inject = { location: "header", name: "Authorization", scheme: "Bearer" };
    const routes = { list: { method: "GET", path: "/items", effect: "read" } };
    const roles = { reader: { title: "Reader", routes: ["list"] } };
    for (const declared of [
      { credential: { binding: "service", inject }, roles, routes },
      { credentials: { records: { inject }, setup: { inject } }, roles, routes },
      { api: "/rest", credentials: { records: { inject } } },
      { api: "/rest", credential: { binding: "service", inject } },
      { api: "/rest", key, roles: {} },
      { api: "/rest", key, routes: {} },
    ]) {
      expect(() => parse(declared), JSON.stringify(declared)).toThrow(
        /roles, routes and named credentials is no longer supported\. agentAccess takes api, .* and key, .*key: \{header: Authorization, scheme: Bearer\}/,
      );
      expect(storedAgentAccess(declared)).toBeUndefined();
    }
    expect(storedAgentAccess({ api: "/rest", key })).toEqual({ api: "/rest", key });
  });

  it("sends the key in the declared header", () => {
    expect(agentKeyHeader({ header: "Authorization", scheme: "Bearer" }, "synthetic")).toEqual({ Authorization: "Bearer synthetic" });
    expect(agentKeyHeader({ header: "X-API-Key" }, "synthetic")).toEqual({ "X-API-Key": "synthetic" });
    for (const value of ["", "two words", "line\nbreak", "x".repeat(4097)])
      expect(() => agentKeyHeader({ header: "X-API-Key" }, value)).toThrow("Invalid app key");
  });

  it("checks decoded whole segments and preserves a query's repeated names", () => {
    expect(renderAppCall("/api", "GET", "/%61pi/people/?q=a%20b&q=c")).toEqual({ method: "GET", path: "/%61pi/people/?q=a+b&q=c" });
    expect(renderAppCall("/", "GET", "/").path).toBe("/");
    // Only the first ? is the delimiter.
    expect(renderAppCall("/items", "GET", "/items??tag=blue&tag=red").path).toBe("/items?%3Ftag=blue&tag=red");
    expect(renderAppCall("/items", "GET", "/items?").path).toBe("/items");
    expect(renderAppCall("/items", "GET", "/items/caf%E9").path).toBe("/items/caf%E9");
    for (const path of ["/apix", "/API", "//other", "/api//people", "/api/..", "/api/a%2Fb", "/api/%2e%2e", "/api/%25", "/api/a;b", "/api/%", "api", "/api/" + "x".repeat(2048)])
      expect(() => renderAppCall("/api", "GET", path), path).toThrow();
    expect(() => renderAppCall("/api", "GET", 7)).toThrow();
  });

  it("takes a write's JSON body as it is, up to 32 KiB, and none for a GET", () => {
    const body = { name: { firstName: "Ada" }, companyId: null, tags: ["x"] };
    for (const method of ["POST", "PATCH", "PUT", "DELETE"])
      expect(renderAppCall("/api", method, "/api/people?depth=1", body)).toEqual({ method, path: "/api/people?depth=1", body: JSON.stringify(body) });
    expect(renderAppCall("/api", "DELETE", "/api/people/1")).toEqual({ method: "DELETE", path: "/api/people/1" });
    expect(renderAppCall("/api", "POST", "/api/people", null).body).toBe("null");
    expect(renderAppCall("/api", "POST", "/api/people", "x".repeat(AGENT_BODY_LIMIT - 2)).body).toHaveLength(AGENT_BODY_LIMIT);
    expect(() => renderAppCall("/api", "POST", "/api/people", "x".repeat(AGENT_BODY_LIMIT - 1))).toThrow("larger than 32 KiB");
    expect(() => renderAppCall("/api", "POST", "/api/people", { n: 1n })).toThrow("must be JSON");
    expect(() => renderAppCall("/api", "GET", "/api/people", {})).toThrow("takes no body");
    for (const method of ["get", "HEAD", "OPTIONS", "TRACE", "CONNECT", "", undefined, 7])
      expect(() => renderAppCall("/api", method, "/api/people"), String(method)).toThrow("The method is");
    // A write stays under the API path like a read.
    expect(() => renderAppCall("/api", "POST", "/other", {})).toThrow("outside the app API");
  });

  it("passes the app's JSON response through unchanged", () => {
    // A wrapped list with nested fields, as REST APIs such as Twenty's return it.
    const wrapped = {
      data: { companies: [{ id: "c1", name: { firstName: "Ada", lastName: "Lovelace" }, tags: ["a", null], employees: 3 }] },
      pageInfo: { hasNextPage: false, endCursor: null },
      totalCount: 1,
    };
    expect(passAgentResult(wrapped, ["synthetic-secret"])).toEqual(wrapped);
    expect(passAgentResult([{ id: 1, internal: { kept: true } }], [])).toEqual([{ id: 1, internal: { kept: true } }]);
    for (const value of [null, "text", 7, false, []]) expect(passAgentResult(value, [])).toEqual(value);
  });

  it("fails closed on an upstream secret echo anywhere in the response", () => {
    for (const [body, secret] of [
      [{ title: "Bearer synthetic-secret" }, "synthetic-secret"],
      [{ data: { items: [{ note: { deep: ["synthetic-secret"] } }] } }, "synthetic-secret"],
      [{ "synthetic-secret": true }, "synthetic-secret"],
      [{ id: 902341 }, "902341"],
      [{ title: 'synthetic"token' }, 'synthetic"token'],
      [{ title: JSON.stringify({ token: 'synthetic"token' }) }, 'synthetic"token'],
      [{ title: JSON.stringify({ token: "back\\slash" }) }, "back\\slash"],
      // JSON text inside a string that escapes the secret's characters.
      [{ debug: '{"token":"\\u0073ynthetic-secret"}' }, "synthetic-secret"],
      [{ debug: '{"token":"synthetic\\/secret"}' }, "synthetic/secret"],
      [{ debug: JSON.stringify({ inner: '{"token":"\\u0073ynthetic-secret"}' }) }, "synthetic-secret"],
    ] as const) {
      expect(() => passAgentResult(body, ["", secret])).toThrow("Unsafe app result");
    }
  });

  it("finds an escaped secret at any depth of JSON text inside text that fits the limit", () => {
    for (const [inner, secret] of [
      ['synthetic"token', 'synthetic"token'],
      ["back\\slash", "back\\slash"],
      ['{"token":"\\u0073ynthetic-secret"}', "synthetic-secret"],
    ] as const) {
      let body: unknown = { debug: inner };
      let depth = 0;
      while (Buffer.byteLength(JSON.stringify(body)) <= AGENT_RESULT_LIMIT) {
        expect(() => passAgentResult(body, [secret])).toThrow("Unsafe app result");
        body = { debug: JSON.stringify(body) };
        depth++;
      }
      expect(depth).toBeGreaterThan(10);
    }
  });

  it("refuses a result escaped deeper than a JSON writer nests, and passes an honest one", () => {
    // Writing each backslash as \u005c and each quote as \u0022 doesn't double the backslashes, so
    // the secret hides deeper than nested JSON within the limit can.
    let hidden = '{"token":"\\u0073ynthetic-secret"}';
    for (let depth = 1; depth <= 40; depth++) {
      hidden = `{"inner":"${hidden}"}`.replace(/\\/g, "\\u005c").replace(/"/g, "\\u0022");
      expect(() => passAgentResult({ debug: hidden }, ["synthetic-secret"])).toThrow("Unsafe app result");
    }
    // The deepest escaping a JSON writer leaves within the limit: 18 passes.
    const path = { path: "\\".repeat(2 ** 16) + "n" };
    expect(passAgentResult(path, ["synthetic-secret"])).toEqual(path);
  });

  it("refuses a response that is too large or isn't JSON", () => {
    expect(() => passAgentResult({ text: "x".repeat(AGENT_RESULT_LIMIT) }, [])).toThrow("App result is too large");
    expect(passAgentResult({ text: "x".repeat(AGENT_RESULT_LIMIT - 20) }, [])).toBeTruthy();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const value of [undefined, () => 1, 1n, cycle]) {
      expect(() => passAgentResult(value, [])).toThrow("Unsupported app result");
    }
  });
});
