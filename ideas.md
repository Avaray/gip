# Ideas

Future plans that are not implemented yet. Kept here so they are not lost.

## Periodic built-in service health checks

Run the built-in service lists through a diagnostics pass on a recurring
schedule (for example weekly) to spot services that stopped responding,
started answering garbage, or got chronic rate-limiting, so dead entries can
be pruned before users trip over them.

Status: idea only. The maintainer has a separate concept for how this should
work; revisit and design it later instead of building the obvious
scheduled-workflow version.

## TODO: verify A3 (CGNAT detection) against a responding UPnP router

`detectCgnat` currently has test coverage only for the unavailable path: no
router in the development/test environments answered SSDP (neither
multicast nor unicast), and no known UPnP description endpoints responded.

To finish the verification:

- [ ] Run the detailed probe on a LAN whose router has UPnP/IGD enabled and
      confirm `cgnat.routerIp` is filled in and `kind` classifies correctly.
- [ ] Cover the `cgnat` and `private` classifications too, not only
      `public` (CGNAT networks report a routerIp in 100.64.0.0/10).
- [ ] Alternative without hardware: a fake UPnP device (SSDP responder plus
      description XML plus a SOAP `GetExternalIPAddress` endpoint) returning
      scripted WAN addresses for each classification.
