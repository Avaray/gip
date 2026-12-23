import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setMaxListeners } from "node:events";
import services from "./services.mjs";
import { IPv4_regex, IPv6_regex } from "./ip-regex.mjs";

export { services };

// IP echo responses are tiny plain text (max 45 chars for IPv6). Anything
// far beyond that is not an IP answer — fail the service instead of
// accumulating an unbounded stream into memory.
const MAX_RESPONSE_LENGTH = 128;
const MAX_REDIRECTS = 5;

const makeGipError = (code, message, details = {}) => {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, details);
  return err;
};

const makeAbortError = () => {
  if (typeof DOMException === "function") {
    return new DOMException("The operation was aborted", "AbortError");
  }
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
};

const fetchIP = (urlStr, options = {}, redirectsLeft = MAX_REDIRECTS) => {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlStr);
      if (options.noCache && redirectsLeft === MAX_REDIRECTS) {
        url.searchParams.set("_", Date.now());
      }
    } catch (e) {
      return reject(e);
    }

    // NOTE: Do NOT pass `signal` to reqOptions — Bun does not support it in
    // http.get() and will silently hang. Aborting is handled manually below.
    const client = url.protocol === "http:" ? http : https;
    // Deliberately no User-Agent header: some echo services answer unknown
    // agents with full HTML pages instead of a bare IP. Node's default
    // (no UA) gets the plain-text response.
    const reqOptions = {
      family: options.family,
    };

    let settled = false;
    let ended = false;
    let data = "";

    function cleanup() {
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
    }

    function done(fn, val) {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    }

    const onAbort = () => {
      done(reject, makeAbortError());
      req.destroy();
    };

    let req;
    try {
      req = client.get(url, reqOptions, (res) => {
        const status = res.statusCode || 0;

        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            return done(reject, new Error("Too many redirects"));
          }
          let next;
          try {
            next = new URL(res.headers.location, url);
          } catch (e) {
            return done(reject, e);
          }
          settled = true;
          cleanup();
          fetchIP(next.toString(), options, redirectsLeft - 1).then(
            resolve,
            reject,
          );
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          return done(reject, new Error(`HTTP ${status}`));
        }

        res.on("data", (chunk) => {
          data += chunk;
          if (data.length > MAX_RESPONSE_LENGTH) {
            done(reject, new Error("Response too large"));
            req.destroy();
          }
        });
        res.on("end", () => {
          ended = true;
          done(resolve, data);
        });
        res.on("aborted", () => {
          if (!ended) done(reject, new Error("Response aborted"));
        });
        res.on("error", (err) => done(reject, err));
      });
    } catch (e) {
      return reject(e);
    }

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener("abort", onAbort);
      }
    }

    req.on("close", () => {
      cleanup();
      if (!settled && !ended) {
        done(reject, new Error("Connection closed before response completed"));
      }
    });
    req.on("error", (err) => done(reject, err));
  });
};

const hostOf = (urlStr) => {
  try {
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return "";
  }
};

// Exclude entries are service domains. Accepts a bare domain ("example.com"),
// a wildcard-ish subdomain pattern ("*.example.com"), or a full URL whose
// host part is used.
const normalizeExcludeDomain = (entry) => {
  const trimmed = String(entry).trim().toLowerCase();
  if (!trimmed) return "";

  let host;
  if (trimmed.includes("://")) {
    try {
      host = new URL(trimmed).hostname;
    } catch {
      return "";
    }
  } else {
    host = trimmed.split("/")[0].split(":")[0];
  }
  if (host.startsWith("*.")) host = host.slice(2);
  return host.replace(/^\.+|\.+$/g, "");
};

