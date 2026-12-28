// The sync containers (journey 014): what the runtime manager runs for each synced knowledge base.
// These tests read the Compose file it writes. The browser journey runs the containers for real.
import { describe, expect, it } from "vitest";
import { knowledgeVolume } from "../src/adapter.ts";
import { INSTALLATION, SpecError } from "../src/apps.ts";
import { fixtureEnabled, rcloneCommand, rcloneImage, RCLONE_IMAGE, SYNC_CAPABILITIES, syncFile, syncProject, syncStateVolume, validateSyncService } from "../src/sync.ts";

type Json = Record<string, unknown>;
const physicalVolumes = new Map(["course-notes", "recipes"].map((name) => [name, `${knowledgeVolume(INSTALLATION, name)}.4bbeacc0-e672-44a3-b3d5-0f338bfc10a1`]));
const file = (fixture = false, usernsHost = false) => syncFile({ rclone: RCLONE_IMAGE, socketVolume: "your-space_ys-sync", volumes: physicalVolumes, fixture, usernsHost });
const service = (name: string, fixture = false) => (file(fixture).services as Record<string, Json>)[`rclone-${name}`]!;

describe("a sync container", () => {
  it("is stock rclone pinned to a digest, and nothing else is accepted", () => {
    expect(rcloneImage({})).toBe(RCLONE_IMAGE);
    expect(rcloneImage({ YS_SYNC_IMAGE: RCLONE_IMAGE })).toBe(RCLONE_IMAGE);
    for (const image of ["rclone/rclone:latest", "rclone/rclone", `someone/rclone@${RCLONE_IMAGE.split("@")[1]}`]) expect(() => rcloneImage({ YS_SYNC_IMAGE: image }), image).toThrow();
  });

  it("runs rclone's remote control on its socket only, with its configuration in memory and a umask of 0", () => {
    const command = rcloneCommand();
    expect(command).toContain("umask 0");
    expect(command).toContain("rclone rcd --config ''");
    expect(command).toContain("--rc-addr unix:///run/ys-sync/rc.sock");
    expect(command).not.toMatch(/--rc-addr\s+(?!unix:)/);
  });

  it("is root with two capabilities, a read-only root, no secret in its environment and a graceful stop", () => {
    const sync = service("course-notes");
    expect(sync).toMatchObject({
      image: RCLONE_IMAGE,
      user: "0:0",
      read_only: true,
      cap_drop: ["ALL"],
      cap_add: SYNC_CAPABILITIES,
      security_opt: ["no-new-privileges:true"],
      stop_signal: "SIGINT",
      restart: "unless-stopped",
      environment: { HOME: "/tmp", XDG_CACHE_HOME: "/state" },
    });
    expect(SYNC_CAPABILITIES).toEqual(["DAC_OVERRIDE", "FOWNER"]);
    expect(sync).not.toHaveProperty("ports");
    expect(sync).not.toHaveProperty("privileged");
  });

  it("mounts only its own knowledge base, working files and socket folder", () => {
    const volumes = file().volumes as Record<string, Json>;
    for (const name of ["course-notes", "recipes"]) {
      const mounts = service(name).volumes as { source: string; target: string; volume: Json }[];
      expect(mounts.map((mount) => [mount.source, mount.target])).toEqual([
        ["socket", "/run/ys-sync"],
        [`kb-${name}`, `/knowledge/${name}`],
        [`state-${name}`, "/state"],
      ]);
      // Its folder of the socket volume, which the server mounts whole.
      expect(mounts[0]!.volume).toMatchObject({ subpath: name });
      expect(volumes[`kb-${name}`]).toEqual({ external: true, name: physicalVolumes.get(name) });
      expect(volumes[`state-${name}`]).toEqual({ external: true, name: syncStateVolume(name) });
    }
    expect(JSON.stringify(service("recipes"))).not.toContain("course-notes");
  });

  it("is on an ordinary network of the sync's own, with traffic between its containers off, in a project that is no app's", () => {
    const written = file();
    expect(written.name).toBe(syncProject());
    expect(written.networks).toEqual({ sync: { driver: "bridge", driver_opts: { "com.docker.network.bridge.enable_icc": "false" }, labels: expect.any(Object) } });
    expect(service("course-notes").networks).toEqual({ sync: {} });
    expect((service("course-notes").labels as Json)["ai.your-space.app"]).toBeUndefined();
  });

  it("runs in the engine's own user name space only when the server does", () => {
    expect(service("course-notes")).not.toHaveProperty("userns_mode");
    expect((file(false, true).services as Record<string, Json>)["rclone-course-notes"]).toMatchObject({ userns_mode: "host" });
  });

  it("gets the tests' remote only when the tests' own setting says so", () => {
    expect(fixtureEnabled({})).toBe(false);
    expect(fixtureEnabled({ YS_E2E_SYNC_FIXTURE: "1" })).toBe(true);
    expect(JSON.stringify(file())).not.toContain("/remote");
    expect((service("course-notes", true).volumes as { target: string }[]).map((mount) => mount.target)).toContain("/remote");
  });
});

describe("the request for sync containers", () => {
  it("requires one original generation for each distinct name", () => {
    const base = { name: "recipes", generation: "4bbeacc0-e672-44a3-b3d5-0f338bfc10a1" };
    expect(validateSyncService({ knowledgeBases: [base] })).toEqual([base]);
    for (const input of [[base, base], ["recipes"], [{ ...base, generation: "unknown" }]]) {
      expect(() => validateSyncService({ knowledgeBases: input })).toThrow(SpecError);
    }
    expect(validateSyncService({ knowledgeBases: [] })).toEqual([]);
    for (const bad of [{}, { knowledgeBases: "notes" }, { knowledgeBases: ["Notes"] }, { knowledgeBases: [7] }, { knowledgeBases: Array.from({ length: 101 }, (_, i) => `n${i}`) }]) {
      expect(() => validateSyncService(bad), JSON.stringify(bad).slice(0, 60)).toThrow(SpecError);
    }
  });
});
