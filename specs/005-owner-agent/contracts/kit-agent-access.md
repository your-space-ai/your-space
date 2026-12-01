# Installation kit extension for agent access

Extend the [002 installation kit](../../002-install-an-app/contracts/kit-format.md). Version 1 keeps its current behavior and offers agents nothing. Version 2 adds `agentAccess`, which is required in it. Older servers reject unsupported versions atomically. Registration stores the exact source revision or local digest. App-specific declarations live in the independent kits repository.

To add the declaration to an installed app, remove the app, keeping its data, and install it again with the version 2 kit.

## Declaration

```yaml
kit: 2
agentAccess:
  api: /rest
  key: {header: Authorization, scheme: Bearer}
```

`agentAccess` has exactly two fields ([journey 018](../../018-app-access/spec.md), 2026-11-29):

- `api`: the path of the app's API that an agent may call. It starts with `/`, is at most 256 characters, uses literal path segments with no `.`, `..`, empty segment, query or percent-encoding, and may end in a slash, which is dropped. `/` is the whole interface. The validated path limits the agent's calls by whole segments; the [gateway contract](gateway.md#calls) describes calls and discovery.
- `key`: the header the app's API key is sent in. `header` is `Authorization` with `scheme: Bearer`, or `X-API-Key`, `API-Key` or `SecretKey` with no `scheme`. Other headers, such as routing, cookie and hop-by-hop headers, and other schemes are refused. Additional formats require a contract change.

The kit holds no key value and names no keys. The owner saves one app key for each agent and installation in Your Space, and the gateway sends it only to that installation's registered interface. The gateway never follows redirects and passes on no provider errors. The agent gets the app's JSON response as the app returned it: any shape, of at most 256 KiB. A response that isn't JSON, is larger, or contains an app key saved for that installation, raw or JSON-escaped, is withheld and nothing is saved. A read then fails with a generic outcome. A write the app answered with a 2xx status other than 202 was applied, so it succeeds without a result.

Your Space doesn't look up reviews of a kit, and a kit can't assert that it is vetted.

## Removed forms

A kit whose `agentAccess` lists `roles`, `routes`, `credential` or `credentials` is refused, with a message that says access through roles, routes and named credentials is no longer supported and names `api` and `key`. Your Space infers nothing from routes. A kit with any other field, or without both `api` and `key`, is refused naming the same form.

An installed app keeps the kit it was installed with. One whose stored kit is in a removed form has no agent access: it is listed for the owner without an API path, takes no app key, and isn't listed for or callable by agents. It gets access again when it is removed, keeping its data, and installed from a kit in the current form.

Superseded 2026-11-29, for the record: version 2 kits declared roles as sets of route IDs, and routes with a method, a path template, declared path and query fields, an optional approval setting and, with several named credentials, the credential each was sent with (journeys 005 and 017). Before that, routes also listed `outputFields` (removed 2026-11-24) and write routes declared operation IDs and revisions (removed 2026-11-23). The [decision record](../../../docs/architecture/decisions.md#agent-writes) has the reasons.