// DNS echo: OpenDNS answers a query for myip.opendns.com with the querier's
// own public address. Works over the DNS resolver path, independent of HTTP.
const dnsEchoIP = (family, options = {}) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      fn(val);
    };
    let resolver;
    try {
      resolver = new dns.Resolver({
        timeout: options.timeout ? Math.min(options.timeout, 5000) : 5000,
        tries: 2,
      });
      resolver.setServers(
        family === 6
          ? ["2620:119:35::35", "2620:119:53::53"]
          : ["208.67.222.222", "208.67.220.220"],
      );
    } catch (e) {
      return reject(e);
    }
    if (options.signal) {
      if (options.signal.aborted) return done(reject, makeAbortError());
      options.signal.addEventListener(
        "abort",
        () => {
          try {
            resolver.cancel?.();
          } catch {}
          done(reject, makeAbortError());
        },
        { once: true },
      );
    }
    const method = family === 6 ? "resolve6" : "resolve4";
    resolver[method]("myip.opendns.com", (err, addresses) => {
      if (err) return done(reject, err);
      if (!addresses?.length) {
        return done(reject, new Error("DNS echo returned no addresses"));
      }
      done(resolve, addresses[0]);
    });
  });

// Canonical compressed form (RFC 5952 style): services and the STUN
// decoder may describe the same IPv6 address with different amounts of
// leading zeros or without :: compression, and those spellings must not
// split the vote. IPv4 answers pass through untouched.
const compressIPv6 = (ip) => {
  try {
    let text = ip.toLowerCase();
    const v4Tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Tail) {
      const octets = v4Tail[1].split(".").map(Number);
      if (octets.some((o) => o > 255)) return ip;
      const high = ((octets[0] << 8) | octets[1]).toString(16);
      const low = ((octets[2] << 8) | octets[3]).toString(16);
      text = text.slice(0, text.length - v4Tail[1].length) + `${high}:${low}`;
    }
    const parts = text.split("::");
    if (parts.length > 2) return ip;
    const leftGroups = parts[0] ? parts[0].split(":") : [];
    const rightGroups = parts[1] ? parts[1].split(":") : [];
    if (leftGroups.length + rightGroups.length > 8) return ip;
    const groups = [
      ...leftGroups,
      ...Array(8 - leftGroups.length - rightGroups.length).fill("0"),
      ...rightGroups,
    ].map((g) => parseInt(g || "0", 16));
    if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return ip;

    let bestStart = -1;
    let bestLen = 0;
    let curStart = -1;
    let curLen = 0;
    groups.forEach((g, i) => {
      if (g === 0) {
        if (curStart < 0) {
          curStart = i;
          curLen = 1;
        } else {
          curLen++;
        }
        if (curLen > bestLen) {
          bestLen = curLen;
          bestStart = curStart;
        }
      } else {
        curStart = -1;
        curLen = 0;
      }
    });
    const hex = groups.map((g) => g.toString(16));
    if (bestLen < 2) return hex.join(":");
    return `${hex.slice(0, bestStart).join(":")}::${hex.slice(bestStart + bestLen).join(":")}`;
  } catch {
    return ip;
  }
};

const formatIPv6Bytes = (bytes) =>
  Array.from({ length: 8 }, (_, i) =>
    ((bytes[i * 2] << 8) | bytes[i * 2 + 1]).toString(16).padStart(4, "0"),
  ).join(":");

// STUN binding: the XOR-MAPPED-ADDRESS in the response is the server-
// reflexive (externally visible) address — the same trick WebRTC uses.
const loadDgram = async () => {
  try {
    return await import("node:dgram");
  } catch {
    throw new Error("node:dgram is not available in this runtime");
  }
};

