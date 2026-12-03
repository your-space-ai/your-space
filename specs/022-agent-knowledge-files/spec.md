# Feature Specification: Let My Agent Work in a Knowledge Base

**Status**: To do

**Feature Branch**: `022-agent-knowledge-files`

**Created**: 2026-12-03

**Delivery notes**: Not built. Every decision in the [decisions table](#decisions) is a
recommendation that waits for the owner. The points under [Decided already](#decided-already) come
from the owner's words and from journeys 014 and 018, and this specification does not reopen them.
The build starts only after this specification has merged and after journey 014's build is on
`main`.

**Input**: The owner, on 2026-12-03: "i think the missing piece is giving agents read/write
permissions on the knowledge bases. with an api to read/write in the cli and stuff. it should
interact with the local rclone version when it comes to gdrive for example, not gdrive directly."
The owner's use is an agent that writes flashcards from the owner's notes, in the same files the
owner edits in a notes app.

**Related**: journey [014](../014-knowledge-bases/spec.md) (knowledge bases and their sync), whose
later direction lists knowledge bases for agents. Journey [018](../018-app-access/spec.md) (agent
access per app), whose rules for access, refusals and Activity this journey follows. The
[gateway contract](../005-owner-agent/contracts/gateway.md). Pull request
[#196](https://github.com/your-space-ai/your-space/pull/196), open on 2026-12-03, which proposes
approval rules for an agent's writes to apps.

**Number**: 022. Journey 021 is taken by the open pull request
[#194](https://github.com/your-space-ai/your-space/pull/194), so this journey takes the next
number.

## At a Glance

- **Who.** This journey is for an owner who has a knowledge base and an agent, and who wants the
  agent to read the files, or to read and change them.
- **Done when.** The owner gives an agent a knowledge base on the **Agents** page, says Read only
  or Read and write, and picks the folders the agent gets. The agent then lists, reads, writes and
  deletes files in those folders with `your-space agent` commands or the HTTP API behind them. A
  write to a synced knowledge base reaches Google Drive at rclone's next sync, as an app's write
  does. The agent sees nothing outside its folders, a write based on a stale read is refused, and
  the owner sees one Activity line for each call and never a file's content.
- **Not covered.** This version has no search, no renaming or moving, no asking the owner before a
  write, no sync status for agents and no access for an agent to Google Drive itself.
  [Out of scope](#out-of-scope) lists the rest.

## In Plain Words

Today a knowledge base is a folder of files that apps share. This journey lets an agent work in
that folder too. The owner chooses which agent, which knowledge base, which folders inside it, and
whether the agent may change files or only read them. The agent never talks to Google Drive. It
works on the copy Your Space keeps, and rclone carries its changes to Drive the way it carries
everything else.

## Decided Already

These points are fixed by the owner's words or by an earlier decision.

- **The owner gives an agent a permission on a knowledge base.** The permission is Read only or
  Read and write, in those words (018, decision 15).
- **Agents get an API and CLI commands** to list, read and write files, beside the existing
  `your-space agent` commands.
- **Only Your Space's own copy.** Every call works on the volume Your Space owns. Your Space never
  calls Google Drive for an agent. For a synced knowledge base, rclone's next sync carries an
  agent's write to Drive exactly as it carries an app's write. A local knowledge base works the
  same way without a sync. Everything about sync behaviour stays rclone's job (014, 2026-12-02),
  and this journey adds no sync logic.
- **Access belongs to the agent and the knowledge base, never to a key** (018, decision 16).
  Rotating or revoking the agent's key leaves the access as it is.
- **Activity records the verb, the full path, the status and the time, and never a body or a
  file's content** (018, decision 18).
- **A refusal says "Your Space blocked this call." and gives the specific reason,** so the agent
  can tell the owner what went wrong (018, decision 17).
- **Record the minimum.** This specification says exactly what is stored and for how long
  ([section 8](#8-what-is-stored-and-logged)).

## Decisions

Each row gives the recommendation first, then the alternative and what it costs. The sections below
hold the detail. The first eleven are the questions the owner's request raised, and 12 to 16 are
decisions the specification had to make on the way.

| # | Question | Recommendation | Alternative and its cost | State |
| --- | --- | --- | --- | --- |
| 1 | How does the server read and write a volume it doesn't mount? | A small files container for each knowledge base an agent is given. It runs Your Space's own image, mounts only that knowledge base, has no network, and serves the files on a private socket that only the server reaches. It costs about 250 lines of file-handling code of our own, and one always-on container of roughly 50 MB of memory for each such knowledge base. | Drive the files through rclone's remote control, which needs no code of ours in the container. A check on 2026-12-03 found that it writes through links and has no way to refuse a stale write, so the server would have to guard every call around a tool that wasn't built for it. | Waits for the owner. See [section 1](#1-how-the-server-reaches-the-files). |
| 2 | What shape is the API? | Plain HTTP as [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) defines it. The file's path is in the address, `GET` reads, `PUT` writes and `DELETE` deletes, and a `GET` on a folder returns a JSON list. No protocol or library is added. | WebDAV ([RFC 4918](https://www.rfc-editor.org/rfc/rfc4918)), the existing standard for files over HTTP. Existing file clients could connect. It adds seven methods, XML bodies and locks, each a place for a mistake, and no agent in view needs them. | Waits for the owner. See [section 2](#2-the-api). |
| 3 | Text, binary and size? | A file travels as raw bytes, unchanged, whatever it holds. One file is at most 10 MiB, for reading and for writing. A larger file is listed with its size and refused with the reason. | Keep 018's JSON of 256 KiB. Large notes and every attachment would then be out of reach, and binary files would need an encoding of our own. | Waits for the owner. See [section 3](#3-text-binary-and-size). |
| 4 | Two writers at once? | The standard HTTP way. A read returns the file's `ETag`, and a write must name the version it replaces with `If-Match`, or say it creates a new file with `If-None-Match: *`. A write based on a stale read gets `412 Precondition Failed`. rclone's conflict copies are ordinary files to an agent. | Let a write replace whatever is there. It is simpler for an agent, and an agent then silently overwrites what the owner typed a minute earlier. | Waits for the owner. See [section 4](#4-two-writers-at-once). |
| 5 | Can access be limited to folders? | Yes. The owner picks the folders an agent gets, and the agent gets those folders and everything inside them. Everything else is invisible to it. The screen starts on picked folders, and the whole knowledge base is a second choice. | No folder limit, so the owner makes a separate knowledge base for what an agent may see. It is less to build. A set of notes kept as one Drive folder can't be split that way without reorganising it. | Waits for the owner. See [section 5](#5-folders). |
| 6 | How are paths kept safe? | The files container resolves every path beneath the knowledge base's folder and refuses a path with `..`, and any path that is a link or passes through one, checked by the kernel at the moment of the call. Hidden files and folders, whose names start with a dot, are never listed, read or written. Neither are the temporary files of a sync in progress. | Follow links that stay inside the knowledge base. A link in an allowed folder could then point into a folder the owner kept back. | Waits for the owner. See [section 6](#6-paths-links-and-hidden-files). |
| 7 | Deleting, renaming and moving? | The first version creates, replaces and deletes single files, and a write creates the folders it needs. It has no rename, no move, no copy and no deleting of folders. | Add rename and move now, with WebDAV's `MOVE`. A notes app's links between notes name files, so an agent's rename breaks them, and the flashcard use needs none. Or leave delete out, which protects nothing, because a write can already empty a file. | Waits for the owner. See [section 7](#7-what-an-agent-can-do-to-a-file). |
| 8 | What does Activity record, and for how long? | One line for each call with the time, the agent, the knowledge base, the method, the file's path and the status. Never a file's content, its size or its `ETag`. The lines follow 018's **Keep Activity for** setting, with no new setting. | Record no path, only the knowledge base. Less personal data is kept, and the owner can no longer see which notes an agent opened. | Waits for the owner. See [section 8](#8-what-is-stored-and-logged). |
| 9 | What can an agent learn about what it has no access to? | Nothing. A knowledge base it wasn't given, a knowledge base that doesn't exist and a path outside its folders all get the same refusal, decided before any file is looked at. Listings leave out everything outside its folders. | Tell the agent which rule stopped it in each case. It helps an agent explain itself, and it lets an agent learn which knowledge bases and folders exist. | Waits for the owner. See [section 9](#9-what-an-agent-can-learn). |
| 10 | Can an agent see or start a sync? | No. An agent can't tell a synced knowledge base from a local one. | Show an agent when the knowledge base last synced. It adds something to read and nothing an agent needs to write a file. | Waits for the owner. See [section 10](#10-sync). |
| 11 | What does the owner read on the screen? | Two questions in plain words, **What may this agent do with the files?** and **Which files?**, on the agent's settings in **Agents**. The full wording is in [section 11](#11-what-the-owner-sees). | The same controls on each knowledge base's page. Access would then be set in two places, since access to apps is set on the agent. | Waits for the owner. |
| 12 | Where does access start, and what ends it? | An agent starts with no knowledge base. Access given starts at Read only. Deleting the knowledge base, disabling the agent or removing the access ends it. Changing a key ends nothing. | Give every agent every knowledge base read only. The owner's notes would be open to an agent the owner made for something else. | Waits for the owner. See [section 12](#12-access-and-what-ends-it). |
| 13 | Does a write ask the owner first? | Not in this version. Read and write means without asking. The API is shaped so that the approval rules of #196 could apply to file writes later. | Build asking first now. A waiting write would mean keeping a file's content, up to 10 MiB, encrypted while it waits, and #196 isn't decided yet. | Waits for the owner. See [section 13](#13-asking-first-later). |
| 14 | Who owns a file an agent writes? | Your Space, like a file the sync writes. It is readable and writable by every app that has the knowledge base. A file an agent replaces becomes Your Space's too, and loses the owner and mode an app gave it, as a file the sync replaces does in 014. | Keep a replaced file's owner and mode. It needs one more capability in the files container, or a write in place that an app can read half done. | Waits for the owner. See [section 7](#7-what-an-agent-can-do-to-a-file). |
| 15 | Are there limits on how much an agent writes? | Only the 10 MiB for one file. There is no quota, so an agent with Read and write can fill the disk and, for a synced knowledge base, the Drive folder. The guide says so. | A quota for each agent and knowledge base. It is one more setting and one more counter, before any case has shown the need. | Waits for the owner. See [section 3](#3-text-binary-and-size). |
| 16 | What when apps run on another engine? | Giving an agent a knowledge base is refused, as connecting a sync is in 014, because the files container and the server share a socket folder on one engine. | Reach the files container over the network. It would need a listening port and a credential for it. | Waits for the owner. See [section 1](#1-how-the-server-reaches-the-files). |

## What Exists Today

- **Knowledge bases (014).** A knowledge base is a named volume that Your Space owns. The runtime
  manager creates it and mounts it into the apps the owner gives it to. Journey 014's build is in
  progress in pull requests [#197](https://github.com/your-space-ai/your-space/pull/197) and
  [#198](https://github.com/your-space-ai/your-space/pull/198). A synced knowledge base will have a
  container of stock rclone that mounts only that knowledge base and listens on a private socket.
- **The server mounts no knowledge base.** A knowledge base is created while the server runs, and
  Docker can't add a mount to a running container. The server reaches the runtime manager and, in
  014, each sync container, over Unix sockets in a volume they share.
- **Agent access (018).** An agent calls `POST /api/agent/call` with an installation, a method and
  a path, and the gateway sends the call to the app with the app's API key. A call passes only
  JSON, a body of at most 32 KiB and a reply of at most 256 KiB. The CLI has `your-space agent
  apps`, `agent call` and `agent request`.
- **Activity (018).** One line for each call, kept for the time the owner sets in **Agents**, 90
  days by default. A denied call is sampled, at most one each minute and 32 for each agent.

## What Was Checked

A short check ran on 2026-12-03 on Docker 29.6.2 with the stock rclone 1.75.2 image, on throwaway
volumes with synthetic files. It asked whether rclone's remote control could serve as the file
access for decision 1, and what a sync leaves in the folder.

- **It lists, reads, writes and deletes.** `operations/list`, `operations/stat`,
  `operations/uploadfile`, `operations/deletefile` and reading through `--rc-serve` all work over a
  Unix socket, and an upload creates the folders it needs.
- **It follows links.** With the local backend's `links` option, a link that is the last part of a
  path is not found. A link to a folder in the middle of a path is still followed. A write to
  `notes/dirlink/via.md`, where `dirlink` points to another folder, landed in that other folder. A
  listing through a link to `/etc` listed the container's own `/etc`.
- **It wrote through a link to a file.** An upload to a name that is a link to a file returned an
  error and had by then replaced the content of the link's target.
- **It makes links.** With the `links` option, uploading a file named `evil.rclonelink` created a
  real link with the uploaded text as its target.
- **It has no version to compare.** A listing gives the modification time in whole seconds, and no
  call replaces a file only when it is unchanged.
- **It replaces a file in place.** A file readable only by its owner, made by another user, was
  replaced and kept its owner and mode.
- **Its log names paths.** A call for a file that isn't there writes the path to the container's
  log.
- **A sync's leftovers.** While `rclone bisync` copies a file, the folder holds a temporary file
  named like `big.bin.84f1d87c.partial`, which is renamed when the copy ends. A file changed on
  both sides leaves a second copy named like `n.md.conflict1`. rclone's working files stayed
  outside the synced folder.

A second check ran the same day, on the `node:26-slim` image the runtime manager's image is built
from. It asked whether the files container's rule on links can be kept by the kernel and not by a
check before the call. The container had a read-only root, no network, no new privileges and only
the capabilities `DAC_OVERRIDE` and `FOWNER`, as decision 1 sets it up. A script of about 30 lines
used only Node.js's own `fs` module. It opened each part of a path with `O_NOFOLLOW`, through the
entry in `/proc/self/fd` of the folder it had already opened, so the kernel resolves each part
from an open folder and never from the top.

- **Ordinary files work.** It read a file, and it read a file that another user had made readable
  only by that user, inside a folder only that user could enter.
- **Links are refused by the kernel.** A link to a file as the last part of a path was refused
  with `ELOOP`. A link to a folder in the middle of a path, to another folder or to `/etc`, was
  refused with `ENOTDIR`, for a read and for a write.
- **A swap during a call loses.** The script opened a folder, then renamed that folder away and
  put a link to another folder in its place, then finished its write. The file landed in the real
  folder, and nothing was written through the link.
- **A write by temporary file and rename works.** A new file was readable and writable by
  everyone. A replaced file that had belonged to another user came out belonging to the
  container's user, readable and writable by everyone. Giving it back to the other user was
  refused with `EPERM`, because the container has no capability to change a file's owner.
- **`..` is not the kernel's to refuse here.** A path part of `..` was followed, so the program
  refuses `.` and `..` from the path's text, as [section 6](#6-paths-links-and-hidden-files) says.

### What was not checked

No files container was built, so its size and its memory are estimates for the build to confirm.
The second check proves the way of opening a path and not a finished program. No run was made
against Google Drive. The check of a write through a link used the remote control's upload and not
a sync run, so it says nothing certain about 014's sync.

## 1. How the Server Reaches the Files

**Recommended.** Each knowledge base that an agent is given gets a **files container**.

- **What it runs.** The runtime manager's own image, which already runs the short-lived container
  that sets up a new knowledge base's folder. It runs a small program in that image, written with
  Node.js's own file and HTTP modules and no package. The program answers `GET`, `PUT` and `DELETE`
  for a path beneath one folder, and nothing else.
- **What it can reach.** It mounts only that knowledge base's volume and the folder of its own
  socket. It has no network at all, a read-only root and no engine access. It listens only on a
  Unix socket in the volume the server and the sync containers already share, protected by file
  permissions as the runtime manager's socket is.
- **Whose files.** It runs as root in the container with only the two capabilities the sync
  container has, `DAC_OVERRIDE` and `FOWNER`, and a umask of 0. It can therefore read and replace
  a file whatever app made it and whatever mode the app set, which is the rule that Your Space owns
  the files and apps lease them (014, 2026-11-27).
- **When it runs.** The runtime manager starts it when the owner first picks that knowledge base
  for an agent, and removes it when no agent has access to that knowledge base any more. Deleting
  the knowledge base removes it first.
- **Who checks what.** The server checks the agent, its access, its folders and the shape of the
  path, records Activity and words every refusal. The files container resolves the path on disk
  without following a link, compares the version, and reads or writes the bytes. A mistake in a
  path check therefore lands in a container that holds one knowledge base and nothing else, and not
  in the server, which holds the database and the data key.
- **The concept.** Constitution principle VIII asks for the concept behind a technology. The
  concept is *a knowledge base's files*, and the files container is its first adapter. Only the
  runtime manager and the server's client for that socket know it.

**What it costs.** About 250 lines of file-handling code of our own with their tests, which is
custom machinery the project must maintain. One always-on container for each knowledge base an
agent is given, of roughly 50 MB of memory. These are estimates.

**Another engine.** With `YS_ENGINE_SOCKET` set to an engine other than the one the server runs
on, the server can't share a socket folder with the files container. Giving an agent a knowledge
base is then refused with `503`, as connecting a sync is in 014.

**Why not rclone's remote control.** It is the option with no code of ours in the container, and
for a synced knowledge base its container already exists. [What was checked](#what-was-checked)
found that it follows links in the middle of a path, wrote through a link to a file, turns an
uploaded name into a link, and can't refuse a stale write. Each gap can be guarded from the server
with a check before the call, and a check before the call can be beaten by a change between the
check and the call. Constitution principle VII says not to stretch a dependency past what it does
well. rclone's remote control drives transfers for a trusted caller, and it was not built to take
paths from a caller who must be kept inside a folder.

**Considered.**

- **Mounting every knowledge base into the server.** Docker can't add a mount to a running
  container, so the server would be recreated whenever a knowledge base is created. A path mistake
  would then be made in the process that holds the database and the data key.
- **One volume for all knowledge bases, mounted into the server once.** It reopens 014's decision
  that each knowledge base is a volume of its own.
- **A short-lived container for each call.** It needs no always-on container. Each call would take
  about half a second to start a container, and two calls couldn't be ordered against each other.
- **The engine's own copy calls,** which move tar archives in and out of a container. They have no
  listing and no conditional write, and they follow links inside the container.
- **A stock file server image.** It would be a new dependency to pin and patch for each processor.
  Hidden files, folder limits and the stale-write rule would still be ours to add around it.

## 2. The API

**Recommended.** The agent's API is plain HTTP, with the file's path in the address.

| Call | What it does | Read or write |
| --- | --- | --- |
| `GET /api/agent/knowledge` | Lists the knowledge bases the agent was given, each with its name, its title, `writes` and its folders. | Read |
| `GET /api/agent/knowledge/{name}/files/{folder}/` | Lists one folder. The address ends in `/`. The reply is JSON. | Read |
| `GET /api/agent/knowledge/{name}/files/{path}` | Returns the file's bytes, with its `ETag`. | Read |
| `PUT /api/agent/knowledge/{name}/files/{path}` | Creates the file or replaces it, with the request's bytes. | Write |
| `DELETE /api/agent/knowledge/{name}/files/{path}` | Deletes the file. | Write |

- **Sign-in.** The agent's key in the `Authorization` header with the Bearer scheme, as for every
  agent call.
- **The list of knowledge bases.** `{knowledgeBases: [{name, title, writes, folders}]}`. `writes`
  is `none` or `allow`, the values `GET /api/agent/apps` uses. `folders` is the list of folders the
  agent was given, or `null` for the whole knowledge base. An agent with no access gets an empty
  list.
- **A folder's list.** `{entries: [{name, type, size, modified}]}`, sorted by name. `type` is
  `file` or `folder`, `size` is in bytes and is absent for a folder, and `modified` is a time in
  RFC 3339 form. A list covers one folder and never the folders inside it. A folder with more than
  10,000 entries is refused with the reason.
- **A file.** The reply has `Content-Type: application/octet-stream`, `Content-Length`, `ETag`,
  `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. Every file gets the same content
  type, so nothing a file holds can make a browser run it from Your Space's address.
- **A write.** The body is the file's bytes. The reply is `201 Created` for a new file and `204 No
  Content` for a replaced one, each with the new `ETag`.
- **A failure.** Every failure is JSON with `error` and `message`, as in 018. A refusal by Your
  Space also carries `blockedBy: your-space`, and its message starts "Your Space blocked this
  call." That covers `400`, `401`, `403`, `412`, `413` and `428`. A `404` for a path with nothing
  at it and a `503` for a files container that can't be reached carry no `blockedBy`, because
  nobody refused the call.
- **No query.** An address with a query is refused, so nothing travels beside the path.
- **Reads and writes.** `GET` is a read, and `PUT` and `DELETE` are writes, which is how 018 tells
  them apart.

**The CLI.** The commands sit beside `agent apps` and `agent call`, and take a path as plain text.

| Command | What it does |
| --- | --- |
| `your-space agent knowledge` | Lists the knowledge bases this agent can use, and what it may do in each. |
| `your-space agent files list <knowledge-base> [folder]` | Lists one folder. |
| `your-space agent files read <knowledge-base> <path>` | Writes the file's bytes to standard output and its `ETag` to standard error. With `--output <file>` it saves the bytes to that file and prints the path, size and `ETag` as JSON. |
| `your-space agent files write <knowledge-base> <path>` | Writes the bytes from standard input, or from `--input <file>`. `--new` creates a file, and `--if-match <etag>` replaces the version the agent read. |
| `your-space agent files delete <knowledge-base> <path> --if-match <etag>` | Deletes the version the agent read. |

**Is each choice standard?**

| Choice | Standard practice? | Security |
| --- | --- | --- |
| Path in the address, `GET`, `PUT` and `DELETE` | Yes. These are the methods' meanings in [RFC 9110, section 9.3](https://www.rfc-editor.org/rfc/rfc9110#section-9.3). | The method alone says whether a call is a write, so one rule decides Read only. |
| `ETag`, `If-Match` and `If-None-Match` | Yes. [RFC 9110, section 13.1](https://www.rfc-editor.org/rfc/rfc9110#section-13.1) gives them for exactly this, the "lost update" problem. | A write can't replace a version the agent didn't read. |
| `428 Precondition Required` for a write that names no version | Yes. [RFC 6585, section 3](https://www.rfc-editor.org/rfc/rfc6585#section-3) defines it for a server that requires conditional requests. | No write is unconditional by accident. |
| A JSON list for a folder | Common practice and not a standard. HTTP has no listing format, and WebDAV's is XML. | Parsed with the built-in JSON parser. No XML parser is added. |
| Bearer key | Yes, [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750), and already how agents sign in. | Nothing new. |
| One content type and `nosniff` for every file | Common practice for serving files a server doesn't trust. | A file can't act as a page of Your Space. |

**Why not WebDAV.** WebDAV is the existing standard for reading and writing files over HTTP, and
its `GET`, `PUT` and `DELETE` are the three calls above. Taking all of it would add `PROPFIND`,
`PROPPATCH`, `MKCOL`, `COPY`, `MOVE`, `LOCK` and `UNLOCK`, XML request and reply bodies, the
`Destination` and `Depth` headers, and locks.

- `COPY` and `MOVE` name a second path in a header, so every check on a path would run twice, and a
  rule that matches a method and a path (#196) would miss the destination.
- `PROPFIND` with unlimited depth lists a whole knowledge base in one call.
- XML bodies need a parser, and parsers of XML have a history of their own weaknesses.
- No agent in view needs a lock, a property or a copy, and `your-space agent` is the client.

The recommended API is the part of WebDAV that plain HTTP already has. A WebDAV address for
ordinary file clients could be added later on the same paths, and [Out of scope](#out-of-scope)
lists it.

**Why not through `POST /api/agent/call`.** That call wraps a method, a path and a JSON body in
JSON, for apps. A file is bytes, and a file's path in the address lets a later approval rule match
it as it matches an app's path.

## 3. Text, Binary and Size

**Recommended.**

- **Bytes, unchanged.** A read returns exactly the bytes on disk, and a write stores exactly the
  bytes sent. Your Space changes no encoding and no line ending and looks inside no file, so a
  Markdown note, an image and a PDF all travel the same way. A notes app sees an agent's file
  exactly as the agent wrote it.
- **10 MiB for one file.** A read of a larger file and a write of a larger body are refused with
  "The file is larger than 10 MiB." A listing still shows the file and its size. The limit covers
  long notes and ordinary attachments, and it bounds the memory one call can use, because the files
  container holds a file in memory to compute its `ETag`.
- **No quota.** Nothing limits how many files an agent writes or how much they hold together. An
  agent with Read and write can fill the disk that holds the knowledge base and, through the sync,
  the owner's Drive. The guide says so. A quota is [out of scope](#out-of-scope) until a case shows
  the need.

**Considered.** Keeping 018's limits, a JSON body of 32 KiB and a reply of 256 KiB, which would
need an encoding of our own for binary files and would cut off long notes. No limit, with streamed
bodies and partial reads through HTTP's `Range`, which is standard and is more to build before any
agent has needed a file over 10 MiB.

## 4. Two Writers at Once

An agent, an app and the sync can all change the same file. Journey 014 notes that two apps writing
one file locally is not detected, and the last write wins.

**Recommended.** An agent's write uses HTTP's conditional requests.

- **A read returns the version.** Every read carries an `ETag`, a strong validator in RFC 9110's
  terms. It is made from the SHA-256 of the file's bytes, so it names exactly the content the agent
  got.
- **A write names the version it replaces.** `PUT` with `If-Match: "<etag>"` replaces the file only
  when its content is still that version. `PUT` with `If-None-Match: *` creates the file only when
  no file has that name. `DELETE` takes `If-Match` the same way.
- **A stale write is refused.** When the file changed, was deleted or already exists, the answer is
  `412 Precondition Failed` and nothing changes. The message says "The file changed since you read
  it. Read it again." or "A file with this name already exists."
- **A write that names no version is refused.** The answer is `428 Precondition Required`.
- **One at a time.** The files container handles one write to a file at a time, so two agents with
  the same stale version can't both pass.

**What it doesn't close.** Apps and the sync write to the volume directly and don't ask the files
container. The files container compares the version and then puts the new file in place, and an
app that writes in the instant between loses its change. That window is far shorter than a read,
a model's thinking and a write, which is the case the rule exists for, and nothing short of every
writer going through one service closes it.

**Why the content and not the time.** A version made from the size and the modification time is
what common web servers use, and it needs no read of the file. An app can set a file's time, and a
sync sets it to the remote's time. The content can't be wrong about itself, and a sync that writes
the same bytes again doesn't make an agent's read stale. The cost is one read of at most 10 MiB
for each conditional write.

**The sync and conflict copies.**

- An agent's write is an ordinary local change to rclone. The next sync, about a minute later,
  carries it to Drive.
- When the same file also changed in Drive before that sync, rclone keeps both, as 014 sets it up.
  One copy keeps the name, and the other appears beside it with `.conflict1` added to its name,
  such as `physics.md.conflict1`. Which copy keeps the name is rclone's and 014's to say, and this
  journey doesn't depend on it.
- To an agent a conflict copy is an ordinary file. It is listed, read and written like any other.
  Your Space doesn't mark it, merge it or hide it.
- When a sync replaces a file an agent has read, the file's content changes, so the agent's next
  write with the old `ETag` is refused with `412`. That is the rule working.
- An agent that deletes over half the files of a synced knowledge base stops the next sync, by
  rclone's own default (014), and nothing is deleted in Drive until the owner acts.

## 5. Folders

An owner's notes can hold finance, legal and health folders beside the ones an agent should see.
Journey 014 has no permissions inside a knowledge base, because no case had arrived. This is the
case.

**Recommended.** The owner picks the folders an agent gets.

- **A list of allowed folders.** For each agent and knowledge base, the access is the whole
  knowledge base or a list of folders. A listed folder gives the agent that folder and everything
  inside it, including folders made later inside it.
- **Allowed, never excluded.** The owner says what the agent gets. A list of excluded folders would
  give the agent every folder the owner makes later, including a new one for something private.
- **The screen starts on picked folders.** The owner chooses the whole knowledge base on purpose.
- **One answer for all of them.** Read only or Read and write applies to every folder the agent
  has in that knowledge base. A different answer for each folder is more to explain than the case
  needs.
- **Whole names.** A folder matches by whole path segments and exact characters, so `school` does
  not give `school-private`. At most 50 folders can be listed for one agent and knowledge base.
- **The top of the knowledge base.** An agent with a list of folders can't list the knowledge
  base's top folder or any folder above its own. `your-space agent knowledge` tells it its folders.
- **A folder that is renamed or deleted.** The access names a path. When the folder is renamed,
  the agent loses it, and the owner's screen says the folder is no longer there. When a new folder
  later takes that path, the agent gets it. The guide says so.
- **Links.** The limit is only as good as the rule on links, because a link in an allowed folder
  could point into another folder. [Section 6](#6-paths-links-and-hidden-files) refuses every
  link.
- **Apps are not limited.** An app the owner gave the knowledge base still mounts all of it (014).
  This limit is for agents only.

**Considered.** No limit, with a separate knowledge base for what an agent may see, which can't
split notes that live in one Drive folder. A limit for each file, which is far more to choose and
to store. Excluded folders, which fail open when a folder is added.

## 6. Paths, Links and Hidden Files

**Recommended.**

- **What a path is.** The part of the address after `/files/`, percent-encoded UTF-8, relative to
  the knowledge base's folder. There is no absolute path, because the address has no place for
  one.
- **The path's grammar.** The server decodes percent-encoding once. It refuses a path that is not
  valid UTF-8, is longer than 1024 bytes or deeper than 32 folders. It refuses a segment that is
  empty, is `.` or `..`, is longer than 255 bytes, or contains `/`, `\`, NUL or another control
  character. Every other character is allowed, so names with spaces, `:`, `;`, `@` and letters of
  any language work. 018 refuses some of those characters for app paths, because an app may read
  them specially. A file name is only a name.
- **Exact names.** A name is matched as its exact bytes. Your Space doesn't fold case or change a
  name's Unicode form, and an agent uses names as a listing gave them.
- **No escape.** The files container opens every path beneath the knowledge base's folder and
  refuses one that would leave it, whatever the server let through.
- **No links.** A link is never listed. A call for a path that is a link, or that passes through a
  link to a folder, is refused with "Your Space doesn't follow links." The files container opens
  each part of a path from the folder it has already opened, without following a link, so the
  kernel makes the check while the path is opened. An app that swaps a folder for a link during a
  call can't win, which [What was checked](#what-was-checked) confirmed. An agent can't make a
  link, because the API has no call for one.
- **Hidden files and folders.** A name that starts with a dot is hidden. Hidden names are never
  listed, and a call for a path with a hidden segment is refused on the name alone. A notes app
  commonly keeps its settings and add-ons in a hidden folder inside the notes, and an add-on is
  code that the notes app runs on the owner's devices once the sync has carried it there. An agent
  that could write there could run code on the owner's laptop. Hidden files also tend to hold
  tokens and settings and not notes.
- **A sync's temporary files.** While rclone copies a file it keeps a temporary file beside it,
  named with eight hexadecimal characters and `.partial`, such as `big.bin.84f1d87c.partial`. A
  name of that form is not listed, read or written. A name ending in `.rclonelink`, which rclone
  can read as a link, is refused the same way.
- **rclone's working files.** They live in a volume of the sync's own (014) and never in the
  knowledge base, so no rule is needed for them.
- **Special files.** Only ordinary files and folders are listed, read and written. A device, a
  socket or a pipe is treated as not there.

**Considered.** Following links that stay inside the knowledge base, which lets a link cross the
folder limit. Showing hidden files read only, which still shows an agent tokens and settings.

## 7. What an Agent Can Do to a File

**Recommended for the first version.**

| Action | In the first version | Why |
| --- | --- | --- |
| List a folder, read a file | Yes | The flashcard use reads notes. |
| Create a file | Yes | The flashcard use writes new files. |
| Replace a file | Yes, with `If-Match` | An agent updates what it wrote. |
| Delete a file | Yes, with `If-Match` | Leaving it out protects nothing, because a replace can empty a file. |
| Create a folder | Only by writing a file in it | A write creates the folders its path needs, so no call for it exists. |
| Rename or move a file | No | A notes app's links between notes name files, so a rename breaks them. An agent that needs one writes the new file and deletes the old. |
| Copy a file | No | A read and a write do it. |
| Delete or rename a folder | No | One call would remove or move many files. |

- **A write is atomic.** The files container writes the new bytes to a temporary file in the same
  folder and renames it over the name, which is the standard way. An app never reads half a file.
  The temporary file has a hidden name of one exact form, `.ys-write-`, then 32 random hexadecimal
  characters, then `.tmp`, so no agent sees it. A sync that runs in that instant can copy it to
  Drive and removes it at its next run.
- **A temporary file left behind.** A files container that stops in the middle of a write leaves
  its temporary file. When it starts, a files container deletes the ordinary files in its
  knowledge base whose whole name has that exact form, and the next sync removes them from Drive.
  It deletes nothing else, so an owner's own file that merely begins with `.ys-` is left alone.
  The form is narrow enough that no file of the owner's is expected to have it. A folder of
  temporary files at the top of the knowledge base would need no name rule, and it would show up
  as a folder in the owner's Drive for good.
- **Whose file.** A file an agent writes belongs to the files container's user, which is Your
  Space's, and is readable and writable by everyone, so every app with the knowledge base can edit
  it. This holds for a new file, a new folder and a replaced file alike. A replaced file is a new
  file under the old name, so it loses the owner and mode an app gave it. Journey 014 has the same
  rule for a file the sync replaces, which becomes the sync's even where an app had made it
  readable only by itself. Keeping the old owner would need the capability to change owners, or a
  write in place that an app could read half done, and neither is worth it.
- **No copy is kept.** Your Space keeps no earlier version of a file an agent replaced or deleted.
  For a synced knowledge base, Drive keeps a replaced file in its version history and a deleted
  file in its trash, by rclone's defaults (014). A local knowledge base has neither. The owner's
  screen says so.

## 8. What Is Stored and Logged

**Recommended.** One Activity line for each call, and nothing about a file's content.

| What | Where | Encrypted | For how long |
| --- | --- | --- | --- |
| An agent's access to a knowledge base, which is the agent, the knowledge base, Read only or Read and write, and the folders | The database | No | Until the access is removed, the agent is disabled or the knowledge base is deleted |
| One Activity line for each call, with the time, the agent, the owner, the knowledge base's name, the method, the file's or folder's path and the status | The database | No | The owner's **Keep Activity for** limit (018, decision 21), 90 days by default |
| A file's content during a call | The memory of the server and of the files container | Not stored | Until the call ends |
| A file's `ETag` | Nowhere | Not stored | It is computed for each call |

- **A path is personal data.** A file's name can say what it is about, and a folder's name in the
  access can too. Both are stored in plain form, as an app call's path is in 018. They are shown
  to the owner only.
- **The line names the knowledge base where an app's line names the app.** It holds no size, no
  `ETag` and no content. A listing's line holds the folder's path and none of the names listed.
- **Refused calls.** A call Your Space refuses is sampled as 018's denied calls are, at most one
  each minute and 32 for each agent, shared with the agent's app calls. A sampled line holds the
  path the agent asked for.
- **No new setting.** The lines are deleted when they pass the owner's Activity limit, like every
  other line.
- **After a knowledge base is deleted.** Its Activity lines stay until they pass the limit, with
  the name it had. A new knowledge base with the same name gets none of the old one's access.
- **Logs.** Your Space's own log records a knowledge base's name, the kind of event and whether it
  worked. It never records a path, a file name, a content or an `ETag`. The files container logs
  that it started and stopped, and an error without the path.
- **The owner's own actions.** Giving, changing and removing an agent's access are recorded against
  the owner, as giving a knowledge base to an app is in 014.

**Considered.** Recording no path, which keeps less and tells the owner less. Recording a file's
size or a hash of its content, which says something about the content and serves no purpose the
owner asked for.

## 9. What an Agent Can Learn

**Recommended.** An agent learns nothing about anything outside its access.

- **One refusal for everything outside.** A knowledge base that doesn't exist, a knowledge base the
  agent wasn't given, a path outside the agent's folders and a write under Read only all get `403`
  with "Your Space blocked this call. The owner hasn't given this agent that access. Run
  `your-space agent knowledge` to see what this agent may do." The answer is the same whether or
  not anything is at the path.
- **Decided before the disk is touched.** The server checks access first, before any other rule,
  and from the path's text alone. Neither the answer nor the time it takes depends on what exists
  outside the agent's folders.
- **Listings leave out the rest.** `agent knowledge` lists only the agent's knowledge bases and
  folders. A folder's list holds only that folder's own entries.
- **Inside its folders the agent gets honest answers.** A path with nothing at it gets `404` with
  "There is no file at this path." That tells the agent only about folders it may read anyway.
- **Rules about the agent's own input give their reason.** A hidden name, a path that is too long
  and a file over 10 MiB each say which rule the call broke, as 018 decided for app calls. Each is
  decided from what the agent sent or from a file it may read.
- **Nothing about other actors.** An agent can't learn which apps or other agents have the
  knowledge base.

## 10. Sync

**Recommended.** An agent sees no sync status and can start no sync.

- **Local and synced look the same.** Nothing in a list or a reply says whether a knowledge base is
  synced, as apps can't tell the two apart in 014.
- **No trigger.** **Sync now** and **Resync** stay the owner's. **Resync** can bring deleted files
  back and replace newer copies, so it is not an agent's to choose.
- **What an agent can rely on.** Its write is on disk when the call returns, and every app with the
  knowledge base sees it at once. For a synced knowledge base it reaches Drive at the next sync,
  about a minute later, when the sync is working.

**Considered.** Showing an agent when the knowledge base last synced, read only. It is the least
that could be added later, if an agent needs to say whether its change has reached Drive.

## 11. What the Owner Sees

**Recommended.** The owner gives the access where access to apps is given, on the agent's settings
in **Agents**, in a section under **App access**.

- **Heading.** **Knowledge bases**
- **Under the heading.** "Let this agent use the files in a knowledge base. It starts with none."
- **The button.** **Add a knowledge base**, which lists the knowledge bases by title.
- **The first question.** **What may this agent do with the files in {title}?**
  - **Read only.** "It can open the files. It can't change anything."
  - **Read and write.** "It can also add files, change them and delete them."
- **The second question.** **Which files?**
  - **Only the folders I pick.** A list of the knowledge base's folders with a checkbox each, which
    opens to show the folders inside. "The agent gets these folders and everything in them. It
    can't see anything else, not even the names."
  - **Everything in {title}.** "Every file and folder, and any you add later."
- **Always shown.** "An agent never sees hidden files and folders, the ones whose names start with
  a dot." and "Activity shows each file this agent opens or changes. Your Space never keeps what
  is in a file."
- **Shown with Read and write.** "Your Space keeps no copy of a file an agent changes or deletes."
  For a knowledge base that syncs, the screen adds "What this agent changes here also changes in
  your Google Drive folder and on your other devices. Google Drive keeps earlier versions and a
  trash."
- **The buttons.** **Save** and **Remove access**. **Save** stays off until the owner has picked at
  least one folder or chosen everything.
- **A folder that is gone.** A picked folder that no longer exists is shown as "{folder} is no
  longer there", with **Remove**.
- **On the knowledge base's page.** One line names the agents that can use it, as it names the
  apps.
- **Behind the info icon.** The paths as the agent addresses them, and the commands.

The words avoid "grant", "scope", "path", "mount" and "permission". The first question uses the
words of 018's question for apps, so the owner reads one pattern in both places.

## 12. Access and What Ends It

**Recommended.**

- **None to start.** A new agent has no knowledge base. Giving an agent an app gives it no
  knowledge base, and giving an app a knowledge base gives no agent anything.
- **Read only to start.** Access the owner gives starts at Read only, as in 018.
- **The agent's, not a key's.** Rotating or revoking one of the agent's keys leaves its access as
  it is (018, decision 16). No app key is involved, because there is no app.
- **What ends it.** Removing the access, disabling the agent, and deleting the knowledge base.
  Access given again later starts at Read only with no folders picked.
- **At once.** A change takes effect for the next call. A call that already passed the check may
  finish.
- **Retitling a knowledge base** changes nothing, because access holds the name, which is fixed
  (014).
- **Disconnecting a sync** changes nothing either. The agent goes on working on the local files.

## 13. Asking First, Later

Pull request #196 proposes that a write to an app is allowed under Read and write unless it matches
a rule the owner made, which is a method and a path pattern for that agent and app. A matching
write then waits for the owner.

**Recommended.** This version asks nothing, and is shaped so that the same idea fits later without
a change to the API.

- A file write is a `PUT` or a `DELETE` on an address that holds the file's path, so a rule of a
  method and a path pattern, for an agent and a knowledge base, could match it as it matches an
  app call.
- The access is stored for an agent and a thing it reaches, with the same two answers, so a list
  of rules could attach to it as #196 attaches one to an agent and an app.
- What a later version would have to add is the waiting itself. A waiting write's content, up to
  10 MiB, would be kept encrypted until the owner answers (018, decision 20), and the `If-Match`
  check would run when the write is sent and not when it was asked.

This journey depends on nothing in #196, and works the same if #196 changes or isn't accepted.

## Out of Scope

- **Search** over a knowledge base's files, which 014 lists as a later layer.
- **Rename, move and copy,** and deleting or renaming a folder.
- **Asking the owner before a write** ([section 13](#13-asking-first-later)).
- **A WebDAV address** for ordinary file clients, on the same paths.
- **Files over 10 MiB,** streamed bodies and partial reads.
- **A quota** for an agent's writes.
- **Hidden files,** read or written.
- **Sync status or control** for an agent.
- **Folder limits for apps,** and a different answer for each folder.
- **Earlier versions or a trash** kept by Your Space.
- **The owner using these commands** with their own sign-in. The commands take an agent's key.
- **A workspace MCP endpoint,** which the decision record places after publication on the same
  gateway.

## Requirements

- **FR-001**: The owner gives an agent a knowledge base on the agent's settings in **Agents**, with
  Read only or Read and write, and with the whole knowledge base or 1 to 50 folders. Access starts
  at none, and access given starts at Read only. The wording is that of
  [section 11](#11-what-the-owner-sees).
- **FR-002**: Access belongs to the agent and the knowledge base. It stays through a rotation or
  revocation of the agent's keys, and ends when the owner removes it, disables the agent or
  deletes the knowledge base. A change applies to the next call.
- **FR-003**: Each knowledge base that an agent has access to has a files container that runs Your
  Space's own image, mounts only that knowledge base and its own socket's folder, has no network,
  a read-only root, no engine access and only the capabilities `DAC_OVERRIDE` and `FOWNER`, and
  listens only on a Unix socket the server reaches. It is removed when no agent has access to the
  knowledge base and before the knowledge base is deleted. With apps on another engine, giving an
  agent a knowledge base is refused with `503`.
- **FR-004**: No call for an agent reaches Google Drive or any other remote. Your Space starts no
  sync for an agent's write and adds no sync option. An agent's call returns nothing about sync.
- **FR-005**: The API is the five calls of [section 2](#2-the-api), signed in with the agent's key.
  A read is a `GET`, and a write is a `PUT` or `DELETE`. An address with a query is refused.
- **FR-006**: A file is returned and stored as its exact bytes, with `Content-Type:
  application/octet-stream`, `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. A
  file or a body over 10 MiB is refused with `413` and the reason. A folder with more than 10,000
  entries is refused with the reason.
- **FR-007**: A read returns a strong `ETag` made from the SHA-256 of the bytes returned. A `PUT`
  carries `If-Match` with an `ETag`, or `If-None-Match: *`, and a `DELETE` carries `If-Match`. A
  write whose condition fails gets `412` and changes nothing. A write with no condition gets `428`.
  The files container handles one write to a file at a time.
- **FR-008**: A write replaces a file atomically, creates the folders its path needs, and makes
  every file and folder it writes, new or replaced, readable and writable by everyone and owned by
  the files container's user. A files container deletes, when it starts, the ordinary files whose
  whole name has the exact form of its own temporary files, and no other file.
  There is no call to rename, move or copy a file, or to create, rename or delete a folder.
- **FR-009**: A path follows the grammar of [section 6](#6-paths-links-and-hidden-files). The
  files container resolves every path beneath the knowledge base's folder and refuses, by a check
  the kernel makes while the path is opened, a path that leaves the folder, is a link or passes
  through a link. Links, hidden names, a sync's temporary files, names ending in `.rclonelink` and
  special files are never listed, read or written.
- **FR-010**: An agent with a list of folders reaches only paths inside those folders, matched by
  whole segments and exact bytes. It can't list a folder above its own.
- **FR-011**: A knowledge base that doesn't exist, one the agent wasn't given, a path outside the
  agent's folders and a write under Read only get one identical `403`, decided from the call's
  text before any file is looked at. Inside its folders, a path with nothing at it gets `404`.
  Every refusal by Your Space starts "Your Space blocked this call." and names the rule, and
  carries `blockedBy: your-space`.
- **FR-012**: Activity records one line for each call with the time, the agent, the owner, the
  knowledge base's name, the method, the path and the status. Nothing about a file's content, size
  or `ETag` is written to the database, a log, an error message or a trace. The lines follow the
  owner's **Keep Activity for** limit, and refused calls are sampled as 018 samples them.
- **FR-013**: The CLI has `your-space agent knowledge` and `your-space agent files list`, `read`,
  `write` and `delete`, as in [section 2](#2-the-api). They read the workspace address and the
  agent's key from the environment as the other agent commands do, pass a file's bytes unchanged
  and never print the key.
- **FR-014**: The agent access guide gains a page for knowledge bases, which says what an agent can
  and can't reach, that there is no quota, that Your Space keeps no earlier version, and what a
  renamed folder does to access. The gateway contract, the architecture overview, the decision
  record and the roadmap describe what is built, in the pull request that builds it.
- **FR-015**: Tests cover each refusal of FR-011 with identical answers and no file access, a path
  with `..`, an encoded `/`, a link as the last segment and in the middle, a link swapped in during
  a call, a hidden name, a sync's temporary name, a file made unreadable by another user, a stale
  `If-Match`, two writes with the same `ETag`, a write with no condition, the size limits, the
  bytes of a binary file surviving a round trip, and that no content reaches the database or a log.

## Acceptance

With fixtures, on disposable installations.

- Give an agent one folder of a knowledge base, Read only. The agent lists and reads files in that
  folder and the folders inside it. A call for another folder, for the top folder, for another
  knowledge base and for a knowledge base that doesn't exist get the same answer byte for byte.
  A write is refused.
- Change the access to Read and write. The agent creates a file in a new folder, and a fixture app
  with the knowledge base reads it and edits it. The agent's next write with its old `ETag` is
  refused with `412`, and after a new read its write works.
- Put a link in the agent's folder that points to a folder the agent wasn't given. The link isn't
  listed, and a read and a write through it are refused and change nothing.
- Put a hidden folder in the agent's folder. It isn't listed, and a read and a write inside it are
  refused.
- Connect the knowledge base to the fixture remote of 014's tests. A file the agent writes reaches
  the remote at the next sync, and a file changed on the remote is read by the agent with a new
  `ETag`. Change the same file on both sides. The agent lists the conflict copy as an ordinary
  file.
- Read **Activity**. Each call is one line with the method and the path, and the database and the
  logs hold no content of any file the agent read or wrote.
- Rotate the agent's key. Its access is unchanged. Delete the knowledge base. The agent's list no
  longer has it, and the files container is gone.

One run by the owner, on the owner's installation.

- Give an agent one folder of a knowledge base that syncs with Drive and that the owner edits in a
  notes app. The agent reads notes there and writes flashcards into a folder it was given. The
  owner sees the new files in the notes app on another device, sees the Activity lines, and
  confirms that the agent could not list a folder that was kept back.

## Build Plan

The build is a stack of four pull requests, in this order. It starts only after this specification
has merged and after journey 014's build, through its sync, is on `main`. Each has a result the
owner can see, and each ships its own documents and tests.

### 1. Give an agent a knowledge base, and let it read

The files container and its socket, the access with Read only and the whole knowledge base, the
section on the agent's settings, the line on the knowledge base's page, `GET /api/agent/knowledge`,
listing and reading, the path grammar, the rules on links, hidden names and a sync's temporary
files, the one refusal, the Activity lines, and `your-space agent knowledge`, `agent files list`
and `agent files read`. **The result** is that the owner gives an agent a knowledge base, and the
agent lists and reads its files from the command line.

### 2. Limit an agent to the folders the owner picks

The folder picker, the list of folders in the access, the check by whole segments, the screen
starting on picked folders, and the line for a folder that is gone. **The result** is that an agent
given one folder can't see or learn of anything beside it.

### 3. Let an agent write and delete files

Read and write, `PUT` and `DELETE` with their conditions, `412` and `428`, the atomic replace, the
size limit, the owner and mode of new files, the wording about copies and Drive, and `agent files
write` and `agent files delete`. **The result** is that an agent adds a file that an app and, after
a sync, the fixture remote both have, and a write based on a stale read is refused.

### 4. Acceptance on the owner's installation

Documents only, after the owner's run in person. It records the run under
[Acceptance](#acceptance) and checks off the roadmap.

Pull request 1 is the largest, because the files container, the access and the first read can't be
shown without each other, and code lands with its first use. Until pull request 2 the screen
offers only the whole knowledge base and says so. That is the order of the stack and not the
default of decision 5, and the journey isn't offered to owners as done before pull request 2.

## Sources

- The owner's request of 2026-12-03, quoted under **Input**.
- Journeys [014](../014-knowledge-bases/spec.md) and [018](../018-app-access/spec.md), the
  [gateway contract](../005-owner-agent/contracts/gateway.md), and pull requests
  [#196](https://github.com/your-space-ai/your-space/pull/196),
  [#197](https://github.com/your-space-ai/your-space/pull/197) and
  [#198](https://github.com/your-space-ai/your-space/pull/198) as they stood on 2026-12-03.
- This repository on 2026-12-03, in `server/src/agents/routes.ts`, `server/src/agents/denials.ts`,
  `cli/src/commands/agent.ts`, `runtime/Dockerfile` and `web/src/components/AgentAccess.tsx`.
- [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110) (HTTP semantics),
  [RFC 6585](https://www.rfc-editor.org/rfc/rfc6585) (`428 Precondition Required`),
  [RFC 6750](https://www.rfc-editor.org/rfc/rfc6750) (Bearer keys) and
  [RFC 4918](https://www.rfc-editor.org/rfc/rfc4918) (WebDAV).
- rclone's [remote control](https://rclone.org/rc/), [bisync](https://rclone.org/bisync/) and
  [local backend](https://rclone.org/local/) documentation, and the check under
  [What was checked](#what-was-checked), run on rclone 1.75.2 and Docker 29.6.2.
