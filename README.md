# Rally

Rally is an open source inference and agent API for conversations with two or
more people and one agent. Each person can bring their own tools and
credentials beside the ones the agent shares, and every tool call is checked
against the person whose message started it. A message one person says to
another gets no reply; a message to the agent gets one. Deciding which is a
model call of its own before the answer starts; an app whose agent answers
every message sets `addressing.mode: "always"` and skips it and its latency.

It comes in two shapes:

- **Stateless** `POST /v1/responses`: OpenAI's Responses API plus
  `participants`, `author` on each message, and `addressing`. The OpenAI SDK
  works against it unchanged. You keep the transcript and run your own
  function tools.
- **Stateful** `/v1/sessions`: Rally keeps the conversation in Postgres, runs
  MCP tools with each person's own token, hands function tools back to your
  backend, and can run the agent's programs in Code Mode.

Every model call goes through [OpenRouter](https://openrouter.ai/), so any
model it offers works, and every response reports its cost.

Rally is meant to be self-hosted. Juno AI Labs also runs it as a hosted
platform with prepaid credits.

## Run it

Node.js 22.20 or newer and the pnpm version pinned in `package.json`.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm db:start                # a local Postgres on port 54329
cp .env.example .env.local   # then set RALLY_API_KEYS, OPENROUTER_API_KEY, RALLY_CREDENTIAL_KEY
pnpm db:migrate
pnpm dev:node                # http://localhost:8787
```

```sh
curl http://localhost:8787/v1/responses \
  -H "Authorization: Bearer $RALLY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "input": [{"role": "user", "author": "p_maya", "content": "Atlas, what is 17 times 23?"}]
  }'
```

To run it yourself, with Docker (on Railway, Render or any host), on Node, or
on Cloudflare Workers, follow the [self-hosting guide](https://rallywith.ai/docs/self-hosting).

## Repository

```text
packages/server      The API: createRallyServer, the session store and its Postgres adapter, MCP, Code Mode
packages/contracts   The wire schemas
apps/self-host       The template a self-hoster deploys: Workers or Node
apps/platform        The hosted platform: accounts, API keys, credits, Stripe
apps/console         The hosted platform's web console
apps/docs            The public documentation site, served at rallywith.ai/docs
sdks                 Client libraries: TypeScript, Python, Go, Rust, Ruby
examples             Terminal, browser and OpenAI-migration example apps
docs                 Architecture, decisions and how we work
```

## Quality commands

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm docs:check
```

## Documentation

To build on Rally, read the [documentation site](https://rallywith.ai/docs/).
To work on Rally, start with the index:

[The documentation index](docs/README.md) lists every document and the area
each one owns. The product contract is the
[implementation brief](docs/PRDs/2026-08-05_avalon-implementation-brief/prd.md);
the change that built this version is the
[multi-person agent API PRD](docs/PRDs/2026-12-17_multi-person-agent-api/prd.md).

## License

Rally is dual licensed under the GNU AGPL v3 and a commercial license from
Juno AI Labs Inc. The client SDKs under `sdks/` are MIT. See [LICENSING.md](LICENSING.md) for the terms, what they do
not cover, and the Contributor License Agreement.