const stunEchoIP = async (family, options = {}) => {
  const dgram = await loadDgram();
  const server = "stun.l.google.com";
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(family === 6 ? "udp6" : "udp4");
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (options.signal) options.signal.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {}
    };
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };
    const onAbort = () => done(reject, makeAbortError());
    const timer = setTimeout(
      () => done(reject, new Error("STUN timeout")),
      options.timeout ? Math.min(options.timeout, 5000) : 5000,
    );
    socket.on("error", (err) => done(reject, err));
    socket.on("message", (buf) => {
      try {
        if (buf.length < 20 || buf.readUInt16BE(0) !== 0x0101) {
          throw new Error("Invalid STUN response");
        }
        const cookie = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
        const messageLength = buf.readUInt16BE(2);
        let offset = 20;
        const end = Math.min(buf.length, 20 + messageLength);
        while (offset + 4 <= end) {
          const attrType = buf.readUInt16BE(offset);
          const attrLength = buf.readUInt16BE(offset + 2);
          const valueStart = offset + 4;
          if (attrType === 0x0020) {
            const fam = buf[valueStart + 1];
            if (fam === 1 && attrLength >= 8) {
              const ip = Array.from({ length: 4 }, (_, i) =>
                (buf[valueStart + 4 + i] ^ cookie[i]).toString(),
              ).join(".");
              return done(resolve, ip);
            }
            if (fam === 2 && attrLength >= 20) {
              const mask = Buffer.concat([cookie, buf.subarray(8, 20)]);
              const bytes = Array.from(
                { length: 16 },
                (_, i) => buf[valueStart + 4 + i] ^ mask[i],
              );
              return done(resolve, formatIPv6Bytes(bytes));
            }
          }
          offset += 4 + Math.ceil(attrLength / 4) * 4;
        }
        done(reject, new Error("STUN response without XOR-MAPPED-ADDRESS"));
      } catch (e) {
        done(reject, e);
      }
    });
    if (options.signal) {
      if (options.signal.aborted) return done(reject, makeAbortError());
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
    const transactionId = Buffer.from(
      globalThis.crypto.getRandomValues(new Uint8Array(12)),
    );
    const msg = Buffer.alloc(20);
    msg.writeUInt16BE(0x0001, 0);
    msg.writeUInt16BE(0, 2);
    msg.writeUInt32BE(0x2112a442, 4);
    transactionId.copy(msg, 8);
    socket.send(msg, 0, msg.length, 19302, server, (err) => {
      if (err) done(reject, err);
    });
  });
};

// The first global IPv6 address on a local interface. With IPv6 there is
// usually no NAT, so this address is also the externally visible one.
// Link-local (fe80::/10) and unique-local (fc00::/7) addresses are skipped.
const localIPv6 = () => {
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const addr of ifaces ?? []) {
      if (!(addr.family === "IPv6" || addr.family === 6)) continue;
      if (addr.internal || addr.scopeid) continue;
      const text = addr.address.toLowerCase();
      if (/^fe[89ab]/.test(text) || /^f[cd]/.test(text) || text === "::1") {
        continue;
      }
      return addr.address;
    }
  }
  return null;
};

// Minimal HTTP text request for UPnP calls (descriptions can be far
// larger than the 128-char cap fetchIP enforces for echo answers).
const httpTextRequest = (
  method,
  urlStr,
  {
    headers = {},
    body = null,
    timeoutMs = 3000,
    maxBytes = 65536,
    signal = null,
  } = {},
) =>
  new Promise((resolve, reject) => {
    let settled = false;
    let req;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };
    const onAbort = () => {
      done(reject, makeAbortError());
      req?.destroy();
    };
    const timer = setTimeout(() => {
      done(reject, new Error("Request timed out"));
      req?.destroy();
    }, timeoutMs);
    try {
      const url = new URL(urlStr);
      req = (url.protocol === "https:" ? https : http).request(
        url,
        { method, headers },
        (res) => {
          const status = res.statusCode || 0;
          if (status < 200 || status >= 300) {
            res.resume();
            return done(reject, new Error(`HTTP ${status}`));
          }
          let data = "";
          res.on("data", (chunk) => {
            data += chunk;
            if (data.length > maxBytes) {
              done(reject, new Error("Response too large"));
              req.destroy();
            }
          });
          res.on("end", () => done(resolve, data));
          res.on("error", (err) => done(reject, err));
        },
      );
    } catch (e) {
      return done(reject, e);
    }
    if (signal) {
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
    }
    req.on("error", (err) => done(reject, err));
    if (body) req.write(body);
    req.end();
  });

// SSDP discovery: ask the LAN for an InternetGatewayDevice and return the
// URL of its device description document.
const ssdpDiscover = async ({ timeoutMs = 2500, signal = null } = {}) => {
  const dgram = await loadDgram();
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      try {
        socket.close();
      } catch {}
    };
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(val);
    };
    const onAbort = () => done(reject, makeAbortError());
    const timer = setTimeout(
      () => done(reject, new Error("SSDP discovery timed out")),
      timeoutMs,
    );
    socket.on("error", (err) => done(reject, err));
    socket.on("message", (msg) => {
      const match = msg.toString().match(/^Location:\s*(.+)$/im);
      if (match) done(resolve, match[1].trim());
    });
    if (signal) {
      if (signal.aborted) return done(reject, makeAbortError());
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const discovery = Buffer.from(
      "M-SEARCH * HTTP/1.1\r\n" +
        "HOST: 239.255.255.250:1900\r\n" +
        'MAN: "ssdp:discover"\r\n' +
        "MX: 2\r\n" +
        "ST: urn:schemas-upnp-org:device:InternetGatewayDevice:1\r\n" +
        "\r\n",
    );
    socket.bind(() => {
      try {
        socket.setMulticastTTL(2);
      } catch {}
      socket.send(
        discovery,
        0,
        discovery.length,
        1900,
        "239.255.255.250",
        (err) => {
          if (err) done(reject, err);
        },
      );
    });
  });
};

