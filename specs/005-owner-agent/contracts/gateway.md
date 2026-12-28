# Agent gateway and owner controls

The gateway contract defines owner controls, agent access and the results returned to each caller.

**Access per app (2026-11-29, [journey 018](../../018-app-access/spec.md)).** The owner saves one app API key for each agent and installed app. The agent lists the apps it has a key for and calls each under the path its kit declares; the gateway adds the key. Since 2026-11-30 the owner also chooses, for each agent and installed app, whether the agent only reads or may write, and an agent allowed to write sends `POST`, `PATCH`, `PUT` and `DELETE` with a JSON body. This replaces everything this contract described before: kit roles and routes, installation-level app credentials and the roles enabled on them, role grants and approval overrides, action discovery, invoke, pending approvals and the owner's decision. None of those endpoints or commands remain. The gateway keeps Activity for the owner's chosen time and discards direct replies after returning them. [To be built](#to-be-built) describes the proposed approval rules and the remaining work for writes that wait.

| Caller | Operation | Contract |
| --- | --- | --- |
| Owner web session | Create/list/rename/disable agent; issue/rotate/revoke individual agent keys | Owner-only endpoints under the agent resource. Mutations use the platform's owner-session protections. Return an agent key once on issuance or rotation. |
| Owner web session | Save, replace or clear the app key one agent uses for one installation, and choose whether the agent may write there | Send the key, or null to clear it, and `writes`. No response, and no later read, returns the key. |
| Owner web session | Read activity | Cursor-paged summaries scoped to this workspace, with request ID, timestamp, actor, delegating owner, app, the method and path called, and outcome. |
| Agent key | Discover apps | Return the installations the agent has an app key for, with each one's API path from its pinned kit and whether the agent may write there. |
| Agent key | Call | Submit an installation ID, a method, a path under the API path and, for a write, an optional JSON body. Return the app's bounded JSON response unchanged. The agent can read its own request's outcome again. |
| Gateway to integration | Authorize and execute | Check the path against the pinned kit's API path and a write against the owner's choice for this agent and installation, then add the app key saved for this agent and installation, server-side. The app enforces its native authority for that key. Preserve agent attribution in Your Space. |

CLI commands are `your-space agent apps --json`, `your-space agent call <installation-id> <METHOD> <path> [--body-stdin] --json` and `your-space agent request <id> --json`. Resolve the workspace URL and agent key from the externally supplied environment (`YOUR_SPACE_URL`, `YOUR_SPACE_AGENT_KEY`). They must work without Docker or operator access on the agent machine. Machine-readable failures distinguish invalid credential, no access, an invalid path or body, app refusal, app unavailability, a call made stale and no usable answer. Denials disclose no resources outside the caller's scope. Your Space puts no key value in argv, help examples, discovery, logs or any output it composes, and passes on an app's response only after the check under [Outcomes](#outcomes).

## Calls

Submit `{installationId, method, path}` to `POST /api/agent/call`, with `body` for a write that carries one. The gateway rejects extra fields.

- The method is `GET`, `POST`, `PATCH`, `PUT` or `DELETE`. A `GET` is a read and takes no body. Each other method is a write, which is denied unless the owner's `writes` for this agent and installation is `allow`.
- `body` is any JSON value. Serialized, it is at most 32 KiB, and it is sent to the app as it is with `Content-Type: application/json`. The gateway doesn't check what a body says, and keeps no copy of it.

- The path starts with `/` and may end with a query after `?`. Path and query together are at most 2048 characters.
- The path uses RFC 3986 path characters (unreserved, sub-delimiters other than `;`, `:`, `@`, and percent-encoded octets) and `/`.
- Percent-encoding is decoded once to check the path. A segment that decodes to `.` or `..`, that contains an encoded `/`, `\`, `;` or NUL, that still contains `%`, or that is empty other than a trailing one, is refused.
- The decoded path must be under the kit's API path by whole segments: `/rest` admits `/rest/people` and not `/restricted`. Matching is case-sensitive.
- The path is sent as given. The query is parsed and sent encoded again, with repeated names kept.

The call goes to the installed interface with the saved key in the header the kit declares, and no header from the agent. The gateway sends each call once and never sends it again.

## Owner HTTP API

All paths are relative to the configured workspace origin. Owner routes require an active owner session. Send JSON and the exact workspace Origin on mutations. Data returned by these endpoints is marked no-store.

| Method and path | Input | Result |
| --- | --- | --- |
| GET `/api/agents/dashboard` | | `agents`: each with its ID, name, disabled flag, agent key IDs and status, `apps`, the IDs of the installations it has an app key for, and `access`, which gives `writes` for each of those IDs. `installations`: each installed app whose kit declares agent access, with ID, name, title, kit source and `api`; `api` is absent when the stored kit is in the removed roles and routes form. The first page of activity. |
| POST `/api/agents` | `{name}` | New agent ID and name. It starts with no agent keys and no app keys. |
| PATCH `/api/agents/:id` | `{name}` or `{disabled:true}` | Rename or disable the identity. Disabling revokes all of its agent keys and removes its app keys. |
| POST `/api/agents/:id/keys` | `{}` | `{id,key}`. Store the clear agent key now. |
| POST `/api/agents/:id/keys/:keyId/rotate` or `/revoke` | `{}` | Rotation revokes that key and returns a new ID and clear value. Revocation returns only its ID. |
| PUT `/api/agents/:id/apps/:installationId` | `{key}`, `{writes}` or both | `{access}`. As `key`, a string of 1 to 4096 printable ASCII characters without spaces saves or replaces the app key; null clears it. Saving the key already stored changes nothing. A key isn't accepted for an installation whose stored kit is in the removed form. `writes` is `none`, for read only, or `allow`. A new key starts at `none`, a replacement keeps the value of the key it replaces, and `writes` alone sets it for the key already saved. |
| PUT `/api/agents/limits` | `{activityDays, seenActivityDays}` | `{activityDays}`. `activityDays` is 30, 90, 365 or null, and null keeps Activity forever. `seenActivityDays` is the limit the owner's page showed, and the save returns 409 when the limit has changed since, because a shorter limit deletes Activity for good. The dashboard returns the same object as `limits`. A workspace that has chosen nothing keeps Activity 90 days, and one that had Activity before the setting existed keeps it forever. |
| GET `/api/agents/activity` | Optional `before` cursor | Newest first, up to 50 entries and a next cursor. Each entry has `id`, `agentId`, `ownerId`, `installationId`, `call`, `status` and `createdAt`. |

## Bearer HTTP API

Use the agent key in the Authorization header with the Bearer scheme. The agent's environment needs only the gateway URL and its key.

- GET `/api/agent/apps` returns `{apps: [{installationId, appName, api, writes}]}`. Each installation the agent has an app key for appears once, including stopped installations. `appName` is its display title. An agent with no access gets an empty list.
- POST `/api/agent/call` accepts `installationId`, `method`, `path` and `body`, as under [Calls](#calls). A successful response contains `id`, `status` and the app's JSON response as `result`, unchanged. A write that succeeded has no `result` when its response is withheld, as under [Outcomes](#outcomes). The gateway keeps no copy of the response. The request keeps its outcome and ID.
- GET `/api/agent/requests/:id` returns the ID and status of the agent's own request. It returns no result, because none is kept.
- Every response that isn't a success carries `message`, and `blockedBy` when someone refused the call. `blockedBy` is `your-space` when Your Space did not send the call (401, 400, 403 and 409), and its message starts with "Your Space blocked this call.". It is `app` when the app refused the call (422). It is absent when nobody refused, which is when the app is stopped (503) or gave no usable answer (502). The CLI prints both and exits with status 2.
- A wrong agent key returns 401. No access, or a write the owner hasn't allowed, returns 403 with `status: denied` and no request ID. An invalid method, path or body returns 400, a stopped app 503, a call made stale 409, the app's refusal 422 and no usable answer 502. Once a request exists, its ID is returned for status lookup.

## Outcomes

| Status | Meaning |
| --- | --- |
| `succeeded` | The app answered 2xx other than `202 Accepted`. A read's response must also be passable, which means JSON of at most 256 KiB that contains no app key saved for that installation, by any agent, when the call was admitted or when the response arrives. A write the app answered this way was applied, so it is `succeeded` either way, and carries a `result` only when its response is passable. The check covers saved keys only: Your Space keeps no copy of a key once it is cleared or replaced, so one cleared before the call, or both saved and cleared while the app is answering, isn't recognized. |
| `refused` | The app answered 4xx other than 408. Its response isn't passed on. |
| `unknown` | Anything else: no answer in 15 seconds, another status, or a read's response that isn't JSON, is too large or contains an app key. Nothing is saved. The app may or may not have applied a write that ends this way. |
| `stale` | At the handoff, the app key was no longer the one admitted, the agent or its agent key was no longer active, or the owner no longer allowed a write. Nothing was sent. |
| `denied` | The agent has no app key for the installation, the installation has no agent access, or the call is a write and the owner's `writes` for the agent and installation is `none`. |

Immediately before dispatch, the server obtains the installed service's numeric endpoint from the [runtime socket](../../002-install-an-app/contracts/runtime-api.md). The runtime verifies the live interface container and its address on the app's isolated Docker bridge. At the handoff to the private server-to-edge socket, the gateway checks that the app key is still the one it admitted, that the agent and its agent key are still active, and that a write is still allowed. A call already handed off may finish. Stopping a server after dispatch may leave an outstanding claim; the expiry sweep marks its outcome unknown, and it is never sent again. Missing interface labels, on an app installed before Your Space labelled interfaces, require the app to be applied again, by stopping and starting it, before agent access works.

## Keys and receipts

Each saved app key has its own identity. Replacing a key, or clearing and saving one again, makes a new one: a call admitted with the old key isn't sent. Removing an installation, also when its data is kept, removes every agent's key for it. A change to an installed app's kit, source, commit or Compose file keeps them. App keys are encrypted under the data key and move with its rotation.

Owner activity samples the first denied call per agent per minute and keeps the most recent 32 samples per agent across all keys and installations. Other requests are kept until they pass the owner's Activity limit, and are then deleted.

## To be built

Journey 018's decisions 15 to 23 change this contract further. Until each part is built, the sections above describe what the gateway does.

- **Asking first.** The owner chose to keep the two values of `writes` and hold a write that matches a rule for this agent and installation. [Decision 23](../../018-app-access/spec.md#23-which-writes-ask-first) proposes how rules match through handoff and what discovery returns. A held write is `pending`. Denial yields `rejected` and expiry yields `expired`. If the original access or the app key selected at approval fails the handoff check, the outcome is `stale` and the app receives nothing. Approval can send that exact write once. Interruption between recorded approval and dispatch yields `unknown`, and the gateway never resends the write.
- **Records.** The gateway deletes the encrypted waiting request when it is decided, expires or loses access. It keeps an approved write's passable reply encrypted until the owner's deadline and returns it only to the requesting agent while the original access still exists. Removal of the access, agent disablement or app removal also deletes the reply. A later grant cannot receive a late reply to the old grant.
- **Time limits.** The owner sets how long a write waits and how long an approved write's response is kept.
