---
title: "Sync knowledge bases with Google Drive"
---

A [knowledge base](../apps/knowledge-bases.md) can be kept in two-way sync with a folder in Google
Drive, so the same files are on Drive, in every app that uses the knowledge base, and on your other
devices. Apps read and write the local copy and never reach Drive.

You connect Your Space to your Google account once, and one Google account serves all your
knowledge bases. Each knowledge base then syncs with a Drive folder of its own.

Your Space signs in to Google with a client that you create in your own Google Cloud project. Your
Space has no client of its own, so no one else is between you and Google.

## 1. Create your Google client

In the [Google Cloud console](https://console.cloud.google.com/):

1. Create a project for Your Space, or pick one of yours.
2. Under **APIs & Services**, **Library**, open **Google Drive API** and choose **Enable**.
3. Open **Google Auth Platform** and set it up.
   - **Branding.** Give an app name, such as "Your Space", and your email as the support and
     developer contact.
   - **Audience.** Choose user type **External**, and set the publishing status to **In
     production**. If you leave it in **Testing**, Google ends the sign-in after seven days, and you
     would have to sign in again every week. You don't need to submit the app for verification to
     use it yourself.
4. Under **Clients**, create a client with application type **Web application**. Under **Authorized
   redirect URIs**, add the address that the **Knowledge** page shows under **Google Drive**.
5. Create it, and copy its **Client ID** and **Client secret**.

The address to add depends on how you reach Your Space.

| How you reach Your Space | The address to add |
| --- | --- |
| On this machine, at `http://space.localhost` | `http://127.0.0.1/api/google-drive/callback`, with your port after `127.0.0.1` if you set one, as in `http://127.0.0.1:8081/api/google-drive/callback` |
| [Your own domain, your own proxy or Tailscale](../install/other-devices.md) | Your Space's HTTPS address followed by `/api/google-drive/callback` |

Google doesn't accept `http://space.localhost` itself, which is why a workspace on this machine uses
the `127.0.0.1` address. Your Space forwards that address to `space.localhost` by itself.

## 2. Save the client and sign in

1. In Your Space, open **Knowledge**. Under **Google Drive**, paste the client ID and the client
   secret and choose **Save client**.
2. Choose **Sign in with Google**. Google's page opens in a new window. In the Mac app it opens in
   your browser, because Google doesn't allow its sign-in inside an app's window.
3. Sign in with the Google account whose Drive you want to use. Google says it hasn't verified the
   app, since the app is yours. Choose **Advanced**, then go on to your app, and allow it to see,
   edit, create and delete your Google Drive files.
4. Go back to **Knowledge**. It says **Connected as** with the name and email address of the Google
   account. Check that it is the account you meant.

To use another Google account, choose **Sign in again**. To use another client, choose **Change
client**. **Forget this sign-in** removes the client, its secret and the sign-in from Your Space, once no
knowledge base syncs through it. It doesn't remove the access in Google, which you remove in your Google account under **Security**,
**Your connections to third-party apps and services**.

## 3. Sync a knowledge base with a Drive folder

1. In Google Drive, open the folder to sync, or make a new one, and copy its address from the
   browser. Give each knowledge base a folder of its own. Two knowledge bases on one folder, or one
   folder inside another's, would pass each other's changes on.
2. In Your Space, open **Knowledge**. Beside the knowledge base, choose **Sync with Google Drive**,
   paste the folder's address and choose **Connect**.

Back up both folders before choosing **Connect**. The first sync copies files present on only one side to the other.
When copies of the same file differ, the newer copy overwrites the older one. Your Space keeps no conflict copy from that first sync. From then on Your Space syncs about once a
minute while it runs, and at once when you choose **Sync now**. The page shows when the knowledge
base last synced.

**Disconnect from Drive** stops the sync for that knowledge base. The files here and in Drive stay
as they are.

## What a sync does

The syncing is done by [rclone](https://rclone.org/bisync/), a widely used open-source tool, which
Your Space runs for you. Your Space starts each sync and shows rclone's result. What is copied or
deleted is rclone's own behaviour.

- **It covers exactly the folder you chose**, with the folders in it, and never the rest of your
  Drive.
- **Google Docs, Sheets and Slides are skipped**, because they have no file to keep locally.
  Shortcuts in the folder are skipped too.
- **A file changed on both sides is kept twice.** The knowledge base's copy keeps its name, and
  Drive's copy gets a numbered suffix on both sides, such as `.conflict1` or `.conflict2` if the first name is taken. Open both and keep what you want.
- **A deletion on one side is made on the other.** A file that a sync deletes in Drive goes to
  Drive's trash, where Google keeps it for a while.
- **A sync stops by itself when over half of what it tracks was deleted on one side, or when one
  side is empty**, and changes nothing. rclone counts empty folders with the files, so a knowledge
  base with many empty folders needs more deletions to reach half. The page then says so in rclone's words, such as "too many deletes".
- **Links in a knowledge base stay there** and don't reach Drive. If Drive has a file with the same
  name as a link, the sync replaces the link with that file. Keep Drive folders and links to folders
  at different names.
- **Two apps changing the same file at once** is not detected. The last one to write wins.

## When a sync stops

The page shows **The last sync didn't finish** with rclone's message. Your Space tries again at the
next sync, which is enough for a passing problem such as no connection.

- **too many deletes.** More than half the tracked entries were deleted on one side. Folders count too. If that was a mistake, choose
  **Resync**, which brings them back from the other side. If you meant it, delete the same files on
  the other side too and then choose **Resync**, or delete in smaller steps.
- **A message that asks for a resync.** Choose **Resync**.
- **A message about the token or access being refused.** Choose **Sign in again** under **Google
  Drive**.

**Resync** copies both ways and removes no file, so a file deleted on one side comes back from the
other. Where both sides have different copies of a file, the newer copy replaces the older one, and
Your Space keeps no copy of the one replaced here. Drive keeps earlier versions of a file it holds
in the file's version history.

## What Your Space keeps

| What | Where | Encrypted |
| --- | --- | --- |
| The client ID | The database | No |
| The client secret, and the token Google gives when you sign in | The database | Yes, with the [data key](index.md) |
| The name and email address of the connected Google account | The database | No |
| For each synced knowledge base, its Drive folder's ID, when it last synced and rclone's message for the last sync that failed | The database | No |
| rclone's own working files, which list the names, sizes and times of the knowledge base's files | A volume for that knowledge base's sync | No |

Your Space never shows the secret or the token again, never writes them to a file or a log, and
never gives them to an app. When you [replace the data key](index.md), they move to the new key
with your apps' settings. A sign-in that is under way is kept in memory only, for ten minutes.

rclone gets the client and the token in its memory only, over a private socket, each time its
container starts. They are in no file and in no container's settings. rclone's message for a failed
sync can name files, and is shown to you only. rclone's own log, which Docker keeps for its
container, can name files too. Neither holds a file's contents or a token. Disconnecting a knowledge
base deletes its folder ID, its last result and rclone's working files.

## If the sign-in doesn't work

If a folder already syncs, Your Space must stop its workers before saving a different client or
sign-in. If the runtime is unreachable, the old connection stays in place. Once the runtime is
available, start a fresh sign-in from the Knowledge page. The previous callback was single-use.

If a worker's mounted folder or its volume generation differs from the recorded base, that base
cannot sync or disconnect until the operator verifies the original storage. Other bases can still
connect and disconnect. A pending **Sync now** survives a worker outage and runs after recovery.
Older volumes without a verifiable generation stay in place.

If a connection fails after its worker starts, Your Space checks whether the connection was saved.
When there is no saved connection, it removes the worker and its working files only if it can
verify their identity. If that check or cleanup fails, the worker can remain idle. At server
startup, Your Space applies the full set of saved connections. A successful apply can remove an
idle worker that has no saved connection. Its working-state volume can remain for the operator to
investigate. Check the installation, role, knowledge base and generation labels against the
original storage, and leave the volume in place if its identity is uncertain.

- **This sign-in has expired or was already used.** A sign-in must be finished within ten minutes,
  in the browser that started it, and works once. Start it again from **Knowledge**. A sign-in
  started in the Mac app is the exception and finishes in your browser.
- **Google refused the sign-in.** Check that the client ID and secret are the ones of your client,
  and that the address on the **Knowledge** page is among the client's authorized redirect URIs,
  exactly as shown.
- **Google says the redirect address doesn't match.** The address must match exactly, with `http`
  or `https` and the port. If you changed Your Space's port or address, add the new address to the
  client.
- **Google signed you in, but Drive didn't answer.** Enable the **Google Drive API** in your Google
  Cloud project, under **APIs & Services**, **Library**, then sign in again.
- **Access to Drive wasn't ticked.** On Google's page, tick the box that lets the app see, edit,
  create and delete your Drive files.

## How the sign-in is protected

Your Space uses Google's own library for the sign-in, with a one-time code that only the server
can use (PKCE) and a one-time value that ties Google's answer to the sign-in you started. The
[knowledge base journey](https://github.com/your-space-ai/your-space/blob/main/specs/014-knowledge-bases/spec.md#security-of-the-google-sign-in)
explains what each protects against and the one case they don't cover, which is why the page shows
you which Google account is connected.
