// Runtime smoke test for Node.js and Deno: imports the module, serves a
// bare IP from a local loopback server, and round-trips it through gip().
// No external network is involved, so this is safe to run in CI.
//
//   node scripts/smoke.mjs
//   deno run --allow-net scripts/smoke.mjs

import http from "node:http";
import process from "node:process";
import gip from "../src/module.mjs";

const EXPECTED_IP = "203.0.113.7";

function fail(message) {
  console.error(`SMOKE FAIL: ${message}`);
  process.exit(1);
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end(`${EXPECTED_IP}\n`);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const base = `http://127.0.0.1:${port}`;

try {
  const ip = await gip({
    services: [`${base}/a`, `${base}/b`, `${base}/c`],
    onlyCustomServices: true,
    ensure: 2,
    type: "ipv4",
    timeout: 5000,
    verbose: false,
  });
  if (ip !== EXPECTED_IP) {
    fail(`expected ${EXPECTED_IP}, got ${ip}`);
  }
  console.log(
    `SMOKE OK: gip() returned ${ip} via local server on port ${port}`,
  );
} catch (error) {
  fail(error.message);
} finally {
  server.close();
}

process.exit(0);
