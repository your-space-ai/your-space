# Feature Specification: Agent Access per App

**Status**: In progress

**Feature Branch**: `018-app-access`

**Created**: 2026-11-27

**Delivery notes**: In delivery. The owner set the model on 2026-11-27 (decisions 1 to 12) and simplified it
on 2026-11-29 (decisions 13 and 14), with one app key per agent per app and route-based access
removed. On 2026-11-30 and 2026-12-01 the owner settled how writes are allowed, what a refusal says
and what Your Space records about a call (decisions 15 to 22). Decision 15 supersedes decisions 4 and
6. Reads are delivered, and so are blocking a write under Read only, sending a write under Read and
write, refusals that say who stopped a call, and the rules for what is recorded. The owner confirmed
the last open points of decisions 20 to 22 on 2026-12-02. On 2026-12-03 the owner replaced the two
answers that ask with rules for the writes that need approval (decision 23), which is specified here
and not yet built. Seven points of decision 23 are recommendations the owner has not confirmed, and
each is marked.

**Input**: The owner, on 2026-11-27, after the first live run of journey 017: 017's per-route model
is too granular to start with. Start broad and add granularity only when it's needed. "access is per
app, and we can define the api key used by that agent for that app in the config, and your space
applies the actual api key, agent never sees the api key."

