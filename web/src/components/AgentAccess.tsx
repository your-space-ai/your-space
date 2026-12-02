import { useState } from "react";
import { api } from "../apps-api.ts";
import { agentPath, useAgentAction, type Agent, type AgentInstallation, type AppWrites } from "../agents-api.ts";

/** Each answer as the form asks it, and as the app's summary line shows it. */
const WRITES: [AppWrites, string, string][] = [
  ["none", "Read only", "Read only"],
  ["ask", "Read and write, and ask me before every write", "Read and write, asks first"],
  ["ask_delete", "Read and write, and ask me before it deletes", "Read and write, asks before a DELETE"],
  ["allow", "Read and write without asking", "Read and write"],
];
const HINTS: Record<AppWrites, string> = {
  none: "",
  ask: "Each write waits on this page, under Waiting for you, until you approve or deny it. A write you don’t answer in time isn’t made.",
  ask_delete:
    "The agent can create and edit whatever this key allows without asking you. A request to delete waits on this page, under Waiting for you. Your Space recognizes a delete by its DELETE method, so an app that deletes some other way isn’t asked about.",
  allow: "The agent can create, edit and delete whatever this key allows, without asking you.",
};

export function ActionFeedback({ action }: { action: ReturnType<typeof useAgentAction> }) {
  return (
    <>
      {action.error && (
        <p className="notice error" role="alert">
          {action.error}
        </p>
      )}
      {action.message && <p role="status">{action.message}</p>}
    </>
  );
}

/**
 * The app API key one agent uses for one installed app, and whether the agent may write there. The
 * owner saves or replaces the key, chooses what the agent may do, or removes the access.
 */
export function AppAccess({ agent, app }: { agent: Agent; app: AgentInstallation }) {
  const action = useAgentAction();
  const [key, setKey] = useState("");
  const [picked, setPicked] = useState<AppWrites>();
  // The answer the server has, or nothing when this agent has no access to the app.
  const saved = agent.apps.includes(app.id) ? (agent.access[app.id] ?? "none") : undefined;
  const writes = picked ?? saved ?? "none";
  const title = app.title || app.name;
  const path = agentPath + "/" + encodeURIComponent(agent.id) + "/apps/" + encodeURIComponent(app.id);
  return (
    <details className="agent-details">
      <summary>
        {title} · {saved ? WRITES.find(([value]) => value === saved)?.[2] : app.api ? "No access" : "Not available"}
      </summary>
      {app.api ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              // The answer is sent only when the owner picked one here, so saving a key alone keeps the
              // answer the server has, which another tab may have changed.
              await api("PUT", path, { ...(key ? { key } : {}), ...(picked ? { writes: picked } : {}) });
              setKey("");
              setPicked(undefined);
            }, "Saved.");
          }}
        >
          <p className="muted small">
            Paste an API key you created in {title}. Your Space sends it with this agent’s requests under{" "}
            <code>{app.api}</code>, and the agent never sees it. The key decides what {title} allows, so use one that
            can reach only what this agent should.
          </p>
          <label>
            {saved ? "Replacement API key" : "API key"}
            <input
              type="password"
              autoComplete="new-password"
              value={key}
              required={!saved}
              disabled={action.busy}
              maxLength={4096}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          {saved && key && (
            <p className="notice warning">
              Saving a different key replaces the one this agent uses. Revoke the replaced key in {title} afterwards.
            </p>
          )}
          <fieldset className="mode-choice" disabled={action.busy}>
            <legend>What may this agent do in {title}?</legend>
            {WRITES.map(([value, label]) => (
              <label key={value} className="checkbox">
                <input
                  type="radio"
                  name={"writes-" + agent.id + "-" + app.id}
                  checked={writes === value}
                  onChange={() => setPicked(value === (saved ?? "none") ? undefined : value)}
                />{" "}
                {label}
              </label>
            ))}
          </fieldset>
          {HINTS[writes] && <p className="muted small">{HINTS[writes]}</p>}
          <div className="actions">
            <button disabled={action.busy || !(key || (saved && writes !== saved))}>Save</button>
            {saved && (
              <button
                className="danger-outline"
                type="button"
                disabled={action.busy}
                onClick={() => {
                  if (window.confirm(`Remove this agent’s access to ${title}? Revoke its key in ${title} too.`))
                    void action.run(async () => {
                      await api("PUT", path, { key: null });
                      setKey("");
                      setPicked(undefined);
                    }, "Access removed.");
                }}
              >
                Remove access
              </button>
            )}
          </div>
        </form>
      ) : (
        <p className="notice warning">
          This app was installed from a kit that lists roles and routes, which Your Space no longer supports. To give
          agents access, remove the app, keeping its data, and install it again from a kit that names <code>api</code>{" "}
          and <code>key</code>.
        </p>
      )}
      <p className="muted small">
        Kit source: <code>{app.source || "Unknown"}</code>
      </p>
      <ActionFeedback action={action} />
    </details>
  );
}
