import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { spawnSync, spawn } from "node:child_process";
import http from "node:http";

let server;
let baseUrl;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("203.0.113.7\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => {
  server.close();
});

function runCli(args) {
  return spawnSync("node", ["cli.mjs", ...args], { encoding: "utf8", timeout: 15000 });
}

// Async variant for tests whose child process talks to the in-process
// fixture server above: spawnSync would block the event loop and the
// server could never answer.
function runCliAsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", ["cli.mjs", ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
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
      "--services", "http://127.0.0.1:9/ip",
      "--only-custom-services",
      "--ensure", "1",
      "--timeout", "800",
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("No valid IP addresses found");
    expect(res.stderr).not.toContain("is not defined");
  });

  test("--json success prints a JSON object to stdout", async () => {
    const res = await runCliAsync([
      "--json",
      "--only-custom-services",
      "--services", `${baseUrl}/ip`,
      "--ensure", "1",
      "--type", "ipv4",
      "--timeout", "8000",
    ]);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({ ip: "203.0.113.7", type: "ipv4" });
  }, 10000);

  test("--json runtime error prints a JSON object with code to stderr", () => {
    const res = runCli([
      "--json",
      "--only-custom-services",
      "--services", "http://127.0.0.1:9/ip",
      "--ensure", "1",
      "--timeout", "800",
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

  test("--only-custom-services without --services exits 1", () => {
    const res = runCli(["--only-custom-services"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("onlyCustomServices");
  });
});
