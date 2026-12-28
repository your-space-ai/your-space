# 014 · Let my apps share a knowledge base

**Status**: In progress

An owner creates knowledge bases in Your Space. Each is a named folder of files that Your Space keeps
in a volume of its own. An installed app whose kit asks for knowledge gets the knowledge bases the
owner gives it, mounted as folders in its file system, and reads and writes them as ordinary files. A
knowledge base can also be kept in two-way sync with a folder in Google Drive, so the same files are
on Drive, in every app that mounts them, and on the owner's other devices.

**Revised 2026-12-02.** The owner reviewed the 2026-11-27 draft piece by piece on 2026-12-01 and
2026-12-02. This revision writes in what that review decided, and each change carries its date. One
option, a kit that says its app only reads, was added on 2026-12-03. The
earlier decisions of 2026-11-25 to 2026-11-28 stand unless a dated note says otherwise. Two earlier
builds of this journey were closed without merging, in pull requests
[#127](https://github.com/your-space-ai/your-space/pull/127),
[#129](https://github.com/your-space-ai/your-space/pull/129) and
[#154](https://github.com/your-space-ai/your-space/pull/154). Their branches are kept, and the
[build plan](#build-plan) reuses their code.

**Motivating use case (later, out of scope here).** A flashcard app links each card to the source
file it came from in a knowledge base, so an answer can bring that source along as context. Journey
014 gives such an app the files. The app itself comes later.

## Owner journey

1. Open **Knowledge** in the sidebar, between **Apps** and **Agents**, and create a knowledge base
   by giving it a name, such as `course-notes`. The name is fixed once it is created and becomes the
   folder name inside apps. Its title can change.
2. Install an app whose kit declares knowledge access. The install review says the app can use
   knowledge bases the owner shares with it, or, for an app whose kit says it only reads, that the
   app can read them and can't change them. Installing gives the app no knowledge base (2026-12-01,
   the owner: "on the app page afterwards is fine").
3. On the app's page, give the app one or more knowledge bases, or take them away, at any time. Your
   Space recreates the app's services that get the folders. An info icon shows which services got the
   folders and where.
4. Open the app. Each knowledge base it was given is a folder under its knowledge path, such as
   `/knowledge/course-notes`, and the app reads and writes files there.
5. Optionally, connect Google Drive. The **Knowledge** page shows the redirect address to register.
   The owner creates an OAuth client in their own Google Cloud project, pastes its client ID and
   secret into Your Space, and signs in with the Google account. The page then shows which Google
   account is connected. One Google account serves the whole installation.
6. On a knowledge base's page, paste the link of the Drive folder to sync. Your Space keeps the two
   in sync from then on, and shows when it last synced, the result of the last sync in rclone's own
   words, **Sync now**, **Resync** and **Disconnect**. Disconnecting stops the sync and leaves the
   files here and in Drive as they are.
7. Deleting a knowledge base asks first, names the apps that use it, and removes it from them. A
   synced knowledge base's Drive folder is left as it is.

## App developer journey

Declare knowledge access in the kit. The one-line form gives the folders to the app's interface
service.

```yaml
knowledge: { path: /knowledge }   # path is optional; /knowledge is the default
```

A kit can instead say which of the app's services get the folders, and where (2026-12-01, the
owner: "kit should define where the kb becomes available").

```yaml
knowledge:
  services:
    web: /knowledge          # each knowledge base is at /knowledge/<name>
    worker: /data/knowledge  # and at /data/knowledge/<name> in the worker
```

Your Space mounts each knowledge base the owner gives the app at `<path>/<name>` in each of those
services, always one folder per knowledge base, even when there is only one. The app finds them by
listing `<path>`. The kit names no volume, token or address.

A kit whose app only reads the files says so (2026-12-03). Your Space then mounts every knowledge
base read-only in that app, so the app can't change a file or have a change sync to Drive.

```yaml
knowledge: { readOnly: true }     # with path or services as above
```
 The path itself holds only those
folders and isn't storage. What an app writes there beside them is lost when its container is
recreated, so a kit whose app keeps its own files at that folder's root sets the path inside one of
the app's own volumes, such as `/config/vault`.

## Decisions (2026-11-25 to 2026-11-28)

The owner confirmed on 2026-12-01 that these ten decisions hold ("the 10 decisions all hold"). Where
the review changed a detail, the bullet says so with the date.

- **A knowledge base is a volume Your Space owns.** It is a named volume that belongs to Your Space,
  not to any app, and it is the one kind of shared volume an app may mount. Apps' Compose files still
  can't name external volumes or host folders; Your Space adds the mounts itself.
- **Two kinds, one volume.** A *local* knowledge base is only the volume. A *synced* one is the same
  volume kept in sync with a remote folder. A local knowledge base can be connected to a remote
  later. Apps can't tell the two apart.
- **Sync is rclone two-way sync, not a live mount.** Your Space runs `rclone bisync` between the
  volume and the remote folder, with only two file capabilities, no FUSE, no volume plugin and no
  engine access. Apps read the local volume, so they work offline and at local speed. Your Space
  serves the files from rclone's copy, never by calling the Google API for an app.
- **One rclone for each synced knowledge base, always on, and nothing else.** Each synced knowledge
  base has a long-running container of its own that runs stock rclone's remote-control server
  (`rclone rcd`), with its configuration in memory only, listening on a private socket only the
  server can reach. It mounts only that knowledge base, so no run can reach another knowledge base
  (2026-11-26). The server drives each through rclone's own remote control API. It creates the
  knowledge base's Drive remote there, so tokens stay in rclone's memory, and starts each bisync
  there. Your Space adds no sync daemon or file watcher of its own. The owner: "rclone just
  constantly bisync the contents", and "can that be achieved natively with rclone or are we adding
  more infra for this?". The designs it replaces are under [Considered](#considered).
- **Google Drive is the first remote, through the operator's own OAuth client.** rclone's shared
  client ID stops working during 2026, so each operator registers a client. The owner confirmed on
  2026-12-01 that configuring the client in Your Space first is expected ("thats expected"). The
  setup guide says to set the OAuth app to *In production*, because an app left in *Testing* gets
  refresh tokens that expire after seven days. Other rclone remotes are accepted direction, each
  listed only once it passes the same both-sides-edit and conflict check.
- **Skip links in both directions (2026-11-28).** Use stock rclone configuration for link handling.
  Keep its local backend's traversal checks and exclude its link representation. See
  [What rclone does](#what-rclone-does).
- **Taking a knowledge base away finishes after a restart (2026-11-26).** The owner asked for a
  guarantee that it finishes when Your Space is back. Your Space compares the knowledge bases each
  running app's containers mount, as the runtime manager reports them, with the app's grants, and
  applies again any app that mounts one it isn't given (see **Finishing after a restart**). No
  pending change is saved and the schema doesn't change, as the owner preferred.
- **Your Space owns the files, apps lease them (2026-11-27).** The owner: "all the files should be
  owned and managed by your space, they are essentially leased to the apps, but the apps dont own
  the files and shouldn't prevent sync". No owner or permission an app sets ever stops Your Space's
  sync, and apps can still read and edit what the sync writes (see **Files the sync reads and
  writes**). Between apps a limit remains, which the owner accepted on 2026-12-02 (see **Files
  between apps**).
- **No permissioning in v1.** Every mount is read-write, for every app given the knowledge base.
  There is no writer role, read-only mount or folder ownership yet. The owner: "i dont want to build
  a solution before we've run into a problem here". One narrow option was added on 2026-12-03,
  because a concrete case arrived, which is the condition the owner set. A kit can declare that its
  app only reads (see **An app that only reads**). The owner still sets no permissions, and every
  other mount is read-write.
- **No SDK and no knowledge API in v1.** Apps use files. Search and other layers come later, on top
  of the same files.

## Decisions of the 2026-12 review

- **Sync behaviour is rclone's, and Your Space only manages the rclone instance (2026-12-02).** The
  owner: "basically everything that involves the sync behavior with gdrive should be handled by
  rclone, we are not making it the responsibility of your space to manage it. your space just
  manages the rclone instance to keep the cloud drive synced with your space." Your Space runs one
  rclone for each synced knowledge base, gives it the sign-in and the folder, starts a sync on a
  timer and on **Sync now**, shows rclone's own status and error text, and offers rclone's own
  recovery action. rclone decides what to copy or delete and handles conflicts, safety checks, links
  and interrupted runs, with its documented options and, wherever they are sensible, its defaults.
  [What comes out](#what-the-principle-takes-out) lists the machinery this removes.
- **Named dependencies (2026-12-01).** The constitution asks a plan to name each dependency and the
  concept behind it.
  - The concept *a remote folder* has rclone with Google Drive as its first adapter. The owner: "yes
    rclone will be a clear dependency here." Your Space runs the stock rclone image, pinned by
    digest for every processor it is published for. Only the runtime manager and the server's
    remote-control client know rclone.
  - The concept *a remote account sign-in* has Google through `google-auth-library` as its first
    adapter. The owner: "yes lets just use google-auth-library to achieve this functionality." It is
    Google's own library, pinned to an exact version in the server's package file. It builds the
    sign-in link, makes the PKCE verifier and challenge and exchanges the code, which the closed
    build wrote by hand. Your Space still makes and keeps the `state`, reads the connected account,
    stores the secret and token, and chooses the redirect address.
- **The Google sign-in (2026-12-01).** The owner: "lets go with the PKCE approach, have the spec be
  updated to reflect that", and of the rule split by where a sign-in started, "split is fine". See
  [The Google sign-in](#the-google-sign-in) and [Security of the Google sign-in](#security-of-the-google-sign-in).
- **The sync containers are Your Space's own (2026-12-01).** The owner: "should just go through the
  your space network or similar perms? cause its owned by your space, not a third party app". They
  get an ordinary network of their own and no proxy (see **Network**).
- **An app that only reads (2026-12-03).** The case is an app that only reads the owner's notes
  from a knowledge base that syncs with Drive. Such an app should not be able to change the notes
  and have that change reach Drive. The kit's `knowledge` takes `readOnly: true`, and Your Space
  then mounts every knowledge base read-only in every service of that app that gets the folders. It
  is the kit's author declaring less access than the default. It is not a permission the owner
  sets, which stays under [Later direction](#later-direction).
- **An install gives no knowledge base (2026-12-01).** This replaces picking knowledge bases in the
  install review.
- **A stopped app is stopped again (2026-12-01).** After deleting a knowledge base has started a
  stopped app to release the volume, Your Space stops that app again.
- **Files between apps stay as they are (2026-12-02).** The owner: "ok lets leave as is for now and
  address if it becomes an issue".
- **No third-party app is named.** The spec names no app the project has no relationship with.
  Google Drive and rclone are things Your Space integrates or runs. The demo with a note-taking app
  is no longer part of this journey, its testing or its acceptance.

## Behavior and boundaries

### Local knowledge bases

- **Names and titles.** A name is 1 to 40 lowercase letters, digits and hyphens, and begins and ends
  with a letter or digit. It never changes. A title is 1 to 80 characters and can change at any
  time, which changes nothing in any app.
- **Mounts.** Your Space adds each granted knowledge base at `<path>/<name>` to each service the kit
  lists, or to the interface service when the kit lists none. Every listed service gets every
  knowledge base the owner gives the app, read-write unless the kit says the app only reads. Changing an app's knowledge bases recreates
  the listed services and only those. Removing an app, and deleting its data, never deletes a
  knowledge base.
- **What a kit may ask.** The install review refuses a kit that breaks one of these rules.
  - `knowledge` holds only `path`, `services` and `readOnly`. Any other field is refused, and so is
    a `readOnly` that isn't `true` or `false`.
  - `path` is an absolute path that isn't `/`, names no `..`, isn't in a system folder, and is at
    most eight folders deep. Your Space keeps it normalised.
  - `services` is a mapping of 1 to 20 services to paths. Each name must be a service in the kit's
    pinned Compose file and can't be one of Your Space's own services in the app. A service written
    with no path uses `path`, or `/knowledge`.
  - A listed service can't mount anything of its own at or inside its path.
  - A kit with `knowledge` and no `services` needs an `interface`.
  - Older Your Space versions refuse `knowledge` as an unknown field, so the kit format needs no new
    version.
- **An app that only reads (2026-12-03).** With `readOnly: true` in the kit's `knowledge`, each
  mount in that app is read-only, which the engine enforces. The app can list and read the files and
  can't create, change, rename or delete one, whatever user it runs as.
  - The option covers the whole app, not one service. It says what the app does with the owner's
    files, and no case asks for a service that writes beside one that only reads. One field also
    keeps the `services` mapping a plain mapping of a service to its path.
  - The owner can't override it in either direction. The owner can't let a read-only app write,
    because an app never gets more than its kit asks for. The owner can't make a writing app
    read-only either, because that would be a permission the owner sets, which is later direction.
    The owner still chooses which knowledge bases the app gets, or none.
  - The limit under **Files between apps** applies to reading too. An app that only reads may not be
    able to read a file another app made private to its own user. Files the sync wrote are readable
    by everyone.
  - The check after a restart compares this as well. An app whose container mounts a knowledge base
    read-write when its kit says it only reads, or the other way round, is applied again.
- **Installs.** No way of installing gives a knowledge base. That covers the install review, the
  `install-app` server command and kit links. The owner adds them on the app's page.
- **What the owner sees.** The install review says in plain words that the app can use knowledge
  bases the owner shares with it. For an app that only reads, it says "This app can read the
  knowledge bases you share with it. It can't change them." The app's page has one list of
  knowledge bases for the app, and says the same sentence above it for an app that only reads. An
  info icon there shows which services got the folders, at which paths, and whether they are
  read-only.
- **Taking a knowledge base away.** A knowledge base taken from an app, or deleted, leaves the app
  once the apply that recreates it without the folder works. When that apply fails, the app keeps
  the knowledge bases its containers still mount, as the runtime manager reports them.
- **Deleting a knowledge base.** Deleting applies again every app whose containers mount it, running
  or not, since Docker keeps a volume that any container mounts. A stopped app is started without
  it, and then stopped again (2026-12-01). When an app can't be applied without it, nothing is
  deleted, that app keeps it, and the refusal names the app. The owner's confirmation applies to
  the original base and storage generation. Its files remain until the original volume is removed.
  Successful volume removal is final, even if PostgreSQL still lists the base (owner decision,
  2026-12-27). A restart can finish releasing app mounts. It never starts or repeats volume removal.
  After a recorded acknowledgement, the owner's retry only removes the stale row. The deletion is
  audited once against the confirming owner. If dispatch was recorded but its outcome is unknown,
  Your Space retains the row and requests operator verification. Missing or inaccessible storage,
  another generation and a reused name cannot establish success. Only a confirmed refusal for the same
  dispatch and original volume permits a fresh owner confirmation and another identity check. A retry never creates a volume.
- **Finishing after a restart (2026-11-26).** When Your Space stops or restarts before an apply
  ends, it finishes the change once it is back. Each time it checks its apps, at start once the
  runtime manager answers and about every 15 seconds after, it compares what the runtime manager
  reports with the app's grants. The runtime manager reports which services of each app mount each
  knowledge base.
  - An app mounts too much when any of its containers, in a listed service or not, running or
    stopped, mounts a knowledge base the app isn't given. It is applied again, with only its
    grants, until it no longer mounts it.
  - A running app mounts too little when a listed service has a running container that lacks a
    knowledge base the app is given, or when a listed service that the app's file starts has no
    container at all. It is applied again the same way, until every such service mounts it. An
    apply gives every service the file starts a container, also one that runs once and exits, so a
    missing container means an apply was interrupted. The runtime manager reports which services
    the file starts. A listed service the file doesn't start is not counted.
  - An app the owner asked to remove, whose removal didn't finish, is removed instead.
  - An apply that fails is tried again later, after a minute, then twice as long each time, up to
    an hour.
  - A stopped app is left as it is. It gets its current grants when it next starts, or when
    deleting the knowledge base applies it again.

  Nothing new is saved for this, because the containers' mounts are the record. The build rereads
  the regular check of the apps as it is on `main`, which has changed since the first build
  ([#162](https://github.com/your-space-ai/your-space/pull/162) and
  [#167](https://github.com/your-space-ai/your-space/pull/167)).
- **File ownership.** A knowledge base and its files belong to Your Space, and apps lease them. A
  new knowledge base's folder belongs to user and group 1000, Your Space's, is writable by everyone,
  and gives new files its group. A short-lived container of the runtime manager's own image sets it
  up. Creating the knowledge base fails when that container can't be removed after, since it still
  mounts the volume. Deleting the knowledge base removes such a container first.
- **Files between apps (2026-12-02).** A file keeps the owner and permissions of the app that made
  it, so another app running as another user may not be able to change it. The owner accepted this
  limit for now. [Later direction](#later-direction) lists the fix.

### The Google sign-in

- **One client and one account for the installation.** The owner saves one OAuth client, of
  Google's type *Web application*, and signs in with one Google account. Every synced knowledge base
  uses that sign-in and has a Drive folder of its own.
- **The flow.** The sign-in is the standard authorization code flow with a single-use `state` and
  PKCE with the `S256` method, through `google-auth-library`. Your Space's server exchanges the
  code. The scope is `drive`, with offline access so Google gives a refresh token.
- **The redirect address.** The **Knowledge** page shows the address to register.

  | How Your Space is reached | Redirect address |
  | --- | --- |
  | This machine, `http://space.localhost[:port]` | `http://127.0.0.1[:port]/api/google-drive/callback`, or the same on `localhost` |
  | Your own domain, `https://space.example.com` | That address followed by `/api/google-drive/callback` |
  | Your own proxy or Tailscale, an HTTPS address | That address followed by `/api/google-drive/callback` |

  Google refuses `http://space.localhost`, because it accepts plain HTTP only on `localhost` and
  loopback addresses and requires other names to end in a public suffix
  ([Google's rules](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation),
  read 2026-12-01). On a local install Your Space's Caddy already forwards `localhost` and
  `127.0.0.1` on its port to `space.localhost` with the path and query kept, so no setup changes.
  A private IP address or a plain HTTP name is not a way Your Space is reached, so it needs nothing.
- **The system browser.** The sign-in opens in a new window. In the Mac app that is the system
  browser, opened with Electron's own `shell.openExternal`, because Google refuses its sign-in page
  inside an app's window. The owner confirmed that this is fine (2026-12-01).
- **Where a sign-in may finish (2026-12-01).** The server records the kind of sign-in with the
  `state` when it issues it.
  - A sign-in started in an ordinary browser is a web sign-in. Its answer is accepted only from the
    same owner session.
  - A sign-in started in the Mac app is a native sign-in. Its answer is accepted on the `state` and
    PKCE alone, in the system browser, which has no Your Space session. The browser then shows a
    short page that says Drive is connected and to go back to Your Space.
  - The kind is the web kind unless Your Space's own page, in an owner session, says it runs in the
    Mac app. A returning request can't change the kind, because nothing in Google's answer is read
    to choose the rule.
- **After connecting.** The page shows which Google account is connected, read from Drive with the
  `drive` scope alone. Nothing syncs until the signed-in owner gives a Drive folder for a knowledge
  base.
- **Failure.** When Google refuses the token or the client changes, a sync fails and the page shows
  rclone's own error. Signing in again is always offered. The files stay, and apps keep working on
  the local copy.

### Security of the Google sign-in

The quotations are copied from the RFC texts at `https://www.rfc-editor.org/rfc/`, read 2026-12-01.

- **What `state` protects against.** A forged answer sent to the redirect address.
  [RFC 6749, section 10.12](https://www.rfc-editor.org/rfc/rfc6749#section-10.12): "A CSRF attack
  against the client's redirection URI allows an attacker to inject its own authorization code or
  access token, which can result in the client using an access token associated with the attacker's
  protected resources rather than the victim's". An answer without a pending `state` is refused, and
  a `state` works once and for ten minutes.
- **What PKCE protects against.** A stolen code, and a code injected into another sign-in.
  [RFC 7636, section 1.1](https://www.rfc-editor.org/rfc/rfc7636#section-1.1): "An attacker who
  intercepts the authorization code at (B) is unable to redeem it for an access token, as they are
  not in possession of the "code_verifier" secret."
  [RFC 9700, section 4.5.3.1](https://www.rfc-editor.org/rfc/rfc9700#section-4.5.3.1): "When the
  attacker attempts to inject an authorization code, the check of the code_verifier fails: the
  client uses its correct verifier, but the code is associated with a code_challenge that does not
  match this verifier." The verifier never leaves the server, and only `S256` is used.
- **The web sign-in follows the web rule.**
  [RFC 6749, section 10.12](https://www.rfc-editor.org/rfc/rfc6749#section-10.12) asks for
  "requiring any request sent to the redirection URI endpoint to include a value that binds the
  request to the user-agent's authenticated state".
  [RFC 9700, section 2.1.1](https://www.rfc-editor.org/rfc/rfc9700#section-2.1.1) says that "the
  PKCE challenge or OpenID Connect nonce MUST be transaction-specific and securely bound to the
  client and the user agent in which the transaction was started." A web sign-in finishes only in
  the owner session that started it.
- **The native sign-in follows the native rule.**
  [RFC 8252, section 8.12](https://www.rfc-editor.org/rfc/rfc8252#section-8.12): "native apps MUST
  NOT use embedded user-agents to perform authorization requests".
  [RFC 8252, section 8.9](https://www.rfc-editor.org/rfc/rfc8252#section-8.9): "it is similarly
  RECOMMENDED that native apps include a high-entropy secure random number in the "state" parameter
  of the authorization request and reject any incoming authorization responses without a state value
  that matches a pending outgoing authorization request."
- **Plain HTTP on the loopback address.**
  [RFC 8252, section 8.3](https://www.rfc-editor.org/rfc/rfc8252#section-8.3): "This is acceptable
  for loopback interface redirect URIs as the HTTP request never leaves the device." The same
  section says "the use of localhost is NOT RECOMMENDED", so the guide gives the `127.0.0.1` address
  when Google accepts it. Your Space's local mode publishes its port on `127.0.0.1` only.
- **What is not covered.** A native sign-in is not bound to the browser that returns. Someone who
  obtains the whole sign-in link of a native sign-in within its ten minutes can finish it with their
  own Google account, and Your Space would then be connected to that account. Neither `state` nor
  PKCE stops this, since the link carries the `state` and Google issues the code for the challenge
  in the link. Two rules bound the case. The page shows which Google account is connected, and
  nothing syncs until the signed-in owner gives a Drive folder. A web sign-in doesn't have this gap,
  because a leaked link is useless without the owner's session.

### Synced knowledge bases

#### What Your Space does

- **One rclone for each synced knowledge base.** The runtime manager runs it for Your Space. It is
  the stock rclone image running `rclone rcd`, as root in the container with only `DAC_OVERRIDE` and
  `FOWNER` (see **Files the sync reads and writes**), every other capability dropped, no new
  privileges, a read-only root, no engine access and no FUSE. It mounts only that knowledge base's
  volume, a volume for rclone's own working files, which survive restarts, and its own socket's
  folder. Its remote control listens only on a Unix socket in that folder, in a volume only the
  server mounts whole, protected by file permissions, as the runtime manager's socket is. Connecting
  or disconnecting a knowledge base adds or removes its container only.
- **The engine.** The server and the sync containers share the sockets' volume, so knowledge bases
  sync only when apps run on the engine Your Space's server runs on. With `YS_ENGINE_SOCKET` set to
  another engine, connecting one is refused with `503`.
- **The remote.** The server creates each knowledge base's Drive remote in its rclone's in-memory
  configuration over its socket, with the client and token, when that container starts and when
  they change. The chosen folder is the remote's root, which Your Space reads from the folder's
  link. A restarted sync container has no remote until the server creates it again.
- **When it syncs.** The first sync is a resync, because bisync requires one. After that the server
  starts a run about once a minute for each synced knowledge base and at once on **Sync now**. It
  starts none while one is under way. rclone has no timer of its own for this. Different knowledge
  bases sync side by side.
- **What the page shows.** When the knowledge base last synced, and the result of the last run with
  rclone's own message. Your Space keeps only that last result.
- **Resync.** The page always offers **Resync**, rclone's own recovery action. It copies both ways
  and removes no file from either side, so a file deleted on one side comes back from the other.
  Where both sides have different copies of a file, the newer copy replaces the older one, and no
  conflict copy is made. When two different copies have the same time, neither is newer. If
  their sizes differ, rclone's own rule for ties picks which one replaces the other. If their sizes
  are the same too, rclone takes them as equal and copies neither, so they stay different. Your Space keeps no copy of a local file replaced this way. Drive keeps a
  replaced Drive file in its own version history. The page says this before the owner chooses
  **Resync**.
- **Disconnect (2026-12-02).** Disconnecting stops and removes that knowledge base's rclone and its
  working files and forgets the folder. The local files and the Drive folder stay as they are.
  Forgetting the Google sign-in is a separate action, since one sign-in serves every knowledge base.
  It is offered only when no knowledge base is synced.
- **Stopping.** Stopping Your Space stops each sync container with SIGINT, which starts bisync's own
  graceful shutdown. Disconnecting a knowledge base stops its container the same way.
- **Network (2026-12-01).** The runtime manager makes one ordinary bridge network for all sync
  containers, like the one Your Space's server is on, with traffic between its containers turned
  off. A sync container reaches Google straight out through the engine and resolves names with the
  engine's own resolver. No app is on that network, and a sync container listens on no network port
  at all, so nothing on any network can talk to one. It is a network of its own and not Your
  Space's own, where a sync container could reach the database's port. What is given up against the
  earlier outbound proxy is the limit on where rclone can connect. A sync container can connect to
  any address the machine can, including the owner's local network. rclone connects only where its
  configuration says, and only the server sets that configuration.
- **Files the sync reads and writes (2026-11-27).** Apps may run as any user, with any umask, and
  make files and folders with any mode, and nothing they set stops a sync. Each sync container runs
  as root in its container with only two capabilities, `DAC_OVERRIDE` and `FOWNER`, so it reads and
  writes every file and folder of its knowledge base, and sets their times, whoever made them and
  whatever their mode. Docker makes capabilities it adds effective only for a container's root user
  (checked on Docker 28.3.3 and 29). The sync writes with a umask of 0, so the files and folders it
  makes are readable and writable by everyone and owned by the sync's user. Each sync container runs
  in Your Space's server's user name space, since root's capabilities reach only files of users its
  own name space maps. An app can't change the mode of a file the sync wrote, or set its time to
  anything but now. A file that changed in Drive is replaced by such a copy, even where the app had
  made it readable only by itself. The sync never changes the owner or mode of a file an app made.
- **Credentials.** See [What is stored and logged](#what-is-stored-and-logged).
- **The actual actor.** Creating, retitling, deleting, connecting, disconnecting and granting a
  knowledge base, **Sync now** and **Resync** are recorded against the owner. Sync runs are not
  recorded one by one.
  - Your Space's own apply that finishes taking a knowledge base from an app after a restart is
    recorded as `knowledge.revoked` against Your Space when that apply works, unless the runtime
    manager then still reports the app mounting it.
  - One that finishes giving a knowledge base is recorded as `knowledge.granted` against whoever
    gave it, once every listed service's running container mounts it, unless the failed job
    recorded it already.
  - Removing an app records `knowledge.revoked` for each knowledge base it had, against the owner,
    or against Your Space when its check of the apps finishes the removal.

#### What rclone does

Everything here is rclone's own behaviour, set with the options named. The facts are from the
documentation of rclone 1.75.2, read 2026-12-02. No sync was run for this revision, so the build
confirms each option in Your Space's container.

| Behaviour | Options | rclone's documentation |
| --- | --- | --- |
| Two-way sync. rclone decides what to copy and what to delete. | `sync/bisync` over the remote control | [bisync](https://rclone.org/bisync/), [remote control](https://rclone.org/rc/#sync-bisync) |
| A run stops, changing nothing, when over half the tracked entries (files and folders) were deleted on one side. | none, the default `--max-delete 50` | [--max-delete](https://rclone.org/bisync/#max-delete) |
| A run stops when one side is empty. | none, built in | [--resync](https://rclone.org/bisync/#resync) |
| A file changed on both sides is kept twice. The knowledge base's copy keeps its name, and Drive's copy is renamed with a numbered suffix such as `.conflict1`, on both sides. | `--conflict-resolve path2` | [--conflict-resolve](https://rclone.org/bisync/#conflict-resolve) |
| A run that stopped or was interrupted is retried or recovered at the next run, and a lock left behind expires. | `--resilient --recover --max-lock 2m` | [--resilient](https://rclone.org/bisync/#resilient), [--recover](https://rclone.org/bisync/#recover), [--max-lock](https://rclone.org/bisync/#max-lock) |
| The first sync and **Resync** copy both ways and remove no file from either side. Where both sides have different copies of a file, the newer copy replaces the older one. | `--resync-mode newer` | [--resync-mode](https://rclone.org/bisync/#resync-mode) |
| Links are skipped in both directions, and rclone never writes through one. | the local backend's `links` option and one exclude rule, `*.rclonelink` | [local backend](https://rclone.org/local/#symlinks-junction-points) |
| A sync covers exactly the chosen folder. Google Docs, Sheets and Slides, and Drive shortcuts, are skipped. | the Drive remote's `root_folder_id`, `skip_gdocs` and `skip_shortcuts` | [Drive](https://rclone.org/drive/) |
| Empty folders sync too. | `--create-empty-src-dirs` | [empty directories](https://rclone.org/bisync/#empty-directories) |
| A file the sync deletes in Drive goes to Drive's trash. | none, the default `--drive-use-trash` | [Drive](https://rclone.org/drive/#drive-use-trash) |
| Files are compared by size and modification time. | none, the default | [--compare](https://rclone.org/bisync/#compare) |
| A stop finishes or cancels the transfers under way and saves rclone's state. | SIGINT | [graceful shutdown](https://rclone.org/bisync/#graceful-shutdown) |

- **The conflict option is the one departure from a default.** By default rclone renames both
  copies, so a file an app points to would lose its name.
- **Links.** A link in a knowledge base stays where it is and doesn't reach Drive. When Drive has a
  file with the same name as a local link, the sync replaces the link with that file and leaves the
  link's target alone. The guide says so, and says to keep Drive folders and local links to folders
  at different paths.
- **When rclone asks for a resync.** Some errors make bisync refuse further runs until a resync.
  The page then shows rclone's message, and the owner chooses **Resync**.
- **Deleting most of a knowledge base.** A run stops when over half the tracked entries (files and folders) were deleted on one
  side, and **Resync** then brings them back. An owner who means it deletes the files on both sides
  and then chooses **Resync**, or deletes in smaller steps. The build confirms this path.
- **Two apps writing the same file locally is not detected.** The last write wins, and Drive's
  version history is the fallback.
- **Overlapping Drive folders.** The guide says to give each knowledge base a Drive folder of its
  own, and that a folder link needing a resource key isn't supported. Your Space checks neither.
- **Size and progress.** Your Space sets no size limit, and a first sync of a large folder shows
  what rclone reports.

#### What the principle takes out

The earlier draft and the closed build had Your Space do these on top of rclone. They come out. The
first three touch the owner's files, and the review left them for the owner to confirm with this
revision. The spec is written to the recommendation in each.

| # | Taken out | What the owner loses | Does rclone cover it? | Losing files in Drive more likely? |
| --- | --- | --- | --- | --- |
| 1 | The marker file at both roots, its provisioning, and the rule that only the root marker counts (`--check-access`) | One extra guard. A local volume swapped for another that still has over half as many files would no longer stop the sync. | Partly. The defaults stop a run on an empty side and on over half the tracked entries deleted. `--check-access` is rclone's own option, but rclone makes no marker itself, so keeping it means Your Space creates and repairs markers. | **Yes, slightly.** In that case files would be deleted in Drive. They go to Drive's trash. |
| 2 | **Apply these deletions**, with its list of files, its thresholds of 500 and 10,000, and its matching dry run | A way to push a large deletion through, with the files named first. | Partly. rclone's own way past the limit is `--force`, with a count and no list. | **Not as written**, since the spec offers **Resync** only. It would be more likely with a **Force** button, where the owner approves by count. |
| 3 | The backup folder for local files a sync replaces, with a folder for each run, 30 days of keeping and a page that lists them | The earlier copy of a local file that a change from Drive replaced, or that lost in a **Resync** where both sides had changed it. | The option, `--backup-dir2`, is rclone's. The folder for each run, the 30 days and the list were Your Space's, and without them the folder grows for ever. | **No.** This is about local copies. Drive keeps its own versions and trash. |

These come out too, and cost convenience only.

| Taken out | What the owner loses | What remains |
| --- | --- | --- |
| The list of conflict copies on the page | A list | The copies are files named `.conflict1`, in the apps and in Drive. |
| Your Space's own resync after an interrupted run | Nothing is lost. After a power cut at a bad moment the owner chooses **Resync** once. | `--recover` covers most interruptions. Asking the owner is safer, since a resync can bring deleted files back. |
| Keeping an owner's **Resync** for the next run when the lock is held | The owner chooses it again a minute later. | The page shows rclone's message. |
| Reading the results of runs that ended while the server restarted | The status of that one run | The next run, a minute later, sets the status. |
| A record for each run that changed files, stopped or failed | A history of runs | The last result and rclone's message. The owner's own actions are still recorded. |
| A message of Your Space's own that names the path where a Drive folder collides with a local link | That message | rclone's own error text. The guide describes the cases. |
| A fixed rule and a list for two copies with the same time and different content | The rule and the list | rclone's own rule for ties in a resync. |
| A separate state for "Google refused the token" | A dedicated **Reconnect** state | rclone's error, with signing in again always offered. |
| Comparing by checksum as well | A changed file with the same size and time is missed until it changes again. | rclone's default comparison, which reads no file contents on each run. |
| The outbound proxy that limited a sync container to Google's hosts | The limit on where rclone can connect (see **Network**) | [Later direction](#later-direction) lists it. |

### What is stored and logged

| What | Where | Encrypted | For how long |
| --- | --- | --- | --- |
| A knowledge base's name, title and who made it, and which apps were given it | The database | No | Until it is deleted |
| The files | The knowledge base's volume | No | Until the knowledge base is deleted |
| The Google client ID | The database | No | Until the owner forgets the sign-in |
| The Google client secret and the token | The database | Yes, with the data key ([journey 009](../009-encrypt-stored-data/spec.md)), and moved with app settings when the data key changes | Until the owner forgets the sign-in |
| The connected account's email address and name | The database | No | Until the owner forgets the sign-in |
| A pending sign-in's `state`, kind and PKCE verifier | The server's memory | Not stored | Ten minutes, or until used |
| A knowledge base's Drive folder ID, when it last synced, and the last result with rclone's message | The database | No | Until it is disconnected or deleted |
| The remote's client, token and the access tokens rclone renews | The sync container's memory | Not stored | Until that container stops |
| rclone's working files, which list file names, sizes and times | A volume of that knowledge base's sync | No | Until it is disconnected or deleted |

- The client secret and the token are never written to a file, never put in a container's
  environment or configuration, never given to an app and never logged.
- Your Space's own log records a knowledge base's name, the kind of event and whether it worked. It
  never records file contents, a token, a key or the secret.
- rclone's message for the last run can name files. It is stored and shown to the owner only.
- The sync container's own log, which the engine keeps, is rclone's log at its default level, and
  can name files in notices and errors. It holds no file contents and no token.

## Acceptance

Local knowledge bases.

- Create two knowledge bases. Install two fixture apps and give them the first on their pages, and
  one more given both. A file one app writes in `/knowledge/<first>` is in the others. The app given
  only the first doesn't have the second. An app just installed has none.
- A fixture app whose kit lists its interface service and a worker service has the same file in
  both, at each service's own path. The info icon on its page names both services and paths.
- Give a knowledge base to a fixture app whose kit says it only reads, and to one that writes. The
  first reads a file the second wrote, and its attempts to create, change and delete a file there
  fail and change nothing, also when it runs as root in its container. The review and the app's
  page say the app can read the knowledge bases and can't change them. The review refuses a
  `readOnly` that is neither `true` nor `false`.
- An app installed without a knowledge declaration gets no mount and can't be given a knowledge
  base. The review refuses a kit with an unknown `knowledge` field, a `path` that is relative, `/`
  or contains `..`, a listed service that isn't in the Compose file, or a listed service that is one
  of Your Space's own.
- Change a knowledge base's title. Its name, the apps' folders and the files stay.
- Remove an app and delete its data. Its knowledge bases and their files remain.
- Delete a knowledge base. It leaves the apps that had it, or whose containers still mount it. A
  stopped app is started without it and is stopped again. When an app can't be applied without it,
  nothing is deleted, that app keeps it, and the refusal names the app.
- Stop before removal is dispatched. Restart preserves the files and row. A fresh owner confirmation
  can remove the original volume. Stop after the engine acknowledges its removal and the server
  records that acknowledgement, before PostgreSQL removes the row. Restart preserves the stale
  listing. Confirm again and check that only the row disappears and exactly one owner deletion
  event exists. A replacement base with the same name survives an old confirmation.
- Keep the original volume mounted. Check that the runtime confirms its refusal for that dispatch,
  the files survive and no retry runs automatically. Release the mount and explicitly confirm again.
- Interrupt the request after dispatch so that success is unknown, with the original volume
  present and with it absent. Restart and retry. Both retain the row and report uncertainty.
  Substitute inaccessible storage or a replacement volume. Neither proves removal. No retry
  creates storage or issues another destructive command.
- Take a knowledge base from a running app, and stop the runtime manager and the server before the
  apply ends. The app's container still mounts it and has no grant for it. Start them again. Once
  Your Space is back, the app's container no longer mounts it. A stopped app isn't started for it.
  Give a running app a knowledge base the same way. Once Your Space is back, every listed service's
  container mounts it, also a listed service whose container the interrupted apply had removed, and
  `knowledge.granted` is recorded once.

The Google sign-in, against a stand-in for Google that the tests run.

- On a local install the address shown and sent is the loopback address. A web sign-in finishes in
  the session that started it and is refused without that session and from another session. A
  native sign-in finishes without a session, once, and the same `state` is refused a second time. A
  native `state` is issued only when the page asked for it.
- After signing in, the page shows the connected account. Nothing syncs until a folder is given.
- The secret and the token are encrypted in the database and are in no log. Rotate the data key,
  and the connection still syncs.

Sync, against a fixture remote that only the tests' own settings select. These cases cover Your
Space's side. They don't test rclone's own behaviour again.

- Connect a knowledge base to the fixture remote. A file created on either side reaches the other
  with **Sync now**, and without it on the next timed run (tests shorten the interval). The page
  shows when it last synced and rclone's result.
- An app running as another user than the sync's, with a umask of 022 (user 1234 in the tests),
  makes a folder and a file only it can read in a synced knowledge base. Both reach the fixture
  remote, and the app can still edit a file the sync wrote.
- Delete over half the tracked entries on one side, counting files and folders. The run stops, the page shows rclone's message, and
  nothing is deleted on the other side. **Resync** brings the files back. The page says, before
  the owner chooses it, that the newer of two different copies replaces the older.
- Two synced knowledge bases sync through containers of their own, each mounting only its own
  knowledge base, working files and socket's folder, on the sync network, with no published port.
- The token is in no file in the sync containers' volumes, and in no container's environment or
  configuration (`docker inspect`). Restart a knowledge base's sync container. It syncs again once
  the server has created its remote again.
- Disconnect a knowledge base. Its sync container and working files are gone, and the files here
  and in the fixture remote are unchanged.
- Stop Your Space during a run and start it again. The next runs sync, or the page shows rclone's
  message and **Resync** brings it back.

One run against real Google Drive, by the owner in person, with the operator's own client and a
throwaway account and folder.

- Register the redirect address for each way Your Space is reached that the owner uses, the
  `127.0.0.1` address first on a local install, and record what Google's console accepts or refuses
  with its exact words.
- Connect from a browser and from the Mac app, see the connected account, sync both ways, and see
  that a shortcut in the folder to a folder outside it isn't synced.
- Restart Your Space and sync again after the access token expires. Then revoke access in Google
  and see rclone's error and the offer to sign in again.
- This run is the only check of what the other tests can't reach. That is Google accepting the
  redirect addresses, rclone making the `drive` remote with the token Your Space got and renewing
  the access token, Drive's answer naming the connected account, and Google refusing a revoked
  grant.

## Build plan

The build is a stack of pull requests, one for each tracking task, in this order. Each has a result
the owner can see, checked in a browser, and each is meant to be reviewed in one sitting. The next
one starts only after this specification has merged. The plan follows the recommendations under
[What the principle takes out](#what-the-principle-takes-out). If the owner chooses otherwise there,
pull request 6 changes and the others don't.

1. **Create a knowledge base.** The **Knowledge** page in the sidebar, a name and a title, the
   volume Your Space owns and its folder's setup, and the activity record. The result is that the owner creates
   a knowledge base and sees it listed.
2. **Share knowledge bases with an installed app.** The kit's `knowledge` field with `services` and
   `readOnly`, the review's sentence and refusals, the app page's editor and info icon, and the
   mounts, read-write or read-only. The result is that two
   fixture apps see each other's files, and a worker service sees them too.
3. **Finish giving or taking away a knowledge base after a restart.** The runtime manager's report
   of mounts by service, the comparison with grants in the regular check of the apps, the retries
   and the activity records. The result is that an interrupted change finishes once Your Space is back.
4. **Rename and delete a knowledge base.** Changing the title, and deleting with the apps named,
   the refusal, and a stopped app stopped again. The result is that the owner renames and deletes a knowledge
   base, and its apps lose the folder.
5. **Connect Google Drive.** The client's fields, the sign-in through `google-auth-library` with the
   rule for each kind, the Mac app's marker and system browser, the connected account, the encrypted
   secret and token with key rotation, forgetting the sign-in, and the operator guide. The result is that the
   owner signs in against the stand-in and sees which account is connected.
6. **Keep a knowledge base in sync with a Drive folder.** The sync containers and their network, the
   remote the server creates, the first sync, the timer, **Sync now**, the status with rclone's
   message, **Resync**, **Disconnect**, and the rest of the guide. The result is that a knowledge base syncs
   with the fixture remote.
7. **Record the run against real Google Drive.** Documents only, after the owner's run in person.

Pull requests 1 to 4 reuse the code of #154 and of #127, and 5 and 6 reuse parts of #129. Each
description says how much it kept.

## Considered

- **Picking knowledge bases in the install review** (the 2026-11-25 draft). Replaced on 2026-12-01
  at the owner's decision. An install gives none, and the owner adds them on the app's page.
- **Mounting only in the interface service.** Replaced on 2026-12-01. A background worker that
  needs the files got nothing, so the kit now says which services get them.
- **Machinery of Your Space's own on top of rclone** (the closed build). Taken out on 2026-12-02 by
  the owner's principle. [What the principle takes out](#what-the-principle-takes-out) lists each
  piece and what the owner loses.
- **An outbound proxy of the sync containers' own, limited to Google's hosts.** Replaced on
  2026-12-01 by an ordinary network, since the sync containers are Your Space's own. It added an
  always-on container that could stop every sync, and a list of hosts to prove against real Drive
  and redo for each later remote.
- **Finishing every sign-in on the `state` alone.** Not chosen (2026-12-01). The split keeps the
  browser-bound rule for sign-ins started in a browser.
- **Other ways to sign in to Google.** A desktop-type client with the loopback flow works only when
  the browser is on the server's machine, which would make two paths. Google's device flow doesn't
  allow the `drive` scope. A token the owner makes with rclone on their own device asks a
  non-technical owner to use a terminal. A client Your Space ships for everyone needs Google's
  verification of a restricted scope, with a security assessment every twelve months, and a page the
  project hosts to forward sign-ins.
- **Hand-written sign-in code** (the closed build). Replaced on 2026-12-01 by `google-auth-library`.
- **A new sync container for each run, every five minutes** (the first implementation, 2026-11-25).
  Not chosen, at the owner's decision. The token was in the container's environment, which the
  engine keeps in the container's configuration while it exists, and edits took up to five minutes
  to arrive.
- **A sync service of Your Space's own**, with a file watcher that starts a run seconds after a
  local change (the second design, 2026-11-25). Not chosen. It adds a daemon to build and maintain
  where stock `rclone rcd` already runs bisync, holds remotes in memory and reports jobs.
- **One `rclone rcd` container for all synced knowledge bases** (the third design, 2026-11-25).
  Replaced on 2026-11-26 by a container for each. Without `links`, rclone wrote through a symbolic
  link to a folder, so an app given one knowledge base could have a sync write into another. And
  connecting or disconnecting any knowledge base recreated the container and stopped every run.
- **rclone's default for links, or refusing a run while the knowledge base has a link to a folder**
  (2026-11-26). Not chosen, at the owner's decision. By default rclone skips a link when it reads
  the knowledge base but writes through a link to a folder. Refusing every run while a link is there
  would stop knowledge bases whose apps use links for their own files.
- **A live mount** (`rclone mount`). Not chosen. It needs FUSE and extra privileges in a container,
  and leaves apps without their files when the remote is unreachable.

## Later direction

These are recorded, not scheduled. Each is opt-in, so a v1 kit never breaks.

- **Every file belongs to Your Space, between apps too.** To pick up if the limit under **Files
  between apps** becomes a problem. Two notes from 2026-12-02, from reasoning and not tested.
  - What would enforce it is a volume served to apps over NFS with every writer squashed to one
    user, or over SMB with a forced owner and modes. Both need a file server container that Your
    Space runs. An ID-mapped mount can't do it, since it maps users one to one. A default ACL covers
    only an app's umask, not a mode the app sets itself.
  - The common convention in self-hosted setups is that every container runs as the same user and
    group. That is the cheap step to try first.
- **Limit a sync container to its remote's hosts.** One proxy setting on the sync container, if the
  open network proves a problem.
- **Push a large deletion through.** rclone's `--force`, behind a confirmation, if **Resync** alone
  proves too little.
- **Write controls.** Owner controls on the app's page, such as making a writing app read-only for
  one knowledge base, and `write: <folder>` in the kit's `knowledge`. The kit's `readOnly` came
  first, on 2026-12-03.
- **Many writers.** A copy per writer merged with git, with a conflict copy for binary files.
- **Faster local changes.** Starting a run seconds after an app changes a file, if a minute proves
  too slow.
- **Live same-file editing.** An SDK or CRDTs, for apps that edit the same file at once.
- **More remotes.** Any rclone remote, each listed once it passes the both-sides-edit and conflict
  check. Uploading files from the browser.
- **Layers.** Search, summaries and other functions over a knowledge base's files, and showing
  knowledge bases to agents ([journey 018](../018-app-access/spec.md)).

## Open questions

The three questions of the 2026-11-27 draft are answered.

- **Google's redirect addresses.** Answered by a spike on 2026-12-01 (see **The redirect address**).
  The spike ran against a stand-in for Google. The run against real Google in
  [Acceptance](#acceptance) confirms it.
- **Size limits and first-sync progress.** These are rclone's (2026-12-02).
- **The demo with a note-taking app.** It is no longer part of this journey (2026-12-02).

What still waits for the owner is listed in the pull request that carries this revision. It is the
three rows marked in [What the principle takes out](#what-the-principle-takes-out), the kit's
`services` field, the info icon, where **Knowledge** sits in the sidebar, and the kit's `readOnly`
option.