**Related**: [journey 017](../017-agent-writes/spec.md), which this simplifies, and journey
[005](../005-owner-agent/spec.md); [decision record](../../docs/architecture/decisions.md#agent-writes);
[Give an external agent access to one app](../../docs/apps/agent-access.md).

## Words Used Here

- **The agent's key** is the Your Space key an agent holds. It proves which agent is calling, and
  nothing else. The owner can rotate or revoke it.
- **The app's API key** is a key the owner makes in the app and pastes into Your Space, one for each
  agent and app. Your Space keeps it and adds it to that agent's calls. The agent never sees it.
- **Access** is what an agent may do in an app, which is Read only or Read and write. Access belongs
  to the agent and the app. It does not belong to either key (decision 16).
- **A read** is a `GET`. **A write** is a `POST`, `PATCH`, `PUT` or `DELETE`.
- **Activity** is the owner's record of an agent's calls. One call is one line with the method, the
  path, the status and the time. A body is never part of it (decision 18).

## At a Glance

- **Who:** an owner who gives an external agent an app's API, through Your Space, with the app's own
  key held by Your Space.
- **Done when:** a kit says where the app's API lives and how its key is sent, with no roles or
  routes; the owner pastes, for an agent, the app's API key it uses for an app, and says whether
  the agent may only read the app or also write to it, and whether a write asks first; the agent
  calls any method and path under the API that its access allows, and the API key's role in the app
  is the limit; a refusal by Your Space says so; Your Space records one Activity line for a call
  and never its body; a kit change keeps app keys; and route-based access is gone.
- **Not covered:** checking what a call does beyond its path and size; per-route grants; anything the
  bound app key can't already do. In-place kit updates are another spec's; this one makes sure grants
  and app keys survive them.

## Decisions

| # | Question | Decision or recommendation |
| --- | --- | --- |
| 1 | What does an agent get access to? | **Decided:** an app. The agent gets the app's API, under the path the kit names, with the app key the owner gives that agent. The kit lists no roles or routes. Owner: "access is per app, and we can define the api key used by that agent for that app in the config, and your space applies the actual api key, agent never sees the api key." Decision 13 settles how the owner gives the key |
| 2 | What limits an agent's calls? | **Decided:** the app key's own role in the app. For an agent that should do less, the owner makes a narrower key in the app and picks it for that agent |
| 3 | What stays from 017? | **Decided:** the agent's own Your Space key, Your Space attaching the app's key, the response check, per-agent revocation, and Activity |
| 4 | When does a call ask the owner first? | **Superseded 2026-11-30 by decision 15.** Decided 2026-11-27: never, unless the owner adds a route that asks. Owner: "start with a blank list by default, allow all routes and api key determines access. and if usr wants they can define specific route that triggers approval request." |
| 5 | What does a kit change do to app keys and grants? | **Decided:** keeps them. A grant is to the app, so a new kit, source, commit or Compose file leaves it and the bound keys in place |
| 6 | How is a route that asks written? | **Superseded 2026-11-30 by decision 15,** which has no routes that ask. Decided 2026-11-27: a method and a path, where `*` stands for one path segment, such as `DELETE /rest/people/*`. Owner: "thats fine" |
| 7 | Whose list is it? | **Decided:** each agent's, per app. Owner: "per agent per app is ok". Decision 16 ties access to the agent and app. Decision 23 restores a list of approval rules for that access |
| 8 | What happens to 017's grants and Ask settings? | **Superseded 2026-11-29 by decision 14:** they are not carried over. Decided 2026-11-27: each grant carries over working, with its key and its routes that asked; its reach grows to the whole API on that key. Owner, told a read-only grant on a key that can also write would gain those writes: "thats fine" |
| 9 | Does removing an app keep its agent access? | **Decided:** no. Removing an app, even keeping its data, ends its grants and app keys; only a kit change keeps them. Owner: "removing an app should remove the agent access yeah" |
| 10 | What about kits that still list roles and routes? | **Decided:** they are refused, with a message to name `api` and `key`; Your Space infers nothing from routes. Owner: "we'll rewrite them, they shouldn't work any more" |
| 11 | What happens to an installed app whose stored kit lists roles and routes? | **Decided:** nothing is rewritten. Its agent access is unavailable until it runs a rewritten kit, and **Agents** says why and what fixes it. Owner: "Leave them broken". Since decision 14 it has no keys or grants left to keep |
| 12 | What happens when the owner replaces an app key? | **Decided:** access stays, on the new key only; Your Space never uses the old one again, and tells the owner to revoke it in the app. Owner: "Grants stay"; "old key doesn't continue working tho"; "new ket has the same grants". Since decision 13 a key belongs to one agent, so replacing it is pasting a new key for that agent and app |
| 13 | How does the owner say which key an agent uses? | **Decided 2026-11-29:** by pasting it. In the agent's settings the owner picks an installed app and pastes that app's API key; Your Space uses it for that agent's calls to that app. One key per agent per app: no key types, no named credentials in the kit, and no keys bound to an installation and shared by its agents. The owner found the named keys confusing |
| 14 | What happens to route-based access? | **Decided 2026-11-29:** it is removed now, not kept beside the new model or migrated. Kit roles, routes and named credentials, role grants, route actions, approvals and the installation's bound credentials all go, and old grants are not preserved. Owner: "just deprecate that and stop supporting it" |
| 15 | What may an agent do in an app, and when does a write ask first? | **Superseded in part 2026-12-03 by decision 23,** which keeps Read only and Read and write and replaces the two answers that ask. **Decided 2026-11-30, worded 2026-12-01:** the owner answers one question per agent per app. The answers are Read only; Read and write, asking before every write; Read and write, asking before a delete; and Read and write without asking. Access starts at Read only, and all access given before the upgrade stays Read only. Owner, on the wording: "why not just call it read and write?" |
| 16 | Whose is the access? | **Decided 2026-12-01:** the agent's, for that app. Neither key carries it. Owner: "agent's access isn't tied to a key, its tied to the identity. and the key just allows the agent to use that identity in its requests." |
| 17 | What does a refusal tell the agent? | **Decided 2026-12-01:** that Your Space blocked the call, so the agent never takes it for a broken app or connection. Owner: "inaccessible paths should clearly return as blocked by your space, not potentially broken". The refusal also names the rule the call broke. Owner: "then agent can tell the user what went wrong which is good for a non-technical consumer" |
| 18 | What does Your Space record about a call? | **Decided 2026-12-01:** one Activity line with the method, the full path without its query, the status and the time, with the agent, the app and the owner's decision. Never a body, a header, a key or the app's reply. Owner: "full path, just not payload/body. store the verb too" |
| 19 | Does Your Space keep the app's reply to a call? | **Decided 2026-12-01:** not for a direct call. The agent gets the reply in the answer to its call. Owner: "agreed stop storing it" |
| 20 | What is kept of a write that waits for the owner, and of its reply? | **Decided 2026-12-01:** the waiting request is kept encrypted only while it waits, and deleted when it is approved, denied or expires. The app's reply to an approved write is kept encrypted for a set time, readable by that agent as often as it likes, then deleted. Owner: "we should keep the request in encrypted storage only for the duration it is needed"; "lets keep the response that was approved for some amount of time, then expire. read once might not be enough?" |
| 21 | How long are things kept? | **Decided 2026-12-01:** the owner chooses. Owner: "make it configurable, both should be possible and other expiration configs". The defaults are 90 days for Activity, 24 hours for a write to wait, and 24 hours for an approved write's reply. Decided 2026-12-02, with the owner's "thats fine" to each: the choices offered for each limit, that they are set on the Agents page, and that Activity already kept stays until the owner picks a limit |
| 22 | What happens to a waiting write, and to an approved write's reply, when a key changes? | **Decided 2026-12-02:** both stay, whichever key changes, because they belong to the agent and not to a key. Owner: "have both stay, the request and the response" |
| 23 | Which writes ask the owner first? | **Decided 2026-12-03:** none, unless the owner makes a rule for them. With Read and write, a write is allowed. The owner can say that a particular kind of write in an app needs approval, for that agent. Owner: "we shouldnt have a setting like "ask me before it deletes" it should instead be something like i can configure a specififc route and say that this route requires approval. default is if write is enabled, its allowed." **Recommended, not yet confirmed:** what a rule is made of, how it is matched, what happens to "ask me before every write", the first controls and suggested placeholders, what the agent can learn, and the limits |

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
   13). Nothing is bound to an installation.
