# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.4.1] - 2026-12-23

### Fixed

- CLI now exits immediately after printing a successful result even when a source sits in retry backoff; the backoff timer wakes up on abort instead of keeping the process alive.

## [4.4.0] - 2026-12-23

### Added

- DNS echo (OpenDNS), STUN and local-interface IPv6 sources vote alongside the HTTP echo services.
- Detailed results (`detailed`, `collectAll`) in the module and `--diagnose` / `--both` modes in the CLI.
- `concurrency`, `retries` and `signal` options (with `--concurrency` and `--retries` CLI flags).
- Persistent disk cache (`cache`, `cacheTtl`; `--cache`, `--cache-file`, `--cache-ttl`) used as a fallback when every source fails.
- CGNAT detection via the router's UPnP WAN address (`detectCgnat`, `--detect-cgnat`).
- Shell completion scripts via `--completion <bash|zsh|fish>`.

### Changed

- The changelog shipped in the NPM tarball now contains only the released version's section, without the changelog preamble.

### Fixed

- IPv6 answers are normalized to compressed canonical form, so different spellings of the same address (for example from STUN) vote together instead of splitting.

## [4.3.0] - 2026-12-22

### Added

- **CLI `--verbose` flag**: shows the technical error details behind the short plain-language failure summary.

### Changed

- CLI failures now print short plain-language explanations with a suggested remedy instead of raw connection errors; technical details remain available with `--verbose` (or `--json`).
- **NPM keywords** aligned with the GitHub repository topics.

### Fixed

- Not-enough confirmation counts in error messages are now spaced (`1.2.3.4 (62)`) and listed from most to least confirmed.

## [4.2.0] - 2026-12-22

### Added

- **`onlyCustomServices` option / `--only-custom-services` CLI flag**: use only your own services instead of merging them with the built-in lists.
- **`exclude` option / `--exclude` CLI flag**: drop services by domain (exact host or parent domain, subdomains included).
- **CLI `--help` / `-h` and `--timeout` flags**; unknown arguments now fail loudly instead of being ignored.
- **CLI `--json` output** for scripts and agents: structured success on stdout, structured errors with codes on stderr.
- **Structured module errors**: every rejection carries a stable `code` (`ERR_GIP_*`) and machine-readable details (`found`, `errors`, `timeout`, `ensure`).
- **`onError` callback** for per-service failure notifications without console output.
- **Named `services` export** exposing the built-in IPv4/IPv6 lists.
- **`AGENTS.md` and `llms.txt`** describing architecture, invariants, and test commands for AI agents.
- **Service diagnostics `--ua-matrix` mode**: `scripts/test-services.mjs` can check every service under six representative User-Agents (none, curl, gip, Chrome, Firefox, bot) and highlights services whose answer depends on the agent.
- **Expanded service lists**: 40 verified echo services added — 18 dual-stack, 19 IPv4-only, and 3 IPv6-only — including AWS `checkip.global.api.aws`.

### Fixed

- **Hang on prematurely closed responses**: a service that breaks the connection mid-body no longer leaves the promise pending forever — response errors and connection closes now settle the request.
- **Unbounded response accumulation**: oversized responses are rejected instead of being buffered without limit.
- **Redirects** from echo services are now followed (max 5).
- **`ensure` validation**: fractional, `NaN`, and non-positive counts are rejected up front instead of falsely reporting "not enough IP addresses".
- **Custom service URLs** are trimmed and scheme matching is case-insensitive (`HTTP://…` works).
- **Misleading timeout message** when every service fails fast — the underlying errors are now reported.
- **Deno CLI launcher** now passes `--allow-net`, without which the Deno branch could not reach any service.
- **Sponsor button**: moved `funding.yml` to `.github/FUNDING.yml`, where GitHub actually reads it.
- **Dead services removed** (`uc.cn` with its `IP:` prefix format, `showip.azurewebsites.net` returning HTTP 503, and IPv6 entries whose hosts have no AAAA record).

### Changed

- `automatic` mode now tags built-in IPv4/IPv6 list entries with their address family instead of deduping dual-stack domains into a single unspecified request.
- Importing the module no longer removes the host process's `warning` listeners on Node < 21.
- Minimum Node version is now 20.10.0 (required by JSON import attributes used in the CLI); `Options` is exported from the type definitions.
- **Published tarball** now includes this changelog trimmed to the released version's section.

## [4.1.0] - 2026-08-08

### Added

- **Cache Busting**: Introduced the `noCache` option (and `--no-cache` / `-n` CLI flags) to force CDNs and proxies to serve fresh responses by appending a `_=<timestamp>` parameter to outgoing requests.

## [4.0.0] - 2026-07-30

This major release focuses on true zero-dependency architecture, improved reliability of IPv4/IPv6 resolution, and overall stability improvements across all JavaScript runtimes (Node.js, Bun, Deno).

### Added

- **Native TypeScript / JSDoc Docs**: Added detailed JSDoc comments to `module.d.ts`, bringing rich IntelliSense and hover-documentation for TypeScript users directly in their IDE.
- **Service Diagnostics Script**: Introduced a standalone `test-services.mjs` utility script to check the health of all built-in IPv4 and IPv6 services. You can run it via `npm run test:services`.
- **NPM Package Optimization**: Added `files` and `exports` fields to `package.json` to strictly expose the ES modules and type definitions, while completely excluding development tools and tests from the published package.

### Changed

- **Replaced `fetch` with `node:http/https`**: Completely removed reliance on the global `fetch` API. The engine now uses Node's native HTTP modules. This ensures absolute zero dependencies and fixes severe bugs where `fetch` would ignore forced DNS families in some runtimes.
- **Strict DNS Family Enforcement**: The `ipv4` and `ipv6` options now strictly enforce `family: 4` or `family: 6` at the socket level. You are mathematically guaranteed to get the correct IP protocol, even if the target service is dual-stack.
- **Case-Insensitive CLI & API**: The `type` argument is now fully case-insensitive (e.g., `IPv6`, `IPV4`, `AuToMaTiC` are gracefully supported).
- **Reduced Flakiness**: The default `ensure` validation count in the integration tests was adjusted to better tolerate external service rate limits (HTTP 429).
- **Curated Service Lists**: Audited and relocated dual-stack domains into their appropriate lists to prevent "wrong format" noise and speed up overall resolution times.

### Fixed

- **Silent Hangs in Bun**: Implemented manual `abort` signal listeners and socket destruction to fix critical bugs where Bun would hang indefinitely on timed-out requests.
- **Stack Trace Pollution**: Handled unhandled promise rejections and connection errors. The library now elegantly traps errors (like HTTP 503 or 429) without crashing the console with massive, noisy stack traces.
