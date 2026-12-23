# 🐷 GIP (Get IP)

Dependency-free, [TypeScript](https://www.typescriptlang.org/)-friendly module and
[CLI](https://en.wikipedia.org/wiki/Command-line_interface) tool to quickly retrieve your real public [IPv4](https://en.wikipedia.org/wiki/IPv4) or [IPv6](https://en.wikipedia.org/wiki/IPv6) address.

## [Module](https://nodejs.org/api/esm.html#modules-ecmascript-modules) installation

Use your favorite package manager to install **GIP** as a dependency in your project:

```sh
# with NPM
npm install gip

# with PNPM
pnpm add gip

# with Bun
bun add gip

# with Deno
deno add npm:gip
```

## [Module](https://nodejs.org/api/esm.html#modules-ecmascript-modules) usage

```js
import gip from "gip";

try {
  const ip = await gip();
  console.log(ip);
} catch (error) {
  console.log(`Can't get your IP. Reason: ${error}`);
}
```

Usage with **options**

```js
import gip from "gip";

const options = {
  services: ["ipv4.icanhazip.com", "ifconfig.me/ip"],
  ensure: 10,
  verbose: true,
  type: "ipv4",
};

try {
  const ip = await gip(options);
  console.log(ip);
} catch (error) {
  console.log(`Can't get your IP. Reason: ${error}`);
}
```

**Module options**

| Option               | Type                              | Default          | Description                   |
| -------------------- | --------------------------------- | ---------------- | ----------------------------- |
| `services`           | `string[]`                        | built-ins merged | Custom echo-service URLs      |
| `onlyCustomServices` | `boolean`                         | `false`          | Use only `services`           |
| `exclude`            | `string[]`                        | —                | Drop services by domain       |
| `ensure`             | `number`                          | `3`              | Agreeing answers required     |
| `timeout`            | `number`                          | `10000`          | Global timeout, ms            |
| `type`               | `"ipv4" \| "ipv6" \| "automatic"` | `"automatic"`    | Address family to fetch       |
| `noCache`            | `boolean`                         | `false`          | Cache-busting query parameter |
| `verbose`            | `boolean`                         | `true`           | Log failed services to stderr |
| `onError`            | `function`                        | —                | Per-service failure callback  |

## [CLI](https://en.wikipedia.org/wiki/Command-line_interface) installation

```sh
# with NPM
npm install -g gip

# with PNPM
pnpm add -g gip

# with Bun
bun install -g gip

# with Deno
deno install -g npm:gip
```

## [CLI](https://en.wikipedia.org/wiki/Command-line_interface) usage

```sh
gip
# 133.74.20.69

gip --ensure 10
# 133.74.20.69

gip --type ipv6
# 2001:0db8:85a3:0000:0000:8a2e:0370:7334

gip --services "https://ipv4.icanhazip.com/" "https://ifconfig.me/ip"
# 133.74.20.69

gip --services "https://ifconfig.me/ip" --only-custom-services
# use only your own services, skip the built-in lists

gip --exclude "icanhazip.com"
# skip every service on that domain (and its subdomains)

gip --help
# show all available flags
```

**CLI options**

| Flag                            | Default     | Description                    |
| ------------------------------- | ----------- | ------------------------------ |
| `--ensure`, `-e`                | `3`         | Agreeing answers required      |
| `--type`, `-t`                  | `automatic` | `ipv4`, `ipv6`, or `automatic` |
| `--timeout`                     | `10000`     | Global timeout, ms             |
| `--services`, `-s`              | —           | Add service URLs               |
| `--only-custom-services`        | off         | Use only `--services`          |
| `--exclude`                     | —           | Drop services by domain        |
| `--no-cache`, `--nocache`, `-n` | off         | Cache-busting query parameter  |
| `--json`                        | off         | JSON output, errors on stderr  |
| `--verbose`                     | off         | Show technical error details   |
| `--version`, `-v`               | —           | Print version and exit         |
| `--help`, `-h`                  | —           | Print usage and exit           |

## [CLI](https://en.wikipedia.org/wiki/Command-line_interface) usage without installation

```sh
# with NPM
npx gip

# with PNPM
pnx gip

# with Bun
bunx gip

# with Deno
deno run --allow-net npm:gip
```

## Additional info

- Passing your own services will not prioritize them. You will get the answer from the fastest responding service anyway. Use `--only-custom-services` (module: `onlyCustomServices`) to skip the built-in lists entirely.
- `--exclude` (module: `exclude`) drops services by domain — an entry matches a service host exactly or as a parent domain, so `--exclude icanhazip.com` also removes its subdomains. This filters services, not returned addresses. It is also a privacy control: by default every call queries dozens of third-party echo services that can see your public address, so excluding a service (or using `--only-custom-services`, above) limits where your address is sent.
- `--json` (CLI) prints machine-readable output: `{"ip":"...","type":"ipv4"}` on stdout on success, and an `{"error":"...","code":"ERR_GIP_..."}` object on stderr on failure. Exit codes are `0` on success and `1` on any failure (see `gip --help`).
- Module errors are `Error` objects with a stable `code` (`ERR_GIP_*`) and details such as `found`, `errors`, `timeout`, and `ensure` — branch on `code`, not on the message text. Use the `onError` callback to observe per-service failures without console noise, and the named `services` export to inspect the built-in lists.
- If you pass a service without a specified [protocol](https://en.wikipedia.org/wiki/Hypertext_Transfer_Protocol),
  [HTTPS](https://en.wikipedia.org/wiki/HTTPS) will be used.
- IP family enforcement (`family: 4` / `family: 6`) is applied at the DNS-resolution level via `node:http` / `node:https`.
  This means even dual-stack (IPv4 + IPv6) domains are forced to resolve using the correct address family.
- Lists of built-in services are located in [services.mjs](https://github.com/Avaray/gip/blob/main/src/services.mjs). If you know any
  reliable services, feel free to contribute.

## License

[MIT License](LICENSE)
