# Feature Specification: Choose a Host Folder for an App Volume

**Status**: To do

**Feature Branch**: `spec/024-app-volume-folders`

**Created**: 2026-12-27

**Tracking**: YOURSPACE-72

**Input**: An owner wants a Git hosting app's repositories in a directory of their choice. Your Space should manage that volume just as it manages the app's database and configuration at their default location.

## User Scenarios & Testing

### User Story 1 - Place the repositories (Priority: P1)

In the existing install **Review**, the owner can open **Storage** and enter an absolute directory on the container host for each named volume. No volume is mapped by default.

**Why this priority**: The owner can choose where bulky data lives without giving up its normal recovery and deletion behavior.

**Independent Test**: Install a synthetic Git hosting app with `data` at `/data` for SQLite and configuration, and `repositories` at `/repos`. Create a repository through the app.

**Acceptance Scenarios**

1. **Given** the owner leaves Storage alone, **when** they install, **then** both volumes use default placement and no path is required.
2. **Given** the owner maps only `repositories` to an existing empty `/srv/example/repos`, **when** the app writes a repository, **then** its files appear there. SQLite and configuration stay in `data`. A second service with read-only access to `repositories` reads those same files at its own target and cannot overwrite them.
3. **Given** the same kit, **when** the operator runs `docker compose exec server install-app <kit-link> --mount repositories=/srv/example/repos`, **then** the result matches the dashboard. A second `--mount data=/srv/example/data` places the other volume independently.
4. **Given** a kit's pinned Compose file declares only `data`, **when** the owner reviews it, **then** that is the only choice. Placing just the repositories requires the app to use `/repos` and its Compose file to declare a separate volume there.

### User Story 2 - Recover, retain and delete the same data (Priority: P1)

The owner can recover a database and its repositories together. **Remove app** keeps both. **Delete data** deletes both after confirmation.

**Why this priority**: A database restored without the matching repositories can refer to files that no longer exist.

**Independent Test**: Put matching version markers in a default volume and a selected folder. Keep a third marker in a sibling folder. Exercise a failed update, removal, reinstall with kept data, and confirmed deletion.

**Acceptance Scenarios**

1. **Given** the app restarts, is recreated or takes a compatible update, **when** it starts, **then** its services see the same volumes with their original access.
2. **Given** journey 019's pre-update copy is enabled, **when** an update changes both markers and fails, **then** rollback restores both to the same pre-update point before the previous version or a one-time service runs. If the owner explicitly skipped the copy, 019 restores the definition and leaves both volumes as the candidate left them.
3. **Given** the owner removes the app, **when** they select **Reuse kept data** or run `install-app --reuse-data`, **then** the app reuses both verified volumes without repeating mount flags. A conflicting path or a new mapping for a previously default volume refuses the reinstall.
4. **Given** the removed app still has both volumes, **when** the owner confirms **Delete data**, **then** the database and repository markers disappear. The selected directory remains empty and the sibling marker stays intact.

### User Story 3 - Decide what happens to each affected volume on update (Priority: P1)

Before the app stops, the update review identifies every mapped volume the candidate removes, renames or changes. For each it shows the saved host path, the old and new services, container targets and access modes, and the consequences of **Keep on disk** and **Remove**.

**Why this priority**: A kit change must never decide who can read the owner's repositories or whether to erase them.

**Independent Test**: Update a fixture that drops one mapped volume and changes the consumer of another. Choose a different outcome for each and repeat with cancellation and a failed candidate.

**Acceptance Scenarios**

1. **Given** either choice is unanswered, **when** the owner tries to update, **then** the current version keeps running. Neither choice is preselected. Confirming **Remove** names the folder and warns that its volume contents will be erased after success. Journey 019's update CLI reports the affected volumes and directs the operator to Review. Unattended mode and `--yes` cannot bypass the decision.
2. **Given** the owner chooses **Keep on disk**, **when** the update succeeds, **then** the old attachment ends and the contents remain on disk. Review explains that the installation retains this volume and lists it in a later **Delete data** confirmation. A changed consumer or replacement mapping requires a separate explicit grant. Keeping a volume alone grants the candidate no access.
3. **Given** the owner confirms **Remove** for one old volume, **when** the update succeeds, **then** Your Space deletes only that verified volume's contents after the candidate is running successfully. Cancellation, failure or rollback discards the pending removal. A retry cannot delete a volume reused by the new version.

