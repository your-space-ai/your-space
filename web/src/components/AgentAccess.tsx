import { useState } from "react";
import { api } from "../apps-api.ts";
import { agentPath, useAgentAction, type Agent, type AgentInstallation } from "../agents-api.ts";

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

/** The app API key one agent uses for one installed app: save it, replace it, or remove the access. */
export function AppAccess({ agent, app }: { agent: Agent; app: AgentInstallation }) {
  const action = useAgentAction();
  const [key, setKey] = useState("");
  const saved = agent.apps.includes(app.id);
  const title = app.title || app.name;
  const path = agentPath + "/" + encodeURIComponent(agent.id) + "/apps/" + encodeURIComponent(app.id);
  return (
    <details className="agent-details">
      <summary>
        {title} · {saved ? "Read access" : app.api ? "No access" : "Not available"}
      </summary>
      {app.api ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await api("PUT", path, { key });
              setKey("");
            }, "Key saved.");
          }}
        >
          <p className="muted small">
            Paste an API key you created in {title}. Your Space sends it with this agent’s GET requests under{" "}
            <code>{app.api}</code>, and the agent never sees it. Use a key that can read only what this agent should
            see.
          </p>
          <label>
            {saved ? "Replacement API key" : "API key"}
            <input
              type="password"
              autoComplete="new-password"
              value={key}
              required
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
          <div className="actions">
            <button disabled={action.busy || !key}>Save key</button>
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
