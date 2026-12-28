# Feature Specification: Choose a Host Folder for an App Volume

**Status**: To do

**Feature Branch**: `spec/024-app-volume-folders`

**Created**: 2026-12-27

**Tracking**: YOURSPACE-72

**Input**: An owner wants repositories in a folder they maintain on the container host while Your Space manages their Git hosting app's database and configuration.

## User Scenarios & Testing

### User Story 1 - Choose where repositories live (Priority: P1)

In the existing install **Review**, the owner can open **Storage** and type a host folder for any named volume. On a fresh install these controls are off. The review shows which services will see the folder, where it will appear and who can write to it.

**Why this priority**: An owner can place bulky repositories separately without taking responsibility for every file the app uses.

**Independent Test**: Install a synthetic Git hosting app twice on disposable installations. Its Compose file declares `data` at `/data` for SQLite and configuration and `repositories` at `/repos`. Create a repository through each app.

**Acceptance Scenarios**

1. **Given** the owner leaves Storage alone, **when** they install, **then** both volumes are managed and the install asks for no path.
2. **Given** the owner assigns only `repositories` to `/srv/example/repos`, **when** the app creates a repository, **then** its files appear in that host folder. SQLite and configuration stay in the managed `data` volume. A second service that mounts `repositories` read-only can read those files at its own declared target and cannot change them.
3. **Given** the same kit, **when** an operator runs `docker compose exec server install-app <kit-link> --mount repositories=/srv/example/repos`, **then** the result matches the dashboard choice. A second `--mount data=/srv/example/data` assigns the other volume independently.
4. **Given** a kit declares only `data`, **when** the owner reviews it, **then** only `data` is eligible. A Git hosting kit that currently keeps everything in `data` would first need a Compose file declaring a separate repositories volume and an app configured to use `/repos`.

### User Story 2 - Keep the same files through app maintenance (Priority: P1)

The owner finds the same repositories after app maintenance. Removing the app ends its access. The owner decides when to delete the files.

**Why this priority**: Starting against the wrong folder can make every repository appear lost.

**Independent Test**: Put distinct markers in a host folder and a managed volume. Follow both through a recreation, removal, reinstall with **Reuse kept data**, and removal followed by **Delete data**.

**Acceptance Scenarios**

1. **Given** a mixed installation, **when** the app or workspace restarts, its containers are recreated, or a compatible app update runs, **then** every service sees its original files with its original access.
2. **Given** a removed app, **when** the owner chooses **Reuse kept data** or uses `--reuse-data`, **then** the review identifies the saved choices and reinstalls with them even when no mount flag is repeated. A conflicting flag is refused before the app starts.
3. **Given** the owner confirms **Delete data** after removal, **when** deletion completes, **then** the managed volumes and saved choices are gone. The host directory and all its contents remain, even if the directory was unavailable during deletion. A fresh install has no host access until the owner grants it again.

### Edge Cases

- **A declaration changes.** A new volume starts managed. If a mapped name disappears, is renamed or changes its consuming services, targets or access modes, the update or retained-data reinstall identifies the affected volume and refuses the candidate. The owner can retry with a compatible declaration. The previous choices, files and running version survive the refusal.
- **A folder is unavailable.** If a check fails, the owner sees the volume, the reason and how to retry after correcting the host. No service starts against a substitute. A missing mount can leave an empty directory at the same path. A path check cannot tell whether that directory is the intended storage. The deployment must gate startup on mount availability and stop the app if the storage is lost.
- **Files already exist.** The app sees the selected directory's contents as they are, including an empty directory. Your Space neither seeds it from the image nor migrates existing files. Reuse preserves every existing volume's location, including managed volumes from older installations.

## Requirements

### Functional Requirements

