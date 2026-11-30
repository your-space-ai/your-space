# Feature Specification: Approved Host Lookups

**Feature Branch**: `020-approved-host-lookups`

**Created**: 2026-11-27. Revised 2026-11-30 against a real app and the current `main`.

**Status**: Draft. The direction is agreed. Each app gets a small DNS responder of its own, driven
by the app's approved hosts, that answers those names and refuses every other name without
forwarding it. Decisions 1 to 4 are open, and the [build plan](#build-plan) follows the
recommendation for each.

**Input**: The owner, on 2026-11-27, after an app that looks a host name up before it fetches the
URL could use none of its approved hosts, because its sealed network resolves only container names.
The fix belongs in Your Space and not in the app. "Our goal should be to get your space working with
any app." Opening DNS to every name was rejected, because lookups would then carry data out of the
app.

**Related**: journey [002](../002-install-an-app/spec.md) and its plan's sealed network and egress
proxy, the 2026-11-14 decisions on the
[app network and approved hosts](../../docs/architecture/decisions.md#accepted-future-app-deployment-direction),
and [Install and publish apps](../../docs/apps/install-apps.md).

**Number**: 020. An earlier draft of this journey was published as 020, and 019 is the number an
earlier draft of kit updates used, which the roadmap still plans. Journey numbers stay with their
journeys, as 004, 006 and 007 do while they wait, so this journey keeps 020 and leaves 019 free.

## At a Glance

- **Who.** An owner whose app checks a URL's address before it fetches the URL. A podcast app that
  refuses feeds pointing at private addresses is one, and so is any app that resolves a name before
  it uses the proxy.
- **Done when.** An app on its sealed network can look up each host approved for it and gets the
  host's real public addresses. A lookup of any other name gets "no such name" and never leaves the
  machine. Container names resolve as they do today. Requests still reach the internet only through
  the app's egress proxy. Approving or removing a host changes what the app can look up without
  restarting the app.
- **Not covered.** Approvals stay exact names, so approving a host together with its subdomains is
  later work. Apps that connect to a resolved address directly, apps that ask the proxy for an
  address in place of a name, and apps that ignore proxy settings stay as they are today.

## What the Owner Sees

Nothing new to set up. The owner approves hosts where they do today, in the install review for the
kit's starter hosts and on the app's page for every other host.

- **Approve.** Once a host is approved, the app can both look it up and reach it. Today an app that
  looks the name up first can do neither, and the owner has no way to tell why.
- **Requests.** When the app looks up a host that isn't approved, the lookup fails and the app's page
  shows an access request for that host, as it does today for a refused request through the proxy
  (decision 2). The owner approves or dismisses it in the same place.
- **Undo.** Removing a host stops the app from reaching it at once, because the proxy refuses it,
  and every later lookup that reaches the lookup service gets "no such name". An app may still hold
  an answer it looked up earlier, which it can no longer use. The app keeps running.
- **Advanced.** The app's services list gains the lookup service beside the outbound proxy, with its
  state, logs and limits.
- **Apps installed earlier.** An app installed before this change gets lookups the next time it is
  restarted or changed, and its page says so until then (decision 4). An app on a Docker Engine
  older than 29.0.4 keeps working as it does today, and its page says which engine lookups need
  (decision 3).

## Decisions

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Where does the responder run? | In a container of its own, `ys-dns`, beside `ys-egress`, from the official CoreDNS image run unmodified. The other options are an `ys-egress` image that Your Space builds with a DNS server added, and a container that shares `ys-egress`'s network. See [section 1](#1-where-the-responder-runs). |
| 2 | Does a refused lookup become an access request? | Yes, merged with the proxy's refusals. In the real app checked here, an unapproved feed host was refused at the lookup and never reached the proxy, so without this the owner would never be shown the host to approve. See [section 2](#2-refused-lookups-become-access-requests). |
| 3 | How does the responder get an address that doesn't change? | Take the last usable address of the range Docker already picked for the app's network, which changes nothing about an existing network. Docker allows that from Engine 29.0.4 and refused it here on 28.3.3, the current minimum, so on an older engine the app keeps today's behaviour and its page says so. The other option sets the range in the app's Compose file, which works on every supported engine and replaces every existing app's network once. GitHub's hosted runners ship Engine 28.0.4 today, so with the recommendation the end-to-end check needs a newer engine installed in its job. See [section 5](#5-an-address-that-doesnt-change). |
| 4 | When do apps installed before this change get lookups? | At the app's next apply for any reason, such as a restart, a settings change or a host approval. That apply restarts the app's own containers once. The other option applies every app once after an update of Your Space, which restarts every app at the update. See [section 6](#6-apps-installed-before-this-change). |

## What Exists Today

Checked against `main` at `302986a` (2026-11-30).

- **Sealed network.** Each app is a Compose project whose services are only on its `app` network.
  That network is `internal`, in Docker's isolated gateway mode, with an address range Docker picks
  from its pool. It has no route out, so a direct connection to a public address fails. Your Space's
  own Caddy is attached to every app's network.
- **Egress proxy.** `ys-egress` runs `ubuntu/squid`, pinned by digest, on `app` and on a normal
  `egress` network. Every app service gets `HTTP_PROXY`, `HTTPS_PROXY` and their lower-case forms
  pointing at it, and `NO_PROXY` for its own services. Its configuration (`egressConfig()` in
  `runtime/src/adapter.ts`) allows the approved host names exactly, denies private and link-local
  addresses, and denies everything else. The denials in its access log become access requests.
- **DNS.** Each container's `/etc/resolv.conf` points at Docker's embedded resolver, 127.0.0.11,
  which answers container and service names. It doesn't forward other names out of an internal
  network, so an app's lookup of an approved host fails with `SERVFAIL` after a wait, while the
  same lookup in `ys-egress` works. The machine's search domains are copied into each container.
- **Approvals.** Hosts are exact names checked against `HOST` in `server/src/apps/service.ts`, and
  there are no wildcards. Approving or removing a host queues an `apply` job. The egress
  configuration's hash is a label on `ys-egress`, so Compose recreates only that container and the
  app keeps running.
- **Images.** The runtime looks up a digest for `ubuntu/squid:latest` with the app's own images and
  stores it with the app. `up` runs with `--pull never` after the job pulls missing images.
- **One-time services.** A service that ran once and finished is left out of `up` while its
  container's Compose hash matches the hash of its current definition (`finishedOnce()` in
  `runtime/src/apps.ts`). Any change to what Your Space adds to every service changes that hash.
- **Applies.** Nothing applies every app after an update of Your Space. The regular check applies
  an app only to start one that should be running, to renew a published app's Caddy, or to let Your
  Space frame it.
- **Roles.** The runtime reports each container as `app`, `egress` or `publish`, from a label. The
  server treats an app as running when a container with the role `app` runs, and a container with
  no role label counts as `app`.

## What Was Checked

### PinePods on a disposable installation (2026-11-30)

A new installation of the canary build `0.1.0-alpha.1.canary.20261130.34`, which is `main` at
`302986a`, on Docker Engine 29.6.2 on Linux arm64, with synthetic accounts. PinePods 0.9.2 (image
`madeofpendletonwool/pinepods:0.9.2`, with `postgres:18` and `valkey/valkey:8-alpine`) was installed
with `install-app --kit -`. The kit's Compose file is PinePods' own Postgres Compose file at its
0.9.2 commit with named volumes in place of its bind mounts and no published port. It was served
from a local stand-in for GitHub, because publishing a kit was outside this check.

PinePods guards its server-side fetches. Before it fetches a feed, an episode or a redirect target,
it resolves the URL's host with the system resolver and refuses the URL when the lookup fails or any
address is private (`rust-api/src/services/url_guard.rs` at 0.9.2). Its HTTP client then fetches the
URL by name through the proxy settings Your Space gives it.

| Check | Result |
| --- | --- |
| Lookups inside the PinePods container | `db`, `valkey` and `ys-egress` resolve. `search.pinepods.online`, which the kit approved, and every other outside name fail with `SERVFAIL`. The same lookups inside `ys-egress` return public addresses. |
| A request through the proxy from the same container | An approved host returns 200 and an unapproved host is refused with 403, so the proxy works and only the lookup is missing. |
| Adding a public feed whose host is not approved | PinePods answers 400 after five seconds with "Refused to fetch feed URL: could not resolve host 'feeds.npr.org'". The proxy's log has no line for the host, so no access request appears. |
| The same feed on a second installation with the feed's hosts approved | The same 400 with the same message, and again nothing in the proxy's log. Approving the host changes nothing for this app today. |
| The second installation with a throwaway CoreDNS 1.15.0 answering only the approved hosts, set as the PinePods container's resolver by hand, with the three service names pinned in its hosts file by hand | The feed is added and 355 episodes are imported. Downloading one episode follows three redirects and stores a 26 MB file. The proxy's log shows a tunnel for the feed's host and for each of the four hosts along the download. |
| A second feed on a host that is not approved, with that responder in place | PinePods answers 400 at once with "could not resolve host 'feeds.simplecast.com' ... Name does not resolve". The responder's log has the refused name, and the proxy's log has no line for it. |
| A host PinePods fetches without looking it up first (`npr.brightspotcdn.com`, not approved) | The responder's log has no lookup of it. The proxy refuses it and logs it, so it becomes an access request as it does today. |
| The responder's memory while PinePods used it | About 10 MB. |

Three things follow. The lookup is what stops PinePods, and answering it is enough for feeds and
downloads to work through the proxy unchanged. A host that is only looked up reaches the responder
and never the proxy, which is the case decision 2 covers. One show named seven hosts, which are the
feed's, the show artwork's, the episode artwork's and four along the download's redirects, and each
is a separate approval because approvals are exact names.

The hand-set resolver in that check also showed why app services must keep Docker's resolver for
service names. Asked directly, a responder on both networks answered `ys-egress` with its address
on the egress network, which the app can't reach. [Section 4](#4-how-apps-use-it) avoids that.

### The design on throwaway projects (2026-11-30, Engine 29.6.2)

Throwaway Compose projects shaped like an app's, with an internal network in isolated gateway mode
and a normal egress network. The first table is the recommended path of decision 3, run as one
project with the runtime image's Compose v5.8.0 and no range in the file.

| Check | Result |
| --- | --- |
| `docker compose create ys-egress` with the app's file as it is today | Compose creates both networks and the proxy's container, and Docker picks the app network's range. |
| `up` with the full file, which adds `ys-dns` at the last usable address of that range and `dns`, `dns_search` and `depends_on` on the app services | The network and the proxy's container are kept. `ys-dns` starts at that address, and each app container is created once with the resolver already set. A second `up` changes nothing. |
| The app service's `resolv.conf` | It still names 127.0.0.11 and has no `search` line. |
| Lookups from the app service, with the Corefile of [section 3](#3-what-the-responder-answers) as an inline Compose config in CoreDNS 1.15.0 as user 65532 with every capability dropped but `NET_BIND_SERVICE`, 32 MB of memory and 0.1 CPU | `db` and `ys-egress` resolve to their addresses on the app's network. An approved name answers in either letter case with its real addresses. A subdomain of an approved name and an unapproved name get `NXDOMAIN`. A TXT lookup of an approved name gets an empty answer. |
| A direct connection from the app service to a public address | Still fails with "Network unreachable". |
| `ys-dns` stopped, then started | While it is stopped, outside lookups fail and service names still resolve. Nothing falls back to another resolver. It comes back at the same address. |

The second table holds the checks around that path.

| Check | Result |
| --- | --- |
| Adding a service at a fixed address to a running project whose network has a range Docker picked, with Compose v5.2.0 and v5.8.0 | Compose starts the service at that address and leaves the network and the running container as they were. |
| The same on Docker Engine 28.3.3 with Compose 2.39.2, on a network created since the engine started | Docker refuses it with "user specified IP address is supported only when connecting to networks with user configured subnets". |
| The addresses Docker hands out on such a network | The lowest free address each time, so the last usable address stays free until the network is full. |
| The same lookups with the range set in the file (`ipam` with a subnet and a lower half for Docker to hand out), with Compose v5.2.0 | The same answers, and refused names are logged. This is the other option of decision 3 for a new project. |

Docker's release notes give the engine versions. Engine 29.0.4 and every later release "allow
creation of a container with a specific IP address when its networks were not configured with a
specific subnet" ([moby#51583](https://github.com/moby/moby/pull/51583)). That change's description
says the refusal often didn't apply on Engine 28 and older, where the engine copied a network's
range into its configuration when it restarted. The refusal seen here on 28.3.3 was on a network
made since the engine started. The report that change answers shows Engine 29.0.2 refusing it.

### Earlier probes, not run again (2026-11-27, Engine 29.1.3, Compose v5.8.0)

These came with the first draft. They matter mostly to the second option of decision 3.

| Check | Result |
| --- | --- |
| Adding the range Docker had picked to an existing app's network in the file (`ipam`) | Compose stops the app's containers, recreates the network on the same range, and starts the same containers again. The next `up` changes nothing. |
| The same, with a container from outside the project attached to the network, as Your Space's Caddy is | Compose stops the app's containers, then can't remove the network and leaves the app stopped. |
| A range already used by another network | Docker refuses it as overlapping. |
| CoreDNS sharing `ys-egress`'s network (`network_mode: service:`) | It works, but recreating `ys-egress` alone leaves it answering on a network that's gone. |
| CoreDNS with every capability dropped | It can't start. The image's binary needs `NET_BIND_SERVICE` in the bounding set. |
| An inline Compose config in a `read_only` service | Compose refuses it, so the responder's root stays writable. CoreDNS writes nothing. |
| CoreDNS's `view` plugin with `expr name() in ['a.example.com.', …]` | It matches exact names only. Double quotes in the expression break the Corefile, and single quotes work. |
| A fixed address for the responder on a network whose range Docker picked | It worked with `docker run --ip`, and the draft recorded that Compose needed the range in the file. The checks above, on Engine 29.6.2, found that Compose starts the service without the range in the file. The earlier result was not reproduced, and how that check differed is not known. |

Docker forwards from an internal network to a DNS server inside it since Engine 26.1.3
([moby#47832](https://github.com/moby/moby/pull/47832)). No check ran on a Mac engine, and the build
runs the end-to-end check there once before the change is released (FR-012). The other option of
decision 3 was not run on Engine 28.3.3 here.

CI's engines matter to decision 3. GitHub's hosted Ubuntu 24.04 runners, which run the Compose and
Chromium checks on pull requests, ship Docker Engine 28.0.4 today. The engine on CircleCI's machine
image was not established.

## 1. Where the Responder Runs

Each app gets a second Your Space service, `ys-dns`, beside `ys-egress`.

- **Image.** The official CoreDNS image (`coredns/coredns`, a CNCF project, published for amd64,
  arm64 and more), run unmodified, with its digest looked up and stored with the app's images as
  Squid's is.
- **Networks.** On `app` at an address that doesn't change ([section 5](#5-an-address-that-doesnt-change)),
  and on `egress`, so it can ask the machine's resolver through Docker's resolver on that network.
  Nothing else runs on `egress` but the two Your Space services.
- **Limits.** 32 MB of memory and 0.1 CPU, user 65532 as the image sets, every capability dropped
  but `NET_BIND_SERVICE`, `no-new-privileges`, and restart `unless-stopped`.
- **Configuration.** A Corefile Your Space writes from the approved hosts, given as an inline
  Compose config, with its hash as a label so Compose recreates `ys-dns` when the hosts change. The
  Corefile is built only from names that pass `HOST`, which allows letters, digits, hyphens and
  dots, so no name can change the file's meaning.
- **Log.** With decision 2, only refused names are logged, and the log is capped with Compose
  `logging`, so a chatty app can't fill the disk. Without it, `ys-dns` logs nothing.

The owner asked about putting the responder inside `ys-egress`. That image has no DNS server, so it
would mean an image Your Space builds and maintains for both processor types, against the decision
to run Squid unmodified. A container sharing `ys-egress`'s network stopped answering in the earlier
probe when `ys-egress` was recreated alone.

## 2. Refused Lookups Become Access Requests

`ys-dns` logs each name it refuses. When the runtime reads an app's denied hosts from Squid's log,
it also reads `ys-dns`'s log with its timestamps for those names, keeps the names that pass `HOST`,
and merges both into the app's access requests, with the time and count of tries as today. A host
tried both ways is one request. Dismissing a request stops it from being asked again, as today.

An app on a machine with search domains no longer produces refused names from them, because app
services get no search domains ([section 4](#4-how-apps-use-it)).

## 3. What the Responder Answers

For an approved host, matched as exactly that name in any letter case, the responder does one of
two things.

- **A and AAAA lookups** are forwarded to the resolver Docker gives `ys-dns`, which is the machine's,
  and the answer goes back unchanged, with its CNAMEs, every address and the upstream TTL. Nothing
  is cached in `ys-dns`. Squid resolves the name again itself when the request arrives.
- **Any other type** gets an empty answer (`NOERROR` with no records), so a client's HTTPS or TXT
  lookup can't read as "no such name" and the name carries nothing else upstream.

Every other name gets `NXDOMAIN`, answered by `ys-dns` itself and never forwarded. That includes
subdomains and parents of an approved host. An app with no approved hosts gets `NXDOMAIN` at once
for every outside name, where it gets `SERVFAIL` after a wait today.

An approved name that resolves to a private address is answered as it resolves. Squid still denies
the request, as today.

The Corefile has three server blocks for the root zone, as checked above. The first uses the `view`
plugin to match address lookups of the approved names and forwards them. The second matches the
approved names for any other type and answers with an empty `template`. The third logs the name and
answers `NXDOMAIN` with a `template`.

## 4. How Apps Use It

Every app service gets three settings.

- `dns` with `ys-dns`'s address. Its `resolv.conf` keeps 127.0.0.11, so Docker still answers
  container and service names itself with their addresses on the app's network, and forwards every
  other name to `ys-dns`.
- `dns_search` set to `.`, so the machine's search domains don't reach the app or turn one lookup
  into several refused names.
- `depends_on` for `ys-dns` with `service_started`. The CoreDNS image has no shell, so it has no
  Docker healthcheck. A lookup in the moment before it listens fails, as a lookup does when any DNS
  server is briefly away, and what happens next is up to the app.

A Compose file's own `dns`, `dns_search` and `dns_opt` stay dropped, as every setting outside the
allowed list is. `ys-dns` joins the service names a Compose file may not use.

## 5. An Address That Doesn't Change

`dns` takes an address and not a name, so `ys-dns` needs the same address every time it is
recreated. Decision 3 chooses between two ways to give it one.

**Recommended. Use the range Docker picked.** `ys-dns` takes the last usable address of the app
network's range.

- **An app whose network exists** keeps it untouched. The runtime reads the range from the network
  at each apply, so nothing new is stored.
- **A new app, or one whose network is gone**, has Compose create the app's networks first, from the
  same definition the final file has, and the runtime reads the range before it writes the address
  into the file.
- **Collisions.** Docker hands out the lowest free address, so the last one is free unless the
  network is full. When Docker reports the address in use, the apply fails with a message that says
  the app's network has no free address for the lookup service, and changes nothing else.
- **Older engines.** Docker allows a fixed address on such a network from Engine 29.0.4. On an older
  engine, the runtime leaves `ys-dns` and the three settings of section 4 out, so the app runs as it
  does today, and the app's page says that looking up approved hosts needs Docker Engine 29.0.4 or
  newer. The minimum engine for Your Space itself doesn't change.
- **Why this one.** It never touches an existing network, and its cost shrinks by itself as older
  engines go away. The other option's network handling stays in Your Space for good.
- **CI.** GitHub's hosted runners ship Engine 28.0.4 today, so the end-to-end check installs Engine
  29.0.4 or newer in its job. The journeys that run on the runner's own engine then show that an app
  on an older engine still installs and runs as it does today.

**The other option. Set the range in the file.** Your Space writes the network's range into the
app's Compose file (`ipam`), limits the addresses Docker hands out to the lower half, and puts
`ys-dns` at the top. This works on Engine 28.3.3. It costs a one-time replacement of every existing
app's network. Compose stops the app to recreate the network, and can't remove the network while
Your Space's Caddy is attached, so the runtime must disconnect Caddy, replace the network, and
reconnect it. Before it stops anything it must check that the app's containers fit in the lower
half, and a new app needs a free range found before its first start. Since Docker hands out the
lowest free address, the lower half and its check may not be needed. The earlier draft specified
this path, and its probes are kept above. It needs no engine check and runs on CI's engines as they
are. It is a larger and riskier change, and it would be its own pull request in the build plan.

## 6. Apps Installed Before This Change

Adding the three settings of section 4 changes every app service's definition, so the first apply
after the change recreates the app's own containers once. That is a restart of the app and keeps its
data. Two rules make it safe.

- **Finished one-time services stay finished.** A service that ran once and finished successfully,
  and whose definition differs from the one it ran with only by what this change adds, is left out
  of `up` as it is today. The runtime compares the container's hash with the hash of the definition
  both with and without the additions. A real change to the service's own settings still runs it
  again, as today.
- **Nothing else moves.** The app's network, volumes and other Your Space services stay as they are.

Decision 4 chooses when that first apply happens. The recommendation is to leave it to the app's
next apply for any reason, and to say on the app's page until then that restarting the app turns on
lookups of its approved hosts. An update of Your Space then still leaves every app running, as
journey 002 promises. The other option adds a rule to the regular check that applies each such app
once after an update, which gives every app lookups at once and restarts every app at the update.

## 7. Approving and Removing Hosts

Unchanged for the owner. The `apply` job writes the new Corefile with the new Squid configuration.
Compose recreates `ys-egress` and `ys-dns`, at the same address, and leaves the app's own containers
running. For a few seconds outside lookups fail. Removing a host stops its requests at once and its
lookups as soon as they reach `ys-dns` again. An app that kept an earlier answer can't use it,
because the proxy refuses the host.

## 8. Everything That Knows About `ys-egress`

`ys-dns` joins it wherever Your Space names its own services. Those places are the reserved service
names refused in a Compose file, the container role (`egress`, `publish`, and now `dns`), the
services whose logs and limits the app page shows, the services `up` names when it leaves out a
finished one-time service, and removal. The role matters for more than display, because a container
without a role counts as the app itself when Your Space decides whether the app is running.

## User Scenarios

1. **A guarded fetch.** A podcast app that checks a feed's address before fetching it has the feed's
   host approved. The owner adds the feed. The app resolves the host to its public addresses,
   fetches it through the proxy, and the show appears.
2. **A new host.** An episode's download redirects to a media host that isn't approved. The app's
   lookup gets "no such name" and the download fails. The app's page shows an access request for the
   media host. The owner approves it, the app keeps running, and the next try works.
3. **Exfiltration refused.** A compromised app looks up `<data>.attacker.example`. It gets
   `NXDOMAIN`, and no DNS server outside the machine ever sees the name.
4. **Service names.** The app's API reaches its database as `db`, as before.
5. **An app installed earlier.** An app whose migration service finished long ago is restarted after
   the change. Its data stays intact, its approved hosts resolve, and the migration doesn't run
   again.
6. **Undo.** The owner removes a host. The app keeps running, and the next lookup of that host that
   reaches `ys-dns` gets "no such name". An app may reuse an answer it already has until that
   answer expires, so the proxy stays the boundary and refuses the host from the same moment.

## Requirements

- **FR-001**: Every app on Docker Engine 29.0.4 or newer runs `ys-dns` (section 1) from the CoreDNS
  image, pinned by digest like the egress image. An app installed before the change gets the digest
  looked up and stored at its next apply.
- **FR-002**: `ys-dns` answers A and AAAA lookups of each approved host, matched exactly and in any
  letter case, with the machine resolver's answer unchanged, and other types of those names with an
  empty answer.
- **FR-003**: `ys-dns` answers every other name `NXDOMAIN` without forwarding it.
- **FR-004**: Every app service resolves outside names through `ys-dns` (section 4) and still
  resolves the app's service and container names to addresses on the app's network. No app service
  gets a route out, a DNS server outside the app, or the machine's search domains.
- **FR-005**: `ys-dns` keeps one address on the app's network for as long as the network lives
  (section 5, decision 3). Giving it that address never stops or recreates an app's containers by
  itself.
- **FR-006**: Approving or removing a host changes what `ys-dns` answers in the same apply that
  changes Squid, without recreating the app's own containers. The one exception is an app installed
  before the change, whose first apply recreates them once, whatever started it (section 6).
- **FR-007**: `ys-dns` logs each name it refuses, in a capped log, and refused names that pass
  `HOST` become access requests merged with Squid's (decision 2).
- **FR-008**: Every place that names Your Space's own services includes `ys-dns` (section 8), and a
  running `ys-dns` alone never makes a stopped app count as running.
- **FR-009**: When `ys-dns` isn't running, an app's lookups of outside names fail. Nothing falls
  back to another resolver.
- **FR-010**: A one-time service that finished before the change doesn't run again because of the
  change (section 6).
- **FR-011**: The install guide's internet access paragraph says an app can look up the hosts
  approved for it and no others, and names the engine version that needs. A decision record
  supersedes the 2026-11-14 one where it says apps resolve only container names. The architecture
  overview and the DeepWiki page plan name the new service.
- **FR-012**: Tests cover the Corefile for no hosts, several hosts and mixed case, the adapted
  Compose file (`dns`, `dns_search`, `ys-dns`'s address, labels and limits), the engine too old for a
  fixed address, and refused-lookup access requests. An end-to-end check in CI, on Engine 29.0.4 or
  newer, shows that an app service resolves an approved host and a service name, gets `NXDOMAIN` for
  an unapproved one, and still can't connect directly out. The same end-to-end check runs once on a Mac engine
  before the change is released.
- **FR-013**: A test exercises an app with a finished one-time service that increments a persistent
  counter and a running service that depends on it. The counter stays at one through the first apply
  after the change and the next ordinary apply. A real change to the one-time service's command
  runs it again.
- **FR-014**: Acceptance repeats the PinePods check above on an installation built from `main` with
  no hand-set resolver. A feed on an approved host is added, an episode downloads, and an unapproved
  feed host shows up as an access request.

## Build Plan

The build is four pull requests, in this order. Each merges by itself and leaves `main` working, and
each is small enough to review in one sitting. The plan follows the recommendation for each
decision, and each entry says what changes if a decision goes the other way. The next one starts
only after the one before it has merged.

### 1. Apps look up their approved hosts

- **Goal.** An app started or applied on Docker Engine 29.0.4 or newer resolves its approved hosts
  and nothing else. This is the behaviour of sections 1 and 3 to 8, without the refusal log and
  access requests of section 2.
- **Includes.** The Corefile written from the approved hosts. The `ys-dns` service in the adapted
  file with its image pin, limits, address and config label. The three settings on every app
  service. The network created before the address is read. The older engine, where the app runs as
  today. The `dns` role in the runtime, the server and the web client, so the lookup service shows
  in the app page's Advanced list and never counts as the app running. The reserved service name.
  The rule that keeps finished one-time services finished. The install guide paragraph, the decision
  record, the architecture overview and the DeepWiki page plan.
- **Size.** This is the largest of the four. The role and the one-time service rule can't move to a
  later pull request, because without the role a running `ys-dns` makes a stopped app count as
  running, and without the rule the first apply runs finished migrations again.
- **Leaves for later.** Reading refused lookups (pull request 2). Any new text on the app's page
  (pull request 3). The Mac engine run and the PinePods acceptance (pull request 4).
- **Existing and new apps.** A new app gets lookups at install. An existing app is untouched until
  its next apply, which restarts its containers once and leaves its finished one-time services
  alone. On an older engine both run exactly as today.
- **Verified by.** Unit tests for the Corefile and the adapted file, the one-time service test of
  FR-013, and the end-to-end check of FR-012 in a CI job that installs Engine 29.0.4 or newer. The
  existing journeys on the runner's own, older engine show that apps there run as today.
- **Depends on.** This specification, with decisions 1, 3 and 4 settled.
- **If a decision goes the other way.** With decision 3's other option, this pull request sets the
  range in the file for new apps only and needs no engine check, and a second pull request right
  after it carries the one-time network replacement for existing apps with its Caddy handling. With decision
  4's other option, the once-per-app apply after an update is added in pull request 3.

### 2. Refused lookups become access requests

- **Goal.** A host the app only looked up shows on the app's page as an access request, the same as
  a host the proxy refused.
- **Includes.** The refusal log line and the log cap on `ys-dns`. Reading that log beside Squid's
  in the runtime's denials. Merging both in the server, so a host tried both ways is one request.
  The sentence in the install guide.
- **Leaves for later.** Nothing of this journey. Approving a host with its subdomains is other
  work.
- **Existing and new apps.** `ys-dns` is recreated once at the app's next apply, because its
  Corefile gains the log line. The app's own containers keep running.
- **Verified by.** Unit tests for parsing and merging, and an end-to-end check that a lookup of an
  unapproved host appears as a request and that approving it makes the lookup answer.
- **Depends on.** Pull request 1. Dropped if decision 2 is no.

### 3. Tell the owner when an app isn't using lookups yet

- **Goal.** The owner of an app that can't look up its approved hosts yet can see why and what to
  do.
- **Includes.** Whether an app's containers have the lookup service, reported by the runtime. One
  line in the app's internet access section, either that restarting the app turns lookups on or
  that lookups need Docker Engine 29.0.4 or newer. The same note in `your-space engine check`.
- **Leaves for later.** Nothing of this journey.
- **Existing and new apps.** No app's containers change.
- **Verified by.** Server and web tests for both states, and a browser journey that installs an
  app, sees no note, and sees the note for an app without the service.
- **Depends on.** Pull request 1.

### 4. Acceptance on a real app and a second engine

- **Goal.** The journey is shown to work where it was needed, and the records say so.
- **Includes.** The PinePods acceptance of FR-014 on an installation built from `main`. The
  end-to-end check of FR-012 run once on a Mac engine. Any fix those runs turn up that belongs to
  this journey. The roadmap entry checked off with its evidence, this specification's status, and
  the release guide's check for the journey.
- **Leaves for later.** A published PinePods kit, which belongs to whoever maintains kits.
- **Existing and new apps.** No change beyond any fix.
- **Verified by.** The recorded runs themselves, with the commands and results in the pull request.
- **Depends on.** Pull requests 1 to 3.

## Sources

- This repository at `302986a`, in `runtime/src/adapter.ts` (`adapt()`, `egressConfig()`),
  `runtime/src/apps.ts` (image lookup, `up`, `finishedOnce()`, denied hosts) and
  `server/src/apps/service.ts` (`HOST`, `approve()`, `removeOutbound()`, `reconcile()`), and the
  2026-11-14 app network decisions in `docs/architecture/decisions.md`.
- PinePods 0.9.2, commit `caed39613b6218161c9d11966aa63a1a94f63750`. Its address guard is
  https://github.com/madeofpendletonwool/PinePods/blob/0.9.2/rust-api/src/services/url_guard.rs and
  its Compose file is
  https://github.com/madeofpendletonwool/PinePods/blob/0.9.2/deployment/docker/compose-files/docker-compose-postgres/docker-compose.yml
- Docker Engine 26.1 release notes, on forwarding to a DNS server inside an internal network, at
  https://docs.docker.com/engine/release-notes/26.1/ and https://github.com/moby/moby/pull/47832
- Docker Engine 29 release notes, on a fixed address on a network with no configured subnet
  (29.0.4), at https://docs.docker.com/engine/release-notes/29/ and
  https://github.com/moby/moby/pull/51583
- GitHub's Ubuntu 24.04 runner image, which lists Docker Server 28.0.4, at
  https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md
- The CVE-2024-29018 fix that stopped forwarding out of internal networks, at
  https://docs.docker.com/engine/release-notes/26.0/
- CoreDNS plugins used. They are `view` (https://coredns.io/plugins/view/), `forward`
  (https://coredns.io/plugins/forward/), `template` (https://coredns.io/plugins/template/) and `log`
  (https://coredns.io/plugins/log/).
