# Feature Specification: Choose a Host Folder for an App Volume

**Status**: To do

**Feature Branch**: `spec/024-app-volume-folders`

**Created**: 2026-12-27

**Tracking**: YOURSPACE-72

**Input**: An owner wants repositories in a folder they maintain on the container host while Your Space manages their Git hosting app's database and configuration.

## User Scenarios & Testing

### User Story 1 - Choose where repositories live (Priority: P1)

In the existing install **Review**, the owner can open **Storage** and type a host folder for any eligible named volume. No volume is mapped by default. The review shows which services will see the folder, where it will appear and who can write to it.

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
2. **Given** an app removed with its data kept and its grants still valid, **when** the owner chooses **Reuse kept data** or uses `--reuse-data`, **then** the review identifies the saved choices and reinstalls with them even when no mount flag is repeated. A repeated choice must match the saved volume and path. Changing a path or supplying one for a previously managed volume refuses the entire reinstall and keeps its data.
3. **Given** the owner confirms **Delete data** after removal, **when** deletion completes, **then** the managed volumes and saved choices are gone. The host directory and all its contents remain, even if the directory was unavailable during deletion. A fresh install has no host access until the owner grants it again.
4. **Given** workspace metadata that once granted a folder, **when** the workspace is restored on the same or a different host, **then** the saved path is visible to the owner but grants no access, even if the path exists. The owner opens **Review storage** on the app's page, checks the folders and their consumers, and chooses **Confirm folders**. For a removed app, the same confirmation appears in the reinstall review. An operator reinstalling with `--reuse-data` can grant the folders afresh by supplying every saved mapping explicitly. Until confirmation the whole app stays stopped.

### Edge Cases

- **A declaration changes.** A new volume starts managed. If a mapped name disappears, is renamed or changes its consuming services, targets or access modes, the update or retained-data reinstall identifies the affected volume and refuses the candidate. The running version, saved choices and files survive. The owner can stay on that version or retry with a compatible declaration. If the kit drops the volume permanently, the owner can back up any managed data they need, remove the app, choose **Delete data**, and install fresh. The host files survive and the new install inherits no grant.
- **A folder is unavailable.** A refusal names the volume, gives the reason and says how to retry. No service starts against a substitute. A missing mount can leave an empty directory at the expected path. Only the deployment can establish that the intended storage is there. It must gate startup on mount availability and stop the app if the storage is lost.
- **Files already exist.** The app sees the selected directory's contents as they are, including an empty directory. Your Space neither seeds it from the image nor migrates existing files. Reuse preserves every existing volume's location, including managed volumes from older installations.

## Requirements

### Functional Requirements