- **FR-001** Review MUST offer each declared, used named volume once, with every service, container target and access mode. The owner can select any subset. The server's `install-app` command MUST accept the same choices through repeatable `--mount volume=/absolute/path` flags. With no eligible volume, Review omits Storage.
- **FR-002** Only the signed-in workspace owner or installation operator MAY grant a folder. Review MUST identify the host directory and explain that the app can read its existing files and that writable services can create, overwrite or delete files. Each service MUST keep its declared target and mode. A stale review cannot authorize a changed mapping or declaration.
- **FR-003** Kits and the Compose files they pin MUST NOT request host access, supply a host path or choose external volumes or driver options. Your Space MUST refuse those requests even if the owner supplies a mapping. Anonymous volumes, arbitrary container paths, shared knowledge bases and folders proposed by journey 021 are ineligible.
- **FR-004** Your Space MUST validate the whole selection on the container host at review and whenever it attaches or starts services. If any source is unsafe or its safety cannot be verified at use, the operation MUST fail before any service receives access.
  - Your Space MUST refuse malformed, unknown or duplicate volume choices, relative paths, traversal, symlink components, missing directories, files and insufficient permissions. It MUST NOT create a folder, change permissions, expose a parent or fall back to managed storage.
  - Your Space MUST refuse the host root and whole home directories. A source cannot equal, contain or sit inside a protected location or another volume's proposed, current or retained folder. Protected locations include system paths such as `/etc` and `/proc`, engine controls and sockets, credential stores such as `.ssh`, workspace data and other apps' storage.
- **FR-005** Your Space MUST preserve the saved choices across the lifecycle in story 2 and enforce the declaration rules in **Edge Cases**. Removal MUST detach every host folder. **Delete data** MUST explain which data Your Space deletes and which folders the owner keeps. Neither operation requires access to the folder's contents.
- **FR-006** Install Review and recovery guidance MUST explain that the owner backs up and restores host files separately. A database and its repositories may need restoring to the same point in time. Journey 019's update review MUST identify the folders excluded from its managed-volume copy before consent. A rollback MUST report that the app's changes there survive. Restoring workspace metadata restores the choices only. On a different host the owner or operator MUST supply the files and confirm the local folders before use. Restore MUST NOT create, populate or overwrite those folders.
- **FR-007** Your Space MUST show source paths only to the owner or operator managing storage. It MUST omit them and file contents from app and agent metadata, ordinary logs, activity and shared diagnostics. Activity identifies the actor, app and volume. An agent key cannot inspect paths, grant folders or access files directly. Existing app API permissions still govern reads and writes through the app.

### Key Entities

- A **declared volume** is a named place for an app's data in its pinned Compose file. The declaration identifies which services use it and how.
- A **folder choice** belongs to one installation and one declared volume. It records the owner's grant to use an existing, dedicated directory on the machine that runs the containers. All paths are interpreted on that host, including when the owner uses a remote browser or the server command.

## Success Criteria

### Measurable Outcomes

- **SC-001** Dashboard and CLI runs cover zero, one and two choices. Each marker appears in the intended folder or managed volume. A read-only service reads the marker and cannot overwrite it.
- **SC-002** For each lifecycle action in story 2 and the declaration changes in **Edge Cases**, both markers are found where expected. Only **Delete data** removes the managed marker. A failed update that changes the host marker leaves that change visible and the rollback report identifies the exclusion.
- **SC-003** Tests cover each refusal in FR-003 and FR-004, including a source replaced by a link after review and a folder missing at restart. Each refusal grants no new access, leaves existing files intact and creates no fallback directory or volume. A restore on a different host starts no mapped service until the operator has supplied the files and confirmed the local folder.
- **SC-004** With synthetic paths and files, an owner can identify the folder and the recovery responsibility before confirming. An unauthorized user or agent cannot inspect or alter a mapping. Captured ordinary logs, activity and shared diagnostics disclose neither the synthetic host path nor file contents.

## Assumptions

- The deployment prepares dedicated directories with the right permissions and controls mount identity, health and availability. Your Space takes a simple path. It has no storage target registry and does not discover hardware, devices, filesystems or virtual machines.
- Journey 024 extends the [existing install review](../002-install-an-app/spec.md). Updating in place is specified in [journey 019](../019-app-updates/spec.md), with a [pending amendment](https://github.com/your-space-ai/your-space/pull/195). Its update cases apply when both features ship. [Journey 021](https://github.com/your-space-ai/your-space/pull/194) proposes keeping additional folders *inside* an app in managed volumes. Host-folder selection does not depend on it.
- This journey covers install-time placement. Moving an installed app's data, changing a kit, providing backup tooling and sharing folders between apps are outside its scope. The [deployment decision](../../docs/architecture/decisions.md#owner-selected-host-folders) records the ownership boundary.
