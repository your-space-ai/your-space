// Keeps Chromium from hearing that this machine's network interfaces changed (see README.md).
// Loaded into the browser with LD_PRELOAD, it refuses the one socket Chromium listens on for
// those changes, a route netlink socket. Chromium then carries on as if the network never changes.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <linux/netlink.h>
#include <sys/socket.h>

int socket(int domain, int type, int protocol) {
  static int (*real)(int, int, int);
  if (!real) real = dlsym(RTLD_NEXT, "socket");
  if (domain == AF_NETLINK && protocol == NETLINK_ROUTE) {
    errno = EACCES;
    return -1;
  }
  return real(domain, type, protocol);
}
