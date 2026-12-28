---
title: "Keep files in a knowledge base"
---

A knowledge base is a folder of files that Your Space keeps for you. It belongs to Your Space and
not to any app, so removing an app, or deleting an app's data, never removes it.

You can create knowledge bases now. Sharing one with your apps, and keeping one in sync with a
folder in Google Drive, are planned and described in the
[knowledge base journey](https://github.com/your-space-ai/your-space/blob/main/specs/014-knowledge-bases/spec.md).

## Create a knowledge base

1. Open **Knowledge** in the sidebar.
2. Type a name, such as `course-notes`. The name is the folder's name and can't change later. It is
   1 to 40 lowercase letters, digits and dashes, with a letter or digit at both ends.
3. Optionally type a title, which is what Your Space shows in its lists. The name is used when you
   leave it empty.
4. Choose **Create**.

The list on the page shows each knowledge base with its title and name.

## Where the files are

Your Space keeps each knowledge base in a Docker volume of its own on the machine that runs your
apps, named `ys-knowledge.<installation>.<name>`. The files in it are not encrypted. They stay until
the knowledge base is deleted, and nothing deletes one yet. The backup that
[an upgrade takes](../operate/index.md) holds the database only, so it doesn't include these files,
which stay in their volume like your apps' data.

What Your Space records in its database is the knowledge base's name and title, who created it and
when. Its log records the name when one is created. Neither holds any file or file name.

## If creating one fails

- **A knowledge base called … already exists.** Pick another name.
- **A volume named … exists on the engine, but Your Space didn't make it.** Another program made a
  volume with that name. Pick another name, or remove that volume if it is yours to remove.
- Any other message means the engine didn't finish the job. Choose **Create** again with the same
  name. Your Space keeps a volume it had already made and finishes setting it up.
