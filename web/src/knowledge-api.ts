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
}

export const knowledgeQuery = queryOptions({
  queryKey: ["knowledge"],
  queryFn: () => api<{ knowledgeBases: KnowledgeBase[] }>("GET", "/api/knowledge"),
  retry: false,
});

/** A name typed for a knowledge base, as its folder will be, in lower case with dashes for spaces. */
export function folderName(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 40);
}
