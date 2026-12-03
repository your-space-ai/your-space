# Feature Specification: Keep an App's Files

**Status**: To do

**Feature Branch**: `021-keep-app-files`

**Created**: 2026-12-02

**Delivery notes**: Nothing is built. Every decision below is a recommendation that waits for the
owner, and the [build plan](#build-plan) follows the recommendations.

**Input**: The owner, on 2026-12-01: "work on persistent volumes for apps that were installed so
user can keep the volumes they care about if the container gets recreated. ephemeral things no
worries, but things like config files for that app might be something they want to persist. should
be straightforward enough if we build on top of dockers existing functionality for this".

**Related**: journey [002](../002-install-an-app/spec.md), whose named volumes, kept data and
removal this builds on, journey [014](../014-knowledge-bases/spec.md), which warns kit authors
about files an app writes beside its mounted folders, the
[kit format](../002-install-an-app/contracts/kit-format.md), and journey
[019](../019-app-updates/spec.md), updating an installed app in place, whose decisions the owner
accepted on 2026-12-03 (see [section 9](#9-updates)).

**Number**: 021. Journey 020 left 019 free for kit updates, so this journey takes the next number.

## In Plain Words

Docker already keeps an app's files in two cases, and Your Space changes neither. Stopping and
starting a container, or restarting it, loses nothing. A folder in a named volume also survives when
the container is replaced by a new one, which is what a changed setting or an update does. What is
lost today is a file the app saved outside every volume, and only when its container is replaced.

This journey uses Docker's own named volumes and nothing custom. A kept folder is a named volume on
that folder, exactly as if the app's Compose file had named it.

Your Space adds two things on top. The owner can mark a folder as kept on the app's page, without
editing the kit. The files already in that folder are carried into the new volume, because Docker
fills a new volume from the app's image and not from what the running app saved.

## At a Glance

- **Who.** An owner whose app saves files outside the volumes its Compose file names. An app that
  writes its settings file or its plugins into a folder of its container is one.
- **Done when.** A folder the kit or the owner marked as kept survives every recreation of the app's
  container, a removal that keeps data, and a reinstall that reuses that data. The files that were in
  the folder when the owner asked are still there afterwards. The owner sees what is kept, what is
  not, and how much space the kept files use, and can delete them.
- **Not covered.** Single files, backups, size limits, moving kept files to another machine, and
  browsing or editing kept files from Your Space. [Out of scope](#out-of-scope) lists the rest.

## What the Owner Sees

The app's page gains a section called **Kept files**. Its words are plain, and the info icon on each
row, which is the web client's `MoreDetail`, shows the service, the folder's path and the volume's name.

- **Kept.** One row for each place whose files survive. A row reads like "Settings, 2.1 MB, kept"
  when the kit gave the folder a label, and shows the folder's own name otherwise. The app's own
  volumes from its Compose file are rows here too.
- **Kept until you remove the app.** Folders the app's image marks as data. They survive restarts and
  updates and are deleted when the app is removed ([section 6](#6-folders-the-image-marks-as-data)).
- **Not kept.** Folders the app has saved files in since it last started fresh, each with a **Keep**
  button. The section says "These files are lost the next time the app is restarted with a change or
  updated." When the list is empty it says "Nothing to show yet. The list fills as the app saves
  files." Files lost at an earlier restart can't be listed or brought back.
- **Keep.** Choosing **Keep** restarts the app's service once. The files in the folder at that moment
  are still there when it returns. A folder that came with the app shows a warning first, which reads
  "This folder came with the app. If you keep it, updates of the app no longer change the files in
  it."
- **Stop keeping.** The owner can stop keeping a folder they chose. The app restarts without it, and
  the files stay under **No longer in use** until the owner deletes them, which asks for
  confirmation.
- **Remove.** Removing an app keeps its kept files with the rest of its data, as today, and the
  confirmation says so with the size. **Delete data** deletes them with the rest.

Nothing has to be set up. An owner who never opens the section gets what the kit keeps.

## Decisions

Each row gives the recommendation, the alternative, and what each costs. "Standard" means that
Docker, Compose or the surveyed platforms do the same ([prior art](#prior-art)).

| # | Question | Recommendation | Alternative and cost | Standard? |
| --- | --- | --- | --- | --- |
| 1 | Who decides what is kept? | Both. The kit lists folders to keep, and they are kept with no question. The owner adds folders on the app's page. See [section 1](#1-who-decides). | Kit only is less to build, and an owner whose kit misses a folder must edit a kit. Owner only makes every owner find folders the kit's author already knows. Kit only is the simplest answer that works, and the recommendation goes past it for the owner's request ([possible cuts](#possible-cuts), cut 1). | Yes. Packaged-app platforms let the packager declare, and deployment platforms let the operator add a mount. |
| 2 | What keeps a folder? | One Docker named volume for each kept folder, written into the app's Compose file by the adapter. See [section 2](#2-a-named-volume-for-each-kept-folder). | A folder of the machine mounted into the container is easier to back up by hand, and it breaks the rule that apps get no host folders. A saved image of the whole container keeps everything and freezes the app at that image. | Yes. Named volumes are Docker's own answer. |
| 3 | How does the owner choose without knowing paths? | From a list of the folders the app has written to, which Docker reports. A path of a folder the container has can also be typed under Advanced. See [section 3](#3-choosing-a-folder). | A typed path only is what other platforms offer and needs the owner to know the image. It is the simplest answer that works (cut 2). | The typed path is standard. The list is ours and uses one Docker call. |
| 4 | What happens to the files already there? | They are carried into the new volume. Your Space snapshots the stopped container and lets Docker fill the volume from the snapshot. See [section 4](#4-files-already-in-the-folder). | Keep from now on only, which needs no step of ours. The files the owner just asked to keep are then replaced by the image's at that restart. It is the simplest answer, and the recommendation is the most complicated part of this journey (cut 3). | No. The platforms read don't carry files over. Each call is Docker's own. |
| 5 | Can a single file be kept? | No, in the first version. The owner keeps the folder that holds it. See [section 5](#5-single-files). | Mounting one file from a volume works on supported engines, and it broke an app that saves by replacing the file in a check here. | Folders only is what Docker's volumes offer. |
| 6 | What about folders the image marks as data? | Leave them as Docker and Compose treat them, and show them. See [section 6](#6-folders-the-image-marks-as-data). | Turn them into named volumes on new installs, so that a reinstall gets them back. Apps installed earlier would need their files copied between volumes. | Leaving them is Compose's default. |
| 7 | What may not be kept? | System folders, temporary folders, a folder already inside a mount, and Your Space's own services. A folder that came with the image is allowed with a warning. See [section 7](#7-what-can-be-kept). | Refusing every folder that came with the image is safer for updates and stops an owner whose app writes its settings next to its program. | Ours. Other platforms accept any path. |
| 8 | What does stopping do to the files? | The folder is detached and its files stay until the owner deletes them. See [section 8](#8-stopping-removal-and-deletion). | Deleting at once is one state fewer and can't be undone. Detaching without a list or a delete of its own is simpler than both (cut 4). | Follows journey 002, where removal keeps data and deletion is separate. |

## Possible Cuts

Chen asked on 2026-12-03 that this journey not over-complicate the situation. Each row is something
the recommendations include beyond the least the use case needs, with what the owner would lose.
Nothing is cut yet. The rows are ordered from the largest saving to the smallest.

| # | Possible cut | What it saves | What the owner loses | Recommended? |
| --- | --- | --- | --- | --- |
| 1 | Only kits keep folders. The owner's page shows what is kept and nothing else. | Build steps 2 and 3, sections 3, 4 and 8, and the whole carry-over job. One pull request is left, plus acceptance. | Keeping a folder the kit missed without editing a kit, which is what the owner asked for. | No, unless the first version must be the smallest possible. It is the fallback if cut 3 is refused and the carry-over looks too heavy. |
| 2 | No list of folders the app wrote to. The owner types a path. | The Docker changes call, the grouping into folders and the **Not kept** rows. | Choosing without knowing a path, and seeing what a restart would discard. The frozen-folder warning would need another way to tell that a folder came with the image. | No. The list is what makes this usable by someone who doesn't know the image. Cut the typed path instead (cut 6). |
| 3 | No carry-over. A folder is kept from the next restart on and starts from the image's files. | The snapshot, the temporary container, and the failure and interruption rules of section 4. | The files in the folder at the moment of choosing **Keep**. The page would have to say "your current files in this folder will be replaced". | No. Without it, **Keep** destroys what it was asked to keep. It is the most complicated part, so it is the one to cut first if the build proves fragile. |
| 4 | No **No longer in use** list and no delete of one folder. **Stop keeping** detaches the folder, and its files stay on disk until **Delete data**. | Build step 3 shrinks to one button. One state and one confirmation go. | Freeing one folder's space without deleting all of the app's data. | Yes. Journey 019 treats a volume an update drops the same way. |
| 5 | No **Kept until you remove the app** group for folders the image marks as data. | Reading each image's declared folders and matching them to mounts. | Seeing that those folders survive restarts and are deleted at removal. The guide can say it once. | Yes. It shows a fact and offers no action. |
| 6 | No typed path under Advanced, while the list stays. | One field, its validation, and the refusal of a path the container lacks. | Keeping a folder that came with the image before the app has written to it. | Yes. A folder the app hasn't written to has nothing of the owner's to lose yet. |
| 7 | A folder a new kit adds is kept from the new version on, with no carry-over during the update. | The link between this journey's job and 019's update job. | Files the app had saved in that folder before the update. | No, if cut 3 is refused. The job exists then, and an update is where files are lost most often. |
| 8 | No sizes. | One Docker call and its display. | Seeing how much space kept files use before deleting them. | No. It is one call, and it was part of the request. |

With cuts 4, 5 and 6 the build plan is three pull requests. The first has kits keep folders, the
second has the owner keep one and stop keeping it, and the third is the acceptance. Decision 8 then
reads "the folder is detached and its files stay until the app's data is deleted".

Section 4's failure and interruption rules came from the automated review of this specification.
They say what the job must guarantee. If they read as too much for a specification, they can move to
the technical plan of the second pull request, leaving one sentence here.

## What Exists Today

Checked against `main` at `64a222a` (2026-12-02).

- **Named volumes.** An app keeps what its Compose file puts in named volumes. The adapter passes
  them through, labels them, and refuses host folders, external volumes, other volume drivers and
  driver options (`checkVolumes()` and `checkTopLevel()` in `runtime/src/adapter.ts`).
- **Everything else.** A file the app writes anywhere else lives in its container's writable layer.
  Compose discards that layer whenever it recreates the container.
- **Recreation.** Every change runs an `apply` job, which runs `docker compose up -d` on the app's
  stored file, and Compose recreates each service whose definition changed. A settings change and a
  limits change recreate the app's services, and so does any change to what Your Space adds to every
  service, as journey 020's first apply did. A host approval recreates only the egress proxy and the
  lookup service, and a publish change recreates at most the app's Caddy unless the app's address
  settings change with it. A knowledge base change will recreate the services that get the folders
  (journey 014), and an update will recreate every service whose image or definition changed
  (journey 019).
- **Image-declared folders.** A path an image declares with `VOLUME` gets an anonymous volume.
  Compose carries it to the new container on recreation. `down()` in `runtime/src/apps.ts` deletes
  it when the app is removed, because no later container gets it back.
- **Removal.** Removing an app keeps its named volumes, its record and its settings as kept data
  (FR-023). A reinstall can reuse them. Deleting kept data is a separate, confirmed step.
- **Storage.** Nothing shows how much space an app's volumes use.
- **No way to ask.** The owner can't mark anything as kept. Journey 014 tells kit authors to place
  the knowledge path inside one of the app's own volumes for this reason.

## What Was Checked

On Docker Engine 29.6.2 with Compose v5.2.0, Linux on ARM, with user namespace remapping on, on
2026-12-02. The checks used small images built for the purpose and removed afterwards.

- **Docker fills an empty volume from the image.** A new named volume mounted on a folder the image
  has received the image's files, with their owner, when the container was created. The container
  didn't have to start.
- **Docker doesn't carry over what the container wrote.** The same volume held none of the files the
  previous container had written to that folder.
- **A volume that holds files is never refilled.** A volume filled from one image still showed that
  image's files under a newer image whose files at that path differed.
- **A new volume on a folder the image lacks belongs to root.** An app that ran as another user
  couldn't write to it.
- **The snapshot carries the files over.** `docker commit` of the stopped container, then
  `docker create` from that snapshot with a new volume on the folder, left the image's files and the
  container's files in the volume with their owners. Compose then ran the service on that volume.
- **The archive API didn't.** Copying the folder out of the old container and into the new one with
  Docker's archive calls failed on this engine with "container ID cannot be mapped to a host ID".
- **Docker lists what a container wrote.** `GET /containers/{id}/changes` listed each added and
  changed path, and marked a folder the container created differently from one the image had.
- **A single file can be mounted from a volume, with a catch.** A volume subpath that names a file
  worked once the volume held the file. Writing to the file in place worked. Replacing it by renaming
  another file over it failed with "Device or resource busy".
- **Compose keeps image-declared folders.** A service recreated with a different image kept the same
  anonymous volume and its files.
- **Compose warns about a volume it didn't create.** With the volume made by `docker volume create`,
  Compose ran the service and warned that the volume "already exists but was not created by Docker
  Compose". The job has to create the volume with Compose's own labels, or through Compose.
- **Docker reports each volume's size.** `GET /system/df?type=volume` gave the size in bytes.

### What was not checked

- An engine without user namespace remapping, Docker Engine 28, and the engine of the Mac app.
- A large folder. The snapshot's time and space for gigabytes of files are unknown.
- How long the size report takes on an engine with many large volumes.

## Prior Art

- **Docker.** A named volume survives its containers. An empty one mounted on a folder that has
  files gets a copy of them, and one that holds files hides them
  ([volumes](https://docs.docker.com/engine/storage/volumes/#mounting-a-volume-over-existing-data)).
  An image declares its data folders with
  [`VOLUME`](https://docs.docker.com/reference/dockerfile/#volume).
- **Compose.** `up` reuses a service's anonymous volumes from the previous container unless
  `--renew-anon-volumes` is given
  ([`docker compose up`](https://docs.docker.com/reference/cli/docker/compose/up/)).
- **Platforms where the operator adds a mount.**
  [Coolify](https://coolify.io/docs/core/persistent-storage/storage-mounts/overview) takes a volume
  name and a destination path, starts with named volumes, and says "Adding a mount later does not
  recover data from a container that Docker has already removed." For a Compose app its dashboard
  shows the file's volumes and doesn't change them.
  [CapRover](https://caprover.com/docs/data-persistence) takes a container path under Persistent
  Directories. [Dokku](https://dokku.com/docs/advanced-usage/persistent-storage/) mounts a storage
  entry at a container path and warns that existing files at the path are hidden and not merged.
- **Platforms where the packager declares.**
  [Cloudron](https://docs.cloudron.io/packaging/#read-only-filesystem) runs each app on a read-only
  filesystem with one data folder, and its manifest lists further
  [`persistentDirs`](https://docs.cloudron.io/packaging/manifest/#persistentdirs).
  [Home Assistant](https://contributors.home-assistant.io/apps/reference/configuration/) gives each
  app a private data folder and lets its configuration map others.
  [Kubernetes](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#volume-claim-templates)
  has the workload's author declare volume claims and mount paths.

Both ways of deciding are common, and every project read asks for a container path. None lists the
folders an app wrote, and none carries existing files into a new mount.

## 1. Who Decides

A kit gains a `keep` list. Each entry names a folder, the service it is in, and a short label the
owner sees. The service defaults to the interface service.

```yaml
keep:
  - { path: /config, label: Settings }
  - { service: worker, path: /var/lib/notebook/plugins, label: Plugins }
```

Folders a kit lists are kept from the first install, and the review shows them as an adaptation.
The owner can't stop keeping them, as they can't remove a volume the Compose file names. The owner
adds folders on the app's page and can stop keeping those.

The kit comes first because its author knows the app, and a folder kept from the first install never
needs the step in [section 4](#4-files-already-in-the-folder). The owner's choice covers a kit that
missed a folder, without a new kit.

**Compatibility.** `keep` is a new field of the kit format, in `kit: 1` and `kit: 2`. An earlier
Your Space refuses a kit that has it as an unknown field, as it refuses every field it doesn't know.
A kit without it behaves as today.

## 2. A Named Volume for Each Kept Folder

The adapter writes one named volume into the app's Compose file for each kept folder and mounts it
on that folder in that service. The volume belongs to the app's Compose project and carries the
app's labels, so everything that already works for the app's own volumes works for it. It survives
recreation and removal, it is listed as kept data, a reinstall reuses it, and **Delete data** deletes
it. Its name starts with `ys-keep-`, and the adapter refuses an app's file that uses that prefix.

Changing an app's kept folders changes the service's definition, so Compose recreates that service
once.

A kept folder is a concept of Your Space's core, and the Docker adapter is the only part that knows
it is a named volume (constitution principle VIII).

## 3. Choosing a Folder

The **Not kept** list is read from the engine each time the owner opens the section, with Docker's
list of what each of the app's containers changed. Your Space groups the changed paths into folders.
A folder the app created is one row. Files the app wrote into a folder that came with the image are
one row for that folder, with the warning of [section 7](#7-what-can-be-kept). Folders that can't be
kept are left out.

A row shows the folder's name and how many files changed, such as "config, 14 files". The path is
behind the info icon. The list is still a list of folder names, and that is as plain as it can be for
a folder nobody labelled. Labels come from kits.

The list has two limits. It shows only what the app wrote since its container was last recreated,
so it is empty right after the loss that makes an owner look for it. It also shows caches and logs
next to settings, and Your Space can't tell them apart.

Under Advanced the owner can type a folder's path. That is the standard way, and it is the only way
for a folder that came with the image and that the app hasn't written to yet. Your Space refuses a
typed path that the service's container doesn't have, because a volume on a folder that doesn't
exist is owned by root ([section 4](#4-files-already-in-the-folder)).

## 4. Files Already in the Folder

Docker fills a new, empty volume with the image's files at the folder. It never copies what the
running container wrote there, and those files are the ones the owner asked to keep. So when a
folder is added to a running app, Your Space carries its files over in one job.

1. The job records the folder in the app's record as pending, with the ID of the service's
   container, and stops that container.
2. The job snapshots the container with `docker commit`. The snapshot is an image that holds the
   image's files and everything the container wrote outside its volumes. It is labelled with the app
   and the job.
3. The job creates a container from the snapshot with the new volume on the folder and doesn't start
   it. Docker fills the empty volume from the snapshot, with each file's owner. This temporary
   container carries the same label as the snapshot.
4. The job removes that container and the snapshot, then applies the app with the volume attached.
   The folder is kept from the moment Compose removes the old container.

**Failure.** The container whose ID the job recorded holds the files until Compose removes it. A
failure while that container still exists removes the temporary container, then deletes the new
volume and the snapshot, clears the
pending folder and starts the service as it was. Once that container is gone, the volume holds the
only copy, so nothing deletes it, also when Compose failed before it created the replacement. The
folder is then kept and the app is Failed, as after any failed apply, and the next apply attaches
the same volume.

**Interruption.** When Your Space starts and finds a pending folder, it first waits until the
runtime manager runs no apply for the app, because an apply that outlived the server may still be
removing the old container. It then looks for the container whose ID the job recorded. Only when that container still exists does it undo the steps as a
failure does. In every other case, which includes the moment when Compose has removed the old
container and not yet named the new one, it keeps the volume, marks the folder kept and applies the
app. In both cases it first removes every temporary container and then every snapshot whose job
isn't running, found by the label, so that no leftover container holds a volume or an image. An app runs one job at
a time, as today, so an update, a removal or a deletion waits for this job.

**What it costs.** The service is down for the length of the job. The files exist twice for that
time, once in the snapshot and once in the volume. The snapshot holds everything the container
wrote, not only the chosen folder, and the service's settings, as the stopped container itself
does. It stays on the engine, where only Your Space's runtime manager reaches images, and it exists
only during the job.

**Where Docker's behaviour stops.** Docker's copy applies to an empty volume only, so a folder is
filled once. A kept folder that the app later empties completely is filled from the image again at
the next recreation, as every named volume is. Your Space leaves that as Docker does it. It doesn't apply to host folders, which Your Space refuses. A volume on a folder the
image doesn't have is owned by root, and a kit that keeps such a folder for an app that runs as
another user gives the app a folder it can't write to. The kit's author keeps a folder the image
has, or one above it, and Your Space can't check this before the app first runs. The snapshot
avoids it for an owner's choice, because Your Space keeps only a folder that exists in the
container, and the snapshot holds that folder with its owner.

The alternative keeps from now on only and tells the owner that the folder starts from the image's
files. It needs no snapshot. An owner who chooses **Keep** on their settings then loses them at the
restart that the choice causes, so it is not recommended.

## 5. Single Files

A Docker volume is mounted on a folder. The first version keeps folders only, and the owner or the
kit keeps the folder that holds the file. When that folder came with the image, the warning of
[section 7](#7-what-can-be-kept) applies.

Docker can mount one file out of a volume through a subpath. It is left out because the volume must
hold the file before the mount, and because an app that saves by writing a new file and renaming it
over the old one fails on such a mount. Many programs save that way.

## 6. Folders the Image Marks as Data

A folder an image declares with `VOLUME` already survives every recreation, including one with a
new image, because Compose reuses its anonymous volume. Your Space deletes that volume when the app
is removed, and a reinstall starts the folder from the image.

The recommendation leaves this as it is and shows these folders under **Kept until you remove the
app**, so the page is honest about them. The alternative names these volumes on new installs, which
makes them app data that a reinstall reuses. It is deferred because an app installed earlier would
need its files copied from one volume to another, which the snapshot doesn't do. Journey 019 plans
such a copy for updates, and this can use it once it exists.

## 7. What Can Be Kept

Your Space refuses a folder, from a kit or from the owner, in these cases.

- The path is `/`, or one of the system's own folders, such as `/etc`, `/usr`, `/bin`, `/lib`,
  `/proc`, `/sys` and `/dev`. A folder inside `/etc` or `/var` is allowed.
- The path is a temporary folder, such as `/tmp` and `/run`.
- The path is a mount the service already has, or is inside one. This covers the app's own volumes,
  its temporary filesystems, another kept folder and the knowledge folders of journey 014. Those
  files are already kept or already managed.
- The path names a file.
- The owner's path doesn't exist in the service's container. A kit's path can't be checked before
  the app first runs, so this refusal applies to the owner's choice only.
- The service is one of Your Space's own, which are the egress proxy, the lookup service and a
  published app's Caddy.

A kept folder may contain another mount. A kit can keep `/config` and set its knowledge path to
`/config/vault`, which is the arrangement journey 014 asks for.

**Folders that came with the image.** Keeping one freezes it. The volume holds the files of the
image that first filled it, and a later image's files at that path are hidden, as the check above
showed. An app that writes its settings beside its program leaves no other folder to keep, so Your
Space allows it and warns the owner once, at the moment of choosing. A kit's author is expected to
know. The page marks every kept folder that came with the image, a kit's included. The owner can't
stop keeping a kit's folder in this version. The remedy is a kit that no longer lists it, after
which the folder is the owner's to stop ([section 9](#9-updates)).

**Secrets.** Your Space puts no secret into an app's files. Settings reach the app only as
environment variables, and no settings file is written. A kept folder can still hold secrets the app
itself saved, such as a token in its settings file. Those stay in the volume, unencrypted like every
app volume, until the owner deletes the data, and the removal confirmation says that kept files can
include passwords the app saved.

## 8. Stopping, Removal and Deletion

- **Stop keeping.** The owner's own folders only. The service is recreated without the mount and
  sees the image's folder again. The volume moves to **No longer in use** and can be deleted there,
  after a confirmation that names the folder and its size.
- **Remove the app.** As today. Kept folders stay with the rest of the app's kept data, and the
  folders the owner added stay in the app's record. The confirmation gives the total size.
- **Reinstall with kept data.** Every kept folder is attached again, the kit's and the owner's. A
  folder the kept data has and the new kit doesn't list stays kept as the owner's.
- **Delete data.** As today, it deletes every volume of the app, kept folders included, and the
  owner's list of folders with it.

**Storage.** The files are in Docker volumes on the engine's machine, which is inside the virtual
machine where the engine runs in one. Your Space doesn't encrypt them, doesn't back them up and sets
no size limit, which is how an app's own volumes are treated today. The **Kept files** section shows
each volume's size from Docker's own report, read when the owner opens the section and not on a
timer, because the engine measures every volume to answer.

### What is stored

| What | Where | For how long |
| --- | --- | --- |
| The kept files | One named volume for each folder, in the app's Compose project | Until the owner deletes that folder's files or the app's data |
| The folders the owner chose, each with its service, path, the person who chose it and the time | The app's record in the database | Until the app's data is deleted |
| The folders the kit lists | The stored kit, as today | With the kit |
| The snapshot of a container | The engine's images | Only during the job that carries files over |
| The list of folders an app wrote to, and the sizes | Nowhere. They are read from the engine when shown | Not stored |
| Keeping, stopping and deleting, with the actor | The activity record, as for other app changes | As other activity |

## 9. Updates

Journey [019](../019-app-updates/spec.md) specifies updating an installed app in place, and the
owner accepted its eight recommendations on 2026-12-03. The two journeys meet in these places.

- **An update keeps kept folders.** 019 says an update never deletes a volume, and Compose attaches
  each named volume to the new container. A kept folder is a named volume of the app, so this covers
  the kit's folders and the owner's with no rule of its own.
- **019's copy covers kept folders.** 019 copies the app's volumes before an update and
  putting the copy back when the update fails. Kept folders are among those volumes. With the copy,
  a rollback returns a kept folder to its state before the update. When the owner skips the copy,
  the files stay as the new version left them.
- **An update discards what isn't kept.** 019's review lists what changes and doesn't yet say that
  files outside every volume are discarded. Once this journey's **Not kept** list exists, the review
  names the folders in it.
- **A new kit adds a folder.** 019's review shows it in its Volumes row as "Adds a place for data".
  While the app is stopped for the update, the folder's current files are carried into the new volume
  with the step of [section 4](#4-files-already-in-the-folder). After a rollback the folder stays
  kept as the owner's, because the container that held those files is gone.
- **A new kit drops a folder.** The folder stays kept and becomes the owner's, who can stop keeping
  it. An update never detaches a kept folder, so this needs no entry under 019's **Needs your OK**,
  which is for a volume the app stops using.
- **A new kit drops or renames the service.** The volume stays with the app under **No longer in
  use**. 019 leaves a volume the new version stops using on disk until the app's data is deleted,
  and this journey's list is where the owner sees it and can delete it alone.
- **A frozen folder.** A kept folder that came with the image keeps the old image's files after the
  update. The review names such folders, because a new version whose program files stay old may not
  start.
- **Image-declared folders.** Compose carries them through an update. 019 doesn't say whether its
  copy includes anonymous volumes, and it should, so that a rollback returns them too.

The update rules above are built with whichever of the two journeys lands second
([build plan](#build-plan)).

## Out of Scope

- Single files, and mounting part of a volume.
- Turning image-declared folders into named volumes.
- Backups, snapshots the owner can return to, and copying kept files to another machine. These
  belong with backup and restore on the roadmap.
- Size limits and warnings about a full disk.
- Browsing, downloading or editing kept files from Your Space.
- Asking before every restart that would discard files. The page says what isn't kept, and a prompt
  can follow if owners lose files anyway.
- Sharing a kept folder between apps. Knowledge bases do that.
- Telling settings from caches in the **Not kept** list.

## User Scenarios

1. **Given** a kit that keeps a folder, **When** the owner installs the app, changes a setting and
   the service is recreated, **Then** a file the app saved in that folder is still there.
2. **Given** an app that saved a file in a folder nobody keeps, **When** the owner opens **Kept
   files**, **Then** the folder is listed under **Not kept** with its file count.
3. **Given** that list, **When** the owner chooses **Keep** on the folder, **Then** the service
   restarts once and the file is there, with the same owner inside the container, and it is still
   there after another recreation.
4. **Given** a folder that came with the image, **When** the owner chooses **Keep**, **Then** the
   warning shows before anything changes.
5. **Given** a refused path, **When** a kit lists it or the owner types it, **Then** Your Space
   refuses it with the reason, and nothing changes. A path the owner types that the container
   doesn't have is refused the same way.
6. **Given** a kept folder, **When** the owner removes the app and installs it again reusing its
   data, **Then** the folder and its files are back.
7. **Given** a folder the owner keeps, **When** they stop keeping it, **Then** the app sees the
   image's folder, the files are listed under **No longer in use**, and deleting them asks first.
8. **Given** a job that fails while the container it recorded still exists, **When** it ends,
   **Then** the app runs as before, with no new volume, no temporary container and no snapshot left.
   **Given** a job that fails once that container is gone, **Then** the volume and its files stay.

## Requirements

- **FR-001**: A kit can list folders to keep, each with a service, a path and a label. They are
  kept from the first install and shown in the review.
- **FR-002**: The owner can keep a folder of an installed app from the app's page, chosen from the
  folders the app wrote to or typed as a path, and can stop keeping it.
- **FR-003**: A kept folder is a named volume of the app's Compose project. It survives recreation,
  removal that keeps data, and a reinstall that reuses data.
- **FR-004**: When a folder is added to an installed app, the files in it at that moment are in the
  volume afterwards with their owners. A failure while the container the job recorded still exists
  leaves the app as it was, and nothing deletes the volume once that container is gone.
- **FR-005**: Your Space refuses the paths of [section 7](#7-what-can-be-kept) with a reason, and
  warns before keeping a folder that came with the image.
- **FR-006**: The app's page shows what is kept, what is kept only until removal, what isn't kept,
  and each volume's size, with paths behind the info icon.
- **FR-007**: Stopping detaches a folder and keeps its files until the owner deletes them after a
  confirmation. **Delete data** deletes every kept folder of the app.
- **FR-008**: Only the owner, signed in to Your Space, can keep a folder, stop keeping it or delete
  its files, as with every other change to an app. An agent's key and the command line can't in
  this version. Each of the three is recorded with the actual actor.
- **FR-009**: Only the Docker adapter knows that a kept folder is a volume, a snapshot or a
  container change.
- **FR-010**: The installation guide and the kit format document kept folders, what is not kept,
  the frozen-folder warning, and that kept files are neither encrypted nor backed up.

## Build Plan

Four pull requests, one for each tracking task. Each lands with its tests and its part of the docs.

### 1. Kits keep folders

The kit's `keep` list, the adapter's volumes and refusals, the review's line, and the **Kept files**
section with the kept rows, sizes and the info icon. The result is that an app installed from a kit
that keeps a folder still has its files after a restart with a change, and after a removal and a
reinstall with its data.

### 2. The owner keeps a folder

The **Not kept** list, the image-declared folders, **Keep**, the typed path, the warning, and the
job that carries files over. The result is that the owner sees what a restart would discard and
keeps a folder with the files in it. Because the carry-over was checked on one engine with user
namespace remapping, this pull request also runs it on an engine without remapping, for an app that
runs as a user other than root.

### 3. Stop keeping and delete

**Stop keeping**, **No longer in use**, deleting one folder's files, and the removal confirmation's
size and wording. The result is that the owner can undo a choice and free the space.

### 4. Acceptance on a fixture and a second engine

A small fixture app of ours that saves its settings beside its program and runs as a user other
than root, run through every scenario on Docker Engine 28 and on the Mac app's engine. The result is the evidence the first three pull requests leave open, recorded in this
specification.

The update rules of [section 9](#9-updates) are built with whichever of this journey and journey 019
lands second, in that journey's pull request for applying an update or in the second pull request
here.

## Sources

- Docker, [Volumes](https://docs.docker.com/engine/storage/volumes/), including
  [mounting a volume over existing data](https://docs.docker.com/engine/storage/volumes/#mounting-a-volume-over-existing-data)
  and [mounting a volume subdirectory](https://docs.docker.com/engine/storage/volumes/#mount-a-volume-subdirectory).
- Docker, [Dockerfile `VOLUME`](https://docs.docker.com/reference/dockerfile/#volume),
  [`docker container diff`](https://docs.docker.com/reference/cli/docker/container/diff/),
  [`docker container commit`](https://docs.docker.com/reference/cli/docker/container/commit/),
  [`docker system df`](https://docs.docker.com/reference/cli/docker/system/df/) and
  [`docker compose up`](https://docs.docker.com/reference/cli/docker/compose/up/).
- [Coolify, persistent storage](https://coolify.io/docs/core/persistent-storage/storage-mounts/overview).
- [CapRover, persistent storage](https://caprover.com/docs/data-persistence).
- [Dokku, persistent storage](https://dokku.com/docs/advanced-usage/persistent-storage/).
- Cloudron, [packaging](https://docs.cloudron.io/packaging/#read-only-filesystem) and
  [manifest](https://docs.cloudron.io/packaging/manifest/#persistentdirs).
- [Home Assistant, app configuration](https://contributors.home-assistant.io/apps/reference/configuration/).
- [Kubernetes, StatefulSet volume claim templates](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#volume-claim-templates).
