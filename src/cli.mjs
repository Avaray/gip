#!/usr/bin/env node
":"; //; command -v node >/dev/null 2>&1 && exec node "$0" "$@"; command -v bun >/dev/null 2>&1 && exec bun "$0" "$@"; command -v deno >/dev/null 2>&1 && exec deno run --allow-net "$0" "$@"; echo "Error: Please install node, bun, or deno" >&2; exit 1

import process from "node:process";
import gip from "./module.mjs";
import { IPv6_regex } from "./ip-regex.mjs";
import packageJson from "../package.json" with { type: "json" };

const jsonMode = process.argv.includes("--json");

function printUsage(stream = process.stdout) {
  stream.write(`Usage: gip [options]

Options:
  --ensure, -e <n>              Matching responses required before returning (default: 3)
  --type, -t <ipv4|ipv6|automatic>
                                IP version to retrieve (default: automatic)
  --timeout <ms>                Global timeout in milliseconds (default: 10000)
  --services, -s <url...>       Service URLs to add (or the only ones with --only-custom-services)
  --only-custom-services        Use only the services passed via --services
  --exclude <domain...>         Skip services whose domain matches (subdomains included)
  --no-cache, --nocache, -n     Append a cache-busting parameter to every request
  --json                        Machine-readable JSON output (errors as JSON on stderr)
  --verbose                     Show technical error details on failure
  --diagnose                    Report every source's answer, speed and failures, then exit
  --both                        Print both the IPv4 and the IPv6 result (labelled lines)
  --concurrency <n>             Query at most <n> sources at the same time
  --retries <n>                 Retry each failing source up to <n> times
  --detect-cgnat                Ask the router (UPnP) for its WAN address; CGNAT state shown with --verbose
  --cache                       Remember the result on disk; reuse it when all services fail
  --cache-file <path>           Cache file path (implies --cache)
  --cache-ttl <ms>              How long a cached result stays usable (default: 86400000)
  --version, -v                 Print version and exit
  --completion <shell>          Print a bash/zsh/fish completion script and exit
  --help, -h                    Print this help and exit

Exit codes: 0 on success, 1 on usage errors and runtime failures.
`);
}

const COMPLETION_FLAGS =
  "--ensure --type --timeout --services --only-custom-services --exclude " +
  "--no-cache --nocache --json --verbose --diagnose --both --concurrency " +
  "--retries --detect-cgnat --cache --cache-file --cache-ttl --completion " +
  "--version --help -e -t -s -n -v -h";

