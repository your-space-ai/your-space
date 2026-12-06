# Feature Specification: Approved Host Lookups

**Status**: Implemented

**Feature Branch**: `020-approved-host-lookups`

**Created**: 2026-11-27. Revised 2026-11-30 against a real app and the current `main`, and again the
same day for the owner's decision on the resolver's address.

**Delivery notes**: Built on 2026-11-30 in four pull requests, with the acceptance on a real app done and
one check outstanding, which is the end-to-end check on a Mac engine. The direction is agreed. Each app gets a small DNS responder of its own, driven
by the app's approved hosts, that answers those names and refuses every other name without
forwarding it. The owner decided decision 3 on 2026-11-30 and confirmed decisions 1, 2 and 4 on
2026-12-01, and the [build plan](#build-plan) follows them.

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
  restarted or changed, and its page says so until then (decision 4). That first time restarts the
  app's containers once and keeps its data. A published app gets lookups sooner, and restarts once,
  at the first update of Your Space onto a build that has lookups, because the update applies it to
  renew its Caddy ([section 6](#6-apps-installed-before-this-change)).
- **Every supported engine.** Lookups work the same on every Docker Engine and Compose version Your
  Space supports. There is no setting for the owner unless the address range Your Space uses for
  lookups collides with the machine's own DNS server, which
  [section 5](#5-an-address-that-doesnt-change) covers.

## Decisions

| # | Question | Answer | State |
| --- | --- | --- | --- |
| 1 | Where does the responder run? | In a container of its own, `ys-dns`, beside `ys-egress`, from the official CoreDNS image run unmodified. The other options are an `ys-egress` image that Your Space builds with a DNS server added, and a container that shares `ys-egress`'s network. See [section 1](#1-where-the-responder-runs). | Confirmed by the owner, 2026-12-01. |
| 2 | Does a refused lookup become an access request? | Yes, merged with the proxy's refusals. In the real app checked here, an unapproved feed host was refused at the lookup and never reached the proxy, so without this the owner would never be shown the host to approve. See [section 2](#2-refused-lookups-become-access-requests). | Confirmed by the owner, 2026-12-01. |
| 3 | How does the responder get an address that doesn't change? | Each app gets a second sealed network whose address range Your Space sets in the app's Compose file. `ys-dns` sits on it at a fixed address, and every app service joins it. The app's existing network is left exactly as it is. Two alternatives were considered and set aside, which are a fixed address inside the range Docker picked for the existing network (option A) and setting the range on the existing network (option B). See [section 5](#5-an-address-that-doesnt-change). | Decided by the owner, 2026-11-30, after the [spike](#the-second-network-on-three-engines-2026-11-30). |
| 4 | When do apps installed before this change get lookups? | At the app's next apply for any reason, such as a restart, a settings change or a host approval. That apply restarts the app's own containers once. The other option applies every app once after an update of Your Space, which restarts every app at the update. See [section 6](#6-apps-installed-before-this-change). | Confirmed by the owner, 2026-12-01. |

## What Exists Today

Checked against `main` at `302986a` (2026-11-30). `main` at `99eb4ee`, which the second round of checks ran on, changes none of it.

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

### An independent app on a disposable installation (2026-11-30)

A new installation of the canary build `0.1.0-alpha.1.canary.20261130.34`, which is `main` at
`302986a`, on Docker Engine 29.6.2 on Linux arm64, with synthetic accounts. The app is an independent, self-hosted app that subscribes to feeds and
downloads what they list. It runs as three services, the app itself, a database and a cache, and it
was installed with `install-app --kit -`. The kit's Compose file is the app's own Compose file at a
released version, with named volumes in place of its bind mounts and no published port. It was
served from a local stand-in for GitHub, because publishing a kit was outside this check.

The app guards its server-side fetches. Before it fetches a feed, an item or a redirect target, it
resolves the URL's host with the system resolver and refuses the URL when the lookup fails or any
address is private. Its HTTP client then fetches the URL by name through the proxy settings Your
Space gives it. This was read in the app's source at the version installed.

| Check | Result |
| --- | --- |
| Lookups inside the app's container | The app's own service names and `ys-egress` resolve. A host the kit approved and every other outside name fail with `SERVFAIL`. The same lookups inside `ys-egress` return public addresses. |
| A request through the proxy from the same container | An approved host returns 200 and an unapproved host is refused with 403, so the proxy works and only the lookup is missing. |
| Adding a public feed whose host is not approved | The app answers 400 after five seconds and says it refused the feed because it could not resolve the feed's host. The proxy's log has no line for the host, so no access request appears. |
| The same feed on a second installation with the feed's hosts approved | The same 400 with the same message, and again nothing in the proxy's log. Approving the host changes nothing for this app today. |
| The second installation with a throwaway CoreDNS 1.15.0 answering only the approved hosts, set as the app container's resolver by hand, with the three service names pinned in its hosts file by hand | The feed is added and 355 items are imported. Downloading one item follows three redirects and stores a 26 MB file. The proxy's log shows a tunnel for the feed's host and for each of the four hosts along the download. |
| A second feed on a host that is not approved, with that responder in place | The app answers 400 at once and says the host's name does not resolve. The responder's log has the refused name, and the proxy's log has no line for it. |
| A host the app fetches without looking it up first, which was not approved | The responder's log has no lookup of it. The proxy refuses it and logs it, so it becomes an access request as it does today. |
| The responder's memory while the app used it | About 10 MB. |

Three things follow. The lookup is what stops the app, and answering it is enough for feeds and
downloads to work through the proxy unchanged. A host that is only looked up reaches the responder
and never the proxy, which is the case decision 2 covers. One feed named seven hosts, which are the
feed's own, two for its pictures and four along the download's redirects, and each
is a separate approval because approvals are exact names.

The hand-set resolver in that check also showed why app services must keep Docker's resolver for
service names. Asked directly, a responder on both networks answered `ys-egress` with its address
on the egress network, which the app can't reach. [Section 4](#4-how-apps-use-it) avoids that. This
first run pointed the app's container at a throwaway responder by hand. The
[later run](#installed-apps-moved-to-the-second-network-2026-11-30) repeats it with the design
itself.

### The second network on three engines (2026-11-30)

This is the spike for decision 3. A throwaway Compose project shaped like an app's ran inside three
disposable engines. Each had the app's sealed network with a range Docker picked, a second sealed
network with the range `10.201.7.0/27` set in the file and its lower half for Docker to hand out,
`ys-dns` on the second network at `10.201.7.30` and on a normal egress network, two app services on
both sealed networks with `dns` set to that address, and a stand-in for the proxy on the first
sealed network and the egress network. The engines were Docker Engine 28.3.3 with Compose 2.39.2
and with Compose 2.26.0, which are the supported minimums, Engine 28.0.4 with Compose 2.35.0, which
is what GitHub's hosted runners ship, and Engine 29.10.0 with Compose 5.7.1. Every row below held
on all three engines unless it names the engines it ran on. The run with Compose 2.26.0 covered
the first four rows.

| Check | Result |
| --- | --- |
| `up` with the fixed address on the network whose range the file sets | Every service starts and `ys-dns` is at `10.201.7.30`. |
| The app service's `resolv.conf` and routes | It names 127.0.0.11 and has no `search` line. The only routes are the two sealed ranges, with no default route. |
| Service names from an app service | `db` and `ys-egress` resolve to their addresses on the app's first network, and a connection to each answers. |
| Outside names from an app service | An approved name answers in either letter case with its real addresses. A subdomain of an approved name and an unapproved name get `NXDOMAIN`, and each refused name is in the responder's log. A TXT lookup of an approved name gets an empty answer. |
| A way out or to the host | A direct connection to a public address fails with "Network unreachable". Neither sealed network's bridge has an address on the host, and the host has no route for the second network's range. |
| `ys-dns` recreated alone | It comes back at the same address, the app container is kept, and lookups work again without touching the app. |
| The app service restarted (Engine 28.3.3 and 29.10.0) | Lookups work as before. |
| The engine restarted (Engine 28.3.3 and 29.10.0) | Every container comes back and `ys-dns` is at the same address. On Engine 28.3.3 another container came back at a different address on the first network, which is why the responder needs a fixed one. |
| A second `up` (Engine 28.3.3 and 29.10.0) | Nothing is created or recreated. |
| Another network on the same range | Docker refuses it as overlapping. |
| The full file applied to a running project of the earlier shape while another network holds the range (Engine 29.10.0) | Compose fails to create the second network and stops there. The running containers are the same containers, still running. |
| The second network made without the isolated gateway mode (Engine 29.10.0) | Its bridge gets an address on the host, and a container on it reaches a service the host listens on at that address. With the isolated mode the same connection fails. The second network must use the same mode as the first. |
| A sealed, isolated network on a range the host already routes (Engine 29.10.0) | Docker accepts it and adds no route, and the host keeps its connection. Docker does not check a range set in a file against the host's own routes. |

### Installed apps moved to the second network (2026-11-30)

A new installation of the canary build `0.1.0-alpha.1.canary.20261130.35`, which is `main` at
`99eb4ee`, on Docker Engine 29.6.2 on Linux arm64. The same independent app was installed as above with its
feed's hosts approved, and so was a fixture app with a one-time service that counts its runs in a
volume and a web service that waits for it. Both were installed as `main` installs apps today. The
change was then applied by hand, because no build of it exists. A script took the Compose file the
runtime had written for each app, added the second network with a `/24` range, `ys-dns` at its last
usable address and the settings of [section 4](#4-how-apps-use-it), and ran `up` with the runtime
image's own Compose v5.8.0, leaving out a finished one-time service whose container still matched
the earlier definition, as [section 6](#6-apps-installed-before-this-change) specifies.

The script's first run failed on a log setting of its own, after it had created the second network
and the new containers and before it started them. Your Space's regular check then started both
apps again in their earlier shape, which removed the unstarted containers. The script was corrected
and run again from there, and the rows below describe that run. The app's first network, Caddy's
attachment and the one-time service's counter were the same before the failed run and after the
last one.

| Check | Result |
| --- | --- |
| The apply, for both apps | Each app container is recreated once. The app's first network keeps its identity and its range, Your Space's Caddy keeps the same attachment to it and still reaches the app, and the proxy's container is not touched. |
| The one-time service | Its definition's hash changes with the additions, so Compose alone would run it again. Left out as section 6 specifies, it stays finished and its counter stays at one, through that apply and a second one. |
| A second apply | Nothing is recreated. |
| The independent app with no hand-set resolver | Service names resolve to the first network, an approved feed host resolves to its real addresses, and a direct connection out fails. The feed is added, 355 items are imported, and one item downloads as a 26 MB file through the four redirect hosts, each a tunnel in the proxy's log. |
| A feed on a host that is not approved | The app answers 400 at once and says the name does not resolve. The refused name is in the responder's log and not in the proxy's. |
| That host approved afterwards | Only the proxy and `ys-dns` are recreated, `ys-dns` keeps its address, the app's container is kept, and the feed is added. |
| The responder's memory | About 8 MB of its own. `docker stats` read up to 31 MB of the 32 MB limit, because it counts cached file pages the kernel takes back when it needs them. The responder was never restarted or killed for memory. |
| The `local` log driver with one file | Docker refuses to start the container, because that driver compresses rotated files and needs at least two. That is what stopped the script's first run. With two files it works. |

### The build's acceptance (2026-11-30)

An installation built wholly from the build's last pull request, on a private Docker Engine 28.3.3,
the minimum supported, on Linux arm64. An independent app that checks a host's address before it
fetches from the host was installed with `install-app --kit -` with its feed's hosts approved, and
Your Space applied everything itself.

| Check | Result |
| --- | --- |
| The install | The app gets its lookup network on `10.201.1.0/24` and its containers use `10.201.1.254` as their DNS server. |
| A feed on an approved host | It is added and 355 episodes are imported. |
| An episode download | It completes through the four redirect hosts, each a tunnel in the proxy's log. |
| A feed on a host that is not approved | The app answers 400 with "could not resolve host". The proxy's log has no line for the host, and the host appears as a pending access request. |
| The apps journeys in Chromium on the same engine | Fourteen of fifteen pass, with the journeys for lookups, for the note and for a finished one-time service among them. The fifteenth publishes a port of the machine, which that private engine can't show the browser, and it runs in CI. |

Earlier in the build, on a disposable installation of the canary build with the build's runtime
manager on Docker Engine 29.6.2, a fixture app and the same independent app, both installed before the change,
were applied by approving a host. Each app's containers were recreated once, its first network and
Caddy's attachment were the same before and after, and the fixture's one-time service kept its
counter at one, also after the pool was changed and the apps moved to the new pool. Each app's
new range was a network of another name, and its old network was gone once the app had started.

### What was not checked

- A Mac engine. The build had none, so the end-to-end check of FR-012 is still to run there once
  before the change is released, and the roadmap keeps that item open.
- Rootless Docker, a host firewall such as firewalld, and IPv6 on the second network.
- An app whose machine uses a DNS server inside the range of the app's second network. The
  reasoning in [section 5](#5-an-address-that-doesnt-change) says that app's lookups would fail,
  and nothing was run to show it.
- An app moved to a new pool after the owner changes the setting was not part of the spike. The
  build's first try showed that Compose v5.8.0 keeps a network whose range changed and then fails
  to place `ys-dns`, which is why section 5 gives each range a network of its own name.
- Many apps at once. Each app adds one more bridge, and no limit was looked for.
- The engine restart ran only in the disposable engines, and not on the machine with the real
  installation.
- The engine on CircleCI's machine image was not established.

### Checks for the alternatives to decision 3

These checks were made for the two alternatives before the owner's decision, and they are kept
because the comparison in section 5 rests on them.

| Check | Result |
| --- | --- |
| Option A as one throwaway project on Engine 29.6.2 with Compose v5.8.0. `docker compose create ys-egress` made the networks, and `up` then added `ys-dns` at the last usable address of the range Docker had picked | The network and the proxy's container are kept, `ys-dns` starts at that address, and lookups behave as in the tables above. |
| Option A on Docker Engine 28.3.3 with Compose 2.39.2, on a network created since the engine started | Docker refuses it with "user specified IP address is supported only when connecting to networks with user configured subnets". |
| The addresses Docker hands out on a network | The lowest free address each time, so the last usable address stays free until the network is full. |
| Option B, adding the range Docker had picked to an existing app's network in the file (2026-11-27, Engine 29.1.3, not run again) | Compose stops the app's containers, recreates the network on the same range, and starts the same containers again. |
| The same, with a container from outside the project attached to the network, as Your Space's Caddy is (2026-11-27, not run again) | Compose stops the app's containers, then can't remove the network and leaves the app stopped. |

Docker's release notes give the engine versions for option A. Engine 29.0.4 and every later release
"allow creation of a container with a specific IP address when its networks were not configured with
a specific subnet" ([moby#51583](https://github.com/moby/moby/pull/51583)). That change's description
says the refusal often didn't apply on Engine 28 and older, where the engine copied a network's
range into its configuration when it restarted. The report that change answers shows Engine 29.0.2
refusing it.

### Earlier probes of the responder (2026-11-27, Engine 29.1.3, Compose v5.8.0, not run again)

| Check | Result |
| --- | --- |
| CoreDNS sharing `ys-egress`'s network (`network_mode: service:`) | It works, but recreating `ys-egress` alone leaves it answering on a network that's gone. |
| CoreDNS with every capability dropped | It can't start. The image's binary needs `NET_BIND_SERVICE` in the bounding set. |
| An inline Compose config in a `read_only` service | Compose refuses it, so the responder's root stays writable. CoreDNS writes nothing. |
| CoreDNS's `view` plugin with `expr name() in ['a.example.com.', …]` | It matches exact names only. Double quotes in the expression break the Corefile, and single quotes work. |

Docker forwards from an internal network to a DNS server inside it since Engine 26.1.3
([moby#47832](https://github.com/moby/moby/pull/47832)).

## Prior Art

Other projects were read for how they give an infrastructure container an address that doesn't
change, and for how they pair a domain allow-list with DNS. Each link is pinned to a commit.

**Projects that reserve an address define the range themselves.** None was found that reserves an
address inside a range Docker picked.

- Home Assistant Supervisor creates its network with a range it sets, tells Docker to hand out only
  half of it, and puts its DNS plugin at a fixed address in the other half
  ([const.py](https://github.com/home-assistant/supervisor/blob/3c77d3672b6b6df1417538d77710299295a82cfa/supervisor/const.py#L66-L70),
  [network.py](https://github.com/home-assistant/supervisor/blob/3c77d3672b6b6df1417538d77710299295a82cfa/supervisor/docker/network.py#L193-L195)).
  Its containers are created with that address as their DNS server
  ([manager.py](https://github.com/home-assistant/supervisor/blob/3c77d3672b6b6df1417538d77710299295a82cfa/supervisor/docker/manager.py#L446-L449)).
- Runtipi allocates a range for each app, by scanning the ranges Docker's networks and its own apps
  already use, stores it with the app, and writes it into the app's Compose file
  ([subnet-manager.service.ts](https://github.com/runtipi/runtipi/blob/e1ca0d72c14b61261104ae5c937cd443eb27c909/packages/backend/src/modules/network/subnet-manager.service.ts#L72-L114),
  [compose.builder.ts](https://github.com/runtipi/runtipi/blob/e1ca0d72c14b61261104ae5c937cd443eb27c909/packages/backend/src/modules/docker/builders/compose.builder.ts#L219-L225)).
  It pins no address inside the range.
- Umbrel defines one network with a range and writes fixed addresses for its services
  ([docker-compose.yml](https://github.com/getumbrel/umbrel/blob/1cd9cd68ca46854fbeb5fbe02d89edba984c3fa4/packages/umbreld/source/modules/apps/legacy-compat/docker-compose.yml#L12-L21)).
  Cloudron defines one network, a part of it for Docker to hand out, and fixed addresses outside
  that part ([constants.js](https://git.cloudron.io/platform/box/-/blob/d938281376bb821dc492f58a7d29f2d252a16e3c/src/constants.js#L42)).
- Kubernetes derives the cluster DNS address from the service range the operator sets
  ([k3s server.go](https://github.com/k3s-io/k3s/blob/9b575d910f0ac0052a199f8b86e0c6ccc7c22e47/pkg/cli/server/server.go#L379-L380),
  [kubeadm constants.go](https://github.com/kubernetes/kubernetes/blob/ce9710e510979a14cdbe27f70fd695cf5a703db7/cmd/kubeadm/app/constants/constants.go#L679-L688)).

**Docker's own documents tie a fixed address to a range the user sets.** The Compose specification
says of `ipv4_address` that "the corresponding network configuration in the top-level networks
section must have an `ipam` attribute with subnet configurations covering each static address"
([spec.md](https://github.com/compose-spec/compose-spec/blob/6b3a2a93e77c30ded1aa8264307e74d1208a6eae/spec.md?plain=1#L1893-L1898)).
Docker's CLI reference says that "one way to guarantee that the IP address is available is to
specify an `--ip-range` when creating the network, and choose the static IP address(es) from outside
that range"
([network_connect.md](https://github.com/docker/cli/blob/2ca2ee70dcb304f61be9558818aa770f6b911dd4/docs/reference/commandline/network_connect.md?plain=1#L92-L97)).

**The behaviour option A leans on began as an accident.** A fixed address on a range Docker picked
worked on Engine 28 because of how the engine stored a network's range, stopped working in 29.0,
and was restored in 29.0.4 as a bug fix with a test
([moby#51583](https://github.com/moby/moby/pull/51583),
[moby#51569](https://github.com/moby/moby/issues/51569)). The pull request describes it as something
users did by inspecting or guessing the range.

**A filtering resolver is the normal companion of a domain allow-list.** Cilium enforces its domain
rules with a DNS proxy that sees every answer
([layer3.rst](https://github.com/cilium/cilium/blob/8d5f0d24e0f6b5900a77937e9bbef35f2df01b20/Documentation/security/policy/layer3.rst#L447-L463)).
StepSecurity's harden-runner puts a DNS proxy in front of a CI runner's containers. It answers
allowed names with their real addresses and refused names with an address its firewall blocks
([dnsconfig.go](https://github.com/step-security/agent/blob/7c29a9409b6586319880e44f5a3c81427fb55228/dnsconfig.go#L24-L49),
[dnsproxy.go](https://github.com/step-security/agent/blob/7c29a9409b6586319880e44f5a3c81427fb55228/dnsproxy.go#L215-L235)).
A design that leaves lookups of any name open leaves DNS itself as a way to carry data out.

**What is ours.** No project that was read uses a second network to carry the resolver. Option C
takes the common pattern, a range the platform sets with a fixed address inside it, and applies it
to a new network beside the app's existing one so that the existing one is never replaced. That
placement is this project's own variation, and the spike above is the evidence for it. Other
projects may do the same without having been found.

The projects that put the resolver at the bridge's own address on the host, such as Podman's
aardvark-dns, can't be copied here, because a network in Docker's isolated gateway mode gives the
bridge no address
([port-publishing.md](https://github.com/docker/docs/blob/5fb731be8195bac20d63f145bec4b81205e7ece7/content/manuals/engine/network/port-publishing.md?plain=1#L186-L192)).

## 1. Where the Responder Runs

Each app gets a second Your Space service, `ys-dns`, beside `ys-egress`.

- **Image.** The official CoreDNS image (`coredns/coredns`, a CNCF project, published for amd64,
  arm64 and more), run unmodified. Its version and the digest of its index are fixed in Your
  Space's code, and a release moves them. Squid's digest is looked up at install and stored with
  the app, which an app installed before this change never did for CoreDNS, so a lookup at apply
  would make every later apply of that app depend on the registry. With a fixed digest the engine
  pulls the image the first time an app needs it and has it from then on.
- **Networks.** On the app's second sealed network, `lookup`, at an address that doesn't change
  ([section 5](#5-an-address-that-doesnt-change)), and on `egress`, so it can ask the machine's
  resolver through Docker's resolver on that network. It is not on `app`. Nothing else runs on
  `egress` but the two Your Space services.
- **Limits.** 32 MB of memory and 0.1 CPU, user 65532 as the image sets, every capability dropped
  but `NET_BIND_SERVICE`, `no-new-privileges`, and restart `unless-stopped`.
- **Configuration.** A Corefile Your Space writes from the approved hosts, given as an inline
  Compose config, with its hash as a label so Compose recreates `ys-dns` when the hosts change. The
  Corefile is built only from names that pass `HOST`, which allows letters, digits, hyphens and
  dots, so no name can change the file's meaning.
- **Log.** With decision 2, only refused names are logged, and the log is capped with Compose
  `logging`, so a chatty app can't fill the disk. The `local` driver needs at least two files.
  Without decision 2, `ys-dns` logs nothing.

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

One narrow path remains and is accepted. A lookup of an approved name is forwarded as the app sent
it, so fields of the question other than the name and its type, such as EDNS options, reach the
machine's resolver. An app can't name any other host that way, and what a resolver does with those
fields is not Your Space's to control. Rebuilding each question before it is forwarded would close
it and is left as later work.

The Corefile has three server blocks for the root zone, as checked above. The first uses the `view`
plugin to match address lookups of the approved names and forwards them. The second matches the
approved names for any other type and answers with an empty `template`. The third logs the name and
answers `NXDOMAIN` with a `template`.

## 4. How Apps Use It

Every app service gets four additions.

- Membership of the `lookup` network beside `app`, because Docker sends a container's lookups to its
  DNS server from the container's own networks. It gets whatever address Docker hands it there.
- `dns` with `ys-dns`'s address. Its `resolv.conf` keeps 127.0.0.11, so Docker still answers
  container and service names itself, and forwards every other name to `ys-dns`.
- `dns_search` set to `.`, so the machine's search domains don't reach the app or turn one lookup
  into several refused names.
- `depends_on` for `ys-dns` with `service_started`. The CoreDNS image has no shell, so it has no
  Docker healthcheck. A lookup in the moment before it listens fails, as a lookup does when any DNS
  server is briefly away, and what happens next is up to the app.

Nothing else about a service's place on `app` changes. The interface keeps its alias there, Your
Space's Caddy reaches it there, and the proxy is reached there. `ys-egress` and a published app's
Caddy do not join `lookup`.

A Compose file's own `dns`, `dns_search` and `dns_opt` stay dropped, as every setting outside the
allowed list is. `ys-dns` joins the service names a Compose file may not use, and `lookup` is a
network name of Your Space's own.

## 5. An Address That Doesn't Change

`dns` takes an address and not a name, so `ys-dns` needs the same address every time it is
recreated, and after the engine restarts. The owner decided how on 2026-11-30.

### The decision. A second sealed network with a range Your Space sets

Each app's Compose project gets a second network, `lookup`, beside `app`.

- **Sealed like the first.** It is `internal` and in Docker's isolated gateway mode, exactly as
  `app` is. Without that mode its bridge gets an address on the host and an app could reach
  services the host listens on, as the spike showed.
- **Its range is in the file.** Your Space writes the range into the app's Compose file with `ipam`,
  which is what the Compose specification asks for with a fixed address.
- **A fixed address at the top.** `ys-dns` takes the last usable address of the range. Docker hands
  out only the lower half to the app's services (`ip_range`), so no container can take the
  responder's address first. Home Assistant Supervisor reserves half of its network the same way.
- **The existing network is not touched.** `app` keeps the range Docker picked, its containers'
  aliases and Your Space's Caddy. Nothing detaches, replaces or re-creates it.

### Planning the ranges

The owner decided the second network, and confirmed the numbers and rules below on 2026-12-01.

- **The pool.** Your Space takes ranges from `10.201.0.0/16` by default. An installation setting,
  `YS_LOOKUP_POOL`, names another pool for an owner whose machine already uses that one.
- **The size.** Each app gets a `/24`. The lower `/25` is Docker's to hand out, which gives more
  than a hundred addresses for the app's containers, and `ys-dns` is at the last usable address,
  such as `10.201.7.254`. One size for every app keeps the allocation simple, and the default pool holds
  256 apps. Every container of the app needs an address there, so a small range would turn away
  apps with many services.
- **An app whose `lookup` network exists** keeps its range while that range lies inside the pool.
  The runtime reads it from the network at each apply, so nothing new is stored and the file never
  asks Compose to change the network.
- **After the owner changes the pool,** an app whose range lies outside the new pool gets a new
  range from it at its next apply. The network's name carries its range, so the new range is a
  network of another name beside the old one. Compose creates it before it moves any of the app's
  own containers, they move to it and restart once, and the runtime removes the old network only
  after a start has succeeded. A move that Docker refuses, as when a network made outside Your Space
  took the range first, fails before any of the app's own containers is touched. A start that fails
  later is like any failed start today. Compose may already have recreated some containers on the
  new network, the app shows as failed, and both networks exist. The next apply keeps the network
  whose range lies in the pool, finishes the move, and removes the other one, and every successful
  apply removes a lookup network the app no longer uses. The server runs one job for an app at a
  time and refuses a second while the first is busy, so that removal never runs beside another
  apply of the same app. The runtime knows an app's lookup network
  by the labels Compose and Your Space put on it, and never by its name. Restarting the app is the
  whole recovery for an owner who had to change the pool.
- **Two applies at once.** The runtime chooses ranges one at a time, and a range it chose counts as
  taken until that apply ends, so two apps of one installation never choose the same range. Docker
  learns of a range only when Compose creates the network, seconds after the choice, so without
  this rule apps that start together all read the same networks and choose the same range. That
  happened on 2026-12-06, when an update renewed eight published apps together and four of them
  failed. Trying again after Docker's refusal didn't fix it, because the apps that lost chose
  together again.
- **A network made outside Your Space on the chosen range.** Docker refuses the app's network, and
  the runtime takes the next free range and tries again, a few times at most. Compose works on
  networks and containers at once, so by then it may have stopped the app's Caddy and created its
  replacement without starting it (seen with Compose 5.8.0), and the next `up` leaves that
  replacement unstarted. The runtime therefore removes a replacement that was never started before
  each `up`. The app's own containers are not touched, because they wait for the network.
- **No free range.** The apply fails before it changes anything, and its message says that Your
  Space found no free address range for the app's lookups and names the setting that chooses
  another pool.
- **Too many containers.** An app with more containers than the lower half holds is refused before
  anything changes, with a message that says so.

### The machine's own networks

The runtime has no network and can't see the machine's routes, so it does not detect a pool that
overlaps the owner's LAN or VPN. That overlap is mostly harmless, for three reasons the spike
checked. The network puts no address and no route on the host, so the host's own traffic is
unaffected. Docker accepts such a range. An app has no route to the LAN or the VPN in any case.

One case does harm. `ys-dns` reaches the machine's resolver through the `egress` network. When the
machine's DNS server has an address inside an app's `lookup` range, `ys-dns` would send its
questions into the sealed network, and that app's outside lookups would fail. The proxy is not on
`lookup` and is not affected. The install guide says this. The remedy is to set another pool and
restart the app, which moves it to a range in the new pool as described above. This case, and the
move to a new pool, were reasoned and not run.

### Alternatives considered

**Option A. A fixed address inside the range Docker picked for `app`.** It adds no network and no
pool, and it leaves the existing network alone. It lost for three reasons. Docker allows it only
from Engine 29.0.4 and refused it here on 28.3.3, so Your Space would need an engine check, a mode
without lookups on older engines, a note on the app's page, and a newer engine installed in CI,
whose runners ship 28.0.4. The Compose specification says a fixed address needs a range in the
file, so nothing promises the behaviour stays. No project that was read does it, and Docker's
change that allows it restored an accident as a bug fix.

**Option B. Set the range on the existing `app` network.** It works on every supported engine and
is the pattern Home Assistant Supervisor and others use for a network they create. It lost because
the network already exists for every installed app. Compose replaces a network whose range changes,
which stops the app, and it can't remove a network while Your Space's Caddy is attached, so the
runtime would have to detach Caddy, replace the network and attach it again, and an apply that
failed in between would leave the app unreachable. That is the riskiest step any option has.

**What option C costs.** It is stated plainly so the trade is on record.

- One more network, and so one more bridge on the machine, for each app.
- Every app container has two network interfaces. `app` is the first. An app that picks an address
  of its own to announce to its other services could pick the one on `lookup`, which those services
  can also reach.
- Your Space owns a pool of ranges for good, and the pool can overlap an owner's network in the one
  harmful way described above. Option A had no pool.
- An app's containers are recreated once at its next apply. Options A and B cost the same.
- It is this project's own variation. The pattern of a range the platform sets with a fixed address
  in it is common, and carrying the resolver on a second network was not found elsewhere.

## 6. Apps Installed Before This Change

The additions of section 4 change every app service's definition, so the first apply after the
change creates the `lookup` network and recreates the app's own containers once. That is a restart
of the app and keeps its data. Two rules make it safe, and the spike checked both on installed
apps.

- **Finished one-time services stay finished.** A service that ran once and finished successfully,
  and whose definition differs from the one it ran with only by what this change adds, is left out
  of `up` as it is today. That holds for the first apply after the change, and it holds later when
  the additions themselves change, as the responder's address does when the owner changes the
  pool. The runtime therefore judges a one-time service by its definition without the additions. It
  labels each one-time service's container with a hash of that definition, and compares the label
  at the next apply. A container from before the change was made from the file without the
  additions, so for it the runtime compares Compose's own hash with the hash of that file. A
  service is unchanged when either comparison holds, so a label of the same name that an app's own
  file had set can't make a finished service run again. A real change to the service's own settings
  still runs it again, as today. This rule is about an app that is running, as today's rule is. A
  stopped app that is started runs its one-time services again, which this change leaves as it is,
  because a service that was stopped with the app can't be told from one that finished.
- **Nothing else moves.** The app's `app` network keeps its identity and its range, Your Space's
  Caddy stays attached to it, and the proxy's container and the app's volumes stay as they are.

Decision 4 chooses when that first apply happens. The recommendation is to leave it to the app's
next apply for any reason, and to say on the app's page until then that restarting the app turns on
lookups of its approved hosts. An update of Your Space then still leaves every app that isn't
published running, as journey 002 promises. The other option adds a rule to the regular check that applies each such app
once after an update, which gives every app lookups at once and restarts every app at the update.

A published app is the exception, which this specification missed and the update of 2026-12-06
showed. The regular check applies a published app after every update of Your Space, to renew its
Caddy (journey 002), and an apply is what adds lookups. The first update onto a build with lookups
therefore restarts every published app once, as the other option of decision 4 would have. Measured
on Engine 29.6.2 with Compose 5.8.0, that apply recreates the app's own containers and its Caddy and
keeps `ys-egress`, a later update recreates only the app's Caddy, which closes its port briefly,
and an apply that changes nothing recreates nothing. A later update restarts an app's own
containers only if the new build changes what Your Space writes into the app's file for them. An
app that isn't published is applied by no update.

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
finished one-time service, and removal. Removing an app removes its `lookup` network with its other
networks, which frees the range. The role matters for more than display, because a container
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

- **FR-001**: Every app, on every supported Docker Engine and Compose version, runs `ys-dns`
  (section 1) from the CoreDNS image, at a version and digest fixed in Your Space's code, so an
  apply of an installed app needs the image's registry only until the engine has the image.
- **FR-002**: `ys-dns` answers A and AAAA lookups of each approved host, matched exactly and in any
  letter case, with the machine resolver's answer unchanged, and other types of those names with an
  empty answer.
- **FR-003**: `ys-dns` answers every other name `NXDOMAIN` without forwarding it.
- **FR-004**: Every app service resolves outside names through `ys-dns` (section 4) and still
  resolves the app's service and container names to addresses it can reach. No app service gets a
  route out or to the host, a DNS server outside the app, or the machine's search domains.
- **FR-005**: Each app has a second sealed network, in the same gateway mode as the first, whose
  range Your Space sets in the file. `ys-dns` keeps the last usable address of that range through
  its own recreation, an app restart and an engine restart (section 5, decision 3). The app's first
  network is never replaced, and Your Space's Caddy is never detached from it, to make this work.
- **FR-006**: Approving or removing a host changes what `ys-dns` answers in the same apply that
  changes Squid, without recreating the app's own containers. There are two exceptions, and in each
  the apply recreates them once, whatever started it. One is the first apply of an app installed
  before the change (section 6). The other is the first apply after the owner changed the pool, for
  an app whose range lies outside the new pool (section 5).
- **FR-007**: `ys-dns` logs each name it refuses, in a capped log, and refused names that pass
  `HOST` become access requests merged with Squid's (decision 2).
- **FR-008**: Every place that names Your Space's own services includes `ys-dns` (section 8), and a
  running `ys-dns` alone never makes a stopped app count as running.
- **FR-009**: When `ys-dns` isn't running, an app's lookups of outside names fail. Nothing falls
  back to another resolver.
- **FR-010**: A one-time service that finished before the change doesn't run again because of the
  change (section 6).
- **FR-011**: The install guide's internet access paragraph says an app can look up the hosts
  approved for it and no others, and names the pool setting and the one case that needs it. The
  decision record's entry is updated from decided to built, and it supersedes the 2026-11-14 one
  where it says apps resolve only container names. The architecture
  overview and the DeepWiki page plan name the new service.
- **FR-012**: Tests cover the Corefile for no hosts, several hosts and mixed case, the adapted
  Compose file (the `lookup` network and its range, `dns`, `dns_search`, `ys-dns`'s address, labels
  and limits), the choice of a range beside taken ones, no free range, too many containers, and
  refused-lookup access requests. An end-to-end check in CI, on the engines CI already has, shows
  that an app service resolves an approved host and a service name, gets `NXDOMAIN` for an
  unapproved one, and still can't connect directly out. The same end-to-end check runs once on a Mac engine
  before the change is released.
- **FR-013**: A test exercises an app from before the change, with a finished one-time service that
  increments a persistent counter and a running service that depends on it. The counter stays at one
  through the first apply after the change, the next ordinary apply, and an apply after the pool
  changed. The app's first network and Caddy's attachment to it are the same before and after. A real change to the one-time service's command
  runs it again.
- **FR-014**: Acceptance repeats the check with an independent app above on an installation built from `main`, with
  the change applied by Your Space itself and not by hand. A feed on an approved host is added, an item downloads, and an unapproved
  feed host shows up as an access request.
- **FR-015**: The range comes from a pool the owner can change, overlaps no range of any network
  Docker has, and is kept for as long as the network lives and the range lies inside the pool. After
  the pool changes, an app's next apply moves it to a range in the new pool, and a test covers that
  move. When no range is free, or the app has
  more containers than the range gives it, the apply fails before it changes anything and says why
  (section 5).
- **FR-016**: The code that writes the second network and the fixed address carries a comment, in
  plain complete sentences, that says what it does and why this approach was chosen over a fixed
  address in the range Docker picked and over replacing the app's existing network. The comment
  points to [Approved host lookups](../../docs/architecture/decisions.md#approved-host-lookups) in
  the decision record. The code that picks the range carries a comment that says where the pool and
  the size come from and what happens when no range is free.

## Build Plan

The build is four pull requests, in this order. Each merges by itself and leaves `main` working, and
each is meant to be reviewed in one sitting. The plan follows decision 3 as decided and the
recommendation for decisions 1, 2 and 4, and each entry says what changes if one of those three goes
the other way. The next one starts only after the one before it has merged.

### 1. Apps look up their approved hosts

- **Goal.** An app started or applied resolves its approved hosts and nothing else, on every
  supported engine. This is the behaviour of sections 1 and 3 to 8, without the refusal log and
  access requests of section 2.
- **Includes.** The Corefile written from the approved hosts. The `lookup` network in the adapted
  file, sealed like `app`, with its range. The choice of that range from the pool, the pool setting,
  and the two refusals when no range is free or the app has too many containers. The `ys-dns`
  service with its image pin, limits, fixed address and config label. The four additions on every
  app service. The `dns` role in the runtime, the server and the web client, so the lookup service
  shows in the app page's Advanced list and never counts as the app running. The reserved service
  name. The rule that keeps finished one-time services finished. The comments FR-016 asks for. The
  install guide paragraph, the decision record's entry, the architecture overview and the DeepWiki
  page plan.
- **Size.** This is the largest of the four, and it can't be cut further without leaving `main`
  half-wired. The range is needed before the network can be written. Without the role, a running
  `ys-dns` makes a stopped app count as running. Without the one-time service rule, the first apply
  runs finished migrations again. Its commits follow that order, so a reviewer can read the range
  choice, the adapted file, and the rule one after another.
- **Leaves for later.** Reading refused lookups (pull request 2). Any new text on the app's page
  (pull request 3). The Mac engine run and the acceptance with an independent app (pull request 4).
- **Existing and new apps.** A new app gets lookups at install. An existing app is untouched until
  its next apply, which adds its second network, restarts its containers once and leaves its
  finished one-time services, its first network and Caddy's attachment alone.
- **Verified by.** Unit tests for the Corefile, the adapted file and the range choice, the test of
  FR-013, and the end-to-end check of FR-012 on CI's own engines, with no engine installed for it.
- **Depends on.** This specification, with decisions 1 and 4 confirmed.
- **If a decision goes the other way.** With decision 4's other option, the once-per-app apply after
  an update is added in pull request 3.

### 2. Refused lookups become access requests

- **Goal.** A host the app only looked up shows on the app's page as an access request, the same as
  a host the proxy refused.
- **Includes.** The refusal log line and the log cap on `ys-dns`. Reading that log beside Squid's
  in the runtime's denials. Merging both in the server, so a host tried both ways is one request.
  The sentence in the install guide.
- **Leaves for later.** Nothing of this journey. Approving a host with its subdomains is other
  work.
- **Existing and new apps.** `ys-dns` is recreated once at the app's next apply, because its
  Corefile gains the log line. It keeps its address, and the app's own containers keep running.
- **Verified by.** Unit tests for parsing and merging, and an end-to-end check that a lookup of an
  unapproved host appears as a request and that approving it makes the lookup answer.
- **Depends on.** Pull request 1. Dropped if decision 2 is no.

### 3. Tell the owner when an app isn't using lookups yet

- **Goal.** The owner of an app installed before the change can see that it doesn't look up its
  approved hosts yet, and what to do.
- **Includes.** Whether an app's containers have the lookup service, reported by the runtime and
  passed on by the server. One line in the app's internet access section that says restarting the
  app turns lookups on, with the restart beside it. The line goes away once the app has been
  applied.
- **Size.** This is the smallest of the four. It stays apart from pull request 1 because it is the
  only one that changes what the owner reads, and it depends on decision 4.
- **Leaves for later.** Nothing of this journey.
- **Existing and new apps.** No app's containers change.
- **Verified by.** Server and web tests for both states, and a browser journey that installs an
  app, sees no note, and sees the note for an app without the service.
- **Depends on.** Pull request 1. With decision 4's other option it carries the once-per-app apply
  after an update, and the note covers only the time until that apply has run.

### 4. Acceptance on a real app and a second engine

- **Goal.** The journey is shown to work where it was needed, and the records say so.
- **Includes.** The acceptance of FR-014 on an installation built from `main`. The
  end-to-end check of FR-012 run once on a Mac engine. Any fix those runs turn up that belongs to
  this journey. The roadmap entry checked off with its evidence, this specification's status, and
  the release guide's check for the journey.
- **Leaves for later.** A published kit for the app used, which belongs to whoever maintains kits.
- **Existing and new apps.** No change beyond any fix.
- **Verified by.** The recorded runs themselves, with the commands and results in the pull request.
- **Depends on.** Pull requests 1 to 3.

## Sources

- This repository at `302986a`, in `runtime/src/adapter.ts` (`adapt()`, `egressConfig()`),
  `runtime/src/apps.ts` (image lookup, `up`, `finishedOnce()`, denied hosts) and
  `server/src/apps/service.ts` (`HOST`, `approve()`, `removeOutbound()`, `reconcile()`), and the
  2026-11-14 app network decisions in `docs/architecture/decisions.md`.
- The source of the independent app used in the checks, read at the version installed, for how it
  guards its fetches and for its Compose file.
- Docker Engine 26.1 release notes, on forwarding to a DNS server inside an internal network, at
  https://docs.docker.com/engine/release-notes/26.1/ and https://github.com/moby/moby/pull/47832
- The projects and documents under [Prior Art](#prior-art), each linked there at a pinned commit.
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
