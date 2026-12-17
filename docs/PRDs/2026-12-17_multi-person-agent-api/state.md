- [x] planned
- [x] in progress
- [ ] completed

## Acceptance record

Last run 2026-12-17.

| # | How it is proven | Result |
| --- | --- | --- |
| 1 | `stateless.test.ts`, the OpenAI SDK against the server | Pass |
| 2, 3 | `stateless.test.ts`, and live on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5` with the real decision model | Pass |
| 4 | `stateless.test.ts`. Live, both models decline Theo's request and name Maya without calling | Pass |
| 5 | `sessions.test.ts`, and live with each person's token on a shared MCP server | Pass |
| 6, 7, 8, 9, 17 | `sessions.test.ts` | Pass |
| 10 | `apps/platform/test/platform.test.ts` | Pass |
| 11 | `pnpm --filter @rally/server live` against the Worker on workerd (`wrangler dev`, Hyperdrive's local connection to Postgres): flows 1 to 8 pass on both models. A deploy to Cloudflare itself is not done: the account's API token is read-only, so it cannot create the Worker, Hyperdrive config or tunnel to a reachable Postgres | Partly |
| 12 | The server suite on Node over Postgres, and `pnpm --filter @rally/server live` against the Node server: flows 1 to 8 pass on both models | Pass |
| 13 | `store-suite.test.ts` | Pass |
| 14 | The Open Responses compliance suite (`bun run test:compliance`) against the self-host server on Node, on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5`: all 10 HTTP tests pass. The 7 WebSocket tests fail: Rally has no WebSocket mode, and the PRD never asks for one (non-goal 3 rules out sockets for end users; a socket for developer backends was not considered) | Run and recorded, as the item asks |
| 15 | `apps/self-host/test/code-mode.test.ts` on workerd | Pass |
| 16 | `compact.test.ts`, and live on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5` | Pass |
| Model usability | `pnpm --filter @rally/server live` on Node and on workerd, on both models: all 14 checks each run | Pass |

The live runs found three defects, fixed in the same change:

- A personal tool's note forbade rather than described ("Only a request from
  Maya may use it"), and models then refused the tool to Maya herself (0 of
  5). [`writing-prompts.md`](../../writing-prompts.md) has the wording that
  replaced it and the rates.
- A tool several people brought with their own tokens was described as
  belonging to all of them, and `gpt-4o-mini` told Theo only Maya and Theo
  could ask (0 of 8).
- A call OpenRouter routes through the key owner's own provider key reports
  `cost: 0` and the provider's share in `cost_details.upstream_inference_cost`
  with `is_byok: true`. Rally read only `cost`, so addressing looked free and a
  hosted account would not have been charged for it.
- The suite's first run (acceptance 14) passed 2 of its 10 HTTP tests: the
  response object left out the settings Open Responses requires (`tools`,
  `temperature`, `store` and the rest) and `usage` had no token details. The
  response now echoes the request with the Responses defaults and carries
  cached and reasoning tokens from the upstream.

## Not done

On 2026-12-17 the founder chose to leave both items below undone rather than
add a Cloudflare token with edit rights.

- **Acceptance 11 on Cloudflare itself.** The account's API token has only
  read permissions. A token with Workers Scripts, Hyperdrive, Cloudflare
  Tunnel, Access and DNS edit rights lets the deploy run: a tunnel from a
  Postgres to Cloudflare, Hyperdrive over it, the self-host Worker, then
  `pnpm --filter @rally/server live` against the deployed URL.
- **Deleting the old product's Cloudflare resources.** The founder approved
  deleting every `avalon-*` and `rally-*` Worker, D1 database and R2 bucket
  and keeping `dataroom-*`. The same read-only token blocks it, and the R2
  S3 keys in the environment are read-only too (a bucket delete returns
  `AccessDenied`).