- **FR-001** Review MUST offer each named volume declared in the kit's pinned Compose file and used by an included service, once per volume. It lists each consuming service, container target and access mode. The owner can select any subset. The server's `install-app` command MUST accept the same choices through repeatable `--mount volume=/absolute/path` flags. With no eligible volume, Review omits Storage.
- **FR-002** Only the signed-in workspace owner or installation operator MAY grant a folder. Review MUST identify the host directory and explain that the app can read its existing files and that writable services can create, overwrite or delete files. Each service MUST keep its declared target and mode. A stale review cannot authorize a changed mapping or declaration.
- **FR-003** Only the owner or operator supplies a host path. As in journey 002, Review first omits services behind Compose profiles. A host mount used only by an omitted service gives it no access and does not block the rest of the install. Review MUST refuse a kit request for host access, a host mount in any included service, or an external volume or volume driver option in the reviewed definition, even with a matching owner choice. Anonymous volumes, arbitrary container targets, knowledge bases and 021's kept folders are ineligible.
- **FR-004** Your Space MUST check all mappings together on the container host at review and at use. If any check fails or cannot be completed, Your Space refuses the operation for the **whole app** before any service gains access. An update MUST recheck immediately before stopping or replacing any current service, including before 019's pre-update copy. A refusal there leaves the current version running. If a later check fails at attachment or start, the app stays stopped until the owner fixes the source and retries.
  - **Restart.** Your Space MUST prevent the engine from independently starting any service of a mapped app, including after a crash, daemon restart or host reboot. Only a start through Your Space that revalidates the folders may run it. The deployment separately guards against missing media as described in **Edge Cases**.
  - **Source checks.** Your Space refuses unknown or duplicate volume names, malformed choices, relative paths, traversal, symlink components and sources that are missing or are not directories. The runtime acting on the container host must be able to inspect the source and attach it in the declared mode. The deployment prepares permissions for the app's own service accounts. Your Space never creates the directory, changes its permissions, exposes a parent or falls back to managed storage.
  - **Protected paths.** Your Space refuses the host root, the home-directory parents `/home` and `/Users`, and a whole account home. For the locations below, the source cannot equal, contain or sit inside any of them. Your Space compares absolute path components without scanning folder contents. A sibling with a similar name is distinct. The owner is responsible for the contents of their dedicated folder.
    - The protected system roots are `/bin`, `/boot`, `/dev`, `/etc`, `/lib`, `/lib64`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/usr`, `/var/lib`, `/var/log`, `/var/run`, `/System`, `/Library` and `/private`.
    - The installation protects the engine's configured data directory and control socket, its own workspace and secrets directories, and storage it manages for apps.
    - The protected credential directories are `.ssh`, `.gnupg`, `.aws`, `.docker` and `.kube` directly under a host account's home.
  - **Overlapping grants.** The same component comparison applies to other volumes' proposed, active and retained folders on this host. Concurrent dashboard and CLI installs cannot acquire overlapping directories. A failed or interrupted install leaves either its saved choice reserved for that installation or no grant and no attachment. A retry cannot give two volumes access.
- **FR-005** Your Space MUST preserve the saved choices across the lifecycle in story 2 and enforce the declaration rules in **Edge Cases**. Removal MUST detach every host folder. **Delete data** MUST explain which data Your Space deletes and which folders the owner keeps. Neither operation requires access to the folder's contents.
- **FR-006** Install Review and recovery guidance MUST explain that the owner backs up and restores host files separately. A database and its repositories may need restoring to the same point in time.
  - **Workspace restore.** Every restore of workspace metadata invalidates the restored folder grants, including on the same host after **Delete data**. Restore MUST stop affected apps before applying the metadata. Nothing may reattach or start them on a restored grant until the owner or operator checks the files at the saved paths and grants access again as in story 2. Retained apps stay removed, and reuse alone cannot confirm a restored grant. Restore never creates, populates or overwrites a host folder.
  - **App update rollback.** Journey 019's update review MUST name the mapped volumes excluded from its copy before consent. If a failed candidate could have written to a mapped folder, Your Space MUST stop the app, restore the previous definition and any managed copy, and pause before running *any* previous service, including a one-time migration. The app's page identifies the excluded folders, says whether the managed copy was restored or skipped, and keeps any recovery copy. The owner checks or restores matching data and chooses **Resume previous version**. Restarts and retries must honor the pause. Only after confirmation, revalidation and a successful start may automatic cleanup release the copy. If the candidate could never write a host folder, 019's usual rollback applies.
- **FR-007** Your Space MUST show source paths only to the owner or operator managing storage. It MUST omit them and file contents from app and agent metadata, ordinary logs, activity and shared diagnostics. Activity identifies the actor, app and volume. An agent key cannot inspect paths, grant folders or access files directly. App API permissions still govern requests through the app. A process with operator shell access acts with operator authority. Your Space cannot distinguish a person from automation using that shell.

### Key Entities

- A **declared volume** is a named place for an app's data in its pinned Compose file. The declaration identifies which services use it and how.
- A **folder choice** belongs to one installation and one declared volume. It records the owner's grant to use an existing, dedicated directory on the machine that runs the containers. All paths are interpreted on that host, including when the owner uses a remote browser or the server command.

## Success Criteria

### Measurable Outcomes

- **SC-001** Dashboard and CLI runs cover zero, one and two choices. Each marker appears in the intended folder or managed volume. A read-only service reads the marker and cannot overwrite it.
- **SC-002** For each lifecycle action in story 2 and the declaration changes in **Edge Cases**, both markers are found where expected. A test fails an update after it writes a host marker. The previous services, including its migration, stay stopped across a restart, and any managed copy is kept. After the owner aligns both markers and confirms recovery, the previous version starts and can release the copy. The test also covers a skipped copy.
- **SC-003** Tests exercise the refusal rules in FR-003 and FR-004. An omitted profile service's host mount does not block its siblings. The same mount in an included service refuses the install. Unsafe sources, including a directory replaced by a link after review, grant no access and create no fallback. A pre-stop refusal leaves the running version serving. Concurrent or interrupted installs never expose overlapping directories to two volumes.
- **SC-004** With synthetic paths and files, an owner can identify the folder and the recovery responsibility before confirming. An unauthorized user or agent cannot inspect or alter a mapping. Captured ordinary logs, activity and shared diagnostics disclose neither the synthetic host path nor file contents.
- **SC-005** With Your Space stopped, restart the engine and verify no service of a mapped app starts. Bring Your Space back with one source missing and verify the whole app waits, including a service that uses only managed storage. With the deployment holding startup because an empty directory remains after loss of a mount, the app waits until the intended storage is back. A checked start then reads the original marker.
- **SC-006** Restore metadata from before **Delete data** on both the original and a second host with an existing directory at the saved path. Neither app starts on the old grant. Only a fresh grant and successful checks let the app read the supplied files. Reusing restored data with no mount flags cannot revive an old grant.

## Assumptions

- The deployment prepares dedicated directories with the right permissions, avoids exposing the same storage through multiple paths, and controls mount identity, health and availability. Your Space takes a simple path. It has no storage target registry and does not discover hardware, devices, filesystems or virtual machines.
- Journey 024 narrows [002's FR-020 and FR-D04](../002-install-an-app/spec.md) only for folders the owner or operator grants to eligible volumes. Its profile-service exclusions still apply. [Journey 021](https://github.com/your-space-ai/your-space/pull/194) keeps additional folders *inside* an app in managed volumes. Those folders always stay managed. Whichever specification merges second should qualify 021's blanket statement about host folders with this distinction.
- The pre-stop check and recovery pause qualify [journey 019's update and rollback](../019-app-updates/spec.md#8-when-an-update-fails) only when 019 and 024 both ship. The [pending 019 amendment](https://github.com/your-space-ai/your-space/pull/195) covers retrying the update and retaining its copy.
- This journey covers install-time placement. Moving an installed app's data, changing a kit, providing backup tooling and sharing folders between apps are outside its scope. The [deployment decision](../../docs/architecture/decisions.md#owner-selected-host-folders) records the ownership boundary.
