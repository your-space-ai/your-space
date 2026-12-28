import { isDeepStrictEqual as equal } from "node:util";
import type { Kit, Provenance } from "../db/schema.ts";
import { storedAgentAccess } from "./agent-kit.ts";
import type { SourceFile } from "./github.ts";
import type { CheckAnswer } from "./runtime-client.ts";
import type { AppRow } from "./service.ts";
import { kitEnv } from "./settings.ts";

interface ReviewLine {
  text: string;
  detail?: string;
  links?: string[];
  setting?: { name: string; secret: boolean };
}

interface UpdateCandidate {
  kit: Kit;
  file: SourceFile;
  source: SourceFile;
  installed: CheckAnswer;
  candidate: CheckAnswer;
  settings: { name: string; set: boolean; required: boolean; secret: boolean }[];
  changed: Set<string>;
  problems: string[];
}

export function updateReview(
  row: AppRow,
  input: UpdateCandidate,
  hosts: { host: string; source: string }[],
  defaults: { memory: number; cpus: number },
) {
  const { kit, file: kitFile, source, installed, candidate, settings, changed } = input;
  const changes: ReviewLine[] = [];
  const needsOk: ReviewLine[] = [];
  const problems = [...candidate.refusals.map((refusal) => refusal.reason), ...input.problems];
  const line = (text: string, detail: string, permission = false) => (permission ? needsOk : changes).push({ text, detail });
  const beforeAfter = (before?: string, after?: string) => `${before ?? "None"} → ${after ?? "None"}`;
  const difference = (first: string[], second: string[]) => [...new Set(first)].filter((v) => !second.includes(v)).sort();
  changes.push({ text: "A newer version of this app’s kit.", links: [row.kitSource!, kitFile.pinnedLink] });

  const provenance: Provenance = { kit: kitFile.read ?? null, compose: source.read ?? null };
  const readAs = (read?: Provenance["kit"]) => read?.read === "connection" ? `through @${read.login}’s GitHub connection` : read ? "publicly" : "read method unknown";
  const otherRepo = row.repo.toLowerCase() !== source.repo.toLowerCase();
  if (otherRepo || row.path !== source.path || row.commit !== source.commit || !equal(row.provenance?.compose, provenance.compose)) {
    line(otherRepo || row.path !== source.path ? "The app’s files now come from another place." : "The app’s own files have changed.",
      beforeAfter(`${row.repo}/${row.path} at ${row.commit} (${readAs(row.provenance?.compose)})`,
        `${source.repo}/${source.path} at ${source.commit} (${readAs(source.read)})`), otherRepo);
  }
  const priorPrivate = new Set<string>();
  if (row.provenance?.compose?.read === "connection") priorPrivate.add(row.repo.toLowerCase());
  if (row.provenance?.kit?.read === "connection") priorPrivate.add(kitFile.repo.toLowerCase());
  const privateRepos = [kitFile, source].filter((file) => file.read?.read === "connection").map((file) => file.repo.toLowerCase());
  for (const repo of difference(privateRepos, [...priorPrivate])) line("This version reads another private repository.", repo, true);

  const oldParts = installed.services.map((s) => s.name);
  const newParts = candidate.services.map((s) => s.name);
  for (const part of difference(newParts, oldParts)) line("Adds a part to the app.", part);
  for (const part of difference(oldParts, newParts)) line("Removes a part from the app.", part);
  const oldVolumes = installed.services.flatMap((s) => s.volumes);
  const newVolumes = candidate.services.flatMap((s) => s.volumes);
  for (const volume of difference(newVolumes, oldVolumes)) line("Adds a place for data.", volume);
  for (const volume of difference(oldVolumes, newVolumes)) line("Stops using data the app has.", `${volume} stays on disk until you delete the app’s data.`, true);

  const oldImages = installed.images.map((i) => ({ ...i, ...row.images[i.ref] }));
  const imageInfo = (image?: CheckAnswer["images"][number]) => image && `${image.ref} · ${image.digest ?? "unresolved"} · ${image.registry}${image.private ? " · Private image" : ""}`;
  const versions: string[] = [];
  for (const ref of new Set([...oldImages, ...candidate.images].map((i) => i.ref))) {
    const before = imageInfo(oldImages.find((i) => i.ref === ref));
    const after = imageInfo(candidate.images.find((i) => i.ref === ref));
    if (before !== after) versions.push(beforeAfter(before, after));
  }
  if (versions.length) line("The app runs different versions of its software.", versions.join("\n"));
  for (const part of candidate.services) {
    const old = installed.services.find((s) => s.name === part.name);
    if (old && old.image !== part.image) line("One part runs a different image.", `${part.name} · ${beforeAfter(old.image, part.image)}`);
  }
  for (const registry of difference(candidate.images.map((i) => i.registry), oldImages.map((i) => i.registry))) {
    line("This version gets software from another registry.", registry, true);
  }

  const adaptations = (list: CheckAnswer["adaptations"]) => list.map((a) => `${a.service} · ${a.detail}`);
  const oldAdaptations = adaptations(row.adaptations);
  const newAdaptations = adaptations(candidate.adaptations);
  for (const item of difference(newAdaptations, oldAdaptations)) line("Your Space makes a new adjustment to the app’s files.", item);
  for (const item of difference(oldAdaptations, newAdaptations)) line("Your Space no longer makes an adjustment to the app’s files.", item);

  const oldEnv = kitEnv(row.kit);
  const env = kitEnv(kit);
  for (const name of difference(Object.keys(oldEnv), Object.keys(env))) line("Removes a setting.", name);
  for (const setting of settings) {
    const name = setting.name;
    if (setting.required && !setting.set) {
      needsOk.push({ text: "This version needs a setting from you.", detail: name, setting: { name, secret: setting.secret } });
    } else if (!Object.hasOwn(oldEnv, name)) line("Adds a setting.", name);
    else if (changed.has(name)) line("Changes the value of a setting.", name);
    else if (!equal(oldEnv[name], env[name])) line("Changes how the kit defines a setting.", name);
  }
  for (const host of difference(kit.outbound ?? [], [...(row.kit?.outbound ?? []), ...hosts.map((h) => h.host)])) line("This version wants to reach another internet host.", host, true);
  for (const host of difference(hosts.filter((h) => h.source === "kit").map((h) => h.host), kit.outbound ?? [])) line("No longer needs an internet host.", host);

  for (const part of newParts) {
    const old = row.limits[part];
    const next = { ...defaults, ...kit.limits?.[part] };
    for (const key of ["memory", "cpus"] as const) {
      const was = old?.[key];
      const previousDefault = row.kit?.limits?.[part]?.[key] ?? defaults[key];
      if (was !== undefined && (row.limitOverrides?.[part]?.[key] || was !== previousDefault)) next[key] = was;
      if (was === next[key]) continue;
      const units = (value: number) => key === "memory" ? `${value / (1024 * 1024)} MiB` : `${value} CPUs`;
      const higher = next[key] > (was ?? defaults[key]);
      line(higher ? `One part may use more ${key === "memory" ? "memory" : "CPU time"}.` : "A part has a different resource limit.",
        `${part} · ${beforeAfter(was === undefined ? undefined : units(was), units(next[key]))}`, higher);
    }
  }
  const endpoint = (i?: Kit["interface"] | null) => i && `${i.service}:${i.port}`;
  if (!equal(row.interface, kit.interface ?? null)) {
    line("The place where the app opens changes.", beforeAfter(endpoint(row.interface) || undefined, endpoint(kit.interface) || undefined), !!row.publish);
    if (row.publish && !kit.interface) problems.push("Stop publishing this app before updating. The new kit has no interface to publish.");
  }
  if (row.pane !== (kit.pane ?? true)) line(kit.pane === false ? "Opens in its own tab." : "Can open inside Your Space.", `pane: ${kit.pane ?? true}`);

  const oldApi = storedAgentAccess(row.kit?.agentAccess);
  const newApi = kit.agentAccess;
  const describeApi = (api?: typeof oldApi) => api && `${api.api} · ${api.key.header}${api.key.scheme ? " " + api.key.scheme : ""}`;
  if (!equal(oldApi, newApi)) {
    line(newApi && oldApi ? "Agents with access will use a different API or key header." : newApi ? "The app now supports agent access." : "The app no longer offers agent access.",
      beforeAfter(describeApi(oldApi), describeApi(newApi)), !!oldApi && !!newApi);
  }
  const title = kit.title ?? source.repo.split("/")[1]!;
  if (row.title !== title) changes.push({ text: `Now called ${title}.` });
  return { changes, needsOk, problems };
}
