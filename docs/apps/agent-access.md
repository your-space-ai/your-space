---
title: "Give an external agent access to one app"
---

An agent uses an installed app through Your Space with an API key you created in that app. You save one key for each agent and app, and choose whether that agent may only read the app or also write to it, and whether a write asks you first. Your Space keeps the key on the server and adds it to that agent's requests. The agent holds only its own Your Space key and never sees the app's key.

## What the app's kit declares

The app's version 2 kit names the path of the app's API and the header its key is sent in:

```yaml
kit: 2
agentAccess:
  api: /rest
  key: {header: Authorization, scheme: Bearer}
```

- `api` is the path an agent may call: that path and everything under it. It matches whole path segments, so `/rest` doesn't admit `/restricted`.
- `key` is where Your Space puts the app's key: `Authorization` with `scheme: Bearer`, or `X-API-Key`, `API-Key` or `SecretKey` with no scheme.

A kit declares nothing else for agents. An app whose kit has no `agentAccess` stays available in its pane and offers agents nothing.

## Give an agent access

1. In the app, create an API key that can reach only what this agent should, read-only where the app offers that and the agent only reads. The key's own permissions in the app are the limit on what the agent can do there.
2. In Your Space, open **Agents**, create or choose the agent, and open the app under **App access**. Paste the key.
3. Answer **What may this agent do in the app?** and choose **Save**. The app then shows your answer for that agent.
   - **Read only** is the answer a new key starts with. Your Space sends only this agent's GETs, and what a GET does is up to the app.
   - **Read and write, and ask me before every write** holds each of this agent's `POST`, `PATCH`, `PUT` and `DELETE` requests until you approve it.
   - **Read and write, and ask me before it deletes** sends this agent's `POST`, `PATCH` and `PUT` requests and holds each `DELETE` request until you approve it.
   - **Read and write without asking** sends all of them. The agent can then create, edit and delete whatever the key allows in the app.
4. Choose **Issue key** to give the agent its Your Space key. Store it in the agent's private environment as `YOUR_SPACE_AGENT_KEY`, and set `YOUR_SPACE_URL` to the workspace HTTPS origin, or HTTP on localhost for a local test.

Your answer belongs to the agent and the app, not to a key. Replacing the app's API key keeps it, and so does rotating the agent's own Your Space key. Each agent has its own API key and its own answer for each app. To give a second agent the same app, create another key in the app and save it for that agent. You can change the answer at any time without pasting the key again.

## Call the app from the agent machine

```sh
your-space agent apps --json
your-space agent call <installation-id> GET '/rest/people?limit=2' --json
your-space agent call <installation-id> POST /rest/people --body-stdin --json < person.json
your-space agent call <installation-id> DELETE /rest/people/<id> --json
your-space agent request <request-id> --json
```

`agent apps` lists each app the agent has a key for, with its installation ID, its API path and `writes`, which is `none` when the agent may only read, `ask` when every write asks you first, `ask_delete` when a delete does, and `allow` when writes run without asking. A stopped app stays listed. `agent call` sends a `GET`, `POST`, `PATCH`, `PUT` or `DELETE` under that path, with a query if you give one. The path, with its query, is at most 2048 characters. The agent sends no headers.

A `POST`, `PATCH`, `PUT` or `DELETE` can carry a body. With `--body-stdin`, the JSON on standard input, of at most 32 KiB, is sent to the app as it is. Your Space doesn't check what a body says. The app checks it, as it does for any client using that key.

A call returns the app's JSON response under `result`, unchanged, up to 256 KiB. Your Space keeps no copy of the response to a direct call, so `agent request` returns only the status of an earlier call. The one exception is a write you approved, described under [Approve or deny a write](#approve-or-deny-a-write). Each call ends in one of these outcomes:

| Outcome | Meaning |
| --- | --- |
| `succeeded` | The app answered with a success status other than `202 Accepted`. For a read, its response was passed on. For a write, the app made the write, and its response was passed on unless Your Space withheld it. |
| `refused` | The app answered with a 4xx status, for example because the key is wrong or can't read that record. |
| `unknown` | The app didn't answer usably, or Your Space withheld a read's response: it wasn't JSON, was larger than 256 KiB, or contained an app key saved for this app. |
| `pending` | The write is waiting for you. The agent reads the outcome later with `agent request`. |
| `rejected` | You denied the write. It was not sent. |
| `expired` | You didn't answer before the write's time ran out, which is 24 hours unless you set another. The write was not sent. |
| `stale` | The key was replaced or removed, the agent's own key stopped working, or your answer stopped allowing the write, before the call was sent. A waiting write also goes stale when you remove the agent's access to the app or return it to Read only. Replacing the key leaves it waiting. |
| `denied` | The agent has no key for that app, or the call is a write and your answer for that agent and app is Read only. |

### When Your Space withholds a response

Your Space passes an app's response to the agent only when it is JSON, is at most 256 KiB, and contains none of the API keys saved for that app. Otherwise it withholds the response, and the agent gets no `result`.

- A read whose response is withheld is `unknown`, because the agent got nothing from it.
- A write the app answered with a success status other than `202 Accepted` is still `succeeded`, because the app has already made it. A `202 Accepted` only says the app queued the write, so that outcome is `unknown`. For example, an agent creates a note and the app answers with a page of HTML where Your Space expects JSON. The note exists, so Your Space reports `succeeded` without a `result`. Reporting it as failed would invite the agent to create the note a second time.

