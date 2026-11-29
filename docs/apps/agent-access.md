---
title: "Give an external agent access to one app"
---

An agent reads an installed app through Your Space with an API key you created in that app. You save one key for each agent and app. Your Space keeps the key on the server and adds it to that agent's requests. The agent holds only its own Your Space key and never sees the app's key.

## What the app's kit declares

The app's version 2 kit names the path of the app's API and the header its key is sent in:

```yaml
kit: 2
agentAccess:
  api: /rest
  key: {header: Authorization, scheme: Bearer}
```

- `api` is the path an agent may read: that path and everything under it. It matches whole path segments, so `/rest` doesn't admit `/restricted`.
- `key` is where Your Space puts the app's key: `Authorization` with `scheme: Bearer`, or `X-API-Key`, `API-Key` or `SecretKey` with no scheme.

A kit declares nothing else for agents. An app whose kit has no `agentAccess` stays available in its pane and offers agents nothing.

## Give an agent access

1. In the app, create an API key that can read only what this agent should see, read-only where the app offers that. The key's own permissions in the app are the limit: Your Space sends only GETs under the kit's path, and what a GET does is up to the app.
2. In Your Space, open **Agents**, create or choose the agent, and open the app under **App access**. Paste the key and choose **Save key**. The app then shows **Read access** for that agent.
3. Choose **Issue key** to give the agent its Your Space key. Store it in the agent's private environment as `YOUR_SPACE_AGENT_KEY`, and set `YOUR_SPACE_URL` to the workspace HTTPS origin, or HTTP on localhost for a local test.

Each agent has its own key for each app. To give a second agent the same app, create another key in the app and save it for that agent.

## Read from the agent machine

```sh
your-space agent apps --json
your-space agent call <installation-id> GET '/rest/people?limit=2' --json
your-space agent request <request-id> --json
```

`agent apps` lists each app the agent has a key for, with its installation ID and API path. A stopped app stays listed. `agent call` sends a GET under that path, with a query if you give one, and nothing else from the agent: no body and no headers. The path, with its query, is at most 2048 characters.

A call returns the app's JSON response under `result`, unchanged, up to 256 KiB. `agent request` returns the same result again for a day. Each call ends in one of these outcomes:

| Outcome | Meaning |
| --- | --- |
| `succeeded` | The app answered with a 2xx status other than `202 Accepted`, and its response was passed on. |
| `refused` | The app answered with a 4xx status, for example because the key is wrong or can't read that record. |
| `unknown` | The app didn't answer usably, or Your Space withheld the response: it wasn't JSON, was larger than 256 KiB, or contained an app key saved for this app. |
| `stale` | The key was replaced or removed, or the agent's own key stopped working, before the call was sent. |
| `denied` | The agent has no key for that app. |

**Agents → Activity** lists each call with its method and path, without the query.

## Replace a key or remove access

- **Replace.** Open the app under the agent's **App access**, paste the new key and choose **Save key**. Later calls use the new key, and results read with the old one are no longer available to the agent. Revoke the old key in the app.
- **Remove.** Choose **Remove access**, then revoke the key in the app. The agent can no longer list or read the app.
- Disabling an agent removes all its app keys. Removing an app removes every agent's key for it, also when you keep the app's data.

## Known limitations

Your Space withholds a response that contains an app key, but it checks only keys that are saved for that app when the call starts or when the response arrives. It keeps no copy of a key once you clear or replace it. So it won't recognize a key that was cleared before the call, or one that was saved and cleared while a single call was in progress. Your Space waits at most 15 seconds for the app to answer a call.

This matters only for an app whose API returns stored key values. Apps such as Twenty and Plane don't.

## Apps installed from a kit with roles and routes

Your Space no longer supports agent access through kit roles, routes and named credentials, or the approvals that went with them. A kit that lists `roles`, `routes`, `credential` or `credentials` is refused, with a message naming `api` and `key`. The `agent actions` and `agent invoke` commands are gone.

An app that was installed from such a kit keeps running, and **Agents** shows it as **Not available**. To give agents access again:

1. Rewrite the kit's `agentAccess` as above.
2. In **Apps**, remove the app and keep its data. Install it again from the rewritten kit with **Reuse kept data**.
3. Paste a key for each agent under **App access**.

Role grants, approval settings and the app credentials saved for an installation are not carried over.

Agents send only GETs for now: `agent call` takes no other method.
