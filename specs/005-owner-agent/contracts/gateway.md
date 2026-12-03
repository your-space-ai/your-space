# Agent gateway and owner controls

The gateway contract defines owner controls, agent access and the results returned to each caller.

**Access per app (2026-11-29, [journey 018](../../018-app-access/spec.md)).** The owner saves one app API key for each agent and installed app. The agent lists the apps it has a key for and calls each under the path its kit declares; the gateway adds the key. Since 2026-11-30 the owner also chooses, for each agent and installed app, whether the agent only reads or may write, and whether a write asks first. An agent allowed to write sends `POST`, `PATCH`, `PUT` and `DELETE` with a JSON body, and a write that asks waits for the owner to approve or deny it. This replaces everything this contract described before: kit roles and routes, installation-level app credentials and the roles enabled on them, role grants and approval overrides, action discovery, invoke, pending approvals and the owner's decision. None of those endpoints or commands remain.

| Caller | Operation | Contract |
| --- | --- | --- |
| Owner web session | Create/list/rename/disable agent; issue/rotate/revoke individual agent keys | Owner-only endpoints under the agent resource. Mutations use the platform's owner-session protections. Return an agent key once on issuance or rotation. |
| Owner web session | Save, replace or clear the app key one agent uses for one installation, and choose whether the agent may write there | Send the key, or null to clear it, and `writes`. No response, and no later read, returns the key. |
| Owner web session | Approve or deny a write that asked | Decide one waiting request by its ID. An approval sends the exact request the agent made, once. |
| Owner web session | Read activity | Cursor-paged summaries scoped to this workspace, with request ID, timestamp, actor, delegating owner, app, the method and path called, outcome, and the owner's decision on a write that asked. |
| Agent key | Discover apps | Return the installations the agent has an app key for, with each one's API path from its pinned kit and whether the agent may write there. |
| Agent key | Call | Submit an installation ID, a method, a path under the API path and, for a write, an optional JSON body. Return the app's bounded JSON response unchanged. The agent can read its own request's outcome again. |
| Gateway to integration | Authorize and execute | Check the path against the pinned kit's API path and a write against the owner's choice for this agent and installation, then add the app key saved for this agent and installation, server-side. The app enforces its native authority for that key. Preserve agent attribution in Your Space. |

