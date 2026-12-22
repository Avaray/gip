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
}

/**
 * Retrieves your real public IPv4 or IPv6 address.
 *
 * @param options - Optional configuration object.
 * @returns A promise that resolves to the validated IP address as a string.
 * @throws If no valid IP address can be resolved within the timeout, or if ensure count is not met.
 */
export default function gip(options?: Options): Promise<string>;
