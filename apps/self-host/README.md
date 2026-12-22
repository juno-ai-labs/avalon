# Rally self-host template

The Rally server, ready to run on your own infrastructure. All three ways run
the same server from `@rally/server`; only Workers has Code Mode.

| To run it on | Follow |
| --- | --- |
| Docker, Railway or Render | [Docker](https://rallywith.ai/docs/self-hosting/docker) |
| Node, on a machine of your own | [Node](https://rallywith.ai/docs/self-hosting/node) |
| Cloudflare Workers | [Cloudflare Workers](https://rallywith.ai/docs/self-hosting/cloudflare) |

Start with [Self-hosting](https://rallywith.ai/docs/self-hosting), which has
what you need and how to check that it works.
[Configuration](https://rallywith.ai/docs/self-hosting/configuration) lists
every variable, and
[Upgrades and operations](https://rallywith.ai/docs/self-hosting/operations)
covers new versions, logs and TLS. The same pages are in this repository, in
[`apps/docs/content/self-hosting`](../docs/content/self-hosting).

## What is in this folder

| File | What it does |
| --- | --- |
| `src/node.ts` | The server on Node: applies migrations, serves, and lets running turns finish on SIGTERM. The root `Dockerfile` runs its bundle. |
| `src/worker.ts` | The server on Workers. It does not apply migrations. |
| `wrangler.jsonc` | The Worker's settings: placement, Hyperdrive and the Code Mode binding. |

Copy the folder, and change what you need in the configuration object in
`src/node.ts` or `src/worker.ts`.
[Customize](https://rallywith.ai/docs/self-hosting/customize) has every option.
