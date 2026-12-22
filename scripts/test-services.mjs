import http from "node:http";
import https from "node:https";
import services from "../src/services.mjs";
import { IPv4_regex, IPv6_regex } from "../src/ip-regex.mjs";

const SOCKET_TIMEOUT = 5000;
const HARD_TIMEOUT = 10000;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_LENGTH = 128;

// Representative User-Agent classes services are known to treat differently.
// `value: null` means sending no User-Agent header at all (what the module does).
const UA_MATRIX = [
  { name: "none", value: null },
  { name: "curl", value: "curl/7.68.0" },
  { name: "gip", value: "gip" },
  {
    name: "chrome",
    value:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  },
  {
    name: "firefox",
    value:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0",
  },
  {
    name: "bot",
    value:
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  },
];
const DEFAULT_UA = UA_MATRIX.find((ua) => ua.name === "curl");

function checkService(
  url,
  type,
  ua = DEFAULT_UA,
  redirectsLeft = MAX_REDIRECTS,
) {
  return new Promise((resolve) => {
    const isHttps = url.startsWith("https:");
    const client = isHttps ? https : http;
    const family = type === "ipv4" ? 4 : 6;

    let isSettled = false;
    let hardTimer;
    const finish = (result) => {
      if (isSettled) return;
      isSettled = true;
      clearTimeout(hardTimer);
      resolve(result);
    };

    let req;
    try {
      const headers = ua.value ? { "User-Agent": ua.value } : {};
      req = client.get(url, { family, headers }, (res) => {
        const status = res.statusCode || 0;

        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            return finish({ url, ok: false, error: "Too many redirects" });
          }
          let next;
          try {
            next = new URL(res.headers.location, url).toString();
          } catch (e) {
            return finish({ url, ok: false, error: e.message });
          }
          isSettled = true;
          clearTimeout(hardTimer);
          resolve(checkService(next, type, ua, redirectsLeft - 1));
          return;
        }

        if (status < 200 || status >= 300) {
          res.resume();
          return finish({ url, ok: false, error: `HTTP ${status}` });
        }

        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
          if (data.length > MAX_RESPONSE_LENGTH) {
            finish({ url, ok: false, error: "Response too large" });
            req.destroy();
          }
        });
        res.on("end", () => {
          const ip = data.trim();
          const regex = type === "ipv4" ? IPv4_regex : IPv6_regex;
          if (regex.test(ip)) {
            finish({ url, ok: true, ip });
          } else {
            finish({
              url,
              ok: false,
              error: `Wrong format: ${ip.substring(0, 50)}`,
            });
          }
        });
        res.on("error", (err) =>
          finish({ url, ok: false, error: err.message }),
        );
      });
    } catch (e) {
      return finish({ url, ok: false, error: e.message });
    }

    hardTimer = setTimeout(() => {
      finish({ url, ok: false, error: "Timeout" });
      req.destroy();
    }, HARD_TIMEOUT);

    req.on("error", (err) => finish({ url, ok: false, error: err.message }));
    req.on("close", () => {
      if (!isSettled)
        finish({
          url,
          ok: false,
          error: "Connection closed before response completed",
        });
    });

    req.setTimeout(SOCKET_TIMEOUT, () => {
      finish({ url, ok: false, error: "Timeout" });
      req.destroy();
    });
  });
}

async function runFamily(type, ua) {
  const urls = type === "ipv4" ? services.ipv4 : services.ipv6;
  return Promise.all(urls.map((url) => checkService(url, type, ua)));
}

async function run(matrixMode = false) {
  let anyFailure = false;

  for (const type of ["ipv4", "ipv6"]) {
    const label = type.toUpperCase();
    const urls = type === "ipv4" ? services.ipv4 : services.ipv6;

    if (!matrixMode) {
      console.log(`Checking ${label} services...`);
      const results = await runFamily(type, DEFAULT_UA);

      let success = 0;
      for (const res of results) {
        if (res.ok) {
          console.log(`\x1b[32m[OK]\x1b[0m ${res.url.padEnd(45)} -> ${res.ip}`);
          success++;
        } else {
          console.log(
            `\x1b[31m[FAIL]\x1b[0m ${res.url.padEnd(45)} -> ${res.error}`,
          );
        }
      }
      console.log(`\n${label} Summary: ${success} / ${urls.length} passed\n`);
      if (success < urls.length) anyFailure = true;
      continue;
    }

    console.log(
      `Checking ${label} services across ${UA_MATRIX.length} User-Agents...`,
    );
    const byUrl = new Map(urls.map((url) => [url, []]));

    for (const ua of UA_MATRIX) {
      const results = await runFamily(type, ua);
      const success = results.filter((r) => r.ok).length;
      console.log(
        `  UA ${ua.name.padEnd(8)} ${success} / ${urls.length} passed`,
      );
      results.forEach((res, idx) =>
        byUrl.get(urls[idx]).push({ ua: ua.name, ...res }),
      );
      if (success < urls.length) anyFailure = true;
    }

    for (const [url, entries] of byUrl) {
      const outcomes = new Set(entries.map((e) => e.ok));
      if (outcomes.size > 1) {
        console.log(`\n  UA-dependent: ${url}`);
        for (const e of entries) {
          console.log(
            `    ${e.ua.padEnd(8)} ${e.ok ? `OK -> ${e.ip}` : `FAIL -> ${e.error}`}`,
          );
        }
      }
    }
    console.log("");
  }

  if (anyFailure) {
    process.exitCode = 1;
  }
}

const args = process.argv.slice(2);
if (args.length === 0) {
  run(false);
} else if (args.length === 1 && args[0] === "--ua-matrix") {
  run(true);
} else {
  console.error(
    `Usage: node scripts/test-services.mjs [--ua-matrix]\n\n  --ua-matrix  check every service under ${UA_MATRIX.length} representative User-Agents (none, curl, gip, chrome, firefox, bot)`,
  );
  process.exit(1);
}
