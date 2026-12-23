---
title: Customize
description: Check keys your way, track costs, set a tool policy, or bring your own database.
---
The server is one function, `createRallyServer`, and you pass it functions. Edit `src/node.ts` or `src/worker.ts` in `apps/self-host`. Each function gets `env`, so one configuration works on Workers and on Node.

```typescript title="The smallest server"
import { createRallyServer, staticKeys } from "@rally/server";
import { postgresStore, postgresUrl } from "@rally/server/postgres";

const rally = createRallyServer({
  authenticate: staticKeys((env) => env.RALLY_API_KEYS),
  upstream: (env) => ({
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: String(env.OPENROUTER_API_KEY),
  }),
  store: (env) => postgresStore(postgresUrl(env)),
  credentialKey: (env) => env.RALLY_CREDENTIAL_KEY as string | undefined,
});
```

## Everything you can pass

| Option | What it does | If you leave it out |
| --- | --- | --- |
| `authenticate` | Says who is calling. | Required |
| `upstream` | OpenRouter's address and key. | Required |
| `store` | Keeps sessions. | Only Responses work. |
| `credentialKey` | Encrypts MCP tokens. | Sessions cannot hold tokens. |
| `usage` | Receives the cost of each model call. | One log line per call. |
| `beforeToolCall` | Checks, changes or refuses tool calls. | Every permitted call runs. |
| `codeLoader` | The Worker Loader, for Code Mode. | No Code Mode. |
| `compactAt` | When sessions are summarized. | Never. |
| `allowPrivateMcpAddresses` | Lets MCP servers be on private addresses. | Refused. |
| `fetchMcp` | How Rally reaches MCP servers. | The runtime's `fetch`. |
| `requestScope` | Opens what one request shares, such as a database connection. | Nothing shared. |

::: warning
On Node, pass `fetchMcp: publicAddressFetch()` from `@rally/server/node`, as the template does. Without it, a public name that points to a private address gets through.
:::

## Check keys your way

Return the account a key belongs to. Sessions belong to an account, and no other account can see them.

```typescript title="authenticate"
import { bearerToken } from "@rally/server";

authenticate: async (request) => {
  const customer = await findCustomerByKey(bearerToken(request));
  if (!customer) return null; // 401
  if (customer.suspended) return { refuse: { status: 403, code: "account_suspended" } };
  return { accountId: customer.id, keyId: customer.keyId };
},
```

## Track costs

A self-hosted server does not bill you or your users. You pay OpenRouter directly. By default the server logs the cost of each model call. Pass `usage` to send the costs somewhere else.

```typescript title="usage"
usage: {
  record: async (event) => {
    await saveCost(event.id, event.accountId, event.cost);
  },
},
```

`record` runs once for each model call, addressing decisions and summaries included. The exception is a call the provider failed before serving anything, with no output, no tokens and no cost: nothing was charged, so nothing is recorded. `event.id` is unique, and `cost` is in US dollars. When `costMissing` is `true`, OpenRouter did not report the full cost, so `cost` is too low, usually 0. The call was not free.

An error in `record` can fail the turn. If you only track costs, catch it yourself.

## Check tool calls

```typescript title="beforeToolCall"
beforeToolCall: async (call) => {
  if (call.name === "tracker__delete_project") {
    return { refuse: { code: "not_allowed", message: "Projects are deleted in the admin page." } };
  }
},
```

An MCP tool's name is `<server_label>__<tool>`, and its `call.kind` is `mcp`. A function tool has the name you gave it. The log's `mcp_call` items show the tool's own name, without the label.

`call.onBehalfOf` is the person it acts for. Return `{ arguments }` to change the arguments, or nothing to let the call run. The model reads your message and tells the room. Calls from one model step are checked at the same time, so do not depend on their order.

## Use another database

Write an object with the `SessionStore` type and run `storeGuarantees` from `@rally/server/store-suite` against it. The suite checks the promises the server relies on, such as one turn at a time and no lost messages. [The store's document](https://github.com/juno-ai-labs/avalon/blob/main/docs/session-store.md) explains each one.

## If you charge your own customers

This is optional. The server has no prices, balances or payments, so those are yours to build. Charge once for each `event.id`. Two functions let you stop a customer who has run out:

- Return `{ refuse: "insufficient_credits" }` from `usage.record`, and the turn stops before its next model call.
- Return `{ refuse: { status: 402, code: "insufficient_credits", message: "..." } }` from `authenticate`, and the next request is refused.

You need both. The call that finishes an answer is recorded after the answer is sent, so refusing it there stops nothing.