const classifyRouterIp = (ip) => {
  if (!ip) return "unavailable";
  if (IPv4_regex.test(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 100 && b >= 64 && b <= 127) return "cgnat"; // 100.64.0.0/10
    if (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a === 127
    ) {
      return "private";
    }
    return "public";
  }
  const text = ip.toLowerCase();
  if (/^fe[89ab]/.test(text) || /^f[cd]/.test(text) || text === "::1") {
    return "private";
  }
  return "public";
};

const cgnatReport = (routerIp) => {
  const kind = classifyRouterIp(routerIp);
  return { routerIp: routerIp ?? null, kind, behindCgnat: kind === "cgnat" };
};

// Ask the LAN router (UPnP IGD) for its WAN address. Comparing it with the
// echo-visible address reveals CGNAT (100.64.0.0/10) and double NAT.
const getRouterWanIp = async ({ timeoutMs = 4000, signal = null } = {}) => {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("Router query timed out");
    return left;
  };

  const descriptionUrl = await ssdpDiscover({
    timeoutMs: Math.min(2500, remaining()),
    signal,
  });
  const description = await httpTextRequest("GET", descriptionUrl, {
    timeoutMs: remaining(),
    maxBytes: 131072,
    signal,
  });

  let service = null;
  for (const [, block] of description.matchAll(
    /<service>([\s\S]*?)<\/service>/g,
  )) {
    const typeMatch = block.match(/<serviceType>([^<]+)<\/serviceType>/);
    const controlMatch = block.match(/<controlURL>([^<]+)<\/controlURL>/);
    if (
      typeMatch &&
      controlMatch &&
      /WAN(PPP|IP)Connection/.test(typeMatch[1])
    ) {
      service = {
        serviceType: typeMatch[1].trim(),
        controlURL: controlMatch[1].trim(),
      };
      break;
    }
  }
  if (!service)
    throw new Error("No WAN connection service in router description");

  const urlBase = description
    .match(/<URLBase>([^<]+)<\/URLBase>/i)?.[1]
    ?.trim();
  const controlUrl = new URL(
    service.controlURL,
    urlBase || descriptionUrl,
  ).toString();
  const soapBody =
    `<?xml version="1.0"?>` +
    `<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">` +
    `<s:Body><u:GetExternalIPAddress xmlns:u="${service.serviceType}"></u:GetExternalIPAddress></s:Body></s:Envelope>`;
  const answer = await httpTextRequest("POST", controlUrl, {
    headers: {
      "Content-Type": 'text/xml; charset="utf-8"',
      SOAPAction: `"${service.serviceType}#GetExternalIPAddress"`,
    },
    body: soapBody,
    timeoutMs: remaining(),
    maxBytes: 16384,
    signal,
  });
  const ip = answer
    .match(/<NewExternalIPAddress>([^<]+)<\/NewExternalIPAddress>/)?.[1]
    ?.trim();
  if (!ip || (!IPv4_regex.test(ip) && !IPv6_regex.test(ip))) {
    throw new Error("Router returned an invalid WAN address");
  }
  return ip;
};

