import http from "node:http";
import https from "node:https";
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

  const formattedCustomServices = customServices.map((s) => {
    const trimmed = String(s).trim();
    return /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed.replace(/^\W+/g, "")}`;
  });

  let builtinTasks = [];
  let family = 0;
  const normalizedType = String(type).toLowerCase();

  if (normalizedType === "ipv4") {
    builtinTasks = services.ipv4.map((url) => ({ url, family: 4 }));
    family = 4;
  } else if (normalizedType === "ipv6") {
    builtinTasks = services.ipv6.map((url) => ({ url, family: 6 }));
    family = 6;
  } else if (normalizedType === "automatic") {
    builtinTasks = [
      ...services.ipv4.map((url) => ({ url, family: 4 })),
      ...services.ipv6.map((url) => ({ url, family: 6 })),
    ];
    family = 0;
  } else {
    throw makeGipError(
      "ERR_GIP_INVALID_TYPE",
      `Invalid type parameter: ${type}. Expected "ipv4", "ipv6", or "automatic"`,
      { type },
    );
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
    .map((url) => ({ url, family }));

  const seen = new Set();
  let tasks = [];
  for (const task of [
    ...(onlyCustomServices ? [] : builtinTasks),
    ...customTasks,
  ]) {
    const key = `${task.family}:${task.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    tasks.push(task);
  }

  const excludedDomains = exclude.map(normalizeExcludeDomain).filter(Boolean);
  if (excludedDomains.length > 0) {
    tasks = tasks.filter((task) => {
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

  const controller = new AbortController();
  const signal = controller.signal;

  // Global timeout
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);

  // Map to store IP addresses and their counts
  const ipCounts = new Map();
  const errors = [];

  let isResolved = false;

  return new Promise((resolve, reject) => {
    const promises = tasks.map(({ url, family: taskFamily }) =>
      fetchIP(url, { signal, family: taskFamily, noCache })
        .then((ip) => {
          const trimmedIP = ip.trim();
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

          if (isValid && !isResolved) {
            // Increment count for this IP
            const currentCount = (ipCounts.get(trimmedIP) || 0) + 1;
            ipCounts.set(trimmedIP, currentCount);

            // Check if this IP has reached the ensure count
            if (currentCount === ensure) {
              isResolved = true;
              clearTimeout(timeoutId); // Clear timeout
              controller.abort(); // Stop further requests
              resolve(trimmedIP); // Resolve immediately!
            }
          }
          return trimmedIP;
        })
        .catch((err) => {
          if (err.name !== "AbortError") {
            if (verbose) {
              console.error(`[gip] fetch error (${url}): ${err.message}`);
            }
            if (errors.length < 50 && !errors.includes(err.message)) {
              errors.push(err.message);
            }
            if (typeof onError === "function") {
              try {
                onError({ url, error: err });
              } catch {
                // Listener errors must not break resolution.
              }
            }
          }
          return null;
        }),
    );

    Promise.allSettled(promises).then(() => {
      if (!isResolved) {
        clearTimeout(timeoutId);
        const sortedCounts = Array.from(ipCounts.entries()).sort(
          (a, b) => b[1] - a[1],
        );
        const ipResults = sortedCounts
          .map(([ip, count]) => `${ip} (${count})`)
          .join(", ");

        let structuredError;
        if (ipResults) {
          structuredError = makeGipError(
            "ERR_GIP_NOT_ENOUGH",
            `Not enough IP addresses found to meet ensure count of ${ensure}. Found: ${ipResults}`,
            { ensure, found: Object.fromEntries(sortedCounts), errors },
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

        reject(structuredError);
      }
    });
  });
};

export default gip;
