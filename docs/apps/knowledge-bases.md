---
title: "Share files between apps"
---

A knowledge base is a folder of files that Your Space keeps for you and that you can share with
your apps. An app you share it with gets it as a folder of its own and reads and writes its files
as ordinary files. Two apps that share a knowledge base see each other's files, so notes written in
one app are there in the other.

A knowledge base belongs to Your Space and not to any app, so removing an app, or deleting an app's
data, never removes it.

Keeping a knowledge base in sync with a folder in Google Drive starts with
[connecting Google Drive](../operate/google-drive.md). The syncing itself is planned and described
in the [knowledge base journey](https://github.com/your-space-ai/your-space/blob/main/specs/014-knowledge-bases/spec.md).

## Create a knowledge base

1. Open **Knowledge** in the sidebar.
2. Type a name, such as `course-notes`. The name is the folder's name and can't change later. It is
   1 to 40 lowercase letters, digits and dashes, with a letter or digit at both ends.
3. Optionally type a title, which is what Your Space shows in its lists. The name is used when you
   leave it empty.
4. Choose **Create**.

The list on the page shows each knowledge base with its title and name.

## Share knowledge bases with an app

Only an app whose kit asks for knowledge can be given knowledge bases. When you install one, the
review says the app can use the knowledge bases you share with it. Installing gives it none.

1. Open the app's page from **Apps**.
2. Under **Knowledge**, tick the knowledge bases the app may read and write.
3. Choose **Save knowledge bases**. Your Space restarts the parts of the app that use the folders.
   The app's data is kept.

The info icon beside the section's first line says where the app gets the folders. To take a
knowledge base away, untick it and save. The files stay in the knowledge base for your other apps.

An app sees only the knowledge bases you gave it. Every app you give one can change and delete its
files. Your Space sets no limits between apps yet, and one limit comes from the apps themselves. A
file keeps the owner and permissions of the app that made it, so another app that runs as another
user may not be able to change that file.

If the app can't be restarted with the new folders, its page shows it as failed with the reason, and
your choice stays saved. Your Space then finishes the change by itself. About every 15 seconds it
compares the folders the app's running parts have with the knowledge bases you gave it, and restarts
those parts when they differ. If an earlier change detached a folder before Your Space could record
the revocation, the next successful check records it once. After a failed attempt ends, Your Space
waits a minute before retrying, then twice as long each time, up to an hour. The same happens when Your Space itself stops or restarts in the middle of
a change. You can also choose **Start** on the app's page to try at once.

An app the owner stopped gets its saved folders when it next starts. If an interrupted change left an app offline that should be running, Your Space retries its start. When Your Space finishes an interrupted removal, it records the release of the app’s knowledge bases against Your Space.

## Rename a knowledge base

On the **Knowledge** page, choose **Rename** beside the knowledge base, type the new title and choose
**Save title**. Only the title changes. The name stays the same, so its folder in your apps and its
files are untouched, and no app restarts.

## Delete a knowledge base

Deleting a knowledge base deletes its files from this machine, and they can't be brought back.

1. On the **Knowledge** page, choose **Delete** beside the knowledge base. Your Space names the apps
   it is shared with.
2. Type the knowledge base's name and choose **Delete knowledge base**.

Your Space first takes the knowledge base away from every app that has it, which restarts the parts
of those apps that use it. If a stopped app still mounts the folder, Your Space starts the app without the folder and stops it again.

If an app can't let go of the knowledge base, nothing is deleted, that app keeps it, and the message
names the app. Fix what stops the app from restarting, then delete again. The files remain until
the original volume is removed. A restart never starts or repeats that removal. If Your Space
recorded the engine's acknowledgement but still lists the base, confirming again removes the
stale entry. The original owner's deletion is recorded once.

If the app could not release the folder and its mounts cannot be inspected, the original grant
stays in place. A completed, audited release stays revoked even if a later step failed.

If the runtime confirms that it refused this removal because the volume is in use, release the
identified mount and confirm again. Your Space verifies the original volume again. If an app
released the folder but could not stop, its grant stays revoked and Your Space retries the stop.

If Your Space reports that the outcome is unknown, the entry stays and retries leave storage
alone. The operator can check the original engine and disk, inspect its volume names and
generation labels, and compare the base's database ID with its linked `knowledge.removal_requested`
and `knowledge.deleted` events. Only a recorded acknowledgement permits the normal metadata
cleanup. An absent volume, an offline disk, a replacement, or an older volume without a generation
cannot prove removal. If the operator cannot verify the outcome, keep the entry. There is no
manual completion action in this release.

## For kit authors

A kit asks for knowledge with one line. The app's interface service then gets each knowledge base
the owner shares at `/knowledge/<name>`.

```yaml
knowledge: {}
```

A kit can name another path, or say which of the app's services get the folders and where, so a
background worker can read them too.

```yaml
knowledge:
  services:
    web: /knowledge
    worker: /data/knowledge
```

The app finds its knowledge bases by listing the path. The
[kit format](https://github.com/your-space-ai/your-space/blob/main/specs/002-install-an-app/contracts/kit-format.md)
has the full rules.

## Where the files are

Your Space keeps each knowledge base in a Docker volume of its own on the machine that runs your
apps, named `ys-knowledge.<installation>.<name>.<generation>`. The files in it are not encrypted. They stay until
the knowledge base is deleted. The backup that
[an upgrade takes](../operate/index.md) holds the database only, so it doesn't include these files,
which stay in their volume like your apps' data.

What Your Space records in its database is the knowledge base's name and title, who created it and
when, which apps you shared it with, and each time you shared it, took it away, renamed it or
deleted it. The record of a deleted knowledge base keeps its name. Its log records
the name when one is created. Neither holds any file or file name.

## If creating one fails

- **A knowledge base called … already exists.** Pick another name.
- **A volume named … exists on the engine, but Your Space didn't make it.** Another program made a
  volume with that name. Pick another name, or remove that volume if it is yours to remove.
- Any other message means the engine didn't finish the job. Choose **Create** again with the same
  name. Your Space keeps a volume it had already made and finishes setting it up.