### Edge Cases

- A renamed volume is a removed declaration and a new one. The new declaration uses default placement unless separately authorized. A retained-data reinstall that cannot honor a saved declaration refuses before starting and keeps the data for a compatible kit.
- A missing mount can leave an empty directory at the expected path. A pathname, emptiness or old backup metadata alone cannot prove that the directory is the volume previously granted. Your Space reports the affected volume and stops the operation until the deployment restores the intended storage and verification succeeds.
- A choice of **Remove** is incompatible with reusing that same volume for the candidate. Review must resolve the conflict before downtime. Before deletion the runtime verifies that the recorded old identity is still detached and has no other user. If cleanup cannot finish, the owner sees that the new version is running and which removal is still pending.

## Requirements

### Functional Requirements

- **FR-001** Review and the operator's repeatable `--mount volume=/absolute/path` MUST support zero to all named volumes declared in the pinned Compose file and used by an included service. Review lists each once with all consumers, targets and modes. Only the signed-in workspace owner or installation operator may choose a path. Before consent they see which services can read, create, change or delete files and that **Delete data** includes these contents.
- **FR-002** Review MUST omit profiled services as in journey 002. A host mount used only by an omitted service grants nothing and does not block the other services. Review refuses kit requests for host access, host mounts in included services, external volumes and volume driver options, even with an owner mapping. Anonymous volumes, arbitrary container paths, knowledge bases and journey 021's additional kept folders are ineligible.
- **FR-003** The proposed ownership boundary is one dedicated directory per app installation and logical volume. A fresh assignment requires an existing, authorized, empty directory. A nonempty directory is eligible for reuse only when the runtime verifies it as that installation's retained volume. After claiming it, Your Space manages all contents within that verified volume, including files placed there later. The runtime must verify the same assignment independently of a saved path or a file the app can supply. Your Space never adopts arbitrary files, creates a missing directory, or migrates data between placements. Ordinary first-use initialization applies at either location.
- **FR-004** The runtime MUST validate the complete selection on the container host at review, again before disruption, and at the point of attachment, start, copy, restore or deletion. The checks bind the operation to the verified volume throughout use. A missing, replaced, unsafe or unverifiable source refuses the whole operation. An update refusal before the first stop leaves the running version serving. The engine must not independently start any service of a mapped app ahead of these checks, including on reboot.
  - The runtime refuses malformed, duplicate or unknown choices, relative paths, traversal, source symlink components, non-directories and sources it cannot inspect or use in the declared mode. It never changes host permissions to make a choice work. Concurrent selections, active assignments and retained assignments cannot overlap. The runtime compares absolute path components without searching a chosen directory for secrets.
  - The host root, home-directory parents `/home` and `/Users`, and whole account homes are ineligible. The source cannot equal, contain or lie inside a protected location. The protected system roots are `/bin`, `/boot`, `/dev`, `/etc`, `/lib`, `/lib64`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/usr`, `/var/lib`, `/var/log`, `/var/run`, `/System`, `/Library` and `/private`. Other protected locations are the engine data directory and control socket, workspace data, secrets and other managed storage, and `.ssh`, `.gnupg`, `.aws`, `.docker` and `.kube` directly under host account homes.
  - Operations must stay within the assigned volume. They must never follow links into external contents, descend into a nested mount, delete the selected directory or its parent or siblings, or unmount, format or remove the backing filesystem. If the boundary cannot be verified, the runtime refuses the operation.
- **FR-005** A backup or restore that covers default app volumes MUST cover the same data at selected locations, with the same consistency, exclusions, failure reporting and recovery limits. The current `your-space upgrade` database backup covers workspace metadata only at either placement. Restored metadata cannot authorize an unrelated directory or revive a deleted assignment. A supported volume-data restore uses a verified destination or a separately authorized, dedicated empty destination under FR-003. This journey adds no general backup or migration facility.
- **FR-006** Journey 019's pre-update copy, when enabled, MUST capture all eligible app volumes together with services stopped. A failed copy blocks the candidate. Rollback restores the definition and the complete copy before a checked restart. The usual skip, retry and copy-retention rules apply. Removing an app detaches its folders and retains its assignments and data. Explicit **Delete data** after removal MUST list the volumes and warn that their contents will be erased at both placements. It clears verified volume contents, including detached volumes still retained by this installation, and releases their assignments only once deletion completes.
- **FR-007** The update MUST bind each answer in story 3 to the reviewed candidate, the old volume identity and the stated change. A stale review requires a new choice. **Keep on disk** leaves the old volume retained unless separately authorized for the new attachment. Confirmed **Remove** may run only after successful update and only against its original, unused identity. Operations verify all affected volumes before mutating any. An interrupted copy, restore or deletion reports failure or pending work, keeps the recovery or deletion records needed for a safe retry, and never reports a partial result as success. No operation substitutes another directory or an empty default volume.
- **FR-008** Only the owner or operator managing storage may see host paths. App and agent metadata, ordinary logs, activity and shared diagnostics omit paths and contents. Activity identifies the actor, app and volume. Agent keys cannot inspect paths, grant mappings or directly access files. App API permissions continue to apply. A process using the operator's shell has that operator's authority.

### Key Entities

- A **declared volume** names the app's logical storage and identifies its consuming services, targets and modes.
- A **volume assignment** associates that logical volume in one installation with a verified directory on the container host. It survives removal with kept data.

## Success Criteria

### Measurable Outcomes

- **SC-001** Dashboard and CLI fixture runs cover zero, one and two choices. Markers appear in the expected locations and a read-only service cannot overwrite them. A nonempty unclaimed directory, an overlapping concurrent assignment and a new consumer without a grant all receive refusals.
- **SC-002** For each supported operation that backs up and restores default app volumes, the same run recovers matching markers from default and selected locations. Today's database-only workspace backup includes neither marker. With 019 available, test successful update, failed copy, failed update with and without the copy, and a retry after interrupted rollback.
- **SC-003** On both the original and a replacement host, stale metadata, a replaced source or an empty mountpoint cannot authorize read, restore or deletion. Restart the engine with Your Space stopped. No service starts before validation. A missing source at pre-stop validation leaves the old version running.
- **SC-004** Remove and reinstall recover both markers. Explicit **Delete data** clears both after a successful preflight. A missing or wrong identity in either location leaves both untouched at preflight. An interrupted deletion is reported and retry cannot affect a replacement volume. The parent, sibling and unrelated mounted contents survive.
- **SC-005** For two affected mapped volumes, exercise independent choices, no answer, cancellation, failure, rollback, success, interrupted cleanup and retry. Confirm no premature deletion, no new consumer without a separate grant, no deletion at a reused path and no unattended bypass.
- **SC-006** A synthetic host path is visible in the owner's review and absent from app and agent metadata, ordinary logs, activity and shared diagnostics. A kit asking for host access is refused. Its omitted profile service cannot receive a grant.

## Assumptions

- The deployment prepares dedicated directories, sets permissions, ensures the intended storage is mounted before startup, avoids aliases and stops the app if media is lost. The runtime enforces the logical volume's ownership and operation boundaries. Neither a registry nor knowledge of hardware, filesystem type, devices or virtual machines is required.
- The owner chose ordinary volume management at either location and a per-volume decision during updates. The empty-directory and identity boundary in FR-003 is proposed for review. [Shared decision](../../docs/architecture/decisions.md#owner-selected-host-folders)
- Journey 024 extends [002's install review](../002-install-an-app/spec.md) and narrows FR-020 and FR-D04 only for explicitly granted folders. Its update cases apply when [019](../019-app-updates/spec.md) and 024 both ship. [PR #195](https://github.com/your-space-ai/your-space/pull/195) concerns 019 retries and copy retention. [Journey 021](https://github.com/your-space-ai/your-space/pull/194) proposes additional managed container folders. The second spec to merge should distinguish those folders from 024's declared volumes.
