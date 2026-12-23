# AGENTS.md

Instructions for AI coding agents working in this repository. Human docs live in `README.md`; the machine-readable summary is `llms.txt`.

## Project

`gip` is a zero-runtime-dependency ESM package and CLI that retrieves the public IPv4/IPv6 address by querying many "IP echo" services in parallel and requiring `ensure` agreeing answers.

## Layout

- `src/module.mjs` — the API. Default export `gip(options)`; also named-export `services`.
- `src/cli.mjs` — CLI (also the npm `bin`). Shell polyglot shebang picks Node, then Bun, then Deno (`deno run --allow-net`).
- `src/services.mjs` — built-in IPv4/IPv6 HTTP service URL lists, kept sorted, no duplicates. Non-HTTP built-in sources (OpenDNS DNS echo, Google STUN, local IPv6) are constructed in `module.mjs` and ride along with these lists.
- `src/ip-regex.mjs` — shared IPv4/IPv6 validators used by the module and diagnostics.
- `src/module.d.ts` — TypeScript types; `Options` and `services` are exported.
- `scripts/smoke.mjs` — loopback smoke test runnable under Node and Deno in CI.
- `scripts/test-services.mjs` — diagnostics against the _real_ service lists. Default mode uses a curl User-Agent; `--ua-matrix` sweeps six representative agents.
- `tests/gip.test.js` / `tests/cli.test.js` — Bun tests with a local mock server (offline-safe).
- `tests/gip.integration.test.js` — real-network tests. Manual only; skipped when `CI` is set.

## Commands

- Unit + CLI tests: `npm test` (Bun; not runnable under plain Node because the tests import `bun:test`).
- Node smoke: `node scripts/smoke.mjs`
- Deno smoke: `deno run --allow-net scripts/smoke.mjs`
- Service health (needs internet, hits every listed service): `npm run test:services`
- UA sweep (hits every service 6 times — run manually and rarely; can trigger rate limits): `npm run test:services -- --ua-matrix`
- Integration tests (need internet and, for IPv6 cases, a machine with public IPv6): `bun test tests/gip.integration.test.js`

## Invariants — do not break

- **Zero runtime dependencies.** Dev-only tooling is fine, but anything imported by `module.mjs`/`cli.mjs` at runtime must be added to the `files` whitelist in `package.json`.
- **Services must return a bare IP** as plain text (optional trailing newline). No JSON, HTML wrappers, prefixed (`IP:1.2.3.4`), or CSV formats — the module validates the whole trimmed body against anchored regexes. Verify candidates with forced-family requests (`curl -4` / `curl -6`) from real IPv4 and IPv6 networks before adding; insert sorted, no duplicates.
- **The module sends no User-Agent header.** Some services answer unknown/custom agents with full HTML pages instead of a bare IP. The diagnostics script deliberately uses a curl UA, so its pass counts overstate the module's effective pool — one matrix run measured 71/73 (curl) vs 62/73 (none) on IPv4. Do not flip this on a single run: services also have rate limits and downtime, which look like UA effects.
- **Family forcing is load-bearing:** `type: "ipv4"/"ipv6"` passes `family: 4/6` to `node:http(s)`; `automatic` tags built-in entries per list. Custom services use family 0 in automatic mode.
- **Do not pass an AbortSignal into `http.get`** — Bun silently hangs on it. Aborting is manual in `fetchIP`.
- Responses are capped (128 chars) and redirects followed (max 5). Keep both.
- Errors are structured: `error.code` is one of `ERR_GIP_INVALID_ENSURE`, `ERR_GIP_INVALID_TIMEOUT`, `ERR_GIP_INVALID_TYPE`, `ERR_GIP_NO_CUSTOM_SERVICES`, `ERR_GIP_NO_SERVICES_LEFT`, `ERR_GIP_ENSURE_TOO_LARGE`, `ERR_GIP_NOT_ENOUGH`, `ERR_GIP_TIMEOUT`, `ERR_GIP_NO_VALID_IP`, with machine-readable details attached (e.g. `found`, `errors`, `timeout`). Keep messages human-readable and codes stable.
- Minimum Node is 20.10.0 because `cli.mjs` uses JSON import attributes. Deno needs `--allow-net` for any real fetch.

## Conventions

- Conventional Commits, in English (`feat:`, `fix:`, `docs:`, `ci:`, `chore:`), imperative subject.
- Do not commit, push, tag, or publish unless the user explicitly asked for it.
- Do not run `--ua-matrix` or the full service diagnostics casually — each run fires 100+ requests at third-party services and can get the local IP rate-limited.
- Publishing is automated by `.github/workflows/publish.yml` on push to `main` when the `package.json` version is new; the publish job gates on Bun tests plus Node/Deno smoke tests and verifies the published tarball afterwards. Do not bump versions by hand outside that flow.
