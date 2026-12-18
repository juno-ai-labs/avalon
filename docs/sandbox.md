# Claude Code remote sandbox

Coding-agent sessions on this repository run in an ephemeral Linux container with no persistent
state and no Cloudflare credentials. This document is the authoritative
definition of that environment: the setup script, the network policy, and the
version parity we expect against CI and production. For the day-to-day commands
that bring the application up inside it, read
[the development environment guide](dev-environment.md).

Set up one environment. Rally needs Postgres, but not a separate database
service: the image ships Postgres 16 (`/usr/lib/postgresql/16`), and
`scripts/local-postgres.mjs` runs a throwaway cluster from it inside the
container.

### Network access

`Full`.

A restricted policy denies a host at the CONNECT tunnel with an opaque `403`,
which surfaces as an unrelated-looking client error rather than a network
message. If the policy must be narrowed, the hosts Rally reaches are:

| Host | Used by |
| --- | --- |
| `registry.npmjs.org` | `pnpm install` |
| `openrouter.ai` | Model calls from a locally run server, when a key is set |
| `api.cloudflare.com` | `wrangler` deploys and remote resources |
| MCP servers you point a session at | The server's MCP client |

A local-only session, the common case, needs only the first row. The tests reach
no outside host: OpenRouter, MCP servers, and Stripe are local doubles.

### Environment variables

```env
BASH_ENV=/etc/profile.d/zz-avalon-noproxy.sh
```

A provider key is optional and needed only when a session must reach the real
provider. Add it here rather than committing it:

```env
OPENROUTER_API_KEY=***
```

No secret from this environment is needed to run the tests, the database, or a
server locally; the keys a local server needs are ones you make up in `.env.local`.

The Node scripts (`pnpm dev:node`, `pnpm dev:platform`, the migrations) load
`.env.local` with `--env-file-if-exists`, and a variable already in the process
environment wins over the file, so a key set here reaches them with no further
step. `wrangler dev` reads neither: it takes secrets from
`apps/self-host/.dev.vars`
([the development environment guide](dev-environment.md#5-run-the-server-on-workers-locally)).

### Setup script

```bash
#!/bin/bash

# The image ships pnpm 10.x while the repository pins 11.13.1 through
# `packageManager`. Without this, dependency resolution in an agent session
# differs from the pnpm that gates the pull request in CI.
sudo -E corepack enable
corepack prepare pnpm@11.13.1 --activate

# -E is required to pass proxy info to apt-get.
sudo -E apt-get update

# Route the hosts whose clients break on the proxy's CONNECT tunnel around it.
# `undici`, which Node's fetch and wrangler both use, aborts
# mid-stream on that tunnel with an internal assertion, while a direct TLS dial
# to the same host succeeds because the proxy CA is trusted. HTTPS_PROXY stays
# set, so everything else keeps the proxy and its injected auth. See
# docs/sandbox-proxy.md before adding a host.
sudo tee /etc/profile.d/zz-avalon-noproxy.sh >/dev/null <<'PROFILE'
# Append only if absent, so nested shells re-sourcing this file do not grow the
# lists with duplicate entries.
for host in github.com objects.githubusercontent.com; do
  case ",$no_proxy," in
    *",$host,"*) ;;
    *) export no_proxy="${no_proxy:+$no_proxy,}$host" ;;
  esac
  case ",$NO_PROXY," in
    *",$host,"*) ;;
    *) export NO_PROXY="${NO_PROXY:+$NO_PROXY,}$host" ;;
  esac
done
unset host
PROFILE
sudo chmod 0644 /etc/profile.d/zz-avalon-noproxy.sh

# Login shells source /etc/profile.d/*; interactive non-login shells (the agent
# tool shell) source bashrc instead.
if ! grep -qF zz-avalon-noproxy.sh /etc/bash.bashrc 2>/dev/null; then
  printf '[ -r %s ] && . %s\n' \
    /etc/profile.d/zz-avalon-noproxy.sh /etc/profile.d/zz-avalon-noproxy.sh \
    | sudo tee -a /etc/bash.bashrc >/dev/null
fi
. /etc/profile.d/zz-avalon-noproxy.sh
```

Dependency installation and starting Postgres are deliberately **not** in this
script. They belong to the repository checkout rather than the image, and
`scripts/session-start.sh` runs them (`pnpm install --frozen-lockfile`, then
`pnpm db:start`) through the `SessionStart` hook in `.claude/settings.json` on
every session. Its log is `/tmp/rally-session-start.log`.

## Version parity

Snapshot taken 2026-12-17. Only the major Node version and the exact pnpm
version are parity requirements; the rest tracks the lockfile.

| | Production / CI | Sandbox |
| --- | --- | --- |
| Node.js | 22 (`engines`, `setup-node`) | 22.23.5 |
| pnpm | 11.13.1 (`packageManager`, `pnpm/action-setup`) | 10.33.0 on the image, 11.13.1 after `corepack prepare` |
| wrangler | from the lockfile (4.173.1) | same |
| workerd | from the lockfile | same |
| Postgres | 17 (the `postgres:17` service in `ci.yml`) | 16 from the image, through `pnpm db:start` |

CI runs `pnpm lint`, `pnpm typecheck && pnpm build` (the build is both Wrangler
dry-run bundles), and `pnpm test && pnpm test:scripts` against its Postgres
service. All of them run in the sandbox. The Postgres major differs:
`local-postgres.mjs` accepts 16 or later, so a migration that needs a feature
new in 17 passes CI and fails here.
