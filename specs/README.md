# Journey specifications

The [roadmap](../docs/roadmap.md) tracks delivery. Open a specification below for its scope and acceptance criteria. The `tasks.md` files beside the specifications record implementation progress where available.

## Specifications by Status

Each specification gives its status in a `**Status**` line under its title, and the tables below group the specifications by that status.

### To do

The specification is merged and its build has not started.

| Journey | First-release responsibility |
| --- | --- |
| [014 · Let my apps share a knowledge base](014-knowledge-bases/spec.md) | Revised 2026-12-02 after the owner's review. Knowledge bases are volumes Your Space owns, mounted into the services an installed app's kit lists, once the owner gives them on the app's page, read-write or read-only for a kit that says its app only reads. A knowledge base can be kept in two-way sync with a Google Drive folder. rclone does the syncing, and Your Space only manages the rclone instance. No SDK or knowledge API in v1. The spec plans the build as seven pull requests. |
| [019 · Update an installed app](019-app-updates/spec.md) | Specified 2026-12-02 and decided by the owner on 2026-12-03, with all eight recommendations accepted. Not built. An installed app follows the kit it was installed from and updates in place when the owner agrees to a review written in plain words, with the technical detail behind the info icon. Its data, settings, approved hosts, agents' access, address and published port stay. New access, such as a new host, takes effect only with the owner's OK. A failed update goes back to the version that ran, with the app's data from a copy made before, unless the owner skipped the copy for that update. Replaces a draft of 2026-11-27 that was never merged. |
| [023 · Let an app ask for extra permissions in its pane](023-pane-permissions/spec.md) | Proposed 2026-12-04, with every decision waiting for the owner. A kit lists the permissions its app wants in its pane, from a fixed list of six, which are fullscreen, autoplay, protected video, picture-in-picture, and writing and reading the clipboard. The owner sees each in plain words in the install review, installing allows them, and the owner can switch any of them off on the app's page. Your Space writes them into the frame's `allow` attribute for the app's own origin, which is the web platform's own mechanism. A kit that asks for nothing gets today's frame. Camera, microphone, location, screen capture, payments and devices are not offered. The spec plans the build as two pull requests. |

### In progress

The build has started in open or merged pull requests, and some of it is not on `main` yet.

| Journey | First-release responsibility |
| --- | --- |
| [013 · Redesign the workspace](013-workspace-redesign/spec.md) | New sidebar, tabs, views, Home, Apps, Agents, Approvals and Settings on a component kit that themes restyle. Theme format version 2 with light and dark palettes, a component style and three built-in themes. |
| [015 · Install apps from my private GitHub repositories](015-private-sources/spec.md) | Accepted 2026-11-25, for alpha.2. Connect GitHub, read only, from the dashboard or a server command, and install from a kit when the kit, the Compose file it pins, or both are in private repositories, with an optional token for private GHCR images. Public installs never depend on the connection. Acceptance requires a run against real GitHub. |
| [018 · Give my agent an app](018-app-access/spec.md) | In delivery. The owner saves one app key per agent per app; a kit names only the API path and where the key is sent; the agent reads under that path, and the key's role in the app limits it. Kit roles, routes, named credentials, role grants and approvals are removed, and old grants are not carried over. The owner says per agent and app whether the agent may only read or also write, and a refusal says who stopped the call. Your Space keeps one Activity line per call and no reply, for as long as the owner chooses, and samples the calls it denied. Specified and not yet built is asking the owner before a write. Kit changes keep keys. |

### Implemented

The build is on `main`. The roadmap tracks the release checks that remain, and a later specification may have replaced part of it.