const COMPLETION_SCRIPTS = {
  bash: `# bash completion for gip
_gip() {
  local cur prev
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  case "$prev" in
    --type|-t)
      COMPREPLY=( $(compgen -W "ipv4 ipv6 automatic" -- "$cur") )
      return 0 ;;
    --completion)
      COMPREPLY=( $(compgen -W "bash zsh fish" -- "$cur") )
      return 0 ;;
    --ensure|-e|--timeout|--concurrency|--retries|--cache-ttl)
      return 0 ;;
  esac
  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "${COMPLETION_FLAGS}" -- "$cur") )
  fi
  return 0
}
complete -F _gip -o default gip
`,
  zsh: `#compdef gip
_gip() {
  _arguments -S \\
    '-e[Matching responses required]:number:' \\
    '--ensure=[Matching responses required]:number:' \\
    '-t[IP version to retrieve]:(ipv4 ipv6 automatic)' \\
    '--type=[IP version to retrieve]:(ipv4 ipv6 automatic)' \\
    '--timeout=[Global timeout in milliseconds]:milliseconds:' \\
    '-s[Add service URLs]:url:' \\
    '--services=[Add service URLs]:url:' \\
    '--only-custom-services[Use only the services passed via --services]' \\
    '--exclude=[Drop services by domain]:domain:' \\
    '-n[Append a cache-busting parameter]' \\
    '--no-cache[Append a cache-busting parameter]' \\
    '--nocache[Append a cache-busting parameter]' \\
    '--json[Machine-readable JSON output]' \\
    '--verbose[Show technical error details]' \\
    '--diagnose[Report every source, then exit]' \\
    '--both[Print both IPv4 and IPv6 results]' \\
    '--concurrency=[Max sources queried at once]:number:' \\
    '--retries=[Retry each failing source]:number:' \\
    '--detect-cgnat[Ask the router for its WAN address]' \\
    '--cache[Remember the last result on disk]' \\
    '--cache-file=[Cache file path]:file:_files' \\
    '--cache-ttl=[Cache TTL in milliseconds]:milliseconds:' \\
    '--completion=[Print completion script for shell]:(bash zsh fish)' \\
    '-v[Print version]' \\
    '--version[Print version]' \\
    '-h[Print usage]' \\
    '--help[Print usage]'
}
_gip "$@"
`,
  fish: `# fish completion for gip
complete -c gip -s e -l ensure -r -d "Matching responses required"
complete -c gip -s t -l type -r -a "ipv4 ipv6 automatic" -d "IP version to retrieve"
complete -c gip -l timeout -r -d "Global timeout in milliseconds"
complete -c gip -s s -l services -r -d "Add service URLs"
complete -c gip -l only-custom-services -f -d "Use only the services passed via --services"
complete -c gip -l exclude -r -d "Drop services by domain"
complete -c gip -s n -l no-cache -f -d "Append a cache-busting parameter"
complete -c gip -l nocache -f -d "Append a cache-busting parameter"
complete -c gip -l json -f -d "Machine-readable JSON output"
complete -c gip -l verbose -f -d "Show technical error details"
complete -c gip -l diagnose -f -d "Report every source, then exit"
complete -c gip -l both -f -d "Print both IPv4 and IPv6 results"
complete -c gip -l concurrency -r -d "Max sources queried at once"
complete -c gip -l retries -r -d "Retry each failing source"
complete -c gip -l detect-cgnat -f -d "Ask the router for its WAN address"
complete -c gip -l cache -f -d "Remember the last result on disk"
complete -c gip -l cache-file -r -d "Cache file path"
complete -c gip -l cache-ttl -r -d "Cache TTL in milliseconds"
complete -c gip -l completion -r -a "bash zsh fish" -d "Print completion script for shell"
complete -c gip -s v -l version -f -d "Print version"
complete -c gip -s h -l help -f -d "Print usage"
`,
};

function fail(message) {
  if (jsonMode) {
    console.error(JSON.stringify({ error: message, code: "ERR_GIP_USAGE" }));
  } else {
    console.error(`Error: ${message}`);
    printUsage(process.stderr);
  }
  process.exit(1);
}

