---
title: "Connect Google Drive"
---

A [knowledge base](../apps/knowledge-bases.md) can be kept in sync with a folder in Google Drive.
Before that, you connect Your Space to your Google account. You do it once for the installation,
and one Google account serves all your knowledge bases.

Connecting Google Drive is ready. Syncing a knowledge base with a Drive folder is the next step and
is described in the
[knowledge base journey](https://github.com/your-space-ai/your-space/blob/main/specs/014-knowledge-bases/spec.md).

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
client**. **Forget this sign-in** removes the client, its secret and the sign-in from Your Space. It
doesn't remove the access in Google, which you remove in your Google account under **Security**,
**Your connections to third-party apps and services**.

## What Your Space keeps

| What | Where | Encrypted |
| --- | --- | --- |
| The client ID | The database | No |
| The client secret, and the token Google gives when you sign in | The database | Yes, with the [data key](index.md) |
| The name and email address of the connected Google account | The database | No |

Your Space never shows the secret or the token again, never writes them to a file or a log, and
never gives them to an app. When you [replace the data key](index.md), they move to the new key
with your apps' settings. A sign-in that is under way is kept in memory only, for ten minutes.

## If the sign-in doesn't work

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
