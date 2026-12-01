// Public metadata from the owner API. A clear agent key appears only in issue/rotate responses, and an app's API key never.
import { useRef, useState } from "react";
import { queryOptions, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "./apps-api.ts";

export interface AgentInstallation {
  id: string;
  name: string;
  title?: string;
  source: string | null;
  /** The path of the app's API an agent may call. Unset when the app's stored kit is in the removed roles and routes form. */
  api?: string;
}

/** What the owner lets an agent do in an app beyond reading it, and whether a write asks first. */
export type AppWrites = "none" | "ask" | "ask_delete" | "allow";

/** A write an agent asked to make that waits for the owner, as the request the agent made. */
export interface WaitingWrite {
  id: string;
  agentId: string;
  installationId: string;
  method: string;
  /** The path, with its query. */
  path: string;
  body?: unknown;
  createdAt: string;
  expiresAt: string;
}

export interface Agent {
  id: string;
  name: string;
  disabled: boolean;
  keys: { id: string; revoked: boolean }[];
  /** The installations this agent has an app key saved for. */
  apps: string[];
  /** What the agent may do in each of those installations, by installation ID. */
  access: Record<string, AppWrites>;
}

export interface ActivityEntry {
  id: string;
  agentId: string;
  installationId: string;
  /** The method and path called, without the query. */
  call: string;
  status: string;
  /** The owner's answer to a write that asked. */
  decision: "approved" | "denied" | null;
  createdAt: string;
  ownerId: string;
}

/** The owner's time limits for what Your Space records about agents' calls. */
export interface AgentLimits {
  /** Days Activity is kept. Null keeps it forever. */
  activityDays: number | null;
  /** Hours a write waits for the owner's answer. */
  writeWaitHours: number;
  /** Hours the app's reply to a write the owner approved is kept. */
  replyHours: number;
}

export interface AgentDashboard {
  agents: Agent[];
  installations: AgentInstallation[];
  limits: AgentLimits;
  waiting: WaitingWrite[];
}

export const agentPath = "/api/agents";

/** How many agent writes wait for the owner, for the count beside the Agents link. */
export const waitingCountQuery = queryOptions({
  queryKey: ["agents", "waiting"],
  queryFn: () => api<{ count: number }>("GET", agentPath + "/waiting"),
  refetchInterval: 15_000,
  retry: false,
});

/** Keep secrets out of the global mutation cache. Block double submission. */
export function useAgentAction() {
  const client = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function run(work: () => Promise<void>, success: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
      setMessage(success);
      await client.invalidateQueries({ queryKey: ["agents"] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return { run, busy, error, message };
}
