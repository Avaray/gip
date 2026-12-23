import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync, spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));

let server;
let baseUrl;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url.startsWith("/error")) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
      return;
    }
    if (req.url.startsWith("/slow")) {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("203.0.113.7\n");
        }
      }, 2400);
      req.on("close", () => clearTimeout(timer));
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(
      req.url.startsWith("/other")
        ? "198.51.100.9\n"
        : req.url.startsWith("/ip6")
          ? "2001:db8::1\n"
          : "203.0.113.7\n",
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});

function runCli(args) {
  return spawnSync("node", [cliPath, ...args], {
    encoding: "utf8",
    timeout: 15000,
  });
}

// Async variant for tests whose child process talks to the in-process
// fixture server above: spawnSync would block the event loop and the
// server could never answer.
function runCliAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [cliPath, ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

describe("gip CLI arguments", () => {
  test("--help prints usage and exits 0", () => {
    const res = runCli(["--help"]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("Usage:");
  });

  test("--version prints a version and exits 0", () => {
    const res = runCli(["--version"]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  test("unknown argument exits 1", () => {
    const res = runCli(["--bogus"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Unknown argument");
  });

  test("--ensure without a value exits 1", () => {
    const res = runCli(["--ensure"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("--ensure");
  });

  test("--ensure with a fractional value exits 1", () => {
    const res = runCli(["--ensure", "2.5"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("ensure");
  });

  test("--services without values exits 1", () => {
    const res = runCli(["--services"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("--services requires at least one value");
  });

  test("--services with --only-custom-services parses service URLs", () => {
    const res = runCli([
      "--services",
      "http://127.0.0.1:9/ip",
      "--only-custom-services",
      "--ensure",
      "1",
      "--timeout",
      "800",
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Couldn't get your IP address.");
    expect(res.stderr).not.toContain("is not defined");
  });

  test("--json success prints a JSON object to stdout", async () => {
    const res = await runCliAsync([
      "--json",
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      "--ensure",
      "1",
      "--type",
      "ipv4",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ ip: "203.0.113.7", type: "ipv4" });
  }, 10000);

  test("exits promptly after success even with a source in retry backoff", async () => {
    // /error fails instantly and cycles through backoffs of 100..700ms;
    // /slow answers at ~2.4s, landing inside the 700ms backoff. The CLI
    // must exit right after printing, not wait out the backoff timer.
    const res = await new Promise((resolve, reject) => {
      const child = spawn("node", [
        cliPath,
        "--only-custom-services",
        "--services",
        `${baseUrl}/error`,
        `${baseUrl}/slow`,
        "--ensure",
        "1",
        "--timeout",
        "30000",
        "--retries",
        "7",
      ]);
      let stdout = "";
      let outAt = null;
      child.stdout.on("data", (chunk) => {
        if (outAt === null) outAt = Date.now();
        stdout += chunk;
      });
      child.stderr.on("data", () => {});
      child.on("error", reject);
      child.on("close", (status) =>
        resolve({ status, stdout, outAt, closedAt: Date.now() }),
      );
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("203.0.113.7");
    expect(res.closedAt - res.outAt).toBeLessThan(150);
  }, 10000);

  test("--json runtime error prints a JSON object with code to stderr", () => {
    const res = runCli([
      "--json",
      "--only-custom-services",
      "--services",
      "http://127.0.0.1:9/ip",
      "--ensure",
      "1",
      "--timeout",
      "800",
    ]);
    expect(res.status).toBe(1);
    const payload = JSON.parse(res.stderr.trim().split("\n")[0]);
    expect(payload.code).toBe("ERR_GIP_NO_VALID_IP");
    expect(payload.error).toContain("No valid IP addresses found");
  });

  test("--json unknown argument prints a JSON usage error", () => {
    const res = runCli(["--json", "--bogus"]);
    expect(res.status).toBe(1);
    const payload = JSON.parse(res.stderr.trim().split("\n")[0]);
    expect(payload.code).toBe("ERR_GIP_USAGE");
  });

  test("unreachable services produce a friendly error without technical details", () => {
    const res = runCli([
      "--only-custom-services",
      "--services",
      "http://127.0.0.1:9/ip",
      "--ensure",
      "1",
      "--type",
      "ipv4",
      "--timeout",
      "800",
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Couldn't get an IPv4 address.");
    expect(res.stderr).toContain("may not have network connectivity");
    expect(res.stderr).not.toContain("ECONNREFUSED");
  });

  test("--verbose appends technical details to the friendly error", () => {
    const res = runCli([
      "--only-custom-services",
      "--services",
      "http://127.0.0.1:9/ip",
      "--ensure",
      "1",
      "--type",
      "ipv4",
      "--timeout",
      "800",
      "--verbose",
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Couldn't get an IPv4 address.");
    expect(res.stderr).toContain("Details:");
    expect(res.stderr).toContain("ECONNREFUSED");
  });

  test("not-enough error shows spaced counts and a lower-ensure hint", async () => {
    const res = await runCliAsync([
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      `${baseUrl}/other`,
      "--ensure",
      "2",
      "--type",
      "ipv4",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("203.0.113.7 (1)");
    expect(res.stderr).toContain("198.51.100.9 (1)");
    expect(res.stderr).toContain("lower --ensure to 1 or less");
  }, 10000);

  test("--diagnose --json prints a per-source report", async () => {
    const res = await runCliAsync([
      "--diagnose",
      "--json",
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      "--ensure",
      "1",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(0);
    const report = JSON.parse(res.stdout);
    expect(report.sources).toHaveLength(1);
    expect(report.sources[0].kind).toBe("http");
    expect(report.sources[0].ip).toBe("203.0.113.7");
  }, 10000);

  test("--diagnose prints a human-readable tally", async () => {
    const res = await runCliAsync([
      "--diagnose",
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      `${baseUrl}/ip6`,
      "--ensure",
      "1",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("IPV4: 203.0.113.7 (1 source)");
    expect(res.stdout).toContain("IPV6: 2001:db8::1 (1 source)");
    expect(res.stdout).toContain("2/2 sources answered");
  }, 10000);

  test("--both prints labelled IPv4 and IPv6 results", async () => {
    const res = await runCliAsync([
      "--both",
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      `${baseUrl}/ip6`,
      "--ensure",
      "1",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("IPv4: 203.0.113.7");
    expect(res.stdout).toContain("IPv6: 2001:db8::1");
  }, 10000);

  test("--both --json prints both addresses", async () => {
    const res = await runCliAsync([
      "--both",
      "--json",
      "--only-custom-services",
      "--services",
      `${baseUrl}/ip`,
      `${baseUrl}/ip6`,
      "--ensure",
      "1",
      "--timeout",
      "8000",
    ]);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      ipv4: "203.0.113.7",
      ipv6: "2001:db8::1",
    });
  }, 10000);

  test("--concurrency with an invalid value exits 1", () => {
    const res = runCli(["--concurrency", "0"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("--concurrency");
  });

  test("--cache-file stores the result on disk", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "gip-cli-cache-"));
    const cacheFile = path.join(dir, "last.json");
    try {
      const res = await runCliAsync([
        "--json",
        "--only-custom-services",
        "--services",
        `${baseUrl}/ip`,
        "--ensure",
        "1",
        "--type",
        "ipv4",
        "--timeout",
        "8000",
        "--cache-file",
        cacheFile,
      ]);
      expect(res.status).toBe(0);
      const saved = JSON.parse(await fs.readFile(cacheFile, "utf8"));
      expect(saved.ip).toBe("203.0.113.7");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 10000);

  test("--completion prints a completion script for each shell", () => {
    const bash = runCli(["--completion", "bash"]);
    expect(bash.status).toBe(0);
    expect(bash.stdout).toContain("complete -F _gip");
    expect(bash.stdout).toContain("--diagnose");

    const zsh = runCli(["--completion", "zsh"]);
    expect(zsh.status).toBe(0);
    expect(zsh.stdout).toContain("#compdef gip");
    expect(zsh.stdout).toContain("--type=");

    const fish = runCli(["--completion", "fish"]);
    expect(fish.status).toBe(0);
    expect(fish.stdout).toContain("complete -c gip -l diagnose");
  });

  test("--completion with an unknown shell exits 1", () => {
    const res = runCli(["--completion", "tcsh"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("--completion");
  });

  test("--completion without a value exits 1", () => {
    const res = runCli(["--completion"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("--completion requires a value");
  });

  test("--only-custom-services without --services exits 1", () => {
    const res = runCli(["--only-custom-services"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("onlyCustomServices");
  });
});
