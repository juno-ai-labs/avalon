- [x] planned
- [x] in progress
- [ ] completed

## Acceptance record

Last run 2026-12-17. The founder then named three testing models, pinned to
dated versions: `deepseek/deepseek-v4.1-flash-1214` (the default),
`openai/gpt-6.1-terra` and `google/gemini-4-neon`. Rows that name
`openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5` ran before that; row 11
and the live rows' deployed runs are on the three testing models.

| # | How it is proven | Result |
| --- | --- | --- |
| 1 | `stateless.test.ts`, the OpenAI SDK against the server | Pass |
| 2, 3 | `stateless.test.ts`, and live on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5` with the real decision model | Pass |
| 4 | `stateless.test.ts`. Live, both models decline Theo's request and name Maya without calling | Pass |
| 5 | `sessions.test.ts`, and live with each person's token on a shared MCP server | Pass |
| 6, 7, 8, 9, 17 | `sessions.test.ts` | Pass |
| 10 | `apps/platform/test/platform.test.ts` | Pass |
| 11 | Deployed on 2026-12-17: the self-host Worker on Cloudflare, over Hyperdrive (caching off) to a PlanetScale Postgres, migrated through Hyperdrive. `pnpm --filter @rally/server live` against the deployed URL on each testing model: every flow passes, flow 8 included, except the shared-MCP check. Against the public echo server (`scripts/live-mcp-worker.ts`, deployed as `rally-live-mcp` on the account's `workers.dev`) it passes on all three models with Rally on Node, but the deployed Worker cannot reach a Worker on its own account's `workers.dev`; see Not done | Partly |
| 12 | The server suite on Node over Postgres, and `pnpm --filter @rally/server live` against the Node server: flows 1 to 8 pass on both models | Pass |
| 13 | `store-suite.test.ts` | Pass |
| 14 | The Open Responses compliance suite (`bun run test:compliance`) against the self-host server on Node, on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5`: all 10 HTTP tests pass. The 7 WebSocket tests fail: Rally has no WebSocket mode, and the PRD never asks for one (non-goal 3 rules out sockets for end users; a socket for developer backends was not considered) | Run and recorded, as the item asks |
| 15 | `apps/self-host/test/code-mode.test.ts` on workerd | Pass |
| 16 | `compact.test.ts`, and live on `openai/gpt-4o-mini` and `anthropic/claude-haiku-4.5` | Pass |
| Model usability | `pnpm --filter @rally/server live` on Node and on workerd, on both models: all 14 checks each run | Pass |

The live runs found these defects, each fixed in the change that found it:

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
- Flow 7 failed on Neon. A queued message is stored before the earlier
  turn's answer, so the queued turn's model input ended with that answer.
  Neon refused it as assistant prefill (400), and the other two models
  answered the wrong question. A turn now reads each message where the
  agent first read it, after the last item stored before the next turn
  started, so the queued turn and every later one read the history in order;
  `queued-turn-order.test.ts` covers both.
- Flow 8 failed on the slower models. The server was right: a turn whose
  caller left reads its model call to the end, stores what the model wrote
  and stops without releasing, and the next request after its lease lapses
  reports it `interrupted`. The flow posted 35 seconds after the abort, while
  a slow model's call was still being read and the lease still renewed. It
  now waits for the turn's items, then for the lease. An earlier note here
  blamed Workers' 30 seconds of `waitUntil`; that was wrong.

## Not done

- **The shared-MCP check against the deployed Worker.** Cloudflare does not
  let a Worker `fetch` another Worker on the same zone, and every Worker on
  the account's `workers.dev` shares one. The echo server needs a custom
  domain on another zone, such as one of the account's unused domains, which
  is the founder's to choose; then rerun with `LIVE_MCP_URL` set to it.

## The old product's Cloudflare resources

Deleted on 2026-12-17, as the founder approved: every `avalon-*` and
`rally-*` Worker (14), Workflow (5), queue (22), KV namespace (2) and D1
database (6), and the `avalon-global-observability` bucket. On the founder's
later word, the data room went too: the `dataroom-core` Worker (which served
`document-lake.com`), its workflow, queue, D1 database, `OAUTH_KV` namespace
and both `dataroom-blobs` buckets. Kept: `relay`, and the
`production-relay-oauth` and `INFERENCE_PRICING_CACHE` namespaces; the
`document-lake.com` zone itself is untouched. `relay` had a service binding to
`avalon-api-global`; the founder chose to delete that Worker anyway, so
relay's `RALLY` calls now fail and its next deploy needs the binding removed.

The other nine `avalon-*` and `rally-*` R2 buckets held more than a thousand
objects each, and a bucket must be empty to be deleted. Each has a lifecycle
rule that expires every object older than a day; the buckets are deleted
once Cloudflare has emptied them.