CLI commands are `your-space agent apps --json`, `your-space agent call <installation-id> <METHOD> <path> [--body-stdin] --json` and `your-space agent request <id> --json`. Resolve the workspace URL and agent key from the externally supplied environment (`YOUR_SPACE_URL`, `YOUR_SPACE_AGENT_KEY`). They must work without Docker or operator access on the agent machine. Machine-readable failures distinguish invalid credential, no access, an invalid path or body, app refusal, app unavailability, a call made stale and no usable answer. Denials disclose no resources outside the caller's scope. Your Space puts no key value in argv, help examples, discovery, logs or any output it composes, and passes on an app's response only after the check under [Outcomes](#outcomes).

## Calls

Submit `{installationId, method, path}` to `POST /api/agent/call`, with `body` for a write that carries one. The gateway rejects extra fields.

- The method is `GET`, `POST`, `PATCH`, `PUT` or `DELETE`. A `GET` is a read and takes no body. Each other method is a write, and the owner's `writes` for this agent and installation decides it. `none` denies it, `ask` holds it for the owner, `ask_delete` holds a `DELETE` and sends the others, and `allow` sends it.
- `body` is any JSON value. Serialized, it is at most 32 KiB, and it is sent to the app as it is with `Content-Type: application/json`. The gateway doesn't check what a body says. It keeps a body only while its write waits for the owner, encrypted under the data key.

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
| GET `/api/agents/dashboard` | | `agents`: each with its ID, name, disabled flag, agent key IDs and status, `apps`, the IDs of the installations it has an app key for, and `access`, which gives `writes` for each of those IDs. `waiting`: the writes waiting for the owner, oldest first, each with `id`, `agentId`, `installationId`, `method`, `path` with its query, `body` when the agent sent one, `createdAt` and `expiresAt`. A request whose access was removed isn't listed. `installations`: each installed app whose kit declares agent access, with ID, name, title, kit source and `api`; `api` is absent when the stored kit is in the removed roles and routes form. The first page of activity. |
| POST `/api/agents` | `{name}` | New agent ID and name. It starts with no agent keys and no app keys. |
| PATCH `/api/agents/:id` | `{name}` or `{disabled:true}` | Rename or disable the identity. Disabling revokes all of its agent keys and removes its app keys. |
| POST `/api/agents/:id/keys` | `{}` | `{id,key}`. Store the clear agent key now. |
| POST `/api/agents/:id/keys/:keyId/rotate` or `/revoke` | `{}` | Rotation revokes that key and returns a new ID and clear value. Revocation returns only its ID. |
| PUT `/api/agents/:id/apps/:installationId` | `{key}`, `{writes}` or both | `{access}`. As `key`, a string of 1 to 4096 printable ASCII characters without spaces saves or replaces the app key; null clears it. Saving the key already stored changes nothing. A key isn't accepted for an installation whose stored kit is in the removed form. `writes` is `none`, for read only, `ask`, `ask_delete` or `allow`. A new key starts at `none`, a replacement keeps the value of the key it replaces, and `writes` alone sets it for the key already saved. Clearing the key, or setting `none`, makes that agent's waiting writes for the installation stale, and clearing it also deletes the kept responses to its approved writes. Replacing the key does neither. |
| PUT `/api/agents/limits` | Any of `{activityDays, writeWaitHours, replyHours}`, with `seenActivityDays` beside `activityDays` | All three, as saved. `seenActivityDays` is the Activity limit the owner's page showed, and the save returns 409 when that limit has changed since, because a shorter limit deletes Activity for good. `activityDays` is 30, 90, 365 or null, and null keeps Activity forever. `writeWaitHours`, the time a write waits for the owner, is 1, 24, 72 or 168. `replyHours`, the time an approved write's response is kept, is 1, 24 or 168. The dashboard returns the same object as `limits`. A workspace that has chosen nothing uses 90 days, 24 hours and 24 hours, and one that had Activity before the setting existed keeps Activity forever. |
| POST `/api/agents/requests/:id/decision` | `{approve}` | `{id,status}` and, for an approved write the app answered, `result`. `approve: false` ends the request as `rejected`. `approve: true` admits the stored request again and sends it with the app key saved at that moment. It is `stale` when the agent is disabled or the owner's `writes` no longer admits it. Which of the agent's keys asked does not matter. A request that isn't waiting returns 409, and a stopped app returns 503 and leaves the request waiting. |
| GET `/api/agents/activity` | Optional `before` cursor | Newest first, up to 50 entries and a next cursor. Each entry has `id`, `agentId`, `ownerId`, `installationId`, `call`, `status`, `decision` (`approved`, `denied` or null) and `createdAt`. |

## Bearer HTTP API

Use the agent key in the Authorization header with the Bearer scheme. The agent's environment needs only the gateway URL and its key.

- GET `/api/agent/apps` returns `{apps: [{installationId, appName, api, writes}]}`. Each installation the agent has an app key for appears once, including stopped installations. `appName` is its display title. An agent with no access gets an empty list.
- POST `/api/agent/call` accepts `installationId`, `method`, `path` and `body`, as under [Calls](#calls). A successful response contains `id`, `status` and the app's JSON response as `result`, unchanged. A write that succeeded has no `result` when its response is withheld, as under [Outcomes](#outcomes). A write that asks returns 202 with `id` and `status: pending`, and the agent reads its outcome from the request. The gateway keeps no copy of the response to a direct call. The request keeps its outcome and ID.
- GET `/api/agent/requests/:id` returns the ID and status of the agent's own request. For a write the owner approved it also returns the app's response as `result`, while a passable response is kept, which is for the owner's set time after the approval, whichever keys have changed since. A request that succeeded can lack `result`, and a client must not send the write again for that reason. A looked-up request that didn't succeed carries the same `message` and `blockedBy` as a failed call, in a 200 response. `blockedBy` is `owner` for a write that is `rejected` or `expired`.
- Every response that isn't a success carries `message`, and `blockedBy` when someone refused the call. `blockedBy` is `your-space` when Your Space did not send the call (401, 400, 403, 409 and 429), and its message starts with "Your Space blocked this call.". It is `app` when the app refused the call (422). It is absent when nobody refused, which is when the app is stopped (503) or gave no usable answer (502). The CLI prints both and exits with status 2.
- A wrong agent key returns 401. No access, or a write the owner hasn't allowed, returns 403 with `status: denied` and no request ID. An invalid method, path or body returns 400, a stopped app 503, a call made stale 409, the app's refusal 422, no usable answer 502, and a twenty-first waiting write 429 with `too_many_waiting`. Once a request exists, its ID is returned for status lookup.

## Outcomes

| Status | Meaning |
| --- | --- |
| `succeeded` | The app answered 2xx other than `202 Accepted`. A read's response must also be passable, which means JSON of at most 256 KiB that contains no app key saved for that installation, by any agent, when the call was admitted or when the response arrives. A write the app answered this way was applied, so it is `succeeded` either way, and carries a `result` only when its response is passable. The check covers saved keys only: Your Space keeps no copy of a key once it is cleared or replaced, so one cleared before the call, or both saved and cleared while the app is answering, isn't recognized. |
| `refused` | The app answered 4xx other than 408. Its response isn't passed on. |
| `unknown` | Anything else: no answer in 15 seconds, another status, or a read's response that isn't JSON, is too large or contains an app key. Nothing is saved. The app may or may not have applied a write that ends this way. |
| `pending` | The write waits for the owner, for the owner's set time, which is 24 hours by default. |
| `rejected` | The owner denied the write. Nothing was sent. |
| `expired` | The owner didn't answer within that time. Nothing was sent. |
| `stale` | At the handoff, the app key was no longer the one admitted, the agent or its agent key was no longer active, or the owner's `writes` no longer admitted the write, because it now denies it or holds a write that was admitted without asking. A waiting write is also stale once the agent's app key is removed, the agent is disabled, the installation is removed or `writes` becomes `none`. Replacing the app key and rotating the agent key leave it waiting. The agent can still read that such a request is stale. Nothing was sent. |
| `denied` | The agent has no app key for the installation, the installation has no agent access, or the call is a write and the owner's `writes` for the agent and installation is `none`. |

Immediately before dispatch, the server obtains the installed service's numeric endpoint from the [runtime socket](../../002-install-an-app/contracts/runtime-api.md). The runtime verifies the live interface container and its address on the app's isolated Docker bridge. At the handoff to the private server-to-edge socket, the gateway checks that the app key is still the one it admitted, that the agent and its agent key are still active, and that a write is still allowed. A call already handed off may finish. Stopping a server after dispatch may leave an outstanding claim; the expiry sweep marks its outcome unknown, and it is never sent again. Missing interface labels, on an app installed before Your Space labelled interfaces, require the app to be applied again, by stopping and starting it, before agent access works.

## Keys and receipts

Each saved app key has its own identity. Replacing a key, or clearing and saving one again, makes a new one: a call admitted with the old key isn't sent. Removing an installation, also when its data is kept, removes every agent's key for it. A change to an installed app's kit, source, commit or Compose file keeps them. App keys are encrypted under the data key and move with its rotation.

Owner activity samples the first denied call per agent per minute and keeps the most recent 32 samples per agent across all keys and installations. Other requests are kept until they pass the owner's Activity limit, and are then deleted.
