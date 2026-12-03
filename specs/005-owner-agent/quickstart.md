# Candidate acceptance walkthrough

**Access per app (2026-11-29).** The owner saves one app API key per agent per app, and the agent reads under the API path the app's kit declares; there are no roles, routes or approvals ([decision](../../docs/architecture/decisions.md#agent-writes)). Steps 3 to 5 use reads. Since 2026-11-30 an agent the owner allows can also write records; the steps for writes are under [Writes and asking first](#writes-and-asking-first).

Use a disposable workspace, an independent app installation and synthetic records. Record exact platform commit, integration build, app image and external agent version in local test evidence. Keep credentials and private app data out of evidence.

1. Open the web dashboard, install the pinned app, complete app-side owner linking, and create two API keys in the app, each with only the access one agent should have. Create an agent named “Test agent” and issue its own key.
2. The owner injects the key into the selected external agent’s private environment as `YOUR_SPACE_AGENT_KEY` and sets `YOUR_SPACE_URL`. Give the agent the CLI and a reachable workspace address. Supply no personal login, app token, model secret from another system, or operator access. Redact the secret from tool traces, command echo and diagnostics. Keep each agent’s key independent.
3. Try `your-space agent apps` with no app key saved: the list is empty and a call is denied. In **Agents**, open the app under the agent's **App access** and paste the first app key. Ask the real agent to list its apps, list records, and call a path outside the app's API path. Record the permitted read and the refused call.
4. Ask the agent to read one record. Verify it gets the app's response unchanged and can read the result again by its request ID. Check the owner-visible activity records match the agent, the app, and the method and path called.
5. Verify no agent result or dashboard response exposes the app key. Create a second agent with the second app key and confirm each agent's calls carry its own key, and that neither reads the other's results. Confirm an agent without a key for another installation cannot reach it. Replace the first agent's app key while it is running and repeat; then remove it and verify the app is no longer listed. Rotate the agent's own key, then disable the agent; verify the old key, then all keys, lose access as expected.
6. Repeat gateway access on localhost and over remote HTTPS. Exercise browser-published app access separately: it must confer no agent authority. Recheck app keys after restart, and verify uninstalling the app removes them and a reinstall starts with none. Revoke the test credentials and remove them from the agent environment. Record observed outcomes and unsupported paths alongside synthetic CI results.

## Writes and asking first

Writes follow [journey 018](../018-app-access/spec.md). Run these checks after step 4, while the agent still has its app key and before step 5 replaces and removes it:

- With the owner's answer at Read only, ask the agent to create a record and verify the call is denied and nothing changes upstream. Choose **Read and write**, then create one synthetic record and edit a field on it with an app key that can write. Verify the new field value and preserved unrelated fields. Return to Read only and verify the next write is denied.
- Choose an answer that asks, verify the matching call waits for the owner, approve one and deny another, and verify the approved one is sent once and the denied one changes nothing upstream.