function parseArguments(args) {
  const options = {
    services: [],
    exclude: [],
  };

  const collectValues = (flagName, fromIndex) => {
    const collected = [];
    let idx = fromIndex;
    while (idx + 1 < args.length && !args[idx + 1].startsWith("-")) {
      collected.push(args[++idx]);
    }
    if (collected.length === 0) fail(`${flagName} requires at least one value`);
    return { collected, lastIndex: idx };
  };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") {
      printUsage();
      process.exit(0);
    } else if (args[i] === "--ensure" || args[i] === "-e") {
      if (i + 1 >= args.length) fail("--ensure requires a value");
      const parsed = Number(args[++i]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        fail(
          `Invalid value for --ensure: '${args[i]}'. Expected a positive integer.`,
        );
      }
      options.ensure = parsed;
    } else if (args[i] === "--services" || args[i] === "-s") {
      const { collected, lastIndex } = collectValues("--services", i);
      options.services.push(...collected);
      i = lastIndex;
    } else if (args[i] === "--only-custom-services") {
      options.onlyCustomServices = true;
    } else if (args[i] === "--exclude") {
      const { collected, lastIndex } = collectValues("--exclude", i);
      options.exclude.push(...collected);
      i = lastIndex;
    } else if (args[i] === "--type" || args[i] === "-t") {
      if (i + 1 >= args.length) fail("--type requires a value");
      const typeArg = args[++i].toLowerCase();
      if (!["ipv4", "ipv6", "automatic"].includes(typeArg)) {
        fail(
          `Invalid value for --type: '${args[i]}'. Expected "ipv4", "ipv6", or "automatic".`,
        );
      }
      options.type = typeArg;
    } else if (args[i] === "--timeout") {
      if (i + 1 >= args.length) fail("--timeout requires a value");
      const parsed = Number(args[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        fail(
          `Invalid value for --timeout: '${args[i]}'. Expected a positive number of milliseconds.`,
        );
      }
      options.timeout = parsed;
    } else if (args[i] === "--concurrency") {
      if (i + 1 >= args.length) fail("--concurrency requires a value");
      const parsed = Number(args[++i]);
      if (!Number.isInteger(parsed) || parsed < 1) {
        fail(
          `Invalid value for --concurrency: '${args[i]}'. Expected a positive integer.`,
        );
      }
      options.concurrency = parsed;
    } else if (args[i] === "--retries") {
      if (i + 1 >= args.length) fail("--retries requires a value");
      const parsed = Number(args[++i]);
      if (!Number.isInteger(parsed) || parsed < 0) {
        fail(
          `Invalid value for --retries: '${args[i]}'. Expected a non-negative integer.`,
        );
      }
      options.retries = parsed;
    } else if (args[i] === "--diagnose") {
      options.diagnose = true;
    } else if (args[i] === "--both") {
      options.both = true;
    } else if (args[i] === "--detect-cgnat") {
      options.detectCgnat = true;
    } else if (args[i] === "--cache") {
      options.cache = true;
    } else if (args[i] === "--cache-file") {
      if (i + 1 >= args.length) fail("--cache-file requires a value");
      options.cache = args[++i];
    } else if (args[i] === "--cache-ttl") {
      if (i + 1 >= args.length) fail("--cache-ttl requires a value");
      const parsed = Number(args[++i]);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        fail(
          `Invalid value for --cache-ttl: '${args[i]}'. Expected a positive number of milliseconds.`,
        );
      }
      options.cacheTtl = parsed;
    } else if (args[i] === "--json") {
      options.json = true;
    } else if (args[i] === "--verbose") {
      options.verbose = true;
    } else if (
      args[i] === "--no-cache" ||
      args[i] === "--nocache" ||
      args[i] === "-n"
    ) {
      options.noCache = true;
    } else if (args[i] === "--completion") {
      if (i + 1 >= args.length) {
        fail("--completion requires a value (bash, zsh or fish)");
      }
      const shell = args[++i].toLowerCase();
      if (!Object.hasOwn(COMPLETION_SCRIPTS, shell)) {
        fail(
          `Invalid value for --completion: '${args[i]}'. Expected bash, zsh or fish.`,
        );
      }
      process.stdout.write(COMPLETION_SCRIPTS[shell]);
      process.exit(0);
    } else if (args[i] === "--version" || args[i] === "-v") {
      console.log(packageJson.version);
      process.exit(0);
    } else {
      fail(`Unknown argument '${args[i]}'.`);
    }
  }

  if (options.diagnose && options.both) {
    fail("--diagnose and --both cannot be combined");
  }
  if (options.both && options.type) {
    fail("--both cannot be combined with --type (it queries both families)");
  }

  return options;
}

function friendlyErrorLines(error, requestedType) {
  const unreachable =
    /ENETUNREACH|EAFNOSUPPORT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT/.test(
      Array.isArray(error.errors) ? error.errors.join(" ") : "",
    );

  switch (error.code) {
    case "ERR_GIP_NOT_ENOUGH": {
      const lines = [error.message];
      const counts = Object.values(error.found ?? {});
      if (counts.length > 0) {
        lines.push(
          `Try again, or lower --ensure to ${Math.max(...counts)} or less.`,
        );
      }
      return lines;
    }
    case "ERR_GIP_TIMEOUT":
      return [
        `Couldn't get your IP address within ${error.timeout}ms.`,
        "Services may be slow or unreachable. Try again, increase --timeout, or lower --ensure.",
      ];
    case "ERR_GIP_NO_VALID_IP": {
      if (requestedType === "ipv6" && unreachable) {
        return [
          "Couldn't get an IPv6 address.",
          "This machine may not have IPv6 connectivity. Check your network, or try: gip --type ipv4",
        ];
      }
      if (requestedType === "ipv4" && unreachable) {
        return [
          "Couldn't get an IPv4 address.",
          "This machine may not have network connectivity. Check your connection and try again.",
        ];
      }
      if (unreachable) {
        return [
          "Couldn't get your IP address.",
          "Check your internet connection and try again.",
        ];
      }
      return [
        "Couldn't get your IP address.",
        "All services failed to answer. Try again in a moment.",
      ];
    }
    default:
      return [error.message];
  }
}

function tallySources(sources) {
  const counts = { ipv4: new Map(), ipv6: new Map() };
  for (const source of sources) {
    if (!source.ip) continue;
    const family = IPv6_regex.test(source.ip) ? "ipv6" : "ipv4";
    counts[family].set(source.ip, (counts[family].get(source.ip) || 0) + 1);
  }
  const top = (family) => {
    const entries = Array.from(counts[family].entries()).sort(
      (a, b) => b[1] - a[1],
    );
    return entries.length ? { ip: entries[0][0], count: entries[0][1] } : null;
  };
  return { ipv4: top("ipv4"), ipv6: top("ipv6") };
}