| Journey | First-release responsibility |
| --- | --- |
| [001 · Set up my space](001-workspace-owner-access/spec.md) | Owner claim, sign-in, durable identity and recovery. |
| [002 · Install and use an app](002-install-an-app/spec.md) | Install and open an independent app in the browser. Verify the supported real-source path. |
| [003 · Run with the CLI](003-install-with-the-cli/spec.md) | Download and run on existing Docker locally or on a server. Verify localhost, an existing proxy, and a real domain. Upgrade an installation to a later release, with a database backup and rollback. |
| [005 · Let my agent work for me](005-owner-agent/spec.md) | Web and CLI tests cover identity, server-held app keys, denial and revocation. A live external agent completed an approved read. Agents only read in the alpha (2026-11-23); writes are later direction. Since 2026-11-29 access is per app (018): kit-defined roles and approvals are gone. |
| [008 · Open a workspace from the macOS desktop](008-desktop-entry/spec.md) | Download the native app. Use a detected or owner-selected Docker engine for local setup, with guidance when Docker is missing, or connect to an existing server without local Docker. Apply an installation kit from the selected dashboard. Update the app from GitHub Releases; quitting it stops its local workspace (2026-11-23). Save a connection, a name and an address, for each workspace opened, and switch between several open at once (2026-11-24). |
| [009 · Encrypt stored app settings](009-encrypt-stored-data/spec.md) | Follow-up to 003. A dedicated encryption key protects installed apps’ settings and can be rotated independently of the owner sign-in secret. |
| [010 · Make Your Space look like yours](010-personal-themes/spec.md) | Pick, customize and share a theme. Store workspace appearance on its server; since 2026-11-23 the launcher shows the default theme. 013 supersedes its presentation; its storage, sharing and permission rules still apply. |
| [011 · Build and customize a personal workspace with an agent](011-agent-workspace/spec.md) | Agent setup and kit links, read from public GitHub. App authoring with a custom Home, the GitHub connection, managed GitHub repos and owner-confirmed replacement are deferred until after the alpha, and the optional operator-selected kit directory is gone (2026-11-23). |
| [012 · Arrange apps and return to a saved view](012-multi-app-layouts/spec.md) | Resize installed apps in four arrangements, share the composition, save named views and order app shortcuts. Since 2026-11-23 apps opened together are laid out by count and saved views keep theirs; presets, layout links, remembered sizes and reordering are gone. 013 supersedes its view behavior; its storage, sharing and permission rules still apply. |
| [016 · Choose which builds I update to](016-release-channels/spec.md) | Decided 2026-11-25, for alpha.2. Built in PRs [#132](https://github.com/your-space-ai/your-space/pull/132) and [#135](https://github.com/your-space-ai/your-space/pull/135) to [#139](https://github.com/your-space-ai/your-space/pull/139); live checks pending. Two channels, Alpha and Canary: a setting in the Mac app, kept across updates, with daily signed Mac canaries, and `your-space upgrade --channel`. Each channel has a feed at a fixed address on a rolling release, an installation gets only its channel's builds, and the app and its local workspace stay on one build. |
| [020 · Let my apps look up the hosts I approved](020-approved-host-lookups/spec.md) | Built 2026-11-30 in four pull requests and accepted with an independent app on a build of them, with the check on a Mac engine outstanding. Each app gets a resolver of its own beside its egress proxy, fed the same approved hosts. It answers those names with their real addresses and every other name "no such name" without sending it out, so an app that checks an address before it fetches works on its sealed network. The resolver sits at a fixed address on a second sealed network whose range Your Space sets (owner decision, 2026-11-30), and the app's existing network is left as it is. Container names resolve as before, and requests still go only through the proxy. Checked against an independent app on disposable installations. The owner confirmed its other three choices on 2026-12-01. 019 stays with kit updates, whose draft used it. |

### Superseded

Another specification replaced this one. It stays as the record of what was decided and built.

| Journey | First-release responsibility |
| --- | --- |
| [017 · Let my agent change records in an app](017-agent-writes/spec.md) | Decided 2026-11-26; its roles, routes and named credentials were removed on 2026-11-29 in favor of 018, and writes return there. A role granted an agent a kit route at any HTTP method, with approvals and its own app credential. Bodies pass through; retries are the agent's and the app's. Acceptance requires a live agent writing to a real Twenty installation. |

## Dependencies and Build Order

001–003 supply the foundation for 005. One app must offer an HTTP API that takes a key for 005. Acceptance covers listing, creating and editing a synthetic record in an independent app through kit-defined routes (2026-11-23: in the alpha, listing records and an approved read; 2026-11-29: listing and reading records under the kit's API path, with no routes or approvals). An app that only offers a browser sign-in can still appear on the dashboard.

008 reuses 001 owner setup, 002 installation kits and the 003 CLI. macOS desktop entry and 005 agent access have independent acceptance checks. Both precede the product release.

023 builds on 002's panes and kit format and on the passkey permissions the pane already hands over. It meets 019 where a kit update asks for a new permission, and those rules are built with whichever of the two lands second. Its second pull request changes the Mac app of 008.

013 redesigns the dashboard that the other journeys use and supersedes 010's presentation and 012's view behavior. It also precedes the product release, delivered in the order its spec gives. (2026-11-23: the first alpha ships with only its theme format version 2; the rest follows in alpha.2.)

The roadmap tracks [004 teams](../docs/roadmap.md#accounts-and-access), [006 lifecycle tooling](../docs/roadmap.md#workspace-and-hosting), [007 developer ecosystem](../docs/roadmap.md#apps-and-kits), [broader 008 desktop support](../docs/roadmap.md#dashboard-and-desktop) and [011's creator workflow](../docs/roadmap.md#custom-apps-and-sources) as later work. 015 brings back the GitHub connection, read only, for private installs, apart from 011's deferred creator workflow (2026-11-25). The existing specifications and their historical task records keep their original scope.

## Rules Every Spec Follows

These apply from the first spec, so later specs don't have to retrofit them:

- **Simple by default.** Show people only what they need; advanced controls stay out of the way.
- **No telemetry.** The only automatic outbound requests are GitHub update checks and the built-in
  proxy's certificate requests for an owner-configured domain. Syncing a knowledge base with the
  remote folder the owner connected it to is an action the owner started, not reporting.
- **ARM and Intel.** Your Space's own images ship for both. Apps need only images for the engine's
  processor type.
- **Concepts, not technologies.** Build against concepts, such as an engine connection or an app
  endpoint, with each technology behind an adapter (constitution principle VIII).
- **Known storage.** All durable state lives in the database or named volumes, so backup has one
  clear thing to capture.
- **The actual actor.** Records credit the real actor, human or agent, from the first database schema.
- **Reuse before building.** Use open-source libraries and their native features before writing
  custom code, each for the purpose it was built for, while keeping dependencies few and trusted
  and integrations thin.
- **Docs and security included.** Each spec ships its own docs and tests its own security boundaries.

## Packaged release

Follow the [maintainer release guide](../docs/maintainers/releasing.md) to test the combined owner journey, review security, privacy and distribution rights, and record the results for the exact candidate.

## Keeping This Current

- When a journey’s scope or release stage changes, update its entry here and the corresponding
  product area in the roadmap. Keep its journey number and implementation history.
- When a spec is merged, link it here and replace its PR link.
- When a spec's status changes, update the `**Status**` line under its title and move its row to the
  table for the new status. The statuses are To do, In progress, Implemented and Superseded.
