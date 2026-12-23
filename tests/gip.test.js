import {
  describe,
  test,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "bun:test";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import gip, { services as exportedServices } from "../src/module.mjs";
import defaultServices from "../src/services.mjs";

describe("gip module", () => {
  let server;
  let brokenServer;
  let brokenBase;
  let requestCount = 0;
  let flakyHits = 0;
  const originalIpv4 = [...defaultServices.ipv4];
  const originalIpv6 = [...defaultServices.ipv6];

  beforeAll(async () => {
    // Separate node:http server for premature-close tests: destroying the
    // socket server-side simulates a broken response without Bun logging
    // a stream error to the console (which pollutes CI output).
    brokenServer = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("1.2.3");
      setTimeout(() => req.socket.destroy(), 10);
    });
    await new Promise((resolve) =>
      brokenServer.listen(0, "127.0.0.1", resolve),
    );
    brokenBase = `http://127.0.0.1:${brokenServer.address().port}`;

    server = Bun.serve({
      port: 0,
      async fetch(req) {
        requestCount++;
        const url = new URL(req.url);

        if (url.pathname === "/slow") {
          await Bun.sleep(5000);
          return new Response("1.2.3.4");
        }
        if (url.pathname === "/ipv4") {
          return new Response("5.5.5.5");
        }
        if (url.pathname === "/ipv4-slow") {
          await Bun.sleep(100);
          return new Response("5.5.5.5");
        }
        if (url.pathname === "/ipv6") {
          return new Response("2001:0db8:85a3:0000:0000:8a2e:0370:7334");
        }
        if (url.pathname === "/ipv6-canonical") {
          return new Response("2001:db8:85a3::8a2e:370:7334");
        }
        if (url.pathname === "/ipv6-short") {
          return new Response("::1");
        }
        if (url.pathname === "/not-ip") {
          return new Response("not-an-ip");
        }
        if (url.pathname === "/invalid-ipv4") {
          return new Response("999.999.999.999");
        }
        if (url.pathname.startsWith("/mix-ipv4")) {
          if (requestCount < 3) return new Response("999.999.999.999");
          return new Response("10.0.0.1");
        }
        if (url.pathname.startsWith("/mix-ipv6")) {
          if (requestCount < 2) return new Response("1.2.3.4");
          return new Response("::1");
        }
        if (url.pathname === "/timeout") {
          await Bun.sleep(5000);
          return new Response("1.2.3.4");
        }
        if (url.pathname === "/big") {
          return new Response("1.2.3.4" + "x".repeat(500));
        }
        if (url.pathname === "/redirect") {
          return Response.redirect(new URL("/ipv4", req.url));
        }
        if (url.pathname === "/flaky") {
          if (flakyHits++ < 2) return new Response("nope", { status: 503 });
          return new Response("5.5.5.5");
        }

        return new Response("1.2.3.4");
      },
    });
  });

  beforeEach(() => {
    // Clear default services to isolate tests that use local mock server
    defaultServices.ipv4.length = 0;
    defaultServices.ipv6.length = 0;
    requestCount = 0;
    flakyHits = 0;
  });

  afterAll(() => {
    // Restore default services
    defaultServices.ipv4.push(...originalIpv4);
    defaultServices.ipv6.push(...originalIpv6);
    server.stop(true);
    brokenServer.close();
  });

  const getBrokenUrl = (path) => `${brokenBase}${path}`;
  const getUrl = (path) => `http://localhost:${server.port}${path}`;
  const getUrlIp = (path) => `http://127.0.0.1:${server.port}${path}`;

  // --- Core behavior ---

  test("should resolve instantly and not wait for all fetches to settle", async () => {
    const start = Date.now();
    const ip = await gip({
      services: [getUrl("/slow"), getUrl("/")],
      ensure: 1,
      timeout: 10000,
    });
    const elapsed = Date.now() - start;

    expect(ip).toBe("1.2.3.4");
    // Should resolve well before the slow mock would respond
    expect(elapsed).toBeLessThan(2000);
  });

  // --- ensure option ---

  test("should require ensure count matching IPs before resolving", async () => {
    const ip = await gip({
      services: [getUrl("/ipv4?1"), getUrl("/ipv4?2"), getUrl("/ipv4?3")],
      ensure: 3,
      timeout: 5000,
    });
    expect(ip).toBe("5.5.5.5");
    expect(requestCount).toBeGreaterThanOrEqual(3);
  });

  test("should throw if ensure count exceeds total number of services", async () => {
    defaultServices.ipv4.push(...originalIpv4);
    defaultServices.ipv6.push(...originalIpv6);
    // Built-in HTTP lists plus the DNS/STUN/local sources (2 for IPv4,
    // 3 for IPv6) that ride along with them in automatic mode.
    const totalServices =
      defaultServices.ipv4.length + defaultServices.ipv6.length + 5;
    await expect(gip({ ensure: totalServices + 1 })).rejects.toThrow(
      /Maximum ensure count/,
    );
  });

  // --- Type handling ---

  test("should resolve IPv6 address when type is ipv6", async () => {
    const ip = await gip({
      services: [getUrl("/ipv6")],
      ensure: 1,
      type: "ipv6",
      timeout: 2000,
    });
    // The fixture answers in expanded form; the result is canonicalized.
    expect(ip).toBe("2001:db8:85a3::8a2e:370:7334");
  });

  test("expanded and compressed spellings of one IPv6 address vote together", async () => {
    const result = await gip({
      services: [getUrl("/ipv6"), getUrl("/ipv6-canonical")],
      onlyCustomServices: true,
      ensure: 2,
      type: "ipv6",
      timeout: 3000,
      verbose: false,
      detailed: true,
    });
    expect(result.ip).toBe("2001:db8:85a3::8a2e:370:7334");
    expect(result.votes).toEqual([
      { ip: "2001:db8:85a3::8a2e:370:7334", count: 2 },
    ]);
  });

  test("should ignore IPv4 address when type is ipv6", async () => {
    const ip = await gip({
      services: [getUrl("/mix-ipv6?1"), getUrl("/mix-ipv6?2")],
      ensure: 1,
      type: "ipv6",
      timeout: 2000,
    });
    expect(ip).toBe("::1");
  });

  test("should resolve first matched type (IPv6) when type is automatic", async () => {
    const ip = await gip({
      services: [getUrl("/ipv6-short")],
      ensure: 1,
      type: "automatic",
      timeout: 2000,
    });
    expect(ip).toBe("::1");
  });

  // --- Services URL formatting ---

  test("should not mutate the original services array passed by the caller", async () => {
    const myServices = [getUrl("/ipv4")];
    const original = [...myServices];

    await gip({ services: myServices, ensure: 1, timeout: 2000 });

    expect(myServices).toEqual(original);
  });

  // --- Error cases ---

  test("should throw if no valid IP is found within the timeout", async () => {
    await expect(
      gip({ services: [getUrl("/timeout")], ensure: 1, timeout: 100 }),
    ).rejects.toThrow(/No valid IP addresses found within/);
  });

  test("should ignore responses that are not valid IPv4 addresses", async () => {
    const ip = await gip({
      services: [
        getUrl("/not-ip"),
        getUrl("/not-ip"),
        getUrl("/not-ip"),
        getUrl("/not-ip"),
        getUrl("/"), // returns 1.2.3.4
      ],
      ensure: 1,
      timeout: 5000,
    });
    expect(ip).toBe("1.2.3.4");
  });

  test("should ignore addresses outside valid IPv4 range", async () => {
    const ip = await gip({
      services: [
        getUrl("/mix-ipv4?1"),
        getUrl("/mix-ipv4?2"),
        getUrl("/mix-ipv4?3"),
      ],
      ensure: 1,
      timeout: 5000,
    });
    expect(ip).toBe("10.0.0.1");
  });

  // --- ensure validation ---

  test("should reject fractional ensure count", async () => {
    await expect(
      gip({
        services: [getUrl("/a"), getUrl("/b"), getUrl("/c")],
        ensure: 1.5,
        timeout: 2000,
      }),
    ).rejects.toThrow(/Invalid ensure/);
  });

  test("should reject NaN ensure count", async () => {
    await expect(
      gip({ services: [getUrl("/a")], ensure: NaN, timeout: 2000 }),
    ).rejects.toThrow(/Invalid ensure/);
  });

  test("should reject zero ensure count", async () => {
    await expect(
      gip({ services: [getUrl("/a")], ensure: 0, timeout: 2000 }),
    ).rejects.toThrow(/Invalid ensure/);
  });

  // --- Custom services formatting ---

  test("should accept uppercase scheme in custom services", async () => {
    const ip = await gip({
      services: [`HTTP://localhost:${server.port}/ipv4`],
      ensure: 1,
      type: "ipv4",
      timeout: 2000,
    });
    expect(ip).toBe("5.5.5.5");
  });

  test("should trim whitespace around custom services", async () => {
    const ip = await gip({
      services: [`  ${getUrl("/ipv4")}  `],
      ensure: 1,
      type: "ipv4",
      timeout: 2000,
    });
    expect(ip).toBe("5.5.5.5");
  });

  // --- Response handling ---

  test("should follow redirects", async () => {
    const ip = await gip({
      services: [getUrl("/redirect")],
      ensure: 1,
      type: "ipv4",
      timeout: 3000,
    });
    expect(ip).toBe("5.5.5.5");
  });

  test("should not hang when the response stream breaks mid-body", async () => {
    await expect(
      gip({
        services: [getBrokenUrl("/broken")],
        ensure: 1,
        timeout: 3000,
        verbose: false,
      }),
    ).rejects.toThrow(/No valid IP addresses found/);
  }, 4000);

  test("should ignore oversized responses", async () => {
    await expect(
      gip({
        services: [getUrl("/big")],
        ensure: 1,
        timeout: 3000,
        verbose: false,
      }),
    ).rejects.toThrow(/No valid IP addresses found/);
  });

  // --- onlyCustomServices ---

  test("onlyCustomServices should limit the pool to custom services", async () => {
    defaultServices.ipv4.push(...originalIpv4);
    defaultServices.ipv6.push(...originalIpv6);
    await expect(
      gip({
        services: [getUrl("/a"), getUrl("/b")],
        onlyCustomServices: true,
        ensure: 3,
        type: "ipv4",
        timeout: 2000,
      }),
    ).rejects.toThrow(/Maximum ensure count is 2/);
  });

  test("onlyCustomServices without custom services should throw", async () => {
    await expect(
      gip({ onlyCustomServices: true, ensure: 1, timeout: 2000 }),
    ).rejects.toThrow(/onlyCustomServices/);
  });

  // --- exclude (matched against service domains) ---

  test("exclude should drop services by exact host (URL form)", async () => {
    await expect(
      gip({
        services: [getUrl("/ipv4")],
        exclude: ["http://localhost/some/path"],
        ensure: 1,
        type: "ipv4",
        timeout: 2000,
      }),
    ).rejects.toThrow(/No services left/);
  });

  test("exclude should drop services by parent domain suffix", async () => {
    await expect(
      gip({
        services: [getUrlIp("/ipv4")],
        exclude: ["0.0.1"],
        ensure: 1,
        type: "ipv4",
        timeout: 2000,
      }),
    ).rejects.toThrow(/No services left/);
  });

  // --- Structured errors ---

  test("invalid ensure error carries a code and details", async () => {
    const err = await gip({
      services: [getUrl("/a")],
      ensure: 1.5,
      timeout: 2000,
    }).catch((e) => e);
    expect(err.code).toBe("ERR_GIP_INVALID_ENSURE");
    expect(err.ensure).toBe(1.5);
  });

  test("timeout error carries a code and the timeout value", async () => {
    const err = await gip({
      services: [getUrl("/timeout")],
      ensure: 1,
      timeout: 100,
      verbose: false,
    }).catch((e) => e);
    expect(err.code).toBe("ERR_GIP_TIMEOUT");
    expect(err.timeout).toBe(100);
  });

  test("not-enough error carries found counts", async () => {
    const err = await gip({
      services: [getUrl("/ipv4"), getUrl("/")],
      ensure: 2,
      timeout: 2000,
      verbose: false,
    }).catch((e) => e);
    expect(err.code).toBe("ERR_GIP_NOT_ENOUGH");
    expect(err.found).toEqual({ "5.5.5.5": 1, "1.2.3.4": 1 });
    expect(err.message).toMatch(/5\.5\.5\.5 \(1\)/);
  });

  test("not-enough error lists addresses from most to least confirmed", async () => {
    const err = await gip({
      services: [getUrl("/ipv4?1"), getUrl("/ipv4?2"), getUrl("/")],
      ensure: 3,
      timeout: 2000,
      verbose: false,
    }).catch((e) => e);
    expect(err.code).toBe("ERR_GIP_NOT_ENOUGH");
    expect(err.message.indexOf("5.5.5.5 (2)")).toBeLessThan(
      err.message.indexOf("1.2.3.4 (1)"),
    );
  });

  // --- onError callback ---

  test("onError is notified about failed services while others succeed", async () => {
    const events = [];
    const ip = await gip({
      services: [getBrokenUrl("/broken"), getUrl("/ipv4-slow")],
      ensure: 1,
      type: "ipv4",
      timeout: 3000,
      verbose: false,
      onError: (event) => events.push(event),
    });
    expect(ip).toBe("5.5.5.5");
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(events[0].url).toContain("/broken");
    expect(events[0].error).toBeInstanceOf(Error);
  });

  test("disk cache stores a success and falls back to it on failure", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gip-cache-"));
    const cacheFile = path.join(dir, "last.json");
    try {
      const ip = await gip({
        services: [getUrl("/ipv4")],
        onlyCustomServices: true,
        ensure: 1,
        type: "ipv4",
        timeout: 3000,
        verbose: false,
        cache: cacheFile,
      });
      expect(ip).toBe("5.5.5.5");
      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8"));
      expect(saved.ip).toBe("5.5.5.5");
      expect(saved.type).toBe("ipv4");
      expect(typeof saved.ts).toBe("number");

      const fallback = await gip({
        services: ["http://127.0.0.1:9/ip"],
        onlyCustomServices: true,
        ensure: 1,
        type: "ipv4",
        timeout: 1500,
        verbose: false,
        cache: cacheFile,
        detailed: true,
      });
      expect(fallback.ip).toBe("5.5.5.5");
      expect(fallback.cached.ip).toBe("5.5.5.5");
      expect(fallback.sources.at(-1).kind).toBe("cache");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("stale disk cache entries are not used", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gip-cache-"));
    const cacheFile = path.join(dir, "last.json");
    try {
      await fs.writeFile(
        cacheFile,
        JSON.stringify({ ip: "5.5.5.5", type: "ipv4", ts: Date.now() - 60000 }),
      );
      let caught;
      try {
        await gip({
          services: ["http://127.0.0.1:9/ip"],
          onlyCustomServices: true,
          ensure: 1,
          type: "ipv4",
          timeout: 1500,
          verbose: false,
          cache: cacheFile,
          cacheTtl: 1000,
        });
      } catch (err) {
        caught = err;
      }
      expect(caught.code).toBe("ERR_GIP_NO_VALID_IP");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("an invalid cache option is rejected", async () => {
    let caught;
    try {
      await gip({ cache: 42, verbose: false });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_INVALID_CACHE");
  });

  test("detectCgnat adds a cgnat report to the detailed result", async () => {
    const result = await gip({
      services: [getUrl("/ipv4")],
      onlyCustomServices: true,
      ensure: 1,
      type: "ipv4",
      timeout: 6000,
      verbose: false,
      detailed: true,
      detectCgnat: true,
    });
    expect(result.ip).toBe("5.5.5.5");
    expect(["public", "cgnat", "private", "unavailable"]).toContain(
      result.cgnat.kind,
    );
    expect(typeof result.cgnat.behindCgnat).toBe("boolean");
    if (result.cgnat.kind === "cgnat") {
      expect(result.cgnat.behindCgnat).toBe(true);
    }
  });

  test("builtin mode adds DNS, STUN and local IPv6 sources", async () => {
    defaultServices.ipv4.push("http://127.0.0.1:9/ipv4-dummy");
    defaultServices.ipv6.push("http://127.0.0.1:9/ipv6-dummy");
    const result = await gip({
      services: [getUrl("/ipv4")],
      ensure: 1,
      timeout: 2000,
      verbose: false,
      detailed: true,
      collectAll: true,
      concurrency: 20,
    });
    const kinds = result.sources.map((s) => s.kind);
    expect(kinds).toContain("dns");
    expect(kinds).toContain("stun");
    expect(kinds).toContain("local");
    expect(result.sources.some((s) => s.ip === "5.5.5.5")).toBe(true);
    const local = result.sources.find((s) => s.kind === "local");
    expect(local.family).toBe(6);
  });

  // --- Named services export ---

  test("module exports the built-in services list", () => {
    expect(exportedServices).toBe(defaultServices);
  });

  // --- Detailed result, collectAll, concurrency, retries, AbortSignal ---

  test("detailed mode returns ip, votes and per-source results", async () => {
    const result = await gip({
      services: [getUrl("/ipv4?a"), getUrl("/ipv4?b")],
      onlyCustomServices: true,
      ensure: 2,
      type: "ipv4",
      timeout: 3000,
      verbose: false,
      detailed: true,
    });
    expect(result.ip).toBe("5.5.5.5");
    expect(result.type).toBe("ipv4");
    expect(result.family).toBe(4);
    expect(result.votes).toEqual([{ ip: "5.5.5.5", count: 2 }]);
    expect(result.sources).toHaveLength(2);
    expect(result.sources[0].kind).toBe("http");
    expect(result.sources[0].ip).toBe("5.5.5.5");
    expect(result.sources[0].attempts).toBe(1);
    expect(typeof result.sources[0].latencyMs).toBe("number");
    expect(typeof result.durationMs).toBe("number");
  });

  test("detailed failure error carries sources", async () => {
    let caught;
    try {
      await gip({
        services: ["http://127.0.0.1:9/ip"],
        onlyCustomServices: true,
        ensure: 1,
        type: "ipv4",
        timeout: 1500,
        verbose: false,
        detailed: true,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_NO_VALID_IP");
    expect(caught.sources).toHaveLength(1);
    expect(caught.sources[0].ip).toBeNull();
    expect(caught.sources[0].error).toBeTruthy();
  });

  test("collectAll waits for every source even after ensure is met", async () => {
    const result = await gip({
      services: [getUrl("/ipv4-slow"), getUrl("/ipv4")],
      onlyCustomServices: true,
      ensure: 1,
      type: "ipv4",
      timeout: 3000,
      verbose: false,
      detailed: true,
      collectAll: true,
    });
    expect(result.ip).toBe("5.5.5.5");
    expect(result.sources.every((s) => s.ip === "5.5.5.5")).toBe(true);
  });

  test("concurrency limits parallel sources and validates its value", async () => {
    const ip = await gip({
      services: [getUrl("/ipv4?a"), getUrl("/ipv4?b")],
      onlyCustomServices: true,
      ensure: 2,
      type: "ipv4",
      timeout: 3000,
      verbose: false,
      concurrency: 1,
    });
    expect(ip).toBe("5.5.5.5");

    let caught;
    try {
      await gip({ concurrency: 0, verbose: false });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_INVALID_CONCURRENCY");
  });

  test("retries recover flaky services", async () => {
    const result = await gip({
      services: [getUrl("/flaky?1"), getUrl("/flaky?2")],
      onlyCustomServices: true,
      ensure: 2,
      type: "ipv4",
      timeout: 5000,
      verbose: false,
      retries: 1,
      detailed: true,
    });
    expect(result.ip).toBe("5.5.5.5");
    expect(result.sources.every((s) => s.attempts === 2)).toBe(true);
  });

  test("a pre-aborted signal rejects with ERR_GIP_ABORTED", async () => {
    const controller = new AbortController();
    controller.abort();
    let caught;
    try {
      await gip({
        services: [getUrl("/ipv4")],
        onlyCustomServices: true,
        ensure: 1,
        verbose: false,
        signal: controller.signal,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_ABORTED");
  });

  test("aborting mid-flight rejects promptly with ERR_GIP_ABORTED", async () => {
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 100);
    let caught;
    try {
      await gip({
        services: [getUrl("/slow")],
        onlyCustomServices: true,
        ensure: 1,
        timeout: 8000,
        verbose: false,
        signal: controller.signal,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_ABORTED");
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test("an invalid signal value is rejected", async () => {
    let caught;
    try {
      await gip({ signal: {}, verbose: false });
    } catch (err) {
      caught = err;
    }
    expect(caught.code).toBe("ERR_GIP_INVALID_SIGNAL");
  });

  test("exclude should not drop non-matching services", async () => {
    const ip = await gip({
      services: [getUrl("/ipv4")],
      exclude: ["example.com"],
      ensure: 1,
      type: "ipv4",
      timeout: 2000,
    });
    expect(ip).toBe("5.5.5.5");
  });
});
