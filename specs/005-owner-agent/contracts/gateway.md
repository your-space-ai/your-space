# Agent gateway and owner controls

The gateway contract defines owner controls, agent access and the results returned to each caller.

**Access per app (2026-11-29, [journey 018](../../018-app-access/spec.md)).** The owner saves one app API key for each agent and installed app. The agent lists the apps it has a key for and sends GETs under the path each app's kit declares; the gateway adds the key. This replaces everything this contract described before: kit roles and routes, installation-level app credentials and the roles enabled on them, role grants and approval overrides, action discovery, invoke, pending approvals and the owner's decision. None of those endpoints or commands remain. Writes, asking the owner first, refusals and records are specified in journey 018 and not yet built. [To be built](#to-be-built) summarizes how they change this contract.

| Caller | Operation | Contract |
| --- | --- | --- |
| Owner web session | Create/list/rename/disable agent; issue/rotate/revoke individual agent keys | Owner-only endpoints under the agent resource. Mutations use the platform's owner-session protections. Return an agent key once on issuance or rotation. |
| Owner web session | Save, replace or clear the app key one agent uses for one installation | Send the key, or null to clear it. No response, and no later read, returns the key. |
| Owner web session | Read activity | Cursor-paged summaries scoped to this workspace, with request ID, timestamp, actor, delegating owner, app, the method and path called, and outcome. |
| Agent key | Discover apps | Return the installations the agent has an app key for, with each one's API path from its pinned kit. |
| Agent key | Call | Submit an installation ID, `GET` and a path under the API path. Return the app's bounded JSON response unchanged. The agent can read its own request's outcome again. |
| Gateway to integration | Authorize and execute | Check the path against the pinned kit's API path, then add the app key saved for this agent and installation, server-side. The app enforces its native authority for that key. Preserve agent attribution in Your Space. |

CLI commands are `your-space agent apps --json`, `your-space agent call <installation-id> GET <path> --json` and `your-space agent request <id> --json`. Resolve the workspace URL and agent key from the externally supplied environment (`YOUR_SPACE_URL`, `YOUR_SPACE_AGENT_KEY`). They must work without Docker or operator access on the agent machine. Machine-readable failures distinguish invalid credential, no access, an invalid path, app refusal, app unavailability, a call made stale and no usable answer. Denials disclose no resources outside the caller's scope. Your Space puts no key value in argv, help examples, discovery, logs or any output it composes, and passes on an app's response only after the check under [Outcomes](#outcomes).

## Calls

Submit `{installationId, method: "GET", path}` to `POST /api/agent/call`. The gateway rejects any other method, a body and extra fields.

- The path starts with `/` and may end with a query after `?`. Path and query together are at most 2048 characters.
- The path uses RFC 3986 path characters (unreserved, sub-delimiters other than `;`, `:`, `@`, and percent-encoded octets) and `/`.
- Percent-encoding is decoded once to check the path. A segment that decodes to `.` or `..`, that contains an encoded `/`, `\`, `;` or NUL, that still contains `%`, or that is empty other than a trailing one, is refused.
- The decoded path must be under the kit's API path by whole segments: `/rest` admits `/rest/people` and not `/restricted`. Matching is case-sensitive.
- The path is sent as given. The query is parsed and sent encoded again, with repeated names kept.

The GET goes to the installed interface with the saved key in the header the kit declares, and no other header from the agent.

## Owner HTTP API

All paths are relative to the configured workspace origin. Owner routes require an active owner session. Send JSON and the exact workspace Origin on mutations. Data returned by these endpoints is marked no-store.

| Method and path | Input | Result |
| --- | --- | --- |
| GET `/api/agents/dashboard` | | `agents`: each with its ID, name, disabled flag, agent key IDs and status, and `apps`, the installation IDs it has an app key for. `installations`: each installed app whose kit declares agent access, with ID, name, title, kit source and `api`; `api` is absent when the stored kit is in the removed roles and routes form. The first page of activity. |
| POST `/api/agents` | `{name}` | New agent ID and name. It starts with no agent keys and no app keys. |
| PATCH `/api/agents/:id` | `{name}` or `{disabled:true}` | Rename or disable the identity. Disabling revokes all of its agent keys and removes its app keys. |
| POST `/api/agents/:id/keys` | `{}` | `{id,key}`. Store the clear agent key now. |
| POST `/api/agents/:id/keys/:keyId/rotate` or `/revoke` | `{}` | Rotation revokes that key and returns a new ID and clear value. Revocation returns only its ID. |
| PUT `/api/agents/:id/apps/:installationId` | `{key}` | `{access}`. A string of 1 to 4096 printable ASCII characters without spaces saves or replaces the app key; null clears it. Saving the key already stored changes nothing. A key isn't accepted for an installation whose stored kit is in the removed form. |
| GET `/api/agents/activity` | Optional `before` cursor | Newest first, up to 50 entries and a next cursor. Each entry has `id`, `agentId`, `ownerId`, `installationId`, `call`, `status` and `createdAt`. |

## Bearer HTTP API

Use the agent key in the Authorization header with the Bearer scheme. The agent's environment needs only the gateway URL and its key.

- GET `/api/agent/apps` returns `{apps: [{installationId, appName, api}]}`. Each installation the agent has an app key for appears once, including stopped installations. `appName` is its display title. An agent with no access gets an empty list.
- POST `/api/agent/call` accepts `installationId`, `method` and `path`, as under [Calls](#calls). A successful response contains `id`, `status` and the app's JSON response as `result`, unchanged. The saved result is encrypted and available for 24 hours; after that the request keeps its outcome and ID.
- GET `/api/agent/requests/:id` returns the status and any saved result of the agent's own request, while the app key it was sent with is still the one saved for that agent and installation.
- A wrong agent key returns 401. No access returns 403 with `status: denied` and no request ID. An invalid path returns 400, a stopped app 503, a call made stale 409, the app's refusal 422 and no usable answer 502. Once a request exists, its ID is returned for status lookup.

## Outcomes

| Status | Meaning |
| --- | --- |
| `succeeded` | The app answered 2xx other than `202 Accepted` with JSON of at most 256 KiB that contains no app key saved for that installation, by any agent, when the call was admitted or when the response arrives. The check covers saved keys only: Your Space keeps no copy of a key once it is cleared or replaced, so one cleared before the call, or both saved and cleared while the app is answering, isn't recognized. |
| `refused` | The app answered 4xx other than 408. Its response isn't passed on. |
| `unknown` | Anything else: no answer in 15 seconds, another status, a response that isn't JSON, is too large or contains an app key. Nothing is saved. |
| `stale` | At the handoff, the app key was no longer the one admitted, or the agent or its agent key was no longer active. Nothing was sent. |
| `denied` | The agent has no app key for the installation, or the installation has no agent access. |

Immediately before dispatch, the server obtains the installed service's numeric endpoint from the [runtime socket](../../002-install-an-app/contracts/runtime-api.md). The runtime verifies the live interface container and its address on the app's isolated Docker bridge. At the handoff to the private server-to-edge socket, the gateway checks that the app key is still the one it admitted and that the agent and its agent key are still active. A call already handed off may finish. Stopping a server after dispatch may leave an outstanding claim; the expiry sweep marks its outcome unknown, and it is never sent again. Missing interface labels, on an app installed before Your Space labelled interfaces, require the app to be applied again, by stopping and starting it, before agent access works.

## Keys and receipts

Each saved app key has its own identity. Replacing a key, or clearing and saving one again, makes a new one: a call admitted with the old key isn't sent, and results read with it are no longer available to the agent. Removing an installation, also when its data is kept, removes every agent's key for it. A change to an installed app's kit, source, commit or Compose file keeps them. App keys are encrypted under the data key and move with its rotation.

Owner activity samples the first denied call per agent per minute and keeps the most recent 32 samples per agent across all keys and installations. Other requests use their ordinary durable records.

## To be built

Journey 018's decisions 15 to 22 change this contract as follows. Until each part is built, the sections above describe what the gateway does.

- **Access.** Each agent has an access to each app it has an app key for, which is Read only or one of three Read and write answers. Access starts at Read only. It belongs to the agent and the app, so replacing the app key and rotating the agent key both keep it. The owner sets it with the app key or on its own, and discovery returns it to the agent.
- **Calls.** A call takes `GET`, `POST`, `PATCH`, `PUT` or `DELETE`. A `GET` is a read and takes no body. Each other method is a write and takes an optional JSON body of at most 32 KiB, sent to the app as it is. A write is blocked under Read only.
- **Refusals.** Every failed call carries a message and says who stopped it. A refusal by Your Space starts "Your Space blocked this call." and names the rule the call broke. The answer is the same for an installation that does not exist, one the agent has no access to, and a write under Read only.
- **Outcomes.** A write the app accepted has succeeded even when its response is withheld, because the app has already made it. A write that asks is `pending` until the owner approves or denies it, and then `rejected`, `expired` or the outcome of the send.
- **Records.** Activity keeps the method, the path without its query, the status and the time of a call, with the agent, the installation and the owner's decision. The gateway keeps no response to a direct call. It keeps a waiting write's request encrypted until the write is decided or expires, and the response to an approved write encrypted for the owner's set time.
- **Time limits.** The owner sets how long Activity is kept, how long a write waits and how long an approved write's response is kept.