3. **Call.** The agent names an installation, a method and a path under the API, with an optional
   query. The gateway checks the path is under the API and well formed, attaches the app's API key
   saved for that agent and app, and checks the response. The CLI command is `your-space agent call
   <installation-id> <METHOD> <path>`; `your-space agent apps` lists what the agent can reach.
   **Delivered**, with `POST`, `PATCH`, `PUT` and `DELETE` taking a JSON body of at most 32 KiB on
   standard input, and `agent apps` showing whether the agent may write to each app.
4. **Access.** Read only and Read and write are delivered. The owner's answer for the agent and app
   (decision 15) says whether a write is blocked or allowed. To be built. The owner's approval rules
   for the agent and app (decision 23) say which allowed writes wait for the owner first. A write
   that waits is shown to the owner in **Agents**, who approves it once or denies it.
5. **Kit change.** A change to an installed app's kit, source, commit, Compose file or images keeps
   its agents' keys. Removing the app ends them.
6. **Route-based access is removed** (decision 14): its tables, endpoints, commands and screens go,
   and nothing is migrated.
7. **Docs, the fixture kit and the owner's Twenty kit** move to the new format.
8. **Refusals.** Delivered. Every call that Your Space refuses says that Your Space blocked it
   (decision 17).
9. **Records.** Delivered. Your Space keeps no reply to a direct call, and the owner chooses how
   long Activity is kept (decisions 18 to 21).

## 6. How a Route That Asks Is Written

