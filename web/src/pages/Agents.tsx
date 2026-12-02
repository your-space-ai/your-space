import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorMessage } from "../apps-api.ts";
import { agentPath, useAgentAction, type ActivityEntry, type Agent, type AgentDashboard, type AgentLimits, type WaitingWrite } from "../agents-api.ts";
import { ActionFeedback, AppAccess } from "../components/AgentAccess.tsx";

export function Agents() {
  const dashboard = useQuery({
    queryKey: ["agents", "dashboard"],
    queryFn: () => api<AgentDashboard>("GET", agentPath + "/dashboard"),
    gcTime: 0,
    retry: false,
    refetchInterval: 5000,
  });
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const create = useAgentAction();
  const data = dashboard.data;
  const agent = data?.agents.find((item) => item.id === selected) ?? data?.agents[0];
  // What became of the write the owner last answered. It is kept here so that it stays on the page
  // when the queue empties, and when a refresh of the page's data fails.
  const [decided, setDecided] = useState("");
  return (
    <main className="page agent-page">
      <h1>Agents</h1>
      {dashboard.isError && decided && <p role="status">{decided}</p>}
      {dashboard.isError ? (
        <div className="notice error" role="alert">
          {errorMessage(dashboard.error)}{" "}
          <button className="secondary" onClick={() => void dashboard.refetch()}>
            Retry
          </button>
        </div>
      ) : !data ? (
        <p>Loading agents…</p>
      ) : (
        <>
          <WaitingWrites data={data} decided={decided} onDecided={setDecided} />
          <section className="card" aria-label="Manage agents">
            <form
              className="inline"
              onSubmit={(event) => {
                event.preventDefault();
                void create.run(async () => {
                  const result = await api<{ id?: string }>("POST", agentPath, { name: name.trim() });
                  if (result?.id) setSelected(result.id);
                  setName("");
                }, "Agent created.");
              }}
            >
              <label>
                New agent name
                <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <button disabled={create.busy || !name.trim()}>Create agent</button>
            </form>
            <ActionFeedback action={create} />
            {agent ? (
              <>
                <label className="agent-picker">
                  Manage agent
                  <select value={agent.id} onChange={(e) => setSelected(e.target.value)}>
                    {data.agents.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                        {item.disabled ? " (disabled)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <AgentSettings key={agent.id} agent={agent} data={data} />
              </>
            ) : (
              <p className="muted">Create an agent to issue it a key and give it access to your apps.</p>
            )}
          </section>
          <Activity data={data} />
          <Limits data={data} />
        </>
      )}
    </main>
  );
}

function AgentSettings({ agent, data }: { agent: Agent; data: AgentDashboard }) {
  const action = useAgentAction();
  const [newName, setNewName] = useState(agent.name);
  const [secret, setSecret] = useState("");
  const [reveal, setReveal] = useState(false);
  const path = agentPath + "/" + encodeURIComponent(agent.id);
  function issue(rotateId?: string) {
    const endpoint = path + "/keys" + (rotateId ? "/" + encodeURIComponent(rotateId) + "/rotate" : "");
    void action.run(async () => {
      setSecret("");
      setReveal(false);
      const result = await api<{ key: string }>("POST", endpoint, {});
      setSecret(result.key);
    }, "Agent key issued.");
  }
  if (agent.disabled) return <p className="notice">This agent is disabled. Its keys cannot be used.</p>;
  return (
    <>
      <details className="agent-details">
        <summary>Identity settings</summary>
        <p className="small">
          Agent ID <code>{agent.id}</code>
        </p>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await api("PATCH", path, { name: newName.trim() });
            }, "Agent renamed.");
          }}
        >
          <label>
            Agent name
            <input value={newName} required maxLength={80} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <button className="secondary" disabled={action.busy || !newName.trim() || newName.trim() === agent.name}>
            Rename
          </button>
          <button
            type="button"
            className="danger-outline"
            disabled={action.busy}
            onClick={() => {
              if (window.confirm("Disable this agent? Its keys stop working and its app access is removed."))
                void action.run(async () => {
                  await api("PATCH", path, { disabled: true });
                  setSecret("");
                }, "Agent disabled.");
            }}
          >
            Disable agent
          </button>
        </form>
      </details>
      <h3>Agent keys</h3>
      {agent.keys.length ? (
        <ul className="rows" aria-label="Agent keys">
          {agent.keys.map((key) => (
            <li key={key.id}>
              <code>{key.id}</code>
              {key.revoked ? (
                <span className="muted">Revoked</span>
              ) : (
                <span className="actions">
                  <button
                    className="secondary"
                    disabled={action.busy}
                    onClick={() => {
                      if (window.confirm("Rotate this key? Its current value will stop working.")) issue(key.id);
                    }}
                  >
                    Rotate
                  </button>
                  <button
                    className="danger-outline"
                    disabled={action.busy}
                    onClick={() => {
                      if (window.confirm("Revoke this key? Other keys and app access stay active."))
                        void action.run(async () => {
                          await api("POST", path + "/keys/" + encodeURIComponent(key.id) + "/revoke", {});
                          setSecret("");
                        }, "Key revoked.");
                    }}
                  >
                    Revoke
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No keys issued.</p>
      )}
      <button className="secondary" disabled={action.busy} onClick={() => issue()}>
        Issue key
      </button>
      {secret && (
        <div className="notice secret" aria-label="New key">
          <label>
            New agent key
            <input
              aria-label="New agent key"
              type={reveal ? "text" : "password"}
              readOnly
              spellCheck={false}
              autoComplete="off"
              value={secret}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <p className="small">
            Save this key in the agent’s private environment. It is available only here, until dismissed.
          </p>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => setReveal(!reveal)}>
              {reveal ? "Hide" : "Show"} key
            </button>
            <button
              type="button"
              onClick={() => {
                setSecret("");
                setReveal(false);
              }}
            >
              Dismiss key
            </button>
          </div>
        </div>
      )}
      <ActionFeedback action={action} />
      <h3>App access</h3>
      {data.installations.length ? (
        <>
          <p className="muted">
            Choose an app and paste the API key this agent uses for it. Each agent has its own key for each app.
          </p>
          {data.installations.map((app) => (
            <AppAccess key={agent.id + ":" + app.id} agent={agent} app={app} />
          ))}
        </>
      ) : (
        <p className="muted">This agent has no app access. Install an app whose kit offers agent access to add it here.</p>
      )}
    </>
  );
}

const ACTIONS: Record<string, string> = { POST: "Create", PATCH: "Edit", PUT: "Replace", DELETE: "Delete" };

/** What became of a write the owner just answered, in the owner's words. */
const DECIDED: Record<string, string> = {
  succeeded: "Approved and sent. The app accepted the write.",
  refused: "Approved and sent, but the app refused the write.",
  unknown: "Approved, but Your Space couldn’t confirm that the app made the write. Check in the app before asking for it again.",
  stale: "Approved, but not sent. This agent’s access to the app changed after it asked.",
  rejected: "Denied. Nothing was sent.",
};

/** The writes agents asked to make that wait for the owner, and what became of the one just answered. */
function WaitingWrites({ data, decided, onDecided }: { data: AgentDashboard; decided: string; onDecided: (text: string) => void }) {
  if (!data.waiting.length && !decided) return null;
  return (
    <section className="card" aria-label="Waiting for you">
      <h2>Waiting for you</h2>
      {decided && <p role="status">{decided}</p>}
      {data.waiting.length > 0 && (
        <>
          <p className="muted">An agent asked for these writes. Approving one sends exactly what is shown, once.</p>
          <ul className="agent-waiting">
            {data.waiting.map((write) => (
              <Waiting key={write.id} write={write} data={data} onDecided={onDecided} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** One write an agent asked to make, with the exact request, for the owner to approve once or deny. */
function Waiting({ write, data, onDecided }: { write: WaitingWrite; data: AgentDashboard; onDecided: (text: string) => void }) {
  const action = useAgentAction();
  const app = data.installations.find((item) => item.id === write.installationId);
  const decide = (approve: boolean) =>
    void action.run(async () => {
      onDecided("");
      // This row leaves the page as soon as the request stops waiting, which can be before the answer
      // arrives, so what happened is reported to the section, which stays.
      try {
        const outcome = await api<{ status: string }>("POST", agentPath + "/requests/" + encodeURIComponent(write.id) + "/decision", { approve });
        onDecided(DECIDED[outcome.status] ?? "Answered. Activity shows the result.");
      } catch (error) {
        onDecided("Your answer may not have reached Your Space. Look for this request in Activity before answering again. " + errorMessage(error));
        throw error;
      }
    }, "");
  return (
    <li>
      <p>
        <strong>{data.agents.find((item) => item.id === write.agentId)?.name ?? write.agentId}</strong> wants to write to{" "}
        <strong>{app?.title || app?.name || write.installationId}</strong>.
      </p>
      <p>
        {ACTIONS[write.method] ?? write.method} · <code>{write.method + " " + write.path}</code>
      </p>
      {write.body === undefined ? (
        <p className="muted small">The request sends nothing else.</p>
      ) : (
        <pre className="small" aria-label="What the agent sends">
          {JSON.stringify(write.body, null, 2)}
        </pre>
      )}
      <p className="muted small">
        Asked <time dateTime={write.createdAt}>{new Date(write.createdAt).toLocaleString()}</time>. Waits until{" "}
        <time dateTime={write.expiresAt}>{new Date(write.expiresAt).toLocaleString()}</time>.
      </p>
      <div className="actions">
        <button disabled={action.busy} onClick={() => decide(true)}>
          Approve once
        </button>
        <button className="danger-outline" disabled={action.busy} onClick={() => decide(false)}>
          Deny
        </button>
      </div>
      <ActionFeedback action={action} />
    </li>
  );
}

type Choice = [number | null, string];
/** Each time limit the owner sets, with the label of its field and its choices. */
const LIMITS: { name: keyof AgentLimits; label: string; choices: Choice[] }[] = [
  { name: "activityDays", label: "Keep Activity for", choices: [[30, "30 days"], [90, "90 days"], [365, "1 year"], [null, "Forever"]] },
  { name: "writeWaitHours", label: "A write waits for my answer for", choices: [[1, "1 hour"], [24, "24 hours"], [72, "3 days"], [168, "7 days"]] },
  { name: "replyHours", label: "Keep the app’s reply to a write I approved for", choices: [[1, "1 hour"], [24, "24 hours"], [168, "7 days"]] },
];

/**
/**
 * How long the owner keeps what Your Space records about agents' calls, and how long a write waits. The
 * form shows each saved limit until the owner picks another, so a limit saved in another window appears
 * here too. A save sends only what the owner picked, and names the Activity limit this page showed so
 * the server can refuse a save made against an outdated page.
 */
function Limits({ data }: { data: AgentDashboard }) {
  const action = useAgentAction();
  // What the owner picked, and the saved Activity limit the page showed when the owner last picked one. A
  // save names that limit, so one saved in another window since then is noticed by the server.
  const [picked, setPicked] = useState<Partial<AgentLimits>>({});
  const [seen, setSeen] = useState<number | null>(null);
  const shown = { ...data.limits, ...picked };
  const pick = (name: keyof AgentLimits, value: number | null) => {
    const { [name]: _dropped, ...rest } = picked;
    if (name === "activityDays") setSeen(data.limits.activityDays);
    setPicked(value === data.limits[name] ? rest : { ...rest, [name]: value });
  };
  return (
    <section className="card" aria-label="Records and time limits">
      <h2>Records and time limits</h2>
      <p className="muted">
        Activity keeps one line for each call an agent makes, with its method, path, status and time, and a sample
        of the calls Your Space denied. It never holds what a call sent. Your Space keeps what the app answered
        only for a write you approved, so the agent can read it afterwards.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            // The picks are dropped whether or not the save went through. After a refusal the form then
            // shows the limits that are saved now, for the owner to check and pick again.
            try {
              await api("PUT", agentPath + "/limits", {
                ...picked,
                ...(Object.hasOwn(picked, "activityDays") ? { seenActivityDays: seen } : {}),
              });
            } finally {
              setPicked({});
            }
          }, "Saved.");
        }}
      >
        {LIMITS.map(({ name, label, choices }) => (
          <label key={name}>
            {label}
            <select
              value={String(shown[name])}
              disabled={action.busy}
              onChange={(e) => pick(name, e.target.value === "null" ? null : Number(e.target.value))}
            >
              {choices.map(([value, text]) => (
                <option key={text} value={String(value)}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        ))}
        {shown.activityDays !== null && data.limits.activityDays === null && (
          <p className="notice warning">Saving deletes Activity older than this, and it can’t be brought back.</p>
        )}
        <div className="actions">
          <button disabled={action.busy || !Object.keys(picked).length}>Save</button>
        </div>
      </form>
      <ActionFeedback action={action} />
    </section>
  );
}

function Activity({ data }: { data: AgentDashboard }) {
  const [cursors, setCursors] = useState<string[]>([]);
  const before = cursors.at(-1);
  const query = useQuery({
    queryKey: ["agents", "activity", before ?? ""],
    queryFn: () =>
      api<{ events: ActivityEntry[]; nextCursor: string | null }>(
        "GET",
        agentPath + "/activity" + (before ? "?before=" + encodeURIComponent(before) : ""),
      ),
    refetchInterval: before ? false : 5000,
    gcTime: 0,
    retry: false,
  });
  return (
    <section className="card" aria-label="Agent activity">
      <h2>Activity</h2>
      {query.isError ? (
        <p role="alert" className="notice error">
          {errorMessage(query.error)}{" "}
          <button className="secondary" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : query.isPending ? (
        <p>Loading activity…</p>
      ) : !query.data.events.length ? (
        <p className="muted">No recorded requests.</p>
      ) : (
        <ul className="rows agent-activity">
          {query.data.events.map((event) => (
            <li key={event.id}>
              <details>
                <summary>
                  <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
                  {" · "}
                  {data.agents.find((a) => a.id === event.agentId)?.name ?? event.agentId}
                  {" · "}
                  {event.call}
                  {" · "}
                  {event.status}
                  {event.decision && " · " + event.decision + " by you"}
                </summary>
                <dl className="small">
                  <dt>Request</dt>
                  <dd>
                    <code>{event.id}</code>
                  </dd>
                  <dt>App</dt>
                  <dd>
                    {data.installations.find((app) => app.id === event.installationId)?.name ??
                      event.installationId}
                  </dd>
                  <dt>Agent ID</dt>
                  <dd>{event.agentId}</dd>
                  <dt>Delegated by</dt>
                  <dd>{event.ownerId}</dd>
                </dl>
              </details>
            </li>
          ))}
        </ul>
      )}
      <div className="actions">
        {!!cursors.length && (
          <button type="button" className="secondary" onClick={() => setCursors(cursors.slice(0, -1))}>
            Newer requests
          </button>
        )}
        {query.data?.nextCursor && (
          <button
            type="button"
            className="secondary"
            onClick={() => setCursors([...cursors, query.data.nextCursor!])}
          >
            Older requests
          </button>
        )}
      </div>
    </section>
  );
}