const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const resolveCacheSettings = (cache, cacheTtl) => {
  let ttlMs = cacheTtl ?? DEFAULT_CACHE_TTL_MS;
  let filePath = null;
  if (cache === true || cache == null || cache === false) {
    // defaults below
  } else if (typeof cache === "string") {
    filePath = cache;
  } else if (typeof cache === "object") {
    filePath = cache.path ?? null;
    if (cache.ttlMs != null) ttlMs = cache.ttlMs;
  } else {
    throw makeGipError(
      "ERR_GIP_INVALID_CACHE",
      "Invalid cache option: expected a boolean, a file path, or { path, ttlMs }.",
      {},
    );
  }
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw makeGipError(
      "ERR_GIP_INVALID_CACHE_TTL",
      `Invalid cache TTL: ${ttlMs}. Expected a positive finite number of milliseconds.`,
      { ttlMs },
    );
  }
  if (!filePath) {
    const base =
      process.env.XDG_CACHE_HOME?.trim() || path.join(os.homedir(), ".cache");
    filePath = path.join(base, "gip", "last-ip.json");
  }
  return { path: filePath, ttlMs };
};

const writeDiskCache = async (settings, ip) => {
  try {
    await fs.mkdir(path.dirname(settings.path), { recursive: true });
    await fs.writeFile(
      settings.path,
      JSON.stringify({
        ip,
        type: IPv6_regex.test(ip) ? "ipv6" : "ipv4",
        ts: Date.now(),
      }),
    );
  } catch {
    // Cache writes must never break resolution.
  }
};

const readDiskCache = async (settings) => {
  try {
    const data = JSON.parse(await fs.readFile(settings.path, "utf8"));
    if (!data || typeof data.ip !== "string" || typeof data.ts !== "number") {
      return null;
    }
    if (!IPv4_regex.test(data.ip) && !IPv6_regex.test(data.ip)) return null;
    const ageMs = Date.now() - data.ts;
    if (ageMs < 0 || ageMs > settings.ttlMs) return null;
    return {
      ip: data.ip,
      type: IPv6_regex.test(data.ip) ? "ipv6" : "ipv4",
      ts: data.ts,
      ageMs,
    };
  } catch {
    return null;
  }
};

// A source produces a candidate IP string (or rejects). HTTP echo services
// are one kind; DNS/STUN/local sources are added behind the same shape so
// the voting logic in gip() does not care how an answer was obtained.
const runSource = (task, options) => {
  switch (task.kind) {
    case "http":
      return fetchIP(task.url, options);
    case "dns":
      return dnsEchoIP(task.family, options);
    case "stun":
      return stunEchoIP(task.family, options);
    case "local": {
      const ip = localIPv6();
      return ip
        ? Promise.resolve(ip)
        : Promise.reject(
            new Error("No global IPv6 address on local interfaces"),
          );
    }
    default:
      return Promise.reject(new Error(`Unknown source kind: ${task.kind}`));
  }
};

