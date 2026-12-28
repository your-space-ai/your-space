// Knowledge bases (journey 014) are Your Space's own folders of files.
import { queryOptions } from "@tanstack/react-query";
import { api } from "./apps-api.ts";

export interface KnowledgeBase {
  name: string;
  title: string;
  createdAt: string;
  deletionTag: string;
  /** The installed apps given it. */
  apps: { name: string; title: string }[];
  /** Its sync with a Google Drive folder, when it has one. */
  sync: KnowledgeSync | null;
}

export interface KnowledgeSync {
  folderId: string;
  running: boolean;
  lastSyncedAt: string | null;
  lastRunAt: string | null;
  result: "synced" | "failed" | null;
  /** rclone's own message for a sync that failed. */
  message: string | null;
}

export const knowledgeQuery = queryOptions({
  queryKey: ["knowledge"],
  queryFn: () => api<{ knowledgeBases: KnowledgeBase[] }>("GET", "/api/knowledge"),
  retry: false,
  // A sync runs in the background, so the page looks again while any knowledge base syncs.
  refetchInterval: (query) => (query.state.data?.knowledgeBases.some((base) => base.sync) ? 5_000 : false),
});

/** A name typed for a knowledge base, as its folder will be, in lower case with dashes for spaces. */
export function folderName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40);
}
