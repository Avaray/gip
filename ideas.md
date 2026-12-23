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
