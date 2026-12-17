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
| 11 | `pnpm --filter @rally/server live` against the Worker on workerd (`wrangler dev`, Hyperdrive's local connection to Postgres): flows 1 to 8 pass on both models. A deploy to Cloudflare itself is not done: it needs a Postgres Cloudflare can reach, and no database provider key was given | Partly |
| 12 | The server suite on Node over Postgres, and `pnpm --filter @rally/server live` against the Node server: flows 1 to 8 pass on both models | Pass |
| 13 | `store-suite.test.ts` | Pass |
| 14 | The Open Responses acceptance tests | Not run: installing the suite was refused in this environment |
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

