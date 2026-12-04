# Feature Specification: Extra Permissions for an App in Its Pane

**Status**: To do

**Feature Branch**: `023-pane-permissions`

**Created**: 2026-12-04

**Delivery notes**: Nothing is built. Every decision below is a recommendation that waits for the
owner, and the [build plan](#build-plan) follows the recommendations. The build starts only after
this specification is merged.

**Input**: The owner, on 2026-12-04, after two apps on the owner's own installation could not do
in a pane what they do in a tab of their own. An app that streams a desktop could not read or write
the clipboard and could not go fullscreen. An app that shows an embedded video player got no
fullscreen and no autoplay, so the owner clicked play once on every load, and fullscreen worked only
through **Open in its own tab**. The kit format has no setting for any of it. The owner asked for
the specification first and for no custom machinery.

**Related**: journey [002](../002-install-an-app/spec.md) and its
[kit format](../002-install-an-app/contracts/kit-format.md), the decision record's
[UI integration](../../docs/architecture/decisions.md#ui-integration) section with its passkey
decision of 2026-11-29, journey [019](../019-app-updates/spec.md), updating an installed app in
place, which [section 6](#6-updates) fits, and journey [008](../008-desktop-entry/spec.md), the Mac
app.

**Number**: 023. Journeys 021 and 022 are specified in open pull requests, so this journey takes the
next number.

## In Plain Words

A browser lets a page inside a frame do very little unless the page around it hands a permission
over. Your Space shows an app in a frame, and today it hands over passkeys and nothing else. So an
app in a pane can't fill the screen, start a video by itself or touch the clipboard, and neither can
anything the app embeds.

This journey lets a kit say which of five permissions its app wants. The owner sees them in the
install review in plain words, and installing allows them. Your Space then writes them into the
frame's `allow` attribute, which is the web platform's own way for a page to hand a permission to a
frame. The browser does the rest. Your Space adds no script, no message between the pane and the
app, and no header.

A kit that asks for nothing gets exactly what an app gets today.

## At a Glance

- **Who.** An owner whose app needs more in its pane than a browser gives a frame, such as an app
  that streams a desktop or an app that shows an embedded video player.
- **Done when.** A kit lists the permissions its app wants. The owner sees each one in plain words
  before installing and can switch any of them off later. In a pane, the app can do what the owner
  allowed and nothing more. An app whose kit lists none behaves as it does today.
- **Not covered.** Camera, microphone, location, screen capture, payments and attached devices are
  not offered. The owner can't add a permission the kit doesn't ask for. Your Space doesn't change
  the app's own pages. [Out of scope](#out-of-scope) lists the rest.

## What the Owner Sees

- **At install.** The review gains a part called **Extra permissions**, shown only when the kit asks
  for some. It reads "This app asks to do more in its pane than apps normally can. Installing allows
  it. You can switch any of these off later on the app's page." Each permission is one line from the
  table in [section 2](#2-which-permissions-can-be-asked-for), with a few words on which kinds of
  app usually ask for it. The line for reading the clipboard is marked **Sensitive**. The info icon
  beside each line, which is the web client's `MoreDetail`, shows the permission's technical name.
- **On the app's page.** A section called **Extra permissions** lists the same lines, each with a
  switch. The section is left out for an app whose kit asks for nothing.
- **In the pane.** Nothing new. The app's own fullscreen button, player or paste now works. The
  browser may still ask its own question, as [section 3](#3-what-the-owner-approves) describes.
- **In a browser that doesn't know a permission.** The app behaves as it does today for that
  permission, and **Open in its own tab** still works. The app's page says so in one sentence, and
  the guide lists what each browser supports ([section 9](#9-browser-differences)).

## Decisions

Each row gives the recommendation, the alternative, and what each costs. "Standard" says whether the
web platform or common practice already does it this way. The sections below hold the detail.

| # | Question | Recommendation | Alternative and its cost | Standard? |
| --- | --- | --- | --- | --- |
| 1 | How does a kit ask? | A top-level list, `panePermissions`, of permission names from the fixed list. The names are the web platform's own. See [section 1](#1-how-a-kit-asks). | `pane` could become a map that holds the list, which groups the two and gives one field two shapes. The kit could carry the raw text of an `allow` attribute, which would let it name origins and wildcards that Your Space must then parse and refuse. | Yes. The names are those of the Permissions Policy registry, and a list of names is how browser extensions and mobile apps declare permissions. |
| 2 | Which permissions can be asked for? | Five. They are `fullscreen`, `autoplay`, `encrypted-media`, `clipboard-write` and `clipboard-read`. `picture-in-picture` is not on the list, because a frame already has it. A kit that names anything else is refused at review. See [section 2](#2-which-permissions-can-be-asked-for), where each has a row of its own to accept or refuse. | Leave `clipboard-read` out of the first version. It is the one permission of the six that reaches something private. An app that streams a desktop could then not paste from the owner's machine into the remote one. | Yes. An allowlist of features is what the `allow` attribute is, and embedding sites hand over a short fixed set. |
| 3 | What does the owner approve, and is anything granted without asking? | The review shows every permission the kit asks for, and confirming the install allows them all. Nothing is granted that the review didn't show. The owner writes nothing by hand. See [section 3](#3-what-the-owner-approves). | A switch for each permission in the review gives more control and more to read, and an app may break without one it needs. | Yes. Journey 002 approves a kit's starter hosts the same way, and mobile and extension installs list permissions before the install. |
| 4 | What does a kit that asks for nothing get? | Exactly today's frame, with the two passkey permissions and nothing else. See [section 4](#4-the-default). | Give fullscreen to every app with no kit field, as passkeys are given. It is simpler for kit authors, and it changes what every installed app can do without its owner being asked. | Yes. A frame gets nothing by default. |
| 5 | Who gets the permission, and what about content the app embeds? | The pane hands each permission to the app's own origin and to no other. Handing it on to a frame inside the app is the app's job, in the app's own markup. Your Space changes no page of the app. See [section 5](#5-embedded-content). | Hand each permission to every origin (`*`), so embedded players work with no change to the app. Any page the app's frame navigates to would then hold the permission too. | Yes. A named origin is how the passkey permissions are handed over today, and delegation frame by frame is the platform's rule. |
| 6 | What happens when a kit update asks for more? | A new permission is listed under **Needs your OK** in journey 019's update review, and **Update** allows it. A permission the new kit drops is removed with no question. See [section 6](#6-updates). | Give a new permission at once when the update is applied without listing it. It breaks journey 019's rule that an update never widens what an app can do without the owner's OK. | Yes. It is journey 019's decision 6, unchanged. |
| 7 | Can the owner take a permission away later? | Yes, with a switch for each one on the app's page, and the owner can switch it back on. See [section 7](#7-taking-a-permission-away). | No switch. The owner removes the app or edits its kit. It is less to build, and the constitution asks that access can be taken away by itself. | Yes. Browsers and phones offer the same switch per site or app. |
| 8 | What is recorded? | The kit's list, which the stored kit already holds, the names the owner switched off, and one event per switch. Nothing records use. See [section 8](#8-what-is-recorded). | Record each use of a permission. Your Space can't see uses, because the browser enforces the permission, so this would need a script in the app. | Yes. |
| 9 | What about a browser that doesn't know a permission? | The pane writes the same attribute for every browser and doesn't detect the browser. For fullscreen it also sets the older `allowfullscreen` attribute, which Safari reads. The guide lists what each browser supports. See [section 9](#9-browser-differences). | Leave `allowfullscreen` out. Safari then gets no fullscreen in a pane. With it, Safari gives fullscreen to any page inside the app's frame and not only to the app's origin. | Yes. Embed codes for video players carry both attributes for this reason. |

## What Exists Today

Checked against `main` at `556592f` (2026-12-04).

- **The pane's frame.** `web/src/pages/AppPane.tsx` (lines 351 to 358) sets the frame's `allow`
  attribute to `publickey-credentials-get` and `publickey-credentials-create`, each for the app's
  own origin. It sets nothing when the origin holds a character that would end the list. The frame
  has no `sandbox` and no `allowfullscreen` attribute.
- **Headers.** Your Space sends no `Permissions-Policy` header, so its own page is free to hand a
  permission on. An app's own header passes through unchanged
  ([decision of 2026-11-29](../../docs/architecture/decisions.md#ui-integration)).
- **The kit.** `server/src/apps/kits.ts` accepts `pane` as true or false and refuses unknown
  fields. The decision of 2026-11-29 says the kit's `pane` "stays the one thing a kit says about
  panes". This journey would replace that sentence.
- **The review.** The install review approves a kit's starter hosts with the sentence "Installing
  approves these hosts", in `web/src/pages/Apps.tsx`. Extra permissions follow that pattern.
- **The Mac app.** `secureSession` in `desktop/src/main.mjs` refuses every permission request
  except a text copy by the workspace's own page. Fullscreen and the clipboard therefore stay
  refused in the Mac app whatever the frame's `allow` attribute says, until
  [build step 2](#2-the-mac-app-and-acceptance).
- **The test.** `e2e/tests/apps.spec.ts` reads the frame's policy in Chromium and checks which
  origin holds the passkey permissions. The tests of this journey use the same method.

## 1. How a Kit Asks

```yaml
pane: true
panePermissions:        # what the app may do in its pane beyond the default
  - fullscreen
  - autoplay
```

- `panePermissions` is optional and is a list of names from [section 2](#2-which-permissions-can-be-asked-for).
  A kit of either format version, `kit: 1` or `kit: 2`, can have it.
- Each name must equal a name of the fixed list exactly. Your Space refuses a kit with any other
  name, an empty list, a repeated name, or a value that isn't a list, and the message names the
  field and the names Your Space offers. A kit can't name an origin or a wildcard, so nothing a kit
  says is copied into the attribute except a name Your Space already knows.
- A kit with `pane: false` and `panePermissions` is refused, because an app that opens in its own
  tab is a page of its own and needs nothing handed over.
- An older Your Space refuses a kit with `panePermissions` as an unknown field, so the change needs
  no new format version. `env` was added the same way.
- The field says what the app wants in a pane. It doesn't change what the app can do in its own tab,
  where the browser's ordinary rules apply.

## 2. Which Permissions Can Be Asked For

Each row is a recommendation to offer the permission, and the owner can accept or refuse each. The
second column is the line the owner reads. "Its own guard" is what the browser still does after Your
Space hands the permission over.

| Name | In plain words | Usual for | Why it is safe enough to offer | The browser's own guard |
| --- | --- | --- | --- | --- |
| `fullscreen` | "Fill your whole screen." | Video, remote desktops, games and slides. | The app reaches no data through it. A fullscreen page can imitate other windows, which is the one risk. | The app must wait for a click or a key press. The browser says how to leave, and Esc leaves. |
| `autoplay` | "Start video or sound by itself." | Video and music players. | The app reaches no data through it. The worst case is sound the owner didn't expect. | The browser applies its own autoplay rule to Your Space's page, and the app gets no more than that page would. |
| `encrypted-media` | "Play protected video, such as films from a streaming service." | Players for paid video. | The app only plays video through it. The browser's playback module may give the video service an identifier for this browser, by the browser's own rules. | Some browsers ask before the module is first used. |
| `clipboard-write` | "Put text or pictures on your clipboard, so you can paste them elsewhere." | Remote desktops, editors and apps with a copy button. | The app reads nothing through it. It could replace what the owner copied, such as an address, with something else. | The app can write only while the owner is using it. |
| `clipboard-read` | "See what you last copied, text and pictures, while you are using the app. That can include a password you copied." | Remote desktops and editors. It is unusual for any other app. | It is the one sensitive permission of the five, and the review marks it so. It is offered because pasting into a remote desktop can't work without it, and because the owner allows it for one app, sees it in plain words first and can switch it off. | The browser asks its own question the first time ([section 3](#3-what-the-owner-approves)), and the app can read only while it has the focus. |

**Picture-in-picture needs nothing.** The
[Picture-in-Picture specification](https://w3c.github.io/picture-in-picture/) allows it in every
frame by default, so an app in a pane is expected to have it today, and a frame inside the app too.
It is therefore not on the list. Offering it would promise a switch that does nothing, because
leaving the name out of the `allow` attribute doesn't take it away. A kit that names it is refused
with a message that says it already works in a pane. The alternative is to offer it and to write an
explicit refusal into the attribute when the owner switches it off, which adds a second kind of
entry for a permission that reaches nothing private. [Build step 2](#2-the-mac-app-and-acceptance)
records whether it works in each browser.

**What stays forbidden.** A kit that names any of these is refused at review, as it is for any name
outside the five.

| Names | What they reach | Why not now |
| --- | --- | --- |
| `camera`, `microphone`, `display-capture` | The owner's face, voice, room and screen. | The reason below the table. |
| `geolocation` | Where the owner is. | The reason below the table. |
| `payment`, `identity-credentials-get`, `otp-credentials` | Money, and sign-in other than passkeys. | The reason below the table. |
| `usb`, `serial`, `hid`, `bluetooth`, `midi` | Devices attached to the owner's machine. | The reason below the table. |
| Every other name of the registry, such as the motion sensors, `screen-wake-lock`, `gamepad` and `web-share`. | Little that is private. | No app has needed one yet. One can be added to the list by amending this specification. |

The first four rows share one reason. The W3C Permissions specification says that most powerful
features "grant permission to the top-level origin and delegate access to the requesting document
via Permissions Policy", which it calls
[permission delegation](https://www.w3.org/TR/permissions/). The page at the top is Your Space. So
the browser's question is expected to name Your Space's address and not the app, and the answer is
expected to be kept for that address. Once the owner said yes for one app, the browser would then
stay silent for every other app that Your Space later handed the same permission, and Your Space
would be the only guard between an app and the owner's camera. What each browser really shows and
keeps is not confirmed, and the forbidden list doesn't wait for that, because the cautious reading
is the safe one.

A later version needs four things before it offers one of them. It needs a real app that needs
it. It needs an approval for each app that is harder to give by accident than a line in a review. It
needs a check of what each browser shows and keeps. It needs a sign in the pane while the permission
is in use, where the browser shows none. Until then **Open in its own tab** covers these apps,
because there the browser asks in the app's own name.

The same rule applies to `clipboard-read`, which is offered. Section 3 says what follows from it.

## 3. What the Owner Approves

- The review lists every permission the kit asks for, each as the plain line of section 2 with its
  "usual for" words. Confirming the install allows all of them, as it approves the kit's starter
  hosts. The summary that `install-app` prints before it installs gains the same lines.
- Nothing is granted that the review didn't show. The two passkey permissions stay as they are, for
  every app and with no line, by the decision of 2026-11-29.
- The owner can't add a permission the kit doesn't ask for. Your Space can't see that an app tried
  something the browser refused, because the browser reports that only to the app's own page. So a
  request can only come from the kit, which is where the app's author says what the app needs.
- **Help with judging.** The "usual for" words say which kinds of app normally ask. The clipboard
  line carries the mark **Sensitive** and the sentence "Allow this only for an app you would trust
  with what you copy."
- **The browser's own question.** For `clipboard-read`, a browser built on Chromium asks the person
  once. By the rule in section 2 its question is expected to name Your Space and not the app, and
  its answer is expected to cover every app the owner allowed the permission. Your Space's approval
  for each app is therefore treated as the real guard, which is why the line is marked and can be
  switched off. [Build step 2](#2-the-mac-app-and-acceptance) records what the question says and
  what a yes covers, and the guide then says so. The Mac app is expected to show no question of its
  own and to follow Your Space's approval alone.

## 4. The Default

A kit without `panePermissions` gets the frame of today. Its `allow` attribute is the same text,
character for character, and it has no `allowfullscreen` attribute. A test compares the attribute
for such an app with today's. An app installed before this journey has no list and is not touched.

## 5. Embedded Content

- **To which origin.** The pane writes each allowed permission into the frame's `allow` attribute
  with the app's own origin beside it, as it does for passkeys. That origin is the app's built-in
  address, or the link of a published app that is shown in its pane. A page of any other origin that
  the app's frame navigates to gets nothing. The one exception is `allowfullscreen` in Safari
  ([section 9](#9-browser-differences)).
- **Inside the app.** A permission the app's page holds can be handed to a frame inside it, by the
  same `allow` attribute on the app's own frame. That is the platform's rule, and it is the app's
  job. An app that shows an embedded video player lists `fullscreen` and `autoplay` on the player's
  frame, as the player's embed code does. A permission the pane didn't hand to the app can't be
  handed on by the app.
- **What Your Space doesn't do.** It doesn't rewrite the app's pages, add attributes to the app's
  frames, send a `Permissions-Policy` header for the app, or use a wildcard. An app that sends its
  own header to switch a permission off for itself keeps it off.
- **Secure addresses.** The clipboard and protected video work only at an HTTPS address or at
  `localhost`, by the browser's rule. On a plain-HTTP address of another kind they stay off whatever
  the pane hands over, and the guide says so.

## 6. Updates

Journey 019 is decided and not built. These rules fit its sections, and no decision of it changes.

- **Its section 3, the review's table.** The table gains a row for pane permissions. The plain words
  are "Wants one more permission in its pane" or "No longer asks for one permission", and the info
  icon shows the names.
- **Its section 5, changes that need the owner again.** A permission the new kit adds is listed
  under **Needs your OK** with its plain line from section 2. It takes effect only when the owner
  chooses **Update**, by 019's decision 6. A permission the new kit drops is removed with no
  question, because it narrows what the app can do. `your-space app update` stops and points to the
  app's page for an update that adds a permission, as 019's section 10 says for anything that needs
  the owner's OK.
- **Its section 4, what survives.** A permission the owner switched off stays off while the new kit
  still asks for it, by 019's decision 5. When the kit stops asking, the switch goes with it.

These rules are built with whichever lands second, this journey's first pull request or journey
019's review, and that pull request amends 019's three tables. Until journey 019 is built, a changed
kit reaches an installed app only by removing the app and installing it again with its data kept,
and that install's review asks as any install does.

## 7. Taking a Permission Away

- The app's page lists each permission the kit asks for with a switch, on by default after the
  install. The owner can switch one off and on again. A switch never offers a permission the kit
  doesn't ask for.
- Switching changes the frame's `allow` attribute. A browser fixes a frame's permissions when the
  frame loads, so the app's panes in the tab where the owner flipped the switch reload once. A pane
  open anywhere else follows the next time it loads.
- **A pane that is already open elsewhere.** The switch can't reach a pane that is open in another
  tab, another browser or another device, because Your Space has no channel into a loaded frame and this
  journey adds none. Such a pane keeps the permission until it is reloaded or closed. This matters
  for `clipboard-read` and `clipboard-write`, where the app in that pane can still use the clipboard
  of that device while the owner uses it there. The page says "A pane of this app that is open in
  another tab or browser keeps this until you reload or close it." The limit is accepted and not closed.
- Switching a permission off can stop part of the app from working. The page says "The app may not
  work fully without this."
- In a Chromium browser the owner can also answer the browser's own clipboard question with no, or
  change the answer in the browser's site settings. That setting belongs to the browser and covers
  every app at once.

## 8. What Is Recorded

| What | Where | How long |
| --- | --- | --- |
| The permissions the kit asks for | The app's stored kit, which Your Space keeps today. | While the app is installed. |
| The names the owner switched off | The app's row. | While the app is installed and the kit still asks for the name. |
| An event `app.pane_permission_changed` for each switch | The events table, with the actor, the app, the name and whether it is on or off. | As every event. |

Nothing records that an app used a permission. Your Space can't see uses, because the browser
enforces the permission inside the frame. The install's event and, once journey 019 is built, the
update's event name the kit's commit, which says what was asked. Nothing leaves the machine.

## 9. Browser Differences

The pane writes the same attributes for every browser and never looks at which browser it runs in. A
browser ignores a name it doesn't know, so the app then behaves as it does today for that
permission.

The table says what each browser is expected to do, from MDN's compatibility data for the `allow`
attribute and from the browsers' own documents, read on 2026-12-04. That data is incomplete. It has
no entry for the two clipboard names in a frame, and it lists a passkey permission as unsupported in
Chromium that this repository's own test shows working. So every cell is a claim for the build to
check, and [build step 2](#2-the-mac-app-and-acceptance) records what each browser really did.

| Permission | Chromium browsers | Firefox | Safari | The Mac app |
| --- | --- | --- | --- | --- |
| `fullscreen` | Expected to work. | Expected to work. | Expected to work through `allowfullscreen` only. | Refused today. Works after build step 2. |
| `autoplay` | Expected to work where Your Space's page itself could start sound. | Expected to follow Firefox's own autoplay setting for Your Space's address. | Not expected to work. The owner clicks play. | To be checked. |
| `encrypted-media` | Expected to work. | Expected to work. Firefox asks before it first plays protected video. | Unknown. | Not expected to work, because the Mac app's engine is not known to ship a module for protected video. To be checked. |
| `clipboard-write` | Expected to work. | Unknown. Firefox doesn't list the name and applies its own clipboard rule. | Unknown, as for Firefox. | Refused today. Works after build step 2. |
| `clipboard-read` | Expected to work after the browser's own question. | Unknown. Firefox is expected to show its own paste confirmation instead. | Unknown, as for Firefox. | Refused today. Works after build step 2, with no question from the engine. |

**What the owner sees.** The **Extra permissions** section on the app's page has one sentence under
its lines, "Some browsers don't support every permission. If something doesn't work in a pane, open
the app in its own tab." The guide carries the table as checked. Your Space shows no warning in the
pane, because it can't tell from outside the frame whether a permission worked.

**`allowfullscreen`.** When `fullscreen` is allowed, the pane also sets `allowfullscreen`. Chromium
and Firefox follow the `allow` attribute when both are present, so the grant stays with the app's
origin there. Safari is expected to follow `allowfullscreen`, which has no origin. The build
confirms both.

**The Mac app.** The Mac app's engine asks `secureSession` before it lets any page go fullscreen or
use the clipboard, and `secureSession` says no to every frame today. Build step 2 lets it say yes
to a frame inside the workspace's page for fullscreen and for reading and writing the clipboard. The frame's `allow` attribute
stays the guard, because the engine refuses a frame whose permissions policy lacks the permission
before it asks. The build proves that with a test. If the test fails, the Mac app is left as it is
and this section is amended.

## Out of Scope

- The permissions of [section 2](#2-which-permissions-can-be-asked-for)'s second table.
- A permission for an app that the kit doesn't ask for, and a list of what an app tried and was
  refused.
- Changing an app's own pages or frames so that embedded content gets a permission.
- A permission for one embedded site and not for the app.
- A warning in the pane when the browser doesn't support a permission.
- Taking a permission away from a pane that is already open in another tab or browser, before that pane
  reloads ([section 7](#7-taking-a-permission-away)).
- A switch for picture-in-picture, which a frame has by default.
- Making protected video play in the Mac app, when the acceptance finds that it doesn't.
- What an app can do in its own tab, which stays the browser's matter.

## Requirements

- **FR-001** A kit may list `panePermissions`. Your Space accepts only the names of
  [section 2](#2-which-permissions-can-be-asked-for)'s first table that the owner accepted, each by
  exact match, and refuses every other value as [section 1](#1-how-a-kit-asks) says. A test covers
  each refusal, with a forbidden name, `picture-in-picture`, an unknown name, an origin, a wildcard, a repeated name, an
  empty list and `pane: false`.
- **FR-002** The install review, in the dashboard and on the command line, shows each permission
  the kit asks for in the plain words of section 2, marks `clipboard-read` as sensitive, and shows
  nothing for a kit that asks for none.
- **FR-003** A permission takes effect only after the owner confirmed an install, or an update,
  whose review listed it.
- **FR-004** The frame of an app whose kit asks for nothing has the `allow` attribute it has today
  and no `allowfullscreen`. A test compares the text.
- **FR-005** The frame's `allow` attribute names each allowed permission with the app's own origin
  and nothing else. A browser test reads the frame's policy, as the passkey test does, and shows
  that the app's origin holds each allowed permission, that a page of another origin in the same
  frame holds none, and that an app without the permission holds none.
- **FR-006** A browser test shows that a frame inside the app gets a permission when the app hands
  it on, and gets none when the pane didn't hand it to the app.
- **FR-007** The app's page lists the permissions with a switch each. A permission switched off
  leaves the attribute, the pane reloads once, and the permission can be switched on again. A
  switch never grants a name the kit doesn't ask for, and the server refuses such a request.
- **FR-008** What is stored and logged is as [section 8](#8-what-is-recorded) says, and no more.
- **FR-009** An update follows [section 6](#6-updates). A test shows that a permission a new kit
  adds has no effect before the owner chooses **Update**, and that a permission switched off stays
  off across an update.
- **FR-010** The Mac app allows fullscreen and the clipboard to a frame of the workspace's page
  that holds the permission, and to no other frame. A test shows a frame without the permission
  refused.
- **FR-011** The kit format contract, the install guide, the decision record, the roadmap, the
  architecture overview and the DeepWiki page plan follow in the pull request that builds each
  part. The guide carries the plain lines, the browser table as checked, and the note on secure
  addresses.
- **FR-012** Tests use fixture apps of our own with made-up names. The acceptance describes real
  apps by their kind and names none.

## Build Plan

Two pull requests, in this order, and neither starts before this specification is merged. Each
merges by itself and leaves `main` working.

### 1. A kit asks, the owner allows, and the pane hands it over

- **Owner sees.** **Extra permissions** in the install review and on the app's page, with the
  switches. An app whose kit asks can go fullscreen, autoplay and use the clipboard in its pane in a
  browser.
- **Includes.** The kit field and its refusals. The review's lines in the dashboard and in the
  summary `install-app` prints. The names the owner switched off, the request that switches one, and its
  event. The frame's attributes. The kit format contract, the install guide, the decision record,
  the roadmap, the architecture overview and the DeepWiki page plan.
- **Verified by.** Server tests for FR-001, FR-003, FR-007 and FR-008, and browser tests in Chromium
  for FR-002 and FR-004 to FR-007 with a fixture app that embeds a frame of another origin.
- **If a decision goes the other way.** Without decision 7 the switches, the stored names and the
  event are not built. A permission the owner refuses in section 2 leaves the list. With decision
  9's other option `allowfullscreen` is not set.

### 2. The Mac app, and acceptance

- **Owner sees.** The same permissions working in the Mac app, and the record of the acceptance in
  this specification with the journey's status moved to Implemented.
- **Includes.** The change to `secureSession` for FR-010 and its test. On the owner's installation,
  an app that streams a desktop goes fullscreen and copies and pastes in both directions, and an
  app that shows an embedded video player starts by itself and goes fullscreen, each in its pane.
  Both must pass in a Chromium browser for the journey to count as Implemented, and the fullscreen
  and clipboard cases must pass in the Mac app unless section 9's fallback applied. The run is
  repeated in Firefox and Safari, where the results are recorded and none is required. The table of
  [section 9](#9-browser-differences) is replaced with what was seen, with what the browser's
  clipboard question says, what a yes to it covers, and whether picture-in-picture works in a pane
  with nothing handed over. The video case also needs the app's own
  frame around the player to hand the permissions on. When it doesn't, the record says so, the case
  is shown with a fixture app of our own instead, and the fix belongs to the app. The apps are
  described by their kind and not named, and none of their files is committed.
- **Verified by.** The desktop test, and the recorded steps and results.

**Journey 019.** The update rules of [section 6](#6-updates) are built with whichever lands second,
this journey's first pull request or journey 019's review.

## Sources

- This repository: `web/src/pages/AppPane.tsx`, `web/src/pages/Apps.tsx`,
  `server/src/apps/kits.ts`, `desktop/src/main.mjs`, `e2e/tests/apps.spec.ts`, and the decision
  record's passkey decision of 2026-11-29.
- The W3C [Permissions Policy](https://www.w3.org/TR/permissions-policy/) specification and the HTML
  standard's [`allow` attribute](https://html.spec.whatwg.org/multipage/iframe-embed-object.html#attr-iframe-allow).
- The W3C [Permissions](https://www.w3.org/TR/permissions/) specification, for permission
  delegation.
- The W3C [Picture-in-Picture](https://w3c.github.io/picture-in-picture/) specification, for its
  default in a frame.
- MDN's [`allow` attribute](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#allow)
  and [Permissions-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Permissions-Policy)
  pages and their compatibility data, read on 2026-12-04.
- Chromium's [permissions in cross-origin frames](https://www.chromium.org/Home/chromium-security/deprecating-permissions-in-cross-origin-iframes/)
  note, and Electron's [session](https://www.electronjs.org/docs/latest/api/session) documentation
  for the permission names the Mac app's engine asks about.
