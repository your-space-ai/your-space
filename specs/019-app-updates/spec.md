# Feature Specification: Update an Installed App

**Status**: To do

**Feature Branch**: `019-app-updates`

**Created**: 2026-12-02

**Delivery notes**: Not built. This specification replaces a draft of 2026-11-27 that was never
merged ([the earlier draft](#the-earlier-draft)). The owner accepted all eight recommendations on 2026-12-03: "the reccs for 1-8 i agree with all of
them spec is stamped." Decisions 1, 6 and 8 were new, and the others carried an answer the owner
gave on that draft. Decisions 9 to 11 were added on 2026-12-03 from the review of the merged
text. Rows 12 and 13 cover two further choices about app identity and the stored Compose source.
All five recommendations await the owner's decision.

**Input**: An installed app can't change its kit or version. Your Space answers "Remove it first",
so an update means removing the app and installing it again. A fix to a kit can't reach a running
app, an agent's access can't be kept across a kit change that never happens in place, and an owner
can't move an app to a newer version without setting it up again. The owner, on 2026-11-27: "we
shouldnt have to 'reinstall' a new kit."

**Related**: journey [002](../002-install-an-app/spec.md) and its
[kit format](../002-install-an-app/contracts/kit-format.md), journey
[015](../015-private-sources/spec.md) (private kits and images), journey
[018](../018-app-access/spec.md) (agent access, which already keeps keys across a kit change),
journey [020](../020-approved-host-lookups/spec.md) (lookups and one-time services), journey
[014](../014-knowledge-bases/spec.md) (knowledge bases), and the decision record's
[app distribution direction](../../docs/architecture/decisions.md#accepted-future-app-distribution-direction).

**Number**: 019, which the [spec map](../README.md) and journey 020 kept for kit updates.

## At a Glance

- **Who.** This journey is for an owner whose installed app came from a kit's link on GitHub,
  public or private, and whose kit has changed since.
- **Done when.** The owner sees that an update exists, reads what it changes in plain words, and
  agrees. The app then runs the new version with its data, settings, approved hosts, agents' access,
  address and published port as they were. An update that doesn't start goes back to the version
  that ran. Nothing an update adds to what the app can reach takes effect without the owner's OK.
- **Not covered.** This version has no automatic updates, no going back after an update that
  worked, no updating of several apps at once and no moving of an app to another kit.
  [Out of scope](#out-of-scope) lists the rest.

## Decisions

The owner decided all eight on 2026-12-03, each as recommended. Each row gives the decision first,
then the alternative that was considered and what it costs. Rows 9 to 13 are open and give a
recommendation in place of a decision. The sections below hold the detail.

| # | Question | Decision | Alternative and its cost | State |
| --- | --- | --- | --- | --- |
| 1 | Is the app's data copied before an update? | Yes. Your Space stops the app, copies its volumes, and puts the copy back when the update fails. The copy is deleted once the update has worked. The owner can skip the copy for one update. This is the standard way ([prior art](#prior-art)). It costs disk space as large as the app's data while the update runs, a stop of every service of the app for as long as the copy takes, and a helper container of our own, because Docker has no volume snapshot. | No copy. The update is faster and needs no extra disk. A migration that fails halfway can then leave data that neither version reads, and the owner has no way back. | **Decided by the owner, 2026-12-03,** as recommended. The decision record's statement of 2026-10-31 stands, with the skip as its one exception. See [section 8](#8-when-an-update-fails). |
| 2 | What counts as an update? | A newer commit of the kit file, at the place the app was installed from. A tag that now names a newer image, under a kit that hasn't changed, is not an update. | Offer an update when a tag moved too. It reaches apps whose Compose file names a floating tag. It runs versions the kit's author never tried, and each check then asks a registry about every image. | **Decided by the owner, 2026-12-03,** as recommended. See [section 1](#1-what-an-update-is). |
| 3 | How does the owner learn of an update? | Opening the app's page checks when the last check is over 12 hours old, and **Check for update** checks at any time. Nothing checks on a timer. | A daily check in the background. Cloudron checks periodically. The Apps list then shows updates nobody looked for. It sends requests to GitHub while nobody uses Your Space, and for a private kit it uses the GitHub connection in the background, which journey 015 forbids. | **Decided by the owner, 2026-12-03,** as recommended. See [section 2](#2-learning-that-an-update-exists). |
| 4 | What happens when an update doesn't start? | Your Space rolls it back once, without asking. The app runs the version it ran before, with its data from the copy when one was made. YunoHost and Runtipi roll back by themselves, and Cloudron leaves it to the owner. | Leave the app failed and let the owner choose. It is less to build, and it leaves a non-technical owner with a broken app. | **Decided by the owner, 2026-12-03,** as recommended. |
| 5 | Which settings, hosts and limits follow the new kit? | What the owner changed stays. What the kit set, and the owner left alone, follows the new kit. This is how Debian treats a package's [configuration files](https://www.debian.org/doc/debian-policy/ch-files.html#configuration-files). None of the platforms read documents its rule. | Never change a stored value. A kit's fix to a value or a limit then never reaches an installed app. | **Decided by the owner, 2026-12-03,** as recommended. See [section 4](#4-what-survives). |
| 6 | How does new access get the owner's OK? | The review lists it under **Needs your OK**, and choosing **Update** is the OK for all of it. | A switch for each item, so the owner can take an update without its new host. It gives more control, more states to build and test, and an app that may break without a host its new version needs. | **Decided by the owner, 2026-12-03,** as recommended. See [section 5](#5-changes-that-need-the-owner-again). |
| 7 | Can an update move an app to another kit or kit location? | No. An update follows the installed kit at its own location. Each platform read updates an app from the catalog entry it was installed from, and none was found that does otherwise. | Update from any link the owner gives. An update could then replace an app with a different one under the same name and data. | **Decided by the owner, 2026-12-03,** as recommended. |
| 8 | Is there a command for it in the first version? | Yes, one command, built last. `your-space app update <app>` shows the review and applies it. It stops and points to the app's page when the update needs the owner's OK or a value. A command beside the dashboard is usual, and YunoHost updates apps from its command line. | No command in the first version, which is one pull request fewer. An agent that operates an installation must then use the browser. | **Decided by the owner, 2026-12-03,** as recommended. See [section 10](#10-from-the-command-line). On 2026-12-27 the owner extended this decision in [journey 024](../024-app-volume-folders/spec.md) to allow explicit CLI choices for mapped volumes. |
| 9 | What does a new update do when a copy from a failed rollback is still kept? | Recommended. The update first puts the kept copy back, as starting the app does, and keeps it as this update's copy. It first finishes the earlier rollback, takes no new copy, and offers no switch to skip the copy, so there is still one. Putting the copy back discards whatever was written after the failed update, which can include changes a one-time service of the previous version made, and the review says so. No precedent was found in the platforms read. | Refuse the update until the app runs again or the owner deletes the copy. It is simpler, and it blocks the newer kit that is usually the remedy. A second copy was also considered. It doubles the disk and leaves two copies to tell apart. | **Open.** Needs the owner's decision. See [section 8](#8-when-an-update-fails). |
| 10 | After a restart of Your Space at step 4, how does Your Space know the new version was started? | Recommended. The job records that Compose's start returned, and whether it failed. A recorded failure triggers rollback. Without the record, recovery inspects one-time services before retrying. It waits for matching running migrations, rolls back on a failure from this update, skips matching migrations that finished successfully, and starts the remaining services. | Infer whether the whole start ran by comparing the running containers' images and Compose hashes with the candidate. A kit-only change can leave every container identical even when the start never ran. | **Open.** Needs the owner's decision. See [section 8](#8-when-an-update-fails). |
| 11 | When is the copy deleted after a rollback? | Recommended. FR-012 follows section 8. The copy is deleted when the app is Running again or the owner deletes it, and the previous version's record is deleted once the data and the definition are back. FR-012 said the copy is gone after a finished rollback, which contradicted section 8. | Delete the copy when the rollback finishes, as FR-012 said. The test is simpler, and a previous version that damages the data put back leaves the owner with no copy. | **Open.** Needs the owner's decision. See [section 9](#9-what-is-stored-and-logged). |
| 12 | How does an update identify an app when the newer kit omits its name? | Recommended. Keep the installed name even when the Compose repository changes. The kit must still come from its installed location and an explicit name must match. | Infer the name from the new Compose repository, as installation does. The check then refuses an unnamed kit whose inferred name differs from the installed name. | **Open.** See [section 1](#1-what-an-update-is). |
| 13 | Which Compose source does a reinstall use when the owner keeps the app's data? | Recommended. Save the new Compose repository, path and commit with the applied definition. Rollback restores all three. The existing check for retained data then uses the repository of the restored or updated definition. | Keep the original installation repository for the retained-data check. A reinstall from a repository the app successfully updated to could then be refused. | **Open.** See FR-006. |

## What Exists Today

- **Install.** The owner pastes a kit's link. Your Space reads the kit at the commit the link
  resolves to, reads the Compose file the kit pins by `source.commit`, resolves each image to a
  digest, and shows a review (`AppsService.preview`, `server/src/apps/service.ts`). Installing
  stores the kit, its pinned link (`kit_source`), the Compose file's text and commit, the image
  digests, settings, hosts and limits. The branch the owner's link named is not stored.
- **No update.** A review of a kit whose app is installed is refused with "Remove it first"
  (`already_installed`). Removing and installing again with **Reuse** keeps the volumes. It deletes
  the app's settings and hosts and writes them again from the new kit, so a host the owner approved
  later is lost. It also ends every agent's key for the app, because removal does
  ([018, decision 9](../018-app-access/spec.md#9-removing-an-app)).
- **Apply.** One job, `apply`, starts an app from its stored definition. Every settings, host,
  limit and publishing change uses it. It downloads the images the engine lacks, then runs
  `docker compose up -d --remove-orphans --pull never` (`runtime/src/apps.ts`). Only an `install`
  job signs in for private images.
- **One-time services.** While the app runs, a service that runs once, finished with exit code 0
  and whose definition hasn't changed is left out of the start, so a finished migration doesn't run
  again (`finishedOnce`, and [020, section 6](../020-approved-host-lookups/spec.md#6-apps-installed-before-this-change)).
  A service whose definition changed runs again.
- **The regular check.** Every 15 seconds the server starts apps that should run and don't, and
  records each app's state (`reconcile`). It skips an app that has a job running. A job that a
  restart of Your Space interrupted is marked failed when Your Space starts (`recoverJobs`).
- **Agent access.** An agent's key for an app is deleted only when the app is removed (trigger
  `app_removed_agent_keys`). A change to the app's kit, commit, Compose file or images keeps it.
- **Nothing is cleaned up.** No code deletes old images, finished jobs or events.

## Prior Art

Four self-hosted platforms and Docker Compose itself were read for how they update an installed
app. Each code link is pinned to a commit.

**What Docker Compose gives for free.** "If there are existing containers for a service, and the
service's configuration or image was changed after the container's creation, `docker compose up`
picks up the changes by stopping and recreating the containers (preserving mounted volumes)"
([`docker compose up`](https://docs.docker.com/reference/cli/docker/compose/up/)). So Compose
already recreates only the services that changed, keeps named volumes, removes containers of
services the new file dropped (`--remove-orphans`), and stops the start when a service that others
wait for fails ([`depends_on`](https://docs.docker.com/reference/compose-file/workload-spec/#depends_on)
with `service_completed_successfully`). Your Space uses all of this today. Compose has no record of
the previous definition, no rollback and no volume snapshot. Docker documents copying a volume with
a helper container and `tar`
([Back up, restore, or migrate data volumes](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes)).

**How established platforms update an app.**

| Project | Before the update | When it fails |
| --- | --- | --- |
| [Cloudron](https://docs.cloudron.io/updates/#app-updates) | Backs the app up. "If backup creation fails, the update is not applied." It checks for updates periodically. | The owner restores the backup by hand. |
| YunoHost ([app.py](https://github.com/YunoHost/yunohost/blob/7b4d160e7e5a0322e5addcac88d85a81bae17afa/src/app.py#L910-L950)) | Makes a "safety backup" unless told not to, stops the upgrade when the backup fails, and keeps one such backup per app. | Restores the safety backup automatically ([app.py](https://github.com/YunoHost/yunohost/blob/7b4d160e7e5a0322e5addcac88d85a81bae17afa/src/app.py#L1019-L1026)). |
| Runtipi ([update-app-command.ts](https://github.com/runtipi/runtipi/blob/e1ca0d72c14b61261104ae5c937cd443eb27c909/packages/backend/src/modules/app-lifecycle/commands/update-app-command.ts#L134-L151)) | Downloads the new images while the old version still runs. Backs up when the owner asked for it, and always when the update carries migrations of its own. | Puts the previous files and settings back and starts the previous version, from the backup when migrations ran ([same file](https://github.com/runtipi/runtipi/blob/e1ca0d72c14b61261104ae5c937cd443eb27c909/packages/backend/src/modules/app-lifecycle/commands/update-app-command.ts#L193-L231)). |
| Home Assistant Supervisor | Offers a backup as an option of the update ([store.py](https://github.com/home-assistant/supervisor/blob/d5fee82677cd4fd4cbe4e2a4ec7631d4d656d20f/supervisor/api/store.py#L238-L251)). | For its own core container, it starts the previous version again and leaves the data as it is ([core.py](https://github.com/home-assistant/supervisor/blob/d5fee82677cd4fd4cbe4e2a4ec7631d4d656d20f/supervisor/homeassistant/core.py#L506-L524)). |
| Umbrel ([app.ts](https://github.com/getumbrel/umbrel/blob/1cd9cd68ca46854fbeb5fbe02d89edba984c3fa4/packages/umbreld/source/modules/apps/app.ts#L2446-L2490)) | Nothing. It rewrites the Compose file, downloads and starts. | The app is left in an unknown state. |

**What this says about the standard way.** In each platform an update is a new version of the
app's package in its catalog, and no platform follows a tag that moved by itself. The platforms that take most care copy the data first and refuse to
update when the copy fails. Rolling back the definition is common, and rolling back data is done
only from a copy made before. None of them promises an update without downtime.

**New permissions on an update.** A browser extension whose update asks for more is "disabled until
the user accepts the new permission"
([Chrome permission warnings](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings)).
Decision 6 follows the same rule. The update waits for the owner, and nothing new is granted before.

## 1. What an Update Is

An app's version in Your Space is three exact things. They are the kit at a commit, the Compose
file the kit pins at a commit, and the image digests Your Space resolved at the review.

**An update is a newer commit of the kit file whose content differs from the installed kit.** The
kit pins its Compose file, so a newer Compose file reaches an app only through a kit that pins it.
A commit that changes other files in the kit's repository is not an update. The branch's commit
must also descend from the commit the app was installed or last updated at, so a branch that was
reset to an older commit, or rewritten, offers nothing. When the kit there differs from the
installed one, the check says the branch no longer continues the installed version. When the kit
is the same, the app's definition is unchanged and the check reports nothing. When an update is
reviewed, Your Space resolves the images again, as an install does, so the review also shows every
image that changed.

- **Where Your Space looks.** Installing stores the link as the owner gave it and the branch it
  named. A check reads the kit at that branch's newest commit. A link at a commit or a tag follows
  the repository's default branch for the same file, as the owner answered on 2026-11-27 ("Yes,
  follow main"). An app installed before this journey has only its pinned link, and follows the
  default branch too.
- **The same app.** An update keeps the installed app's name. A new kit that gives a name must give
  that name, or the update is refused. Open decision 12 proposes keeping the installed name when
  the kit omits it, even if installing from the new Compose repository would give a different name.
- **A moved tag is not an update** (decision 2). When the Compose file names a tag such as `1` or
  `latest` and the registry now gives a newer image for it, **Check for update** still says the app
  is up to date. The kit's author publishes a new version by committing the kit. The platforms
  surveyed work the same way, because their packages pin each image's version.
- **An app with no link.** An app installed from a kit file given on the machine has no place to
  check. It has no update in this version and keeps today's path.

**Considered.** Release tags, where the newest tag wins, and a `version` field in the kit were both
considered. Both ask kit authors for a discipline they don't have yet, and a kit changed without
the bump would never update.

## 2. Learning That an Update Exists

- **When the owner opens the app's page.** The page checks in the background when the app has
  never been checked or its last check is more than 12 hours old. The page doesn't wait for it.
- **On demand.** **Check for update** on the app's page checks at once.
- **Nothing else.** No timer runs, and nothing checks while nobody uses Your Space. The Apps list
  shows what each app's last check found and checks nothing itself.

A check reads one file, the kit, and compares it with the installed kit. When the two differ, it
asks GitHub once whether the branch's commit descends from the installed one. It reads through the
GitHub connection only when GitHub doesn't show the repository without it, as an install does. It
contacts no registry. A check that fails, as when GitHub can't be reached, counts as a check, so
the page doesn't retry on every visit, and the page says the check failed and why.

These checks are requests the owner made, so the no-telemetry rule holds. Journey 015's R7 says the
GitHub connection is used "only while the owner reviews or installs". This journey adds checking
for and applying an update, and the build amends R7 in the same pull request that adds the check.

## 3. What the Owner Sees Before Agreeing

An app with an update shows **Update available** in its status card and in the Apps list. **See
what changes** opens the review in the same card. The review is written for someone who doesn't
know what a container is. Each line is a plain sentence, and the technical detail sits behind the
info icon beside it (`MoreDetail`, the component the app's page already uses).

The review has four parts, in this order.

1. **Needs your OK.** Everything of [section 5](#5-changes-that-need-the-owner-again), such as "This
   version wants to reach one more internet host, `api.example.com`." The part is left out when the
   update asks for nothing new.
2. **What changes.** Lines such as "Two of the app's three parts run a newer version" and "Adds a
   setting for you to fill in", with the field.
3. **What stays.** One sentence. "Your data, your settings, the hosts you approved, your agents'
   access and the app's address stay as they are."
4. **While it updates, and if it fails.** How long the app is unavailable, in words such as "about
   a minute, plus the time to copy 2.1 GB of data", and what going back means for this update
   ([section 8](#8-when-an-update-fails)). The switch for decision 1's copy sits here, on by default. Once 024 ships, review names the engine-managed default or the owner/operator's chosen temporary directory and checks capacity at that destination.

The table gives each thing that can change, the plain sentence, and the detail behind the icon. It
covers every field of the install review and every field of a kit, so nothing changes unseen.

| What changed | In plain words | Behind the info icon |
| --- | --- | --- |
| The kit's commit | "A newer version of this app's kit." | Both commits, each linked to GitHub. |
| The Compose file's commit, path or repository | "The app's own files are newer", or "The app's files now come from another place". | Repository, path and commit, before and after, and how each file was read. |
| Images | "Two of three parts run a newer version." | Each image's name and digest, before and after, its registry, and **Private image** where the image token is used. |
| Services added or dropped | "Adds one part" or "Removes one part". | The services' names. |
| Volumes | "Adds a place for data", or "Stops using data it has". | The volumes' names. A volume the new version drops stays on disk until the owner deletes its data. For an owner-mapped volume, 024 adds the choice in section 5. |
| What Your Space changes in the file | "Your Space adjusts three things in the app's files to keep it sealed." | The list of changes, as in the install review. |
| Settings | "Adds a setting", "Removes two settings", "Changes one setting the kit sets". | The settings' names. A generated value or a secret is never shown. |
| Internet hosts | "Wants to reach one more host", or "No longer needs one host". | The hosts' names. |
| Limits | "One part may use more memory, up to 2 GB." | Memory and CPUs for each service, before and after. |
| How the app opens | "Opens a different part of the app", or "Opens in its own tab". | The interface's service and port, and `pane`. |
| Agent access | "Agents with access reach a different part of the app." | The API path and the header the key is sent in, before and after. |
| Knowledge bases | "One more part of the app gets your knowledge bases." | The services and their paths, once journey 014 is built. |
| The title | "Now called Records." | Nothing. |

A file that Your Space refuses, as at install, makes the update impossible to apply, and the review
says why. The review is of one exact candidate. It holds the kit at a commit, the Compose file it
pins and the image digests shown. **Update** applies that candidate and no other. Your Space
refuses it when the app changed after the review was made, and asks the owner to look again. The
review is kept in the server's memory for 30 minutes, as an install review is.

## 4. What Survives

An update changes the app's stored definition in place. The app keeps its identity, so everything
attached to it stays attached.

| Thing | What happens | How |
| --- | --- | --- |
| Data volumes | Kept. | An update preserves the volumes it reuses. Once 024 ships, the owner may explicitly remove a detached mapped volume after a successful update (section 5). |
| Settings and secrets | Kept, by the rule of decision 5. A value the owner gave or changed stays. A generated secret stays. A value the kit sets, which the owner left alone, takes the new kit's value. A setting the kit dropped is deleted. | Your Space records that the owner changed a setting when the owner saves it, so a value changed and later set back to the kit's still counts as the owner's. For a setting saved before this journey, the stored value is compared with the installed kit's once, so a value the owner had set equal to the kit's follows the new kit. The review names every setting whose value changes, so the owner sees it before agreeing and can set the value again afterwards. |
| Approved hosts | A host the owner approved stays. A host the new kit adds needs the owner's OK. A host only the old kit listed is removed. | Each host already records whether the kit or the owner added it. |
| Limits | A limit the owner changed stays. A limit the kit set follows the new kit. A new service gets the kit's limit or the default. | As for settings, with the same record for a limit the owner saves. |
| Each agent's access and key | Kept. | Access is to the app, and only removal ends it (018, decisions 5 and 16). |
| Activity | Kept. | It belongs to the agent and the app. |
| Waiting agent writes, and replies to approved writes | Kept, by 018's decision 22. A waiting write whose path is outside the new kit's API path ends, and the agent reads it as `stale`. | They belong to the agent and the app. The `stale` rule follows 018's decision 20, and 018's build confirms it. |
| Knowledge base grants | Kept, once journey 014 is built. The app gets the same knowledge bases after the update. | Grants are to the app. |
| Address | Kept. | It comes from the app's name, which can't change. |
| Published port | Kept, with the owner's port, address and link. | The publishing choice is the owner's and is stored apart from the kit. |
| Access requests | Kept. | They belong to the app. |

**What an update can't keep.** An app the owner published can't take an update whose kit has no
interface, because nothing would be left to publish. The review says to stop publishing first.

**Considered.** Your Space could keep a dropped setting's value for a later kit. The values would be
secrets the app no longer reads, stored with no way to see them.

## 5. Changes That Need the Owner Again

An update never widens what the app can reach, or what can reach the app, without the owner's OK.
The review lists each of the following under **Needs your OK**, and **Update** is the OK for all of
them (decision 6). Once 024 ships, each affected mapped volume also requires its own answer before **Update**. An update with nothing in this list has no such part.

- **A new internet host.** The host is approved only when the owner chooses **Update**. From then
  on the app can reach it and look it up.
- **A setting the owner must fill in.** The update can't be applied until the owner gives the value.
- **Another source.** The Compose file comes from another repository, a private repository is read
  for the first time, or an image comes from another registry.
- **A changed API path or key header for agents.** Agents that have access to the app would reach a
  different part of it, with the keys the owner saved.
- **A changed interface, while the app is published.** The owner's published port would lead to
  another part of the app.
- **A higher limit.** A service may use more memory or more CPUs than before.
- **Knowledge bases, once journey 014 is built.** A service that gets the owner's knowledge bases for
  the first time, or gets them at another path, needs the owner's OK.
- **A volume the app stops using.** The app will look as if it lost that data, so the owner agrees
  to it first.
- **A removed or changed mapped volume, once [journey 024](../024-app-volume-folders/spec.md) ships.** Before downtime the owner chooses **Keep on disk** or **Remove** for each old volume. In the dashboard or operator CLI, each affected volume the candidate still needs also requires a separately approved source and access modes. Incomplete choices leave the current app running. A confirmed removal can delete only the verified, unused old volume's contents after the update succeeds. The ordinary pre-update copy, skip option and coordinated rollback cover app data at either location. A rollback detaches and retains a newly claimed candidate-only volume for separate deletion.

Three things need nothing, because they give no access.

- A kit that declares agent access for the first time gives no agent anything. An agent gets
  access only when the owner saves a key for it.
- A kit that asks for knowledge for the first time gets no knowledge base. The owner gives one on
  the app's page, as today.
- A new service or a new image runs inside the app's sealed network, which is the trust the owner
  gave the app at install. The review still names both.

What an update can never change is who may open the app, the sealed network, the rules a Compose
file must pass, and any other app.

**Considered.** A switch for each item is decision 6's alternative. Approving new hosts later, from
the app's access requests, was also considered. It leaves the new version failing on its first
start with no visible reason.

## 6. Applying an Update, and Downtime

An update runs as one background job, in these steps. The job shows its steps on the app's page,
as an install does, and the app's state reads **Updating**.

1. **Keep the previous version.** The server writes down what the update replaces
   ([section 9](#9-what-is-stored-and-logged)).
2. **Download.** The new images are downloaded while the app keeps running. Private images are
   pulled signed in with the image token, as an install does. A failure here changes nothing.
3. **Copy the data** (decision 1). Your Space notes which one-time services had finished, stops
   the app and copies its volumes.
4. **Start.** Your Space runs the same `docker compose up` an apply runs today, with the new file.
   Compose recreates the services whose image or settings changed, leaves the others running,
   and removes the containers of services the new file dropped.
5. **Wait.** The update has worked when the app's state is Running, as the app's page already
   defines it. It has failed when Compose's start fails, when a one-time service exits with an
   error, or when the app isn't Running 5 minutes after its last one-time service finished.
6. **Finish.** The previous version's record and the copy are deleted, and the update is recorded.

**Which containers restart.** With the copy, every service of the app stops for the copy and starts
again after it. Without the copy, only the services whose definition changed restart, so a database
whose image is the same keeps running through an update of the web service. Your Space's own
containers for the app, which are its proxy, its lookup service and its published port, restart
only when what they are given changed, as with any apply.

**How long.** The download isn't downtime. Without the copy, the app is unavailable from the moment
its changed containers stop until they are ready, which is the time the app takes to start plus
the time its one-time services run. With the copy, every service is stopped for as long as the
copy takes, which grows with the data. The review says which applies and how much data there is.
Your Space doesn't promise an update without downtime, and neither does any platform surveyed.

**What the owner sees meanwhile.** The app's page shows **Updating** and the job's steps. The app's
pane shows what it shows today for an app that is starting.

**What an agent sees meanwhile.** A call to the app is not sent. The agent gets the answer 018's
decision 17 gives when nobody refused, with a message that says the app is being updated and to try
again shortly. Today's bare "The app is unavailable." would read as a broken app. A waiting write
can't be approved while the app updates. It keeps waiting, and its time limit keeps running.

**A stopped app.** An update starts the app, so a stopped app is started first, by the owner. A
failed or degraded app can be updated, since a kit's fix is often the reason for the update. When a
copy from a failed rollback is still kept for that app, the update first finishes that rollback, so
the copy and the definition are both back and the earlier record is no longer needed. An update
that can't finish it is refused, with the reason. The update then keeps that copy as its own copy
(decision 9). The review says so, says that anything written after the failed update is
discarded, and offers no switch to skip the copy, so a failure of this
update goes back with the copy, as section 8 describes.

**One change at a time.** An update is refused while another job runs for the app, and the regular
check leaves an updating app alone, as it does for any job.

**Considered.** `docker compose up --wait` could decide whether the update worked. It is Compose's
own tool for this. It isn't recommended until the build has checked how the supported Compose versions
treat a one-time service that exits with code 0, so the specification relies on the state Your
Space already derives.

## 7. One-Time Services

A one-time service, such as a migration, follows today's rule, with one addition for the copy.

- A one-time service whose image, command or settings changed with the update runs again. That is
  how a Compose app migrates its data, and it runs against the app's existing volumes.
- A one-time service the update didn't change, and that had finished, is left alone.
- That holds with the copy too. Today a stopped app that is started runs every one-time service
  again, because a service stopped with the app can't be told from one that finished. An update
  stops the app itself, so before it does, Your Space notes which one-time services had finished
  and leaves the unchanged ones out of the start. A rollback uses the same note.
- The services that wait for it start only after it finishes, because the app's Compose file says
  so with `depends_on`. Your Space adds nothing here.
- Your Space sets no time limit on a one-time service. A migration of a large database may take
  long, and stopping it halfway is the worst outcome. The 5 minutes of section 6 start when the
  last one-time service has finished.
- A one-time service that exits with an error fails the update.

**Considered.** Your Space could run every one-time service again after the copy, as any start of a
stopped app does today. It needs no note. Every update would then repeat migrations that had
nothing to do.

## 8. When an Update Fails

| It fails when | What Your Space does | What the owner sees |
| --- | --- | --- |
| The check can't read the kit | Nothing changes. | "Couldn't check for an update", with the reason. |
| The review refuses the new file | Nothing changes, and the update can't be applied. | The reasons, as at install. |
| An image can't be downloaded | Nothing changes. The app kept running. | "The update couldn't be downloaded. Nothing was changed." |
| The copy fails, as on a full disk | The partial copy is deleted and the app is started again on its version. | "There wasn't room to copy the app's data first. Nothing was changed." |
| The new version doesn't start, or a one-time service fails | Rollback, below. | "The update failed and Your Space went back to the version that ran", with the reason. |
| Your Space restarts during the update | It carries on when it starts, as described below. | The update's result, as if there had been no restart. |
| The data or the definition can't be put back | The app is shown as Failed. The previous version's record and the copy are kept, and starting the app tries the rollback again. | What was put back and what wasn't. |
| Everything was put back and the previous version doesn't start | The record is deleted, and the app is Failed, as any app that doesn't start. The copy is kept until the app is Running again or the owner deletes it, because a one-time service of the previous version may have changed the data put back. Starting the app puts the copy back again first. | The reason the app gives, and that a copy of the data from before the update is kept. |

**Rollback.** Your Space stops what the update started, puts the copied data back when a copy was
made, restores the stored definition it replaced, and starts the app as any apply does. The
definition's part of the rollback has finished once the data and the definition are back. The
copy stays until the app is Running again. Your Space rolls an update back once. The update stays offered, so the owner can try again after the kit is fixed. The old
images are still on the machine, because nothing deletes images, and a rollback that finds one
missing downloads it signed in, as the update did.

**A restart of Your Space during an update.** Apps keep running through a restart of Your Space, so
the new version may be starting, or migrating, while Your Space is away. The job records each step
it reached. When Your Space starts, it looks at where the update stopped.

- Before the start of step 4, nothing of the new version ran. Your Space restores the definition,
  starts the app again if the copy had stopped it, and reports that the update didn't happen.
- From step 4 on, Your Space first looks for the job's record that Compose's start returned, which
  also says whether the start failed (decision 10). A start recorded as failed is rolled back, as
  step 5 has it.
- When the record is missing, the new version may never have started. Recovery checks the
  app's one-time containers against the new definition. A one-time service that failed during
  this update triggers rollback. An exit that predates the update does not count as its failure.
  Recovery waits for matching running one-time services to finish before retrying the start.
  A migration that finishes successfully while Your Space is away or waiting is left out of the
  retry, as is an unchanged migration that already succeeded. The retry starts any services still
  needed, including a migration that has yet to run for the new definition.
- Your Space then takes up the wait of step 5 where it is. An app that is Running has been
  updated. A one-time service that is still running is left to finish. Only an app that fails the
  wait is rolled back.
- A rollback is a step of its own in the job's record. When the restart came during a rollback,
  Your Space carries on with the rollback and never takes the previous version, running again, for
  an update that worked.

**What "back" means.**

- **With the copy.** The app has the definition and the data it had when the update began.
  Anything the new version wrote is discarded. A one-time service the update had replaced runs
  again in its previous version, on the data put back.
- **Without the copy.** This is the case when the owner skipped it. The app has its previous
  definition and the data as the new version left it. A one-time service the update had replaced
  runs again in its previous version on that data. When a migration had changed the data in a way
  the previous version can't read, the previous version doesn't start and the app stays Failed. Your Space can't repair
  that. The owner's choices are then to update again once the kit is fixed, or to restore the data
  from a backup of their own.

**What can't be undone, with or without the copy.**

- Anything the new version sent out while it ran, such as an email or a call to another service.
- Changes the new version made to files in a knowledge base. A knowledge base belongs to Your
  Space and is shared with other apps, so it is neither copied nor put back.
- Data the app keeps outside its volumes, such as in a database run elsewhere.
- An update that worked. This version can't go back after a successful update, even when the new
  version turns out to be wrong a day later. The copy is gone by then. The remedy is a newer kit.

The review says the sentence that applies before the owner agrees. The guide says all of it.

**Considered.** Your Space could keep the copy after a successful update, with a **Go back** button.
That is the roadmap's "App backup history and manual rollback", deferred on 2026-10-31, and it
needs a place to show, age and delete copies. The decision record also expects one snapshot
mechanism shared by app updates and updates of Your Space. The copy here is not that mechanism.
It copies volumes, and `your-space upgrade` already keeps a database dump of its own (journey 003).

## 9. What Is Stored and Logged

| What | Where | How long |
| --- | --- | --- |
| The link the owner gave and its branch | The app's row. | While the app is installed or its data is kept. |
| The last check, with its time, its result and the newer kit's commit | The app's row. | Until the next check. Applying the update clears it. |
| A review's candidate, with the new kit, Compose file and digests | The server's memory. | 30 minutes, or until applied. It is never written to disk. |
| The previous version, with the kit, Compose file and its source (open decision 13), image digests, limits, kit-listed hosts and settings | The database. Settings stay encrypted under the data key, as they are stored today. | Until the update has worked, or a rollback has put the data and the definition back. When they couldn't be put back, it stays until a later attempt does so, which starting the app makes, or until the owner removes the app. |
| The copy of the app's data | By default, volumes Your Space owns on the engine. With 024, the owner or operator can instead configure a dedicated host directory. The recorded destination and identity stay with each copy through restore and cleanup. Deleting the app's data deletes its verified copies. | Until the update has worked, or after a rollback until the app is Running again. The app's page shows a copy that is left, with its size and a button to delete it. Deleting the removed app's data deletes it too. |
| The update's job, with its steps, any error and the result of Compose's start when it returned (open decision 10) | The jobs table, as for an install. The steps name images and percentages. An error is passed through the filter that removes setting values today. | As every job, which today is never deleted. |
| Events `app.updated` and `app.update_rolled_back` | The events table, with the actor, the app, both kit commits and, for a rollback, the reason. They hold no setting, no file and no list of changes. | As every event, which today is never deleted. |
| Server log lines | The server's log, with the app's name and the step. They hold no kit text, no setting and no token. | As the owner's logging keeps them. |

A check sends GitHub the kit's repository and path, and the connection's token for a private one.
GitHub therefore sees that this installation reads that file. Nothing else leaves the machine.
Old images stay on the engine after an update, as they do after every change today.

## 10. From the Command Line

One operator command, on the machine that runs Your Space, for an agent that operates an
installation.

```sh
your-space app update <app> [--check] [--yes] [--json]
```

It prints the same review. With `--check` it stops there. Otherwise it reviews and applies the same candidate in one run, waits for the job and reports the result or rollback. Once 024 ships, the operator can answer each mapped volume's **Keep on disk** or **Remove** choice in the CLI and separately grant the displayed source and rights to the candidate. Scripted answers must be complete, explicit and specific to that review. A missing or stale answer stops the command before downtime. `--yes` only skips the final apply prompt. Other items under **Needs your OK** and other required values still direct the operator to the app's page. An agent key cannot update an app because updating changes what code runs.

**Considered.** The draft had two commands and a digest that ties an apply to an earlier check. That
is machinery of our own for a race that one run doesn't have.

## Out of Scope

- Your Space doesn't update apps automatically, and it updates one app at a time.
- The owner can't go back after an update that worked, and Your Space keeps no more than one copy.
- An app can't move to an older kit commit.
- A moved image tag isn't followed (decision 2).
- An app can't move to another kit or kit location (decision 7). That stays a removal and a new
  install.
- An app installed from a kit file given on the machine has no update.
- Old images aren't deleted. Nothing deletes them today, and the engine is shared with other
  software.
- A stopped app isn't updated until the owner starts it.
- No update runs without downtime.
- Your Space sends no notice by email or to a phone.
- Updating Your Space itself is covered by journeys 003 and 016.

## The Earlier Draft

A draft of this journey was written on 2026-11-27 as `specs/019-kit-updates/spec.md`
([pull request #145](https://github.com/your-space-ai/your-space/pull/145)) and built in four pull
requests (#148 to #151). All five were closed unmerged on 2026-11-28. The repository records no
reason.

**What it decided.** The owner answered each of its eight questions. An update is a newer kit
file on the link's branch. The app's page shows it, with **Preview changes**. A failed start is
rolled back once, and the app's data isn't restored. Checks run when the owner opens the page, at
most every 12 hours, and on demand. Added settings are filled as at install, and removed ones are
deleted. Two operator commands exist. An update never moves to another kit. Removing an app from
the command line was left for later.

**What is out of date.**

- Its agent access section describes named credentials, a `retire_agent_binding` trigger and a kit
  digest check. Journey 018 removed all three on 2026-11-29. A kit change already keeps keys, so
  this journey changes nothing there.
- It decided against copying data. The decision record of 2026-10-31 says to copy, and the draft
  didn't mention the conflict. Decision 1 puts it to the owner.
- It predates approved host lookups (020), waiting agent writes (018, decisions 20 to 22),
  knowledge bases shared with apps (014) and the info icon.
- It has no section on downtime, on what is stored or on what can't be undone, and no build plan.
  Its code started before the specification merged, which the constitution has not allowed since
  2026-12-01.
- A scenario names a real app we have no relationship with.
- Its review digest and second command are cut (decision 8).

## Requirements

- **FR-001** Installing from a link stores the link as given and its branch. An app installed
  before follows the default branch for its pinned kit file.
- **FR-002** A check reads the kit at the newest commit of the app's branch and reports an update
  when its content differs from the installed kit and its commit descends from the installed one. It runs when the owner opens the app's page and
  the last check is over 12 hours old, or on demand, and never on a timer. It contacts no registry
  and reads no other kit.
- **FR-003** The review lists every change of [section 3](#3-what-the-owner-sees-before-agreeing)'s
  table against the running app, in plain words, with the technical detail behind the info icon. It
  never shows a generated value or a secret.
- **FR-004** Everything of [section 5](#5-changes-that-need-the-owner-again) is listed under
  **Needs your OK** and takes effect only when the owner applies the update. A test for each item
  shows that it has no effect before.
- **FR-005** Applying applies the exact candidate reviewed, and is refused when the app changed
  after the review or another job runs for it.
- **FR-006** An update keeps everything of [section 4](#4-what-survives)'s table. A test covers
  each row that exists when the test is written. Open decision 13 proposes saving the new Compose
  repository, path and commit when applying the definition, and restoring all three with the
  previous definition on rollback. A test of that proposal checks which repository a later
  reinstall can use with the kept data after a successful update and after a rollback.
- **FR-007** An update's job downloads before it stops anything, and signs in for private images
  as an install does.
- **FR-008** One-time services follow [section 7](#7-one-time-services). A changed one runs
  again, an unchanged finished one doesn't, with the copy or without it, and none is stopped for
  taking long.
- **FR-009** While an app updates, its page says so, and an agent's call gets an answer that says
  the app is being updated and that Your Space didn't send the call.
- **FR-010** A failed update is rolled back once, as [section 8](#8-when-an-update-fails)
  describes. An update that a restart of Your Space interrupted carries on as that section says and
  is rolled back only when it fails. The owner sees the reason, and the update stays offered.
- **FR-011** With decision 1 as recommended, the app's volumes are copied before the new version
  starts, put back on a rollback, and deleted when the update has worked. A copy that fails stops
  the update before anything changed.
- **FR-012** What is stored and logged, and for how long, is as
  [section 9](#9-what-is-stored-and-logged) says. A test shows that the previous version's record
  and the copy are gone after a successful update. After a rollback, a test shows that the record is
  gone once the data and the definition are back, and that the copy is gone only once the app is
  Running again or the owner deleted it (decision 11).
- **FR-013** The review tells the owner, before they agree, how long the app is unavailable and
  what going back means for this update. The guide lists what can't be undone.
- **FR-014** `your-space app update` behaves as [section 10](#10-from-the-command-line) says and
  requires explicit consent for 024's mapped-volume choices and directs other decisions that need the owner's OK to the app's page.
- **FR-015** Tests use fixture apps of our own with made-up names, under
  `e2e/github/fixtures/ys-fixtures/`. They cover a kit-only change, a newer image, a migration that
  succeeds, a migration that fails, a version that doesn't start, an added and a removed setting, a
  new host, a kept owner-approved host, a kept agent key, a published app and a private kit.
- **FR-016** The install guide replaces "Installed apps don't update" with how to update. The
  decision record, the roadmap, the architecture overview and the DeepWiki page plan follow in the
  pull requests that build each part.

## Build Plan

Six pull requests, in this order. Each is one tracking task under YS-5, merges by itself and leaves
`main` working. No release is cut between the second and the fourth, because an update without
rollback isn't safe to ship and the decision record requires the copy of the data. With decision 1's
other option the restriction ends at the third. The plan follows the recommendations, and each entry says what changes
when a decision goes the other way.

### 1. See that an app has an update, and what it would change

- **Owner sees.** **Update available** on the app's page and in the Apps list, **Check for
  update**, and the review of section 3. Nothing can be applied yet.
- **Includes.** The stored link and branch. The check and its stored result. The review of an
  installed app, with the plain sentences, the info icons and the **Needs your OK** part. The
  amendment of 015's R7. The guide's paragraph on checking.
- **Verified by.** Server tests for the check and for each row of section 3's table, and a browser
  test of the page against the stand-in GitHub with a fixture kit that changes.
- **If a decision goes the other way.** Decision 3's other option adds a daily check here. Decision
  2's other option adds a registry lookup to the check.

### 2. Update an app in place

- **Owner sees.** **Update** applies the review. The app runs the new version with everything of
  section 4 kept.
- **Includes.** The update job with its steps and the Updating state. The rules of decision 5. The
  OK for new access. The sign-in for private images. The answer agents get meanwhile. The
  `app.updated` event. The refusal to review an installed app's kit changes its message. The guide
  replaces "Installed apps don't update".
- **Verified by.** Tests for FR-004 to FR-009, and a browser test that updates a fixture app with a
  migration and finds its records, its approved host and its agent's key as they were.
- **Depends on.** Pull request 1. The answer to agents uses 018's refusal format, so this follows
  the pull request of 018 that builds refusals.

### 3. A failed update goes back to the version that ran

- **Owner sees.** A fixture update that doesn't start ends with the app running its previous
  version and a message that says why.
- **Includes.** The previous version's record. The rollback, also for an update that a restart
  interrupted. The `app.update_rolled_back` event. The review's sentence on what going back means.
- **Verified by.** Tests for FR-010 and FR-012 with a version that exits on start, a migration that
  fails, and a server restart before the start, between the record of step 4 and Compose's start,
  during a migration and after the app is Running. The restart test for open decision 10 covers a
  missing start result and a migration that finishes during recovery. A successful migration runs
  once, a failure from this update triggers rollback, and an earlier failure does not. A recorded
  start failure triggers rollback even if containers are running.
- **If a decision goes the other way.** With decision 4's other option, this pull request only
  shows the failure and restores nothing.

### 4. Copy the app's data before an update, and put it back when the update fails

- **Owner sees.** The review says how much data is copied, with the switch to skip it. A failed
  migration leaves the records as they were before the update.
- **Includes.** The copy and its restore through a helper container, the check for room, the note
  of finished one-time services, the deletion of the copy, and the guide's section on what can't be
  undone.
- **Verified by.** Tests for FR-011 with a fixture migration that rewrites a file and then fails,
  and with a copy that runs out of room. A further test updates an app again while a copy
  from a failed rollback is kept.
- **If a decision goes the other way.** With decision 1's other option this pull request isn't
  built, and the review and the guide say plainly that data isn't put back.

### 5. Update an app from the command line

- **Owner sees.** `your-space app update <app>` reviews and applies an update, including 024's explicit volume choices when available. Other items requiring the owner's OK still need the dashboard.
- **Includes.** The command, its `--check`, `--yes` and `--json`, and the operator guide's entry.
- **Verified by.** CLI tests for FR-014.
- **If a decision goes the other way.** With decision 8's other option this pull request isn't
  built.

### 6. Acceptance on a real installation

- **Owner sees.** The record of the run in this specification, and the journey's status moved to
  Implemented.
- **Includes.** Documents only. On a disposable installation, a kit fix reaches a running app of
  our own, and an independent app with a real database migration is updated across two of its
  versions and rolled back from a version made to fail. The app is described by its kind and not
  named, and none of its files is committed.
- **Verified by.** The recorded commands and results, on Linux and on a Mac engine.

**Knowledge bases.** The rules of sections 4 and 5 for knowledge bases are built with whichever
lands second, this journey's second pull request or journey 014's sharing.

## Sources

- This repository: `server/src/apps/service.ts` (review, install, jobs, the regular check),
  `server/src/apps/kits.ts`, `server/src/agents/call.ts`, `runtime/src/apps.ts` (apply, one-time
  services, removal), `runtime/src/adapter.ts`, `server/drizzle/0019_agent_app_keys.sql`,
  `web/src/components/MoreDetail.tsx`, and the closed branch `spec/019-kit-updates`.
- The prior art linked in [Prior Art](#prior-art), read on 2026-12-02.