function printDiagnose(report) {
  const tally = tallySources(report.sources);
  console.log("gip diagnose");
  for (const family of ["ipv4", "ipv6"]) {
    const top = tally[family];
    console.log(
      `${family.toUpperCase()}: ${top ? `${top.ip} (${top.count} source${top.count === 1 ? "" : "s"})` : "unavailable"}`,
    );
  }
  console.log("");
  for (const source of report.sources) {
    const answer = source.ip ?? "FAILED";
    const detail = source.error ? ` (${source.error.slice(0, 60)})` : "";
    console.log(
      `${source.kind.padEnd(6)} ${source.source} -> ${answer}${detail} [${source.latencyMs}ms]`,
    );
  }
  const answered = report.sources.filter((s) => s.ip).length;
  console.log(`\n${answered}/${report.sources.length} sources answered`);
  if (report.cgnat) {
    console.log(
      `Router WAN: ${report.cgnat.routerIp ?? "unavailable"} (${report.cgnat.kind})`,
    );
  }
  return tally.ipv4 || tally.ipv6 ? 0 : 1;
}

let cliOptions = {};
try {
  cliOptions = parseArguments(process.argv.slice(2));
  const { json, diagnose, both, ...gipOptions } = cliOptions;
  const baseOptions = {
    ...gipOptions,
    timeout: cliOptions.timeout ?? 10000,
    verbose: false,
  };

  if (diagnose) {
    const report = await gip({
      ...baseOptions,
      detailed: true,
      collectAll: true,
    });
    if (json) {
      console.log(JSON.stringify(report));
      const tally = tallySources(report.sources);
      if (!tally.ipv4 && !tally.ipv6) process.exitCode = 1;
    } else {
      process.exitCode = printDiagnose(report);
    }
  } else if (both) {
    const settled = await Promise.allSettled([
      gip({ ...baseOptions, type: "ipv4", detailed: true }),
      gip({ ...baseOptions, type: "ipv6", detailed: true }),
    ]);
    const ips = settled.map((run) =>
      run.status === "fulfilled" ? run.value.ip : null,
    );
    if (json) {
      console.log(JSON.stringify({ ipv4: ips[0], ipv6: ips[1] }));
    } else {
      console.log(`IPv4: ${ips[0] ?? "unavailable"}`);
      console.log(`IPv6: ${ips[1] ?? "unavailable"}`);
      settled.forEach((run, index) => {
        if (run.status === "rejected") {
          const requestedType = index === 0 ? "ipv4" : "ipv6";
          for (const line of friendlyErrorLines(run.reason, requestedType)) {
            console.error(line);
          }
        }
      });
    }
    if (settled.some((run) => run.status === "rejected")) {
      process.exitCode = 1;
    }
  } else {
    const result = await gip({ ...baseOptions, detailed: true });
    if (json) {
      const payload = { ip: result.ip, type: result.type };
      if (result.cached) payload.cached = true;
      console.log(JSON.stringify(payload));
    } else {
      console.log(result.ip);
      if (result.cached) {
        console.error(
          `Note: using the cached address saved at ${new Date(result.cached.ts).toISOString()}.`,
        );
      }
      if (cliOptions.verbose && result.cgnat) {
        if (result.cgnat.kind === "cgnat") {
          console.error(
            `Note: your router reports a CGNAT address (${result.cgnat.routerIp}); your public IPv4 address is shared with other customers.`,
          );
        } else if (result.cgnat.kind === "private") {
          console.error(
            `Note: your router reports a private WAN address (${result.cgnat.routerIp}); you may be behind another NAT.`,
          );
        }
      }
    }
  }
} catch (error) {
  if (jsonMode) {
    const { message, code, name, stack, cause, ...details } = error;
    console.error(
      JSON.stringify({
        error: message,
        code: code ?? "ERR_GIP_ERROR",
        ...details,
      }),
    );
  } else {
    const lines = friendlyErrorLines(error, cliOptions.type);
    for (const line of lines) console.error(line);
    if (cliOptions.verbose && lines[0] !== error.message) {
      console.error(`Details: ${error.message}`);
    }
  }
  process.exitCode = 1;
}