### When a call is refused

Every failed call says who stopped it, in a `blockedBy` field and in the first words of its message.

| `blockedBy` | Message starts with | Meaning |
| --- | --- | --- |
| `your-space` | "Your Space blocked this call." | Your Space did not send the call. The agent has no access to that app, may only read it, used a key that no longer works, or asked for a method, path or body Your Space does not send. The app and the connection are fine. |
| `app` | "Your Space sent the call and the app refused it." | The app answered with an error, for example because the key can't do that there. |
| absent | "Your Space sent the call and the app gave no usable answer." or "The app is not running" | Nobody refused. The app is stopped, or it did not answer in a form Your Space can pass on. |

`your-space agent apps` shows what the agent may do in each app, so an agent can check before it calls. The CLI exits with status 2 for a refused call and 3 when it could not reach Your Space at all.

Your Space sends each write once and never sends it again. When a write's outcome is `unknown`, the app may or may not have applied it, so check in the app before sending it again.

## Approve or deny a write

A write that asks you first appears on **Agents** under **Waiting for you**. Each entry names the agent and the app, and shows the method, the path and the exact JSON the agent wants to send.

- **Approve once** sends that request, once. The agent doesn't send it again. When it next runs `agent request` it gets the status, and the app's reply under `result` while Your Space still keeps it. A write that succeeded without a `result` was still made, and must not be sent again. Your approval covers that one request and nothing after it.
- **Deny** ends the request without sending it.

If the app is stopped when you choose **Approve once**, Your Space says so and sends nothing, and the write keeps waiting. Start the app and approve again before the write's time runs out.

A request you don't answer in time expires without being sent. The time is 24 hours unless you set another under **Records and time limits**. One agent can have at most 20 writes waiting, and Your Space refuses more until you answer some.

A waiting write belongs to the agent, not to a key. It stays in the queue when you replace the app's API key or rotate the agent's own key, and an approval sends it with the API key saved at that moment. It is dropped when you remove the agent's access to the app, return the access to Read only, disable the agent or remove the app. If you rotate an agent's key because it leaked, look through what is waiting and deny anything you don't recognize.

## What Your Space records

**Agents → Activity** keeps one line for each call, with the time, the agent, the app, the method, the path without its query, and the status. Activity never records what a call sent, its headers or a key. Your Space keeps what a call sent and what the app answered in the two cases described below, and nowhere else. A write that asked also shows whether you approved or denied it.

The path is recorded as the agent sent it, so a record's ID in the path is recorded. A search term or filter in the query is not.

Under **Records and time limits** on the Agents page you choose how long Activity is kept. The choices are 30 days, 90 days, 1 year and forever. A new installation keeps it 90 days. An installation that had Activity before this setting existed keeps it forever until you pick a limit. Picking a limit deletes older Activity, and it can't be brought back.

Two things are kept for a short time around a write that asks you first, both encrypted. The waiting request, with its body, is kept until you approve or deny it or its time runs out, and is deleted at that moment. The app's reply to a write you approved is kept so the agent can read it afterwards, for 24 hours unless you set another time, and is then deleted. The same section sets both times. Removing the agent's access, disabling the agent or removing the app deletes both at once.

## Replace a key or remove access

- **Replace.** Open the app under the agent's **App access**, paste the new key and choose **Save**. Later calls use the new key. Your answer about writes stays as it was. Revoke the old key in the app.
- **Remove.** Choose **Remove access**, then revoke the key in the app. The agent can no longer list or call the app. A key you save for it later starts as Read only.
- Disabling an agent removes all its app keys. Removing an app removes every agent's key for it, also when you keep the app's data.

## Known limitations

Your Space withholds a response that contains an app key, but it checks only keys that are saved for that app when the call starts or when the response arrives. It keeps no copy of a key once you clear or replace it. So it won't recognize a key that was cleared before the call, or one that was saved and cleared while a single call was in progress. Your Space waits at most 15 seconds for the app to answer a call.

This matters only for an app whose API returns stored key values. Apps such as Twenty and Plane don't.

An agent that may write can ask the app for anything the saved key allows. If that key may create API keys in the app, the agent can create one, and the app's response carries a key that Your Space has never seen and so passes on. Save a key whose role in the app can't manage API keys or members, or have every write ask you first.

Your Space decides by method alone whether a call is a write, and whether it is a delete. It doesn't know what a `POST` does in the app, and it treats every `GET` as a read. So **ask me before it deletes** holds `DELETE` requests, and not a deletion an app offers through another method. **Ask me before every write** holds `POST`, `PATCH`, `PUT` and `DELETE` alike. Neither answer holds a `GET`, so neither protects an app that changes data on a `GET`.

## Apps installed from a kit with roles and routes

Your Space no longer supports agent access through kit roles, routes and named credentials, or the approvals that went with them. A kit that lists `roles`, `routes`, `credential` or `credentials` is refused, with a message naming `api` and `key`. The `agent actions` and `agent invoke` commands are gone.

An app that was installed from such a kit keeps running, and **Agents** shows it as **Not available**. To give agents access again:

1. Rewrite the kit's `agentAccess` as above.
2. In **Apps**, remove the app and keep its data. Install it again from the rewritten kit with **Reuse kept data**.
3. Paste a key for each agent under **App access**.

Role grants, approval settings and the app credentials saved for an installation are not carried over.
