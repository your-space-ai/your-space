# Chromium and Docker's networks

Chromium listens for changes to the machine's network interfaces. When one changes, it drops the
requests that are waiting for a connection and fails them with `net::ERR_NETWORK_CHANGED`. Docker
adds and removes interfaces whenever a network or a container comes or goes, which the journeys
cause all the time: every app they install, start, stop or remove. A page that was loading at that
moment lost a stylesheet, a script or the page in an app's pane, and the journey failed now and
then with nothing wrong in Your Space. Chromium has no switch for this
([issue 41465264](https://issues.chromium.org/issues/41465264)).

`no-route-netlink.c` is a small library the browser tests load into Chromium on Linux. It refuses
the socket Chromium listens on, so Chromium never hears of a change. The journeys reach Your Space
on this machine only, where an interface coming or going changes nothing for them. Firefox and
WebKit don't react this way and don't load it.

The tests' setup builds the library with the machine's C compiler (`cc`). Without one, the
journeys run as before, with the occasional failure.

## The measurement

A page with 60 scripts was loaded again and again for 4 minutes on GitHub's runners while a loop
created a Docker network, ran a container on it and removed both, about 120 times. Four runs of
each, on x86_64 and on Arm:

| | Page loads per run | Requests failed with `net::ERR_NETWORK_CHANGED` per run |
|---|---|---|
| No Docker activity (1 minute) | 235 to 263 | 0 |
| Docker activity | 1,293 to 2,749 | 11,615 to 15,093 |
| Docker activity, IPv6 off on new interfaces | 1,070 to 1,154 | 6,996 to 9,156 |
| Docker activity, IPv6 off everywhere | 1,064 to 1,153 | 7,428 to 9,269 |
| Docker activity, with this library | 947 to 1,030 | 0 |
