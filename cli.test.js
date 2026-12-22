import { describe, test, expect } from "bun:test";
import { spawnSync } from "node:child_process";

function runCli(args) {
  return spawnSync("node", ["cli.mjs", ...args], { encoding: "utf8", timeout: 15000 });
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

  test("--only-custom-services without --services exits 1", () => {
    const res = runCli(["--only-custom-services"]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("onlyCustomServices");
  });
});
