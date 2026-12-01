# Feature Specification: Agent Access per App

**Status**: In progress

**Feature Branch**: `018-app-access`

**Created**: 2026-11-27

**Delivery notes**: In delivery. The owner set the model on 2026-11-27 (decisions 1 to 12) and simplified it
on 2026-11-29 (decisions 13 and 14): one app key per agent per app, pasted in the agent's settings,
with no named credentials or shared bound keys, and route-based access removed outright rather than
migrated. Decisions 13 and 14 supersede parts of decisions 1, 8, 11 and 12, as marked below. The
first deliverable is that model for reads: the owner saves a key, the agent discovers the app and
sends GETs under its declared API path, and roles, routes, their grants and approvals are gone. The
[gateway contract](../005-owner-agent/contracts/gateway.md) and
[kit contract](../005-owner-agent/contracts/kit-agent-access.md) describe it. Other methods and routes
that ask (decisions 4, 6 and 7) remain future work, and build on the same key per agent and app.

**Input**: The owner, on 2026-11-27, after the first live run of journey 017: 017's per-route model
is too granular to start with. Start broad and add granularity only when it's needed. "access is per
app, and we can define the api key used by that agent for that app in the config, and your space
applies the actual api key, agent never sees the api key."

**Related**: [journey 017](../017-agent-writes/spec.md), which this simplifies, and journey
[005](../005-owner-agent/spec.md); [decision record](../../docs/architecture/decisions.md#agent-writes);
[Give an external agent access to one app](../../docs/apps/agent-access.md).

## At a Glance

- **Who:** an owner who gives an external agent an app's API, through Your Space, with the app's own
  key held by Your Space.
- **Done when:** a kit says where the app's API lives and how its key is sent, with no roles or
  routes; the owner pastes, for an agent, the app key it uses for an app; the agent calls any
  method and path under the API, and the app key's role in the app is the limit; nothing asks first
  unless the owner adds a route that does; a kit change keeps app keys; and route-based access is
  gone.
- **Not covered:** checking what a call does beyond its path and size; per-route grants; anything the
  bound app key can't already do. In-place kit updates are another spec's; this one makes sure grants
  and app keys survive them.

## Decisions

| # | Question | Decision or recommendation |
| --- | --- | --- |
| 1 | What does an agent get access to? | **Decided:** an app. The agent gets the app's API, under the path the kit names, with the app key the owner gives that agent. The kit lists no roles or routes. Owner: "access is per app, and we can define the api key used by that agent for that app in the config, and your space applies the actual api key, agent never sees the api key." Decision 13 settles how the owner gives the key |
| 2 | What limits an agent's calls? | **Decided:** the app key's own role in the app. For an agent that should do less, the owner makes a narrower key in the app and picks it for that agent |
| 3 | What stays from 017? | **Decided:** the agent's own Your Space key, Your Space attaching the app's key, the response check, per-agent revocation, and Activity |
| 4 | When does a call ask the owner first? | **Decided:** never, unless the owner adds a route that asks. Owner: "start with a blank list by default, allow all routes and api key determines access. and if usr wants they can define specific route that triggers approval request." |
| 5 | What does a kit change do to app keys and grants? | **Decided:** keeps them. A grant is to the app, so a new kit, source, commit or Compose file leaves it and the bound keys in place |
| 6 | How is a route that asks written? | **Decided:** a method and a path, where `*` stands for one path segment, such as `DELETE /rest/people/*`. Owner: "thats fine" |
| 7 | Whose list is it? | **Decided:** each agent's, per app, beside the key it uses. Owner: "per agent per app is ok" |
| 8 | What happens to 017's grants and Ask settings? | **Superseded 2026-11-29 by decision 14:** they are not carried over. Decided 2026-11-27: each grant carries over working, with its key and its routes that asked; its reach grows to the whole API on that key. Owner, told a read-only grant on a key that can also write would gain those writes: "thats fine" |
| 9 | Does removing an app keep its agent access? | **Decided:** no. Removing an app, even keeping its data, ends its grants and app keys; only a kit change keeps them. Owner: "removing an app should remove the agent access yeah" |
| 10 | What about kits that still list roles and routes? | **Decided:** they are refused, with a message to name `api` and `key`; Your Space infers nothing from routes. Owner: "we'll rewrite them, they shouldn't work any more" |
| 11 | What happens to an installed app whose stored kit lists roles and routes? | **Decided:** nothing is rewritten. Its agent access is unavailable until it runs a rewritten kit, and **Agents** says why and what fixes it. Owner: "Leave them broken". Since decision 14 it has no keys or grants left to keep |
| 12 | What happens when the owner replaces an app key? | **Decided:** access stays, on the new key only; Your Space never uses the old one again, and tells the owner to revoke it in the app. Owner: "Grants stay"; "old key doesn't continue working tho"; "new ket has the same grants". Since decision 13 a key belongs to one agent, so replacing it is pasting a new key for that agent and app |
| 13 | How does the owner say which key an agent uses? | **Decided 2026-11-29:** by pasting it. In the agent's settings the owner picks an installed app and pastes that app's API key; Your Space uses it for that agent's calls to that app. One key per agent per app: no key types, no named credentials in the kit, and no keys bound to an installation and shared by its agents. The owner found the named keys confusing |
| 14 | What happens to route-based access? | **Decided 2026-11-29:** it is removed now, not kept beside the new model or migrated. Kit roles, routes and named credentials, role grants, route actions, approvals and the installation's bound credentials all go, and old grants are not preserved. Owner: "just deprecate that and stop supporting it" |

## Role-based installations, removed 2026-11-29

What journey 017 built (PRs #141–#143), for the record of what decision 14 removed:

- **Kit.** `agentAccess` names one `credential` or several `credentials`, roles of routes, and routes
  with a method, a path template, declared path and query fields, an optional `credential` and an
  optional `approval`. A role's routes all use one credential.
- **Binding.** The owner binds each named credential for an installation and enables kit roles for
  delegation. Bound credentials live in `agent_credential`.
- **Grant.** Per agent and installation: a set of enabled roles, and Ask or Allow per route. A write
  nobody set asks first; a read runs directly.
- **Call.** `your-space agent invoke <installation> <route-id>` with `path`, `query` and `body`
  input. The gateway renders the route, attaches the route's credential, and checks the response.
- **Kit change.** The `retire_agent_binding` trigger deletes an installation's grants and app keys
  and stales its pending requests whenever its kit, source, commit, Compose file or images change,
  or it is removed. The owner binds and grants again.
- **The owner's live setup** had one agent granted the Editor role on a `records` credential, with
  every Editor route set to Allow.

## What Changes

1. **Kit.** `agentAccess` has `api`, the path the app's API lives under, and `key`, the header the
   app's key is sent in, such as `key: {header: Authorization, scheme: Bearer}`. No roles, no routes,
   no named credentials.
2. **App key.** Per agent and installation: the app key the owner pasted for it, or none (decision
   13). Later, its routes that ask sit beside it (decisions 6 and 7). Nothing is bound to an
   installation.
3. **Call.** The agent names an installation, a method and a path under the API, with an optional
   query. The gateway checks the path is under the API and well formed, attaches the agent's key for
   that app, and checks the response. The CLI command is `your-space agent call <installation-id>
   <METHOD> <path>`; `your-space agent apps` lists what the agent can reach. **Delivered for `GET`.**
   `POST`, `PATCH`, `PUT` and `DELETE`, with a JSON body of at most 32 KiB on standard input, are
   later work.
4. **Approvals.** Later work: a call runs unless it matches one of the agent's routes that ask for
   that app; then it waits for the owner. Until then nothing asks, and only reads exist.
5. **Kit change.** A change to an installed app's kit, source, commit, Compose file or images keeps
   its agents' keys. Removing the app ends them.
6. **Route-based access is removed** (decision 14): its tables, endpoints, commands and screens go,
   and nothing is migrated.
7. **Docs, the fixture kit and the owner's Twenty kit** move to the new format.

## 6. How a Route That Asks Is Written

**Decided (2026-11-27):** a method and a path, as recommended; the owner: "thats fine". Each path
segment is literal or `*`, which matches any one segment; the query isn't matched. `DELETE /rest/companies/*` asks before deleting any company;
`POST /rest/metadata/*` asks before creating any object or field. The owner adds and removes them in
**Agents**.

**Considered:** a path prefix, such as `/rest/metadata`, matching everything under it, with or
without a method. Shorter, but it can't single out a delete of one kind of record.

## 7. Whose List It Is

**Decided (2026-11-27):** each agent's, per app, as recommended; the owner: "per agent per app is
ok". A grant holds the key the agent uses and its routes that ask: one agent can run freely while another asks before the same call.

**Considered:** one list per app, for every agent. Fewer settings, but every agent of the app would
ask the same way.

## 8. 017's Grants and Ask Settings

**Superseded (2026-11-29)** by [decision 14](#14-route-based-access-is-removed): no grant, Ask setting
or bound credential is carried over. What follows is the 2026-11-27 decision it replaces.

**Decided (2026-11-27):** each grant carries over working. The owner was told that a 017 grant reached
only its roles' routes while a 018 grant reaches the whole API on its key, so a read-only grant on a
key that can also write would gain those writes, and answered: "thats fine". The key's role in the
app is the limit, as decision 2 has it.

- A grant keeps only the roles the owner had enabled on the app's binding; a grant that reached no
  route through them is dropped. A surviving grant can reach additional routes allowed by its key,
  including writes that previously belonged to a disabled role.
- A grant takes the credential its roles used. A grant whose roles used more than one credential,
  such as a record role and a setup role, takes none: it is unavailable until the owner picks the app
  key that agent uses, since Your Space can't choose one for them.
- Every route that asked under 017, by the owner's setting, the kit's recommendation or a write's
  default, becomes a route that asks on the grant, with its path template's parameters as `*`. A
  route set to Allow, or a read that ran directly, becomes nothing.

The owner's live setup has one grant, with every route on Allow: it becomes Twenty access with the
`records` key and no routes that ask. It works once the app runs a kit that names `api`: the owner's
Twenty keeps its 017 kit through the upgrade, so its agent access is unavailable until then
(decision 11).

**Considered:** each migrated grant waiting for the owner to confirm it, so its reach couldn't grow
unseen (the recommendation); starting every grant blank, which would drop the routes that asked.

## 9. Removing an App

**Decided (2026-11-27):** as recommended; the owner: "removing an app should remove the agent access
yeah". Removing an app ends its grants and app keys, as today, whether or not its data is
kept; installing it again starts with no agent access. Only a change to the installed app (decision
5) keeps them.

**Considered:** keeping them with kept data, so a reinstall with reuse restores them. It brings back
keys the owner may have meant to retire with the app.

## 10. Kits That Still List Roles and Routes

**Decided (2026-11-27):** refused. The owner: "we'll rewrite them, they shouldn't work any more". A
kit whose `agentAccess` lists `roles` or `routes`, or names no `api`, is refused with a message saying
agent access is per app and to name the API's path with `api`. Your Space infers nothing from routes.
The fixture kits and the owner's Twenty kit are rewritten.

**Considered:** accepting them and taking the API's path from the routes' common prefix (the
recommendation).

## 11. Installed Apps Whose Stored Kit Lists Roles and Routes

An installed app keeps the kit it was installed with. The owner's Twenty was installed from a 017
kit, so after the upgrade its stored kit has routes and no `api`.

**Decided (2026-11-27):** leave them as they are. The owner: "Leave them broken". The upgrade rewrites
no stored kit. Agent access for an app whose stored kit lists roles or routes, or names no `api` and
`key`, is unavailable: its agents' calls are denied, it takes no app key, and **Agents** says that
the app was installed from a kit in the old format and that agent access returns once it is installed
again from a kit that names `api` and `key`. Since decision 14 its bound credentials and grants are
gone with the rest of route-based access, so the owner pastes a key for each agent after
reinstalling.

**Considered:** the migration rewriting each stored kit's agent access once, naming `api` from its
routes (the recommendation), so the owner's onboarding agent kept working through the upgrade.

## 12. Replacing a Bound Key

**Decided (2026-11-27):** the agents using it keep their grants, on the new key only. The owner:
"Grants stay", "old key doesn't continue working tho", and "new ket has the same grants" (key). Each key's role in the app is what limits
its agents, so replacing it is the owner's deliberate choice; the old key stops at once. Since
decision 13 a key belongs to one agent and app, so replacing it is pasting a new key there, and the
same rules hold:

- Your Space keeps no copy of the old key and reads a call's key when it admits the call. Just before
  sending, it checks the key is still the one bound; a call whose key was replaced or removed in
  between is not sent and goes stale. A replacement in the instant after that check, while the call
  is being sent, counts as a call already sent: it finishes, as a call in flight does. Every later
  call uses the new key.
- Results read with the old key are no longer available to the agent. Your Space retries nothing.
- Your Space can't revoke a key inside the app, so **Agents** tells the owner, when they replace or
  remove a key, to revoke the old one in the app too.

**Considered:** withdrawing the grants that use a replaced key, as journey 017 did, so the owner
grants again after every rotation.

## 13. One Key per Agent per App

**Decided (2026-11-29).** The first build of this journey kept journey 017's named credentials: a kit
named key slots such as `records` and `setup`, the owner bound a key to each for the installation,
and each agent selected a bound key. The owner found the key types confusing and replaced them:

- In **Agents**, under the agent's **App access**, the owner picks an installed app and pastes that
  app's API key. Your Space uses it for that agent's calls to that app.
- A kit declares only `api` and one `key` placement. It names no keys.
- Nothing is bound to an installation or shared between agents. Two agents of one app each have
  their own key, which the owner makes in the app with the access each should have (decision 2).
- **Rotate** by pasting a new key for that agent and app. **Withdraw** by removing the key. Disabling
  the agent or removing the app removes its keys (decision 9).
- The key per agent and app is the unit later writes and routes that ask attach to (decision 7).

**Considered:** keeping the installation's bound keys with a single unnamed slot. An agent would
still select rather than paste, and two agents couldn't differ without a second slot.

## 14. Route-Based Access Is Removed

**Decided (2026-11-29).** The owner: "just deprecate that and stop supporting it". Rather than
running roles and routes beside access per app until a migration (decision 8), this journey's first
deliverable removes them:

- Kits that list `roles`, `routes`, `credential` or `credentials` are refused (decision 10).
- Role grants, the roles enabled on an installation, its bound credentials, per-route Ask and Allow,
  pending approvals and the owner's decision are gone, with `agent actions` and `agent invoke`.
- The upgrade drops their tables and columns. No grant, approval setting or bound credential is
  preserved; the owner pastes a key for each agent. Requests stay as the activity history: none
  stays pending, and no earlier result stays readable.
- The upgrade and rollback contract is unchanged: a server refuses a database migrated by a newer
  build, and rolling back restores the database backup taken before the upgrade.

**Considered:** migrating each grant to the credential its roles used (decision 8). There is one
live setup to carry, and its app must be reinstalled from a rewritten kit anyway (decision 11).

## Requirements

Delivered with the first deliverable unless marked later.

- **FR-001**: A version 2 kit's `agentAccess` has exactly `api`, a path starting with `/`, and
  `key`, a header among `Authorization` with `scheme: Bearer`, `X-API-Key`, `API-Key` and
  `SecretKey`. A kit that lists `roles`, `routes`, `credential` or `credentials`, or lacks `api` or
  `key`, is refused with a message naming the form (decision 10). A kit already stored in the old
  form leaves its app without agent access, saying why (decision 11).
- **FR-002**: The owner saves one app key per agent and installation in the agent's settings
  (decision 13). No response returns it. Saving a different key replaces it: a call whose key has
  changed at the final check before sending goes stale, a call that passes that check may finish,
  results read with the old key are no longer available, and **Agents** says to revoke the old key
  in the app (decision 12). Saving the key already stored changes nothing.
- **FR-003**: Without a saved key the agent can't see or reach the app. Removing the key, disabling
  the agent or removing the app withdraws access. Later: the agent's routes that ask for that app
  sit beside its key (decisions 6 and 7).
- **FR-004**: An agent's call names an installation, a method, and a path under the kit's `api`, with
  an optional query. Delivered: `GET`, with no body. Later: `POST`, `PATCH`, `PUT` and `DELETE`,
  with an optional JSON body of at most 32 KiB. The path is up to 2048 characters of RFC 3986 path characters
  (unreserved, sub-delimiters other than `;`, `:`, `@` and percent-encoded octets) and `/`. A `;`,
  which some apps read as starting path parameters they strip before routing, is refused, so the
  gateway and the app see the same path. Percent-encoding is
  decoded once to check and match the path: a segment that decodes to `.` or `..`, or contains an
  encoded `/`, `\`, `;` or NUL, is refused, as is an empty segment other than a trailing one. The path is
  sent as given, and is under the `api` (and, later, matched against routes that ask) by its decoded segments,
  so an encoding can't move a call outside the API or past a route that asks; the API's path matches
  whole segments, so `/rest` doesn't admit `/restricted`. A segment that still
  contains `%` after that one decode is refused, so an app that decodes again can't be led to a path
  the gateway didn't check. The path may end with a query after `?`; the gateway parses it and sends
  it encoded again, repeated names kept, and doesn't match it. Later: a route that asks matches its literal segments ignoring letter case and
  a trailing `/`, so an app that routes case-insensitively or ignores a trailing slash can't be
  reached past it; matching too much only asks the owner once more.
- **FR-005**: The gateway sends the call with that agent's key for that app only. The response is
  passed on unchanged as JSON of at most 256 KiB, and withheld when it contains an app key saved for
  that app by any agent.
- **FR-006**: Later: a call that matches a route that asks waits for the owner; any other call runs
  directly. Until then every call runs directly.
- **FR-007**: A change to an installed app's kit, source, commit, Compose file or images keeps its
  agents' keys (decision 5). Removing an app ends them (decision 9). Journey 019's in-place kit
  updates rely on this and change no trigger of their own.
- **FR-008**: The migration drops route-based access (decision 14): the installation bindings, their
  credentials and the role grants, and the request columns that held approval previews and revisions.
  Pending requests become stale and saved results are cleared. Nothing is carried over.
- **FR-009**: Activity records each call's method and path, without its query.
- **FR-010**: The CLI has `your-space agent apps`, `your-space agent call <installation-id> <METHOD>
  <path>` and `your-space agent request <id>`; `invoke` and `actions` are gone. Later: `--body-stdin`
  for a write's body.
- **FR-011**: Tests cover a call under and outside the API, malformed paths, each agent's key sent
  alone, replacing and removing a key before and after the handoff, a kit change that keeps the key,
  removal that ends it, the upgrade from a workspace with route-based grants, refusing a kit with
  roles, routes or named credentials, and an app whose stored kit is in the old format, without
  access and saying why. Later: a route that asks and one that doesn't.
- **FR-012**: The agent access guide, 005's contracts, the decision record, the roadmap, the fixture
  kit and the owner's Twenty kit describe the new model.
- **FR-013**: Acceptance on the owner's installation: reinstall the app from its rewritten kit,
  keeping its data, paste a key for the agent and read through `agent call`. Journey 017's live
  write run repeats once writes are delivered.

## Sources

- This repository after PR #143: `server/src/apps/agent-kit.ts`, `server/src/agents/*.ts`,
  `server/drizzle/0010_app_replacement.sql` and `0018_agent_credentials.sql` (`retire_agent_binding`),
  `web/src/components/AgentAccess.tsx`, `cli/src/commands/agent.ts`.
- The owner's live setup, read on 2026-11-27: one grant, role `editor`, credential `records`, every
  Editor route on Allow.