**Superseded (2026-11-30)** by [decision 15](#15-what-an-agent-may-do-in-an-app). The owner picks one
of four answers and writes no routes. What follows is the 2026-11-27 decision it replaces.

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
- Since decision 16 the agent's access to the app, and not this key, is what writes and asking
  first attach to.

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

## 15. What an Agent May Do in an App

**Superseded in part (2026-12-03)** by [decision 23](#23-which-writes-ask-first). The question keeps two
answers, Read only and Read and write. The two answers that ask below are replaced by approval rules.
The rest of this section stands.

**Decided (2026-11-30), worded (2026-12-01).** Decision 4 let every saved key send every method, and
decision 6 had the owner write the calls that ask as a method and a path. Neither suits an owner who
isn't a developer, and the access given while agents only read was described to the owner as read
access. The owner chose one question per agent per app, **What may this agent do in the app?**

- **Read only.** Your Space sends the agent's reads and blocks every write.
- **Read and write, and ask me before every write.** Each write waits for the owner.
- **Read and write, and ask me before it deletes.** A `DELETE` waits for the owner, and other
  writes run.
- **Read and write without asking.**

Access starts at Read only. The upgrade leaves all existing access at Read only, so no agent gains
writes the owner didn't choose. The API key's role in the app is still the limit (decision 2).

The owner asked for plain words on 2026-12-01: "the phrasing here is confusing. why not just call it
read and write?" So the answers say read and write, and so does everything a person or an agent
sees, including `your-space agent apps`, which tells the agent what it may do in each app.

Your Space tells a write from a read by its method alone. A `GET` is a read whatever the app does
with it. "Before it deletes" means a `DELETE` request, and not a deletion an app offers through
another method. Asking before every write has no such gap.

A write that asks is stored as the exact request (decision 20), shown to the owner in **Agents**,
and sent by Your Space when the owner approves it. The agent sends it once and reads the outcome by
its request ID. The approval is for that one request.

**Considered:** every saved key sending every method (decision 4), which would have turned access
given for reading into access that writes on upgrade; and a list of method and path patterns
(decision 6), which is precise but written in the app's API terms. Patterns remain possible later if
the four answers prove too coarse.

## 16. Whose the Access Is

**Decided (2026-12-01).** The owner: "agent's access isn't tied to a key, its tied to the identity.
and the key just allows the agent to use that identity in its requests. idk why there would be
different permissions for different keys. the configuration is tied to the identity."

There are two keys, and neither carries the access.

- Replacing the app's API key for an agent keeps that agent's access to the app as it was.
- Rotating the agent's own key keeps the agent's access to every app as it was.
- Removing the agent's access to an app clears it. Access given again later starts at Read only.

The screen, the guide and the CLI present the answer as what this agent may do in this app. The
API key is only how Your Space reaches the app.

## 17. What a Refusal Tells the Agent

**Decided (2026-12-01).** The owner: "inaccessible paths should clearly return as blocked by your
space, not potentially broken". Every failed call says who stopped it, in a field and in the first
words of its message.

- Your Space refused, and did not send the call. The message starts "Your Space blocked this call."
- The app refused. The message is "Your Space sent the call and the app refused it." The app's own
  status and error text are not passed on.
- Nobody refused. The app is stopped, or it gave no answer Your Space can pass on.
- The owner denied a write, or did not answer it in time.

A refusal reveals nothing outside the agent's own access. A call to an app that does not exist, to an
app the agent has no access to, and a write under Read only all get the same answer, so an agent
cannot learn whether an app it has no access to is installed.

The refusal also names the rule the call broke, such as "The body is larger than 32 KiB." or "The
path is outside the app API." The owner asked whether this "can be used to probe", and decided on
2026-12-01 to keep the reasons: "i think thats fine cause then agent can tell the user what went
wrong which is good for a non-technical consumer." The reasons are fixed rules that the guide
publishes, they describe only the agent's own input, and they are given only for an app the agent
already has access to.

**Considered:** two messages in all, one for access and one that lists every rule a call must meet.
It says less, and an agent with a slightly wrong path must work out which rule it broke.

## 18. What Your Space Records About a Call

**Decided (2026-12-01).** The owner: "im concerned about credentials/secrets/etc.. PII being recorded
here without a good reason", and on what to record: "full path, just not payload/body. store the verb
too".

Your Space records one Activity line for a call. The line has the time, the agent, the app, the
method, the full path without its query, the status, and the owner's decision for a write that
asked. It never has a body, a header, a key or the app's reply.

The path is recorded as the agent sent it, so a record's ID in the path is recorded. The query is
dropped, because search terms and filters travel there. For an access denial, Activity samples the
method alone because the gateway has not validated the submitted path against the app.

Nothing about a body, a header, a key or a reply is written to a log, an error message or a trace.

## 19. The App's Reply to a Direct Call

**Decided (2026-12-01).** The owner: "agreed stop storing it". The agent gets the app's reply in the
answer to its call, and Your Space keeps no copy. `your-space agent request` then returns only the
status of a direct call.

**Consequence.** With no reply kept, a request's status stays readable by the agent that made it
after the app's API key is replaced or removed. Decision 12 previously closed that lookup to
protect the stored reply. Direct calls now return their reply only in the original response.

**Cost, accepted:** an agent whose connection drops after the app answered reads again, and for a
write it knows the write succeeded but has lost what the app returned.

## 20. A Write That Waits, and Its Reply

**Decided (2026-12-01).** The owner: "we should keep the request in encrypted storage only for the
duration it is needed. if request expires, is approved/rejected, we do not need to keep the body and
other details around. just an audit log entry which should be minimal in terms of the data it
captures."

- A waiting write's method, path, query and body are kept encrypted under the installation's data
  key, the protection the app's API keys get.
- They are deleted, not hidden, the moment the write is approved, denied or expires. Removing the
  agent's access, returning it to Read only, disabling the agent or removing the app deletes them
  too, and the agent then reads the write as `stale`.
- Replacing the app's API key does not end a waiting write, because the write belongs to the
  agent's access (decision 16). An approved write is sent with the API key saved when it is
  approved. From that moment it is a call like any other, so a replacement of the API key between
  the approval and the send makes it `stale` and it is not sent, as FR-002 has it.
- What remains is the Activity line of decision 18, with the decision.

The app's reply to an approved write is the one reply Your Space keeps, because the agent is not
connected when Your Space sends the write. The owner: "lets keep the response that was approved for
some amount of time, then expire. read once might not be enough?" The reply is kept encrypted for a
set time after approval (decision 21). The agent that asked can read it as often as it likes in that
time. Then it is deleted.

The reply belongs to the agent's access and not to the app's API key (decision 16). Replacing the
API key leaves the reply readable for the rest of its time. Removing the agent's access, disabling
the agent or removing the app deletes it. Decision 19 removed stored replies to direct calls.

## 21. How Long Things Are Kept

**Decided (2026-12-01).** The owner, on Activity kept forever or deleted after 90 days: "make it
configurable, both should be possible and other expiration configs". The owner chooses three limits.
The owner confirmed the defaults the same day. Activity is kept 90 days, a write waits 24 hours, and
an approved write's reply is kept 24 hours.

**Decided (2026-12-02).** The choices offered for each limit, and the place. The owner: "thats fine".

| Setting | Choices | Default |
| --- | --- | --- |
| Keep Activity for | 30 days, 90 days, 1 year, forever | 90 days |
| A write waits for my answer for | 1 hour, 24 hours, 3 days, 7 days | 24 hours |
| Keep the app's reply to a write I approved for | 1 hour, 24 hours, 7 days | 24 hours |

The settings sit in a short section on the **Agents** page and are saved in the database. Your Space
has no general settings page, and a setting in the installation's `.env` is out of reach of an owner
who isn't a developer.

**Decided (2026-12-02).** The owner: "thats fine". An installation that already has Activity keeps it forever until
the owner picks a limit, so the upgrade deletes nothing. A new installation starts at 90 days.

**Considered:** a free number in place of fixed choices, which is more flexible and one more thing
to get wrong; settings in `.env`, which need a restart and a text editor; and applying 90 days to
existing installations, which is consistent and deletes older Activity on upgrade.

The 24 hours a write waits was decided on 2026-11-30 as a fixed time and is now this setting's
default.

## 22. Waiting Writes, Replies and Key Changes

**Decided (2026-12-02).** The owner first leaned toward dropping waiting writes when a key is
rotated, and then decided: "have both stay, the request and the response". The owner's reason is
that a reply is tied to an identity and not to a key. Waiting writes and the replies to approved
writes belong to the agent (decision 16), so rotating or revoking the agent's key leaves them as
they are, and so does replacing the app's API key (decision 20). An approval checks that the agent is enabled and may
still write to the app, and not which of the agent's keys asked.

**The leaked-key case.** An owner who rotates an agent's key because it leaked may find writes in the
queue that an intruder asked for. They are not sent unless the owner approves them, the owner sees
each exact request first, and they expire. Disabling the agent deletes them all. The guide says to
deny what waits after a leak.

**Considered:** dropping an agent's waiting writes whenever its key is rotated or revoked. It is safer
after a leak, and it throws away honest requests on every routine rotation.

## 23. Which Writes Ask First

**Decided (2026-12-03).** The owner reviewed the two answers that ask and replaced them: "this is
confusing, we shouldnt have a setting like "ask me before it deletes" it should instead be something
like i can configure a specififc route and say that this route requires approval. default is if
write is enabled, its allowed."

So the question of decision 15 has two answers, **Read only** and **Read and write**. With Read and
write, every write is sent unless it matches an **approval rule** the owner made for that agent and
app. A write that matches a rule waits for the owner, who approves it once or denies it.

A rule can cover a deletion offered through `POST`, for example. It covers only requests with the
chosen method and path. The same app can offer another way to delete the same record.

Everything already decided about a write that waits stays as it is. The waiting request is kept
encrypted only while it waits and is deleted when it is approved, denied or expires (decision 20).
What remains is the Activity line (decision 18). The owner's time limits apply (decision 21). A
waiting write and the reply to an approved write stay when either key changes (decision 22). A
refusal says who stopped the call (decision 17).

The open choices are the rule format (23a), matching (23b), the switch (23d), the first version's
controls and its suggested placeholders (both in 23e), discovery (23f) and limits (23g).
Section 23c restates who owns access. The proposed controls in 23e cover what happens to saved
rules when access changes. Section 23h describes the upgrade.

### 23a. What a rule is made of

**Recommended, not yet confirmed.** A rule is a method and a path pattern. The method is `POST`,
`PATCH`, `PUT` or `DELETE`, or any write. The pattern is a path under the app's API, in which a
segment can be a placeholder that matches any one segment, and the pattern can end in a wildcard that
matches everything below. `DELETE /rest/records/:id` matches a delete request for one record.
`POST /rest/settings/*` matches a post to a descendant such as `/rest/settings/notifications`.
A post to the collection itself would need the separate path `/rest/settings`.

The proposal uses the built-in Node.js 26 `URLPattern` pathname matcher for these three forms.
The API root and every segment the owner keeps as "this one" are literal, including punctuation
that has a special meaning in a pattern. Only the placeholders and wildcard selected by the rule
can match other values. A trailing wildcard matches descendants, while a one-segment placeholder
matches exactly one nonempty segment. Rules ignore the query and body.

**Alternatives:** the `path-to-regexp` package that Express already brings in, which has nearly the
same syntax and would become a direct dependency; or the `*` for one segment of the superseded
decision 6, which would be a matcher of our own.

### 23b. How a write is matched

**Recommended, not yet confirmed.** First apply FR-004's case-sensitive API boundary. For an
admitted path, rule creation and matching use the same once-decoded segments. They ignore ASCII
letter case and one trailing slash. The API root itself still matches the every-write switch.
The app receives the original path. A write that matches several rules waits once.

A saved rule takes effect through the final check before handoff to the app. If a new rule covers
a direct write before that handoff, the write must enter the queue or be refused if the queue is
full. A call already handed off may finish. Removing a rule affects future matching and never
releases a write already waiting. Approving that exact write satisfies all matching rules once.

**Alternative:** match case and trailing slashes exactly. This distinguishes addresses that a
case-sensitive app treats separately. The owner needs separate rules where an app accepts both.

### 23c. Whose the rules are

**Decided (2026-12-01).** Access belongs to the agent and app and survives rotation of either key
(decision 16). Removing access ends the grant. Read only blocks every write and drops waiting
writes (decision 20). On 2026-12-03 the owner chose approval rules scoped to that agent and app.

### 23d. Ask before every write

**Recommended, not yet confirmed.** It becomes a rule and stops being an answer. The rule is "any
write, anywhere in the app", and the screen offers it as one switch, **Ask me before every write**,
so an owner who wants to see everything needn't know what a pattern is. The owner can set the
switch before enabling writes, so even the first write waits.

**Alternatives:** keep it as a third answer, which is one more answer to explain beside the rules;
or drop it, which leaves the first version without a way to hold all writes in advance.

### 23e. How an owner adds a rule

An owner who isn't a developer doesn't know an app's paths, so typing a pattern can't be the only
way.

**Recommended, not yet confirmed, as the smallest first version.**

- **From Activity.** **Ask me next time** is available for a write with a recorded method and
  path under the current installation's API when the agent still has access. A sampled denial
  records only the method and cannot supply a path. The owner previews a rule for future calls by
  this agent to this app. The preview shows the method and address and explains that another
  request can have the same effect in the app. Saving a rule never repeats the original call.
- **Suggested placeholders.** The preview suggests "any" for a segment made of decimal digits
  or a UUID. The owner can switch any segment below the fixed API root, including a name such as
  `blue-folder`, between "this one" and "any" before saving. The alternative keeps every segment
  literal until the owner chooses one.
- **Manage the rules.** The owner's **Ask me before every write** switch covers the whole API,
  including its root. Removing that rule turns off the switch and preserves individual rules.
  The owner can remove each rule under the agent's App access. An edit opened before access was
  removed cannot change rules on a later grant.
  We recommend keeping saved rules when either key changes or the owner selects Read only.
  Restoring Read and write on the same grant would reactivate those rules. Removing access would
  delete them, so a later grant would start with no rules. These choices await owner confirmation.

The screen says "Ask me first" and shows a rule as an action and an address, such as "Delete ·
/rest/records/any". Activity uses the observed method and one placeholder per segment the owner
chooses. The first version offers no editor for arbitrary methods or trailing wildcard patterns.

**Later, not in the first version:** typing a rule by hand, and a kit that suggests the writes worth
asking about, shown to the owner when the app is installed. A kit's suggestions need a change to the
kit format, which decision 1 keeps to `api` and `key` for now.

**Alternative:** typing by hand as the first version. It is the least to build and suits only an
owner who reads API documentation.

### 23f. What the agent can learn

**Recommended, not yet confirmed.** An agent isn't shown the rules. It learns that a write asks only
when it sends one, because the answer is `pending` where it would have been the app's reply. That
tells it about its own access to an app it already has, and nothing about another agent, another
app, or whether a path exists in the app. A rule is matched before the app is called, so a waiting
write reveals nothing the app would have said. `your-space agent apps` keeps showing only whether
the agent may write.

**Alternative:** list the rules in `agent apps`, so an agent can tell its user in advance that a
write will ask. It shows the agent the owner's choices, which the owner was wary of.

### 23g. Limits

**Recommended, not yet confirmed.** An agent has at most 50 rules for one app, with one place
reserved for the every-write switch so it always works. A selective pattern can be at most 256
characters. If a proposed pattern is too long, the preview explains the limit and lets the owner
choose placeholders or the switch. Nothing is silently shortened or saved. A repeated save of
the same rule takes no extra place. An agent still has at most 20 writes waiting across all apps
(FR-006). At that limit a write requiring approval is refused before dispatch.

### 23h. What already exists

Nothing migrates. The two answers that ask were specified in decision 15 and never built on `main`,
so no installation has them. Every access is Read only or Read and write, and starts with no rules.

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
  and **Agents** says to revoke the old key
  in the app (decision 12). Saving the key already stored changes nothing.
- **FR-003**: Without a saved key the agent can't see or reach the app. Removing the key, disabling
  the agent or removing the app withdraws access. The agent's access to the app is Read
  only or Read and write (decisions 15 and 23). It starts at Read only, it stays
  through a replacement of the app's API key and a rotation of the agent's key, and it is cleared
  when the access is removed (decision 16).
- **FR-004**: An agent's call names an installation, a method, and a path under the kit's `api`, with
  an optional query. `GET` takes no body. `POST`, `PATCH`, `PUT` and `DELETE`
  take an optional JSON body of at most 32 KiB that goes to the app as it is. The path is up to 2048 characters of RFC 3986 path characters
  (unreserved, sub-delimiters other than `;`, `:`, `@` and percent-encoded octets) and `/`. A `;`,
  which some apps read as starting path parameters they strip before routing, is refused, so the
  gateway and the app see the same path. Percent-encoding is
  decoded once to check and match the path: a segment that decodes to `.` or `..`, or contains an
  encoded `/`, `\`, `;` or NUL, is refused, as is an empty segment other than a trailing one. The path is
  sent as given, and is under the `api` by its decoded segments,
  so an encoding can't move a call outside the API; the API's path matches
  whole segments, so `/rest` doesn't admit `/restricted`. A segment that still
  contains `%` after that one decode is refused, so an app that decodes again can't be led to a path
  the gateway didn't check. The path may end with a query after `?`; the gateway parses it and sends
  it encoded again, repeated names kept, and doesn't match it.
- **FR-005**: The gateway sends the call with that agent's key for that app only. The response is
  passed on unchanged as JSON of at most 256 KiB, and withheld when it contains an app key saved for
  that app by any agent. A write the app accepted has succeeded even when its response
  is withheld, because the app has already made it, and Your Space sends a write once and retries
  nothing.
- **FR-006**: A read runs directly. A write is blocked under Read only and runs
  directly under Read and write. Under the proposed approval rules (decision 23), a matching
  write waits for the owner, who approves or denies that one request in **Agents**. An approval is used once.
  Your Space sends the request itself, after checking again that the agent is enabled and may still
  write to the app, and otherwise sends nothing. An agent has at most 20 writes waiting. Exactly one
  of approval, denial, expiry, a return to Read only and removal of the access ends a waiting write,
  and whichever is recorded first wins. Disabling the agent or removing the app withdraws access.
  A change of either key ends none (decision 22). At handoff, an approved write requires the
  original grant to still allow writes, the agent to be enabled, the path to remain under the
  current kit's API, and the app key selected at approval to still be current. A failed recheck
  records `stale` and sends nothing. Rotation or revocation of the submitting agent key does not
  invalidate the owner's approval of a queued write. If the server stops between recording approval
  and sending the write, its status is `unknown`. The agent checks in the app and Your Space never
  resends the write.
- **FR-007**: A change to an installed app's kit, source, commit, Compose file or images keeps its
  agents' keys (decision 5). Removing an app ends them (decision 9). Journey 019's in-place kit
  updates rely on this and change no trigger of their own.
- **FR-008**: The migration drops route-based access (decision 14): the installation bindings, their
  credentials and the role grants, and the request columns that held approval previews and revisions.
  Pending requests become stale and saved results are cleared. Nothing is carried over.
- **FR-009**: Activity records an admitted call's method and path, without its query, with its status,
  its time, the agent, the app and the owner's decision (decision 18). A sampled access denial
  records the method and omits the unvalidated path. About a call, no
  body, header, key or reply is written to a log, an error message or a trace, or to the database
  outside what FR-015 keeps. The app's API keys the owner saves (FR-002) are not part of this rule.
- **FR-010**: The CLI has `your-space agent apps`, `your-space agent call <installation-id> <METHOD>
  <path>` and `your-space agent request <id>`; `invoke` and `actions` are gone.
  `--body-stdin` reads a write's body, and `agent apps` shows the agent's access to each app.
- **FR-011**: Tests cover a call under and outside the API, malformed paths, each agent's key sent
  alone, replacing and removing a key before and after the handoff, a kit change that keeps the key,
  removal that ends it, the upgrade from a workspace with route-based grants, refusing a kit with
  roles, routes or named credentials, and an app whose stored kit is in the old format, without
  access and saying why. Tests also cover a write
  blocked under Read only and sent under Read and write, and each refusal of FR-014. Tests cover that no
  reply to a direct call is kept and that Activity past the owner's limit is deleted. Not yet built
  are tests for the approval rules. A synthetic app must receive a matching approved write exactly
  once, a nonmatching permitted write directly, and zero calls for a matching write denied, expired
  or dropped. Tests must exercise literal and placeholder segments, case, encoding, trailing slashes,
  overlapping rules, the switch at the rule limit, queue capacity and isolation between grants.
  Tests must order rule edits and key changes on either side of handoff, and remove and regrant
  access before a late reply arrives. The owner journey must turn an Activity write into a rule,
  preview a named record as "this one" or "any", approve one write and deny another.
- **FR-012**: The agent access guide, 005's contracts, the decision record, the roadmap, the fixture
  kit and the owner's Twenty kit describe the new model.
- **FR-013**: Acceptance on the owner's installation: reinstall the app from its rewritten kit,
  keeping its data, paste a key for the agent and read through `agent call`. Journey 017's live
  write run repeats once writes are delivered.

- **FR-014**: Every failed call carries a message and says who stopped it. A refusal by
  Your Space starts "Your Space blocked this call." and is the same for an app that does not exist,
  an app the agent has no access to, and a write under Read only (decision 17). The CLI prints the
  message and who stopped the call.
- **FR-015**: Your Space keeps no reply to a direct call (decision 19). To be built. A waiting
  write's request is kept encrypted and deleted when the write is approved, denied, expired or
  dropped. The reply to an approved write is kept encrypted for the owner's set time, readable by
  the agent that asked, and then deleted (decision 20). The same grant must still exist when the
  reply arrives and when it is read. A reply that arrives after withdrawal or its retention
  deadline is discarded, including when access has since been granted again.
- **FR-016**: The owner sets how long Activity is kept, in a section of the **Agents** page, and
  Your Space deletes Activity that has passed the limit within a minute. To be built. The same
  section sets how long a write waits and how long an approved write's reply is kept (decision 21).

- **FR-017**: The proposed first version of decision 23 awaits owner confirmation. An Activity
  rule keeps the observed write method. The owner can keep individual path segments literal or
  make them single-segment placeholders below the fixed API root. Only the every-write switch
  covers all write methods and the whole API, including its root. The first version has no
  control for adding a custom trailing wildcard. A write whose method and decoded path match a
  rule waits for the owner. Rules follow the proposed lifetime in 23e. Only the owner sees the
  rules and can remove them under App access.

## Sources

- This repository after PR #143: `server/src/apps/agent-kit.ts`, `server/src/agents/*.ts`,
  `server/drizzle/0010_app_replacement.sql` and `0018_agent_credentials.sql` (`retire_agent_binding`),
  `web/src/components/AgentAccess.tsx`, `cli/src/commands/agent.ts`.
- The owner's live setup, read on 2026-11-27: one grant, role `editor`, credential `records`, every
  Editor route on Allow.
