/**
 * A single failed service request, delivered to the `onError` callback.
 */
export interface ServiceFetchError {
  /** The service URL that failed, or the label of a non-HTTP source. */
  url: string;
  /** The underlying fetch error. */
  error: Error;
}

/**
 * Configuration options for the GIP module.
 */
export interface Options {
  /**
   * An array of custom "IP echo" service URLs to use for resolving the IP address.
   * By default these are merged with the built-in services; set
   * `onlyCustomServices` to use them exclusively.
   */
  services?: string[];

  /**
   * If true, only the custom `services` are used and the built-in service
   * lists are skipped. Requires at least one custom service.
   * @default false
   */
  onlyCustomServices?: boolean;

  /**
   * Service domains to exclude from the pool. An entry matches a service when
   * its host is the entry itself or a subdomain of it. Entries may be bare
   * domains (`"example.com"`), subdomain patterns (`"*.example.com"`), or
   * full URLs whose host part is used.
   */
  exclude?: string[];

  /**
   * The number of matching IP addresses required from different services before
   * returning a successful result. A higher number increases reliability but may take longer.
   * Must be a positive integer.
   * @default 3
   */
  ensure?: number;

  /**
   * Global timeout in milliseconds for the entire IP resolution process.
   * @default 10000
   */
  timeout?: number;

  /**
   * If true, errors from failed service requests will be printed to stderr.
   * @default true
   */
  verbose?: boolean;

  /**
   * Called once per failed service request with `{ url, error }`.
   * Listener exceptions are swallowed so they cannot break resolution.
   */
  onError?: (event: ServiceFetchError) => void;

  /**
   * If true, a timestamp query parameter is appended to each request to bypass caches.
   * @default false
   */
  noCache?: boolean;

  /**
   * The type of IP address to retrieve.
   * - `ipv4`: Forces DNS resolution to IPv4 (`family: 4`).
   * - `ipv6`: Forces DNS resolution to IPv6 (`family: 6`).
   * - `automatic`: Uses both lists and accepts whichever IP version resolves first.
   * @default "automatic"
   */
  type?: "ipv4" | "ipv6" | "automatic";

  /**
   * Return a detailed result object (`{ ip, type, votes, sources, ... }`)
   * instead of the bare IP string.
   * @default false
   */
  detailed?: boolean;

  /**
   * Wait for every source instead of resolving as soon as `ensure` is met.
   * With `detailed: true` this produces a full report (used by `--diagnose`);
   * the winner is then the most-voted address.
   * @default false
   */
  collectAll?: boolean;

  /**
   * Maximum number of sources queried at the same time. `null` (default)
   * means no limit. Lower values are gentler on echo services.
   */
  concurrency?: number | null;

  /**
   * Retry each failing source up to this many times (100ms, 200ms, ...).
   * @default 0
   */
  retries?: number;

  /** An external AbortSignal that cancels the whole operation. */
  signal?: AbortSignal;

  /**
   * Ask the LAN router (UPnP) for its WAN address in parallel and include a
   * `cgnat` report in detailed results: `public`, `cgnat` (100.64.0.0/10),
   * `private`, or `unavailable` when the router does not answer.
   * @default false
   */
  detectCgnat?: boolean;

  /**
   * Persist successful results to a cache file and fall back to the last
   * success (when younger than the TTL) if every source fails. `true` uses
   * the default file (`$XDG_CACHE_HOME/gip/last-ip.json` or
   * `~/.cache/gip/last-ip.json`); a string is a file path; an object form
   * allows both. Disabled entirely when `noCache` is set.
   * @default false
   */
  cache?: boolean | string | { path?: string; ttlMs?: number };

  /**
   * How long a cached result stays usable, in milliseconds.
   * @default 86400000
   */
  cacheTtl?: number;
}

/**
 * The outcome of querying one source, as reported in detailed results.
 */
export interface SourceResult {
  /** Service URL, or the label of a non-HTTP source (DNS/STUN/local/cache). */
  source: string;
  /** `http`, `dns`, `stun`, `local`, or `cache`. */
  kind: string;
  /** Address family forced for this source (4, 6, or 0 for custom services in automatic mode). */
  family: number;
  /** The validated IP this source answered, or null. */
  ip: string | null;
  /** Failure message when the source did not produce a usable answer. */
  error: string | null;
  /** Wall time spent on this source (including retries), in ms. */
  latencyMs: number | null;
  /** How many attempts were made (1 + retries used). */
  attempts: number;
}

/**
 * Router WAN classification returned when `detectCgnat` is enabled.
 */
export interface CgnatReport {
  /** WAN address reported by the router, or null when unavailable. */
  routerIp: string | null;
  /** `public`, `cgnat` (100.64.0.0/10), `private`, or `unavailable`. */
  kind: "public" | "cgnat" | "private" | "unavailable";
  /** True when the router WAN address is in the CGNAT shared range. */
  behindCgnat: boolean;
}

/**
 * Information about a result served from the persistent disk cache.
 */
export interface CachedInfo {
  ip: string;
  type: "ipv4" | "ipv6";
  /** Unix timestamp (ms) when the result was saved. */
  ts: number;
  /** Age of the cached entry when it was used, in ms. */
  ageMs: number;
}

/**
 * Result returned when the `detailed` option is enabled. In report mode
 * (`collectAll: true`) `ip`/`type` are null when no source answered.
 */
export interface DetailedResult {
  /** The winning IP address, or null when no source produced one. */
  ip: string | null;
  type: "ipv4" | "ipv6" | null;
  family: number;
  /** Every distinct answer with its vote count, most-voted first. */
  votes: { ip: string; count: number }[];
  /** Per-source outcomes, in source order. */
  sources: SourceResult[];
  /** Total wall time of the operation, in ms. */
  durationMs: number;
  /** Present only when `detectCgnat` was enabled. */
  cgnat?: CgnatReport;
  /** Present only when the result came from the disk cache fallback. */
  cached?: CachedInfo;
}

/**
 * The built-in IP echo service lists, also used internally by `gip()`.
 * Treat as read-only; mutate at your own risk.
 */
export const services: {
  readonly ipv4: readonly string[];
  readonly ipv6: readonly string[];
};

/**
 * Retrieves your real public IPv4 or IPv6 address.
 *
 * @param options - Optional configuration object.
 * @returns A promise that resolves to the validated IP address as a string.
 * @throws If no valid IP address can be resolved within the timeout, or if ensure count is not met.
 * Rejected errors carry a stable `code` (`ERR_GIP_*`) and machine-readable details such as `found`, `errors`, `timeout`, and `ensure`.
 */
export default function gip(
  options?: Options & { detailed?: false },
): Promise<string>;
export default function gip(
  options: Options & { detailed: true },
): Promise<DetailedResult>;