const gip = async ({
  services: customServices = [],
  ensure = 3,
  timeout = 10000,
  verbose = true,
  type = "automatic",
  noCache = false,
  onlyCustomServices = false,
  exclude = [],
  onError = null,
  detailed = false,
  collectAll = false,
  concurrency = null,
  retries = 0,
  signal = null,
  detectCgnat = false,
  cache = false,
  cacheTtl = null,
} = {}) => {
  if (!Number.isInteger(ensure) || ensure < 1) {
    throw makeGipError(
      "ERR_GIP_INVALID_ENSURE",
      `Invalid ensure count: ${ensure}. Expected a positive integer.`,
      { ensure },
    );
  }
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw makeGipError(
      "ERR_GIP_INVALID_TIMEOUT",
      `Invalid timeout: ${timeout}. Expected a positive finite number of milliseconds.`,
      { timeout },
    );
  }
  if (
    concurrency != null &&
    (!Number.isInteger(concurrency) || concurrency < 1)
  ) {
    throw makeGipError(
      "ERR_GIP_INVALID_CONCURRENCY",
      `Invalid concurrency: ${concurrency}. Expected a positive integer.`,
      { concurrency },
    );
  }
  if (!Number.isInteger(retries) || retries < 0) {
    throw makeGipError(
      "ERR_GIP_INVALID_RETRIES",
      `Invalid retries: ${retries}. Expected a non-negative integer.`,
      { retries },
    );
  }
  if (
    signal != null &&
    (typeof signal !== "object" || typeof signal.aborted !== "boolean")
  ) {
    throw makeGipError(
      "ERR_GIP_INVALID_SIGNAL",
      "Invalid signal: expected an AbortSignal.",
      {},
    );
  }
  if (signal?.aborted) {
    throw makeGipError(
      "ERR_GIP_ABORTED",
      "Operation aborted before it started",
      {},
    );
  }
  const diskCache =
    cache && !noCache ? resolveCacheSettings(cache, cacheTtl) : null;
  if (!diskCache && cacheTtl != null && !noCache) {
    // Validate a standalone cacheTtl even when caching itself is off.
    resolveCacheSettings(true, cacheTtl);
  }

  const formattedCustomServices = customServices.map((s) => {
    const trimmed = String(s).trim();
    return /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed.replace(/^\W+/g, "")}`;
  });

  let builtinTasks = [];
  let family = 0;
  const normalizedType = String(type).toLowerCase();

  const httpTask = (url, taskFamily) => ({
    kind: "http",
    url,
    label: url,
    family: taskFamily,
  });

  if (normalizedType === "ipv4") {
    builtinTasks = services.ipv4.map((url) => httpTask(url, 4));
    family = 4;
  } else if (normalizedType === "ipv6") {
    builtinTasks = services.ipv6.map((url) => httpTask(url, 6));
    family = 6;
  } else if (normalizedType === "automatic") {
    builtinTasks = [
      ...services.ipv4.map((url) => httpTask(url, 4)),
      ...services.ipv6.map((url) => httpTask(url, 6)),
    ];
    family = 0;
  } else {
    throw makeGipError(
      "ERR_GIP_INVALID_TYPE",
      `Invalid type parameter: ${type}. Expected "ipv4", "ipv6", or "automatic"`,
      { type },
    );
  }

  // Non-HTTP built-in sources ride along with the built-in HTTP lists:
  // DNS echo and STUN for each requested family, plus the local IPv6
  // address. They are tied to a non-empty list so that emptying the
  // exported lists (as tests do) disables them too.
  {
    const extraTasks = [];
    const wantsV4 = normalizedType === "ipv4" || normalizedType === "automatic";
    const wantsV6 = normalizedType === "ipv6" || normalizedType === "automatic";
    if (wantsV4 && services.ipv4.length > 0) {
      extraTasks.push(
        { kind: "dns", label: "myip.opendns.com (OpenDNS DNS)", family: 4 },
        { kind: "stun", label: "stun.l.google.com (STUN)", family: 4 },
      );
    }
    if (wantsV6 && services.ipv6.length > 0) {
      extraTasks.push(
        { kind: "dns", label: "myip.opendns.com (OpenDNS DNS)", family: 6 },
        { kind: "stun", label: "stun.l.google.com (STUN)", family: 6 },
        { kind: "local", label: "local interface", family: 6 },
      );
    }
    builtinTasks.push(...extraTasks);
  }

  if (onlyCustomServices && formattedCustomServices.length === 0) {
    throw makeGipError(
      "ERR_GIP_NO_CUSTOM_SERVICES",
      `onlyCustomServices requires at least one custom service passed in "services"`,
    );
  }

  const builtinUrls = new Set(builtinTasks.map((t) => t.url));
  const customTasks = formattedCustomServices
    .filter((url) => onlyCustomServices || !builtinUrls.has(url))
    .map((url) => httpTask(url, family));

  const seen = new Set();
  let tasks = [];
  for (const task of [
    ...(onlyCustomServices ? [] : builtinTasks),
    ...customTasks,
  ]) {
    const key = `${task.kind}:${task.family}:${task.label ?? task.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tasks.push(task);
  }

  const excludedDomains = exclude.map(normalizeExcludeDomain).filter(Boolean);
  if (excludedDomains.length > 0) {
    tasks = tasks.filter((task) => {
      if (task.kind !== "http") return true;
      const host = hostOf(task.url);
      return !excludedDomains.some(
        (domain) => host === domain || host.endsWith(`.${domain}`),
      );
    });
  }

  if (tasks.length === 0) {
    throw makeGipError(
      "ERR_GIP_NO_SERVICES_LEFT",
      "No services left after applying the exclude filter",
      { exclude: excludedDomains },
    );
  }
  if (ensure > tasks.length) {
    throw makeGipError(
      "ERR_GIP_ENSURE_TOO_LARGE",
      `Maximum ensure count is ${tasks.length}`,
      { ensure, maxEnsure: tasks.length },
    );
  }

  // Router WAN lookup runs in parallel with the sources when requested;
  // the detailed result waits for it (bounded), failures never do.
  const cgnatPromise = detectCgnat
    ? getRouterWanIp({ timeoutMs: Math.min(timeout, 4000), signal }).then(
        (ip) => cgnatReport(ip),
        () => cgnatReport(null),
      )
    : null;
  let cgnatInfo = null;
  let cachedInfo = null;

  const controller = new AbortController();
  const internalSignal = controller.signal;
  try {
    // Every source attaches one abort listener to the shared signal;
    // with ~120 sources Node's default listener cap would warn.
    setMaxListeners(0, internalSignal);
  } catch {}

  // An external AbortSignal cancels the whole operation; the internal
  // controller also fires on the global timeout and on early success.
  let userAborted = false;
  const onExternalAbort = () => {
    userAborted = true;
    controller.abort();
  };
  if (signal) {
    signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const cleanupExternal = () => {
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  };

  // Global timeout
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  const startedAt = Date.now();

  // Map to store IP addresses and their counts
  const ipCounts = new Map();
  const errors = [];
  const sourceResults = tasks.map((task) => ({
    source: task.label ?? task.url,
    kind: task.kind,
    family: task.family,
    ip: null,
    error: null,
    latencyMs: null,
    attempts: 0,
  }));

  let isResolved = false;

  const sortedCounts = () =>
    Array.from(ipCounts.entries()).sort((a, b) => b[1] - a[1]);

  const buildDetailed = (ip) => {
    const result = {
      ip,
      type: ip ? (IPv6_regex.test(ip) ? "ipv6" : "ipv4") : null,
      family: ip ? (IPv6_regex.test(ip) ? 6 : 4) : 0,
      votes: sortedCounts().map(([voteIp, count]) => ({ ip: voteIp, count })),
      sources: sourceResults,
      durationMs: Date.now() - startedAt,
    };
    if (detectCgnat) result.cgnat = cgnatInfo;
    if (cachedInfo) result.cached = cachedInfo;
    return result;
  };

  // Backoff between retries must wake up on abort: after an early success
  // the shared signal fires, and a plain timer would keep a short-lived
  // process (the CLI) alive until the backoff elapses for nothing.
  const delay = (ms) =>
    new Promise((resolveDelay) => {
      if (internalSignal.aborted) return resolveDelay();
      const onAbort = () => {
        clearTimeout(timer);
        resolveDelay();
      };
      const timer = setTimeout(() => {
        internalSignal.removeEventListener("abort", onAbort);
        resolveDelay();
      }, ms);
      internalSignal.addEventListener("abort", onAbort, { once: true });
    });

  const runTask = async (task, index) => {
    const started = Date.now();
    let lastError = null;
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
      sourceResults[index].attempts = attempt;
      try {
        const raw = await runSource(task, {
          signal: internalSignal,
          family: task.family,
          noCache,
          timeout,
        });
        const trimmedIP = String(raw).trim();
        let isValid = false;
        if (
          (normalizedType === "ipv4" || normalizedType === "automatic") &&
          IPv4_regex.test(trimmedIP)
        )
          isValid = true;
        if (
          (normalizedType === "ipv6" || normalizedType === "automatic") &&
          IPv6_regex.test(trimmedIP)
        )
          isValid = true;

        sourceResults[index].latencyMs = Date.now() - started;
        if (isValid) {
          const votedIP = IPv6_regex.test(trimmedIP)
            ? compressIPv6(trimmedIP)
            : trimmedIP;
          sourceResults[index].ip = votedIP;
          return votedIP;
        }
        sourceResults[index].error = "Invalid IP address in response";
        return null;
      } catch (err) {
        lastError = err;
        if (
          err.name === "AbortError" ||
          internalSignal.aborted ||
          attempt > retries
        ) {
          break;
        }
        await delay(100 * attempt);
        if (internalSignal.aborted) {
          lastError = makeAbortError();
          break;
        }
      }
    }

    sourceResults[index].latencyMs = Date.now() - started;
    if (lastError) {
      sourceResults[index].error = lastError.message;
      if (lastError.name !== "AbortError") {
        const label = task.label ?? task.url;
        if (verbose) {
          console.error(`[gip] fetch error (${label}): ${lastError.message}`);
        }
        if (errors.length < 50 && !errors.includes(lastError.message)) {
          errors.push(lastError.message);
        }
        if (typeof onError === "function") {
          try {
            onError({ url: label, error: lastError });
          } catch {
            // Listener errors must not break resolution.
          }
        }
      }
    }
    return null;
  };

  return new Promise((resolve, reject) => {
    const limit = concurrency ?? Infinity;
    let nextIndex = 0;
    let active = 0;
    let finished = false;

    const settleSuccess = async (ip) => {
      if (finished) return;
      finished = true;
      isResolved = true;
      clearTimeout(timeoutId);
      cleanupExternal();
      controller.abort(); // Stop further requests
      if (detailed && cgnatPromise) cgnatInfo = await cgnatPromise;
      if (diskCache) await writeDiskCache(diskCache, ip);
      resolve(detailed ? buildDetailed(ip) : ip); // Resolve immediately!
    };

    const settleFailure = async () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeoutId);
      cleanupExternal();

      if (userAborted) {
        reject(
          makeGipError("ERR_GIP_ABORTED", "Operation aborted", {
            ...(detailed ? { sources: sourceResults } : {}),
          }),
        );
        return;
      }

      if (cgnatPromise) cgnatInfo = await cgnatPromise;

      const counts = sortedCounts();
      const winner = counts[0]?.[0] ?? null;

      if (collectAll) {
        if (detailed) {
          // Report mode: hand back whatever was collected instead of
          // throwing, so callers can inspect every source.
          resolve(buildDetailed(winner));
          return;
        }
        if (winner && ipCounts.get(winner) >= ensure) {
          if (diskCache) await writeDiskCache(diskCache, winner);
          resolve(winner);
          return;
        }
      }

      if (diskCache && !(collectAll && detailed)) {
        const cached = await readDiskCache(diskCache);
        if (cached) {
          cachedInfo = cached;
          ipCounts.set(cached.ip, (ipCounts.get(cached.ip) || 0) + 1);
          sourceResults.push({
            source: "cache",
            kind: "cache",
            family: cached.type === "ipv6" ? 6 : 4,
            ip: cached.ip,
            error: null,
            latencyMs: 0,
            attempts: 0,
          });
          resolve(detailed ? buildDetailed(cached.ip) : cached.ip);
          return;
        }
      }

      const ipResults = counts
        .map(([ip, count]) => `${ip} (${count})`)
        .join(", ");

      let structuredError;
      if (ipResults) {
        structuredError = makeGipError(
          "ERR_GIP_NOT_ENOUGH",
          `Not enough IP addresses found to meet ensure count of ${ensure}. Found: ${ipResults}`,
          { ensure, found: Object.fromEntries(counts), errors },
        );
      } else if (timedOut) {
        structuredError = makeGipError(
          "ERR_GIP_TIMEOUT",
          `No valid IP addresses found within ${timeout}ms timeout`,
          { timeout, errors },
        );
      } else {
        structuredError = makeGipError(
          "ERR_GIP_NO_VALID_IP",
          `No valid IP addresses found. All services failed${errors.length > 0 ? `: ${errors.slice(0, 3).join("; ")}` : ""}`,
          { errors },
        );
      }
      if (detailed) structuredError.sources = sourceResults;
      if (detectCgnat) structuredError.cgnat = cgnatInfo;
      reject(structuredError);
    };

    const maybeFinish = () => {
      if (!finished && active === 0 && nextIndex >= tasks.length) {
        settleFailure();
      }
    };

    const launch = () => {
      while (!finished && active < limit && nextIndex < tasks.length) {
        const index = nextIndex++;
        active++;
        runTask(tasks[index], index).then((ip) => {
          active--;
          if (ip && !finished) {
            const currentCount = (ipCounts.get(ip) || 0) + 1;
            ipCounts.set(ip, currentCount);

            // Check if this IP has reached the ensure count
            if (!collectAll && currentCount === ensure) {
              settleSuccess(ip);
              return;
            }
          }
          launch();
          maybeFinish();
        });
      }
      maybeFinish();
    };

    launch();
  });
};

export default gip;
