# @juno-ai-labs/rally

The TypeScript client for Rally, an open source inference and agent API for
conversations with two or more people and one agent. It has no runtime
dependencies, uses the platform `fetch`, and runs on Node 22 or later,
Cloudflare Workers and Bun. It uses nothing Deno lacks, but it has not been
tried on Deno.

## Install

```sh
npm install @juno-ai-labs/rally
```

## Configure

```ts
import Rally from "@juno-ai-labs/rally";

const rally = new Rally({
  baseURL: "https://rally.example.com", // or RALLY_BASE_URL
  apiKey: process.env.RALLY_API_KEY, // or RALLY_API_KEY
});
```

There is no default base URL, because Rally is self-hosted first: a client
with no base URL and no `RALLY_BASE_URL` throws when it is constructed, as
does one whose base URL is not an absolute `http` or `https` URL. The base URL
is the server's root, without `/v1`.

Retries and timeouts are off unless you set them. A client makes one attempt
and waits as long as the platform does:

```ts
const rally = new Rally({ baseURL, apiKey, maxRetries: 2, timeout: 30_000 });
await rally.sessions.retrieve(id, { timeout: 5_000, signal: controller.signal });
```

`maxRetries` retries a refused connection, a timeout, and a 408, 429 or 5xx
answer, after the wait a `Retry-After` header asks for. Without one, a retry
is sent at once unless you set `retryDelay: { initial, max }` (milliseconds),
which waits a random time up to a ceiling that starts at `initial` and
doubles with each retry, never past `max`. Every option also works on a
single call. With retries on, each session event you post without an `id`
gets one, so the server stores a retried post once. Creating a session is
never retried, since a repeat would create a second session. Nothing else is
deduplicated: a retry after a lost answer to `responses.create` or
`responses.compact` runs and bills inference again. `timeout` covers each
attempt: the whole body of a JSON answer, and the headers of a stream.

## A stateless response

You hold the transcript and send it each time.

```ts
const response = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: "Name three uses for a paperclip.",
});
console.log(response.output_text);
```

`output_text` joins the text of the response's messages. Everything else is
the wire shape: `response.output` holds the items, `response.usage.cost` the
cost.

## Streaming

```ts
const stream = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: "Write a haiku about Postgres.",
  stream: true,
});
for await (const event of stream) {
  if (event.type === "response.output_text.delta") process.stdout.write(event.delta);
  if (event.type === "response.completed") console.log("\ncost:", event.response.usage?.cost);
}
```

The call resolves once Rally accepts the request, so a refused request throws
before the loop. Leaving the loop early closes the connection.

## Several people, one agent

Give the people as `participants` and mark each message with its `author`.
With two or more people, Rally decides whether each new message is for the
agent; when it is not, the output is one `rally:no_reply` item. A participant's
tools are personal: when someone else asks for one, Rally refuses the call
with a `rally:refused_call` item that names the owner.

```ts
import type { InputItem, ParticipantParam } from "@juno-ai-labs/rally";

const participants: ParticipantParam[] = [
  { id: "p_maya", name: "Maya", tools: [{ type: "function", name: "read_calendar" }] },
  { id: "p_theo", name: "Theo" },
];
let transcript: InputItem[] = [
  { role: "user", author: "p_maya", content: "Theo, lunch after this?" },
  { role: "user", author: "p_theo", content: "Sure. Atlas, is Maya free at noon?" },
];

const response = await rally.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  participants,
  addressing: { agent_name: "Atlas" },
  input: transcript,
});

for (const item of response.output) {
  switch (item.type) {
    case "rally:no_reply":
      console.log("The agent stayed out of it:", item.reason);
      break;
    case "rally:refused_call":
      console.log(item.message); // names Maya, who owns read_calendar
      break;
    case "function_call":
      console.log(`Run ${item.name} for ${item.on_behalf_of}`);
      break;
    case "message":
      console.log(item.content);
      break;
  }
}
```

To continue after a function call, send the transcript back with the call,
unchanged, and its output:

```ts
const call = response.output.find((item) => item.type === "function_call");
if (call?.type === "function_call") {
  const next = await rally.responses.create({
    model: "deepseek/deepseek-v4.1-flash-1214",
    participants,
    input: [...transcript, ...response.output, { type: "function_call_output", call_id: call.call_id, output: "Free from 12:00 to 13:30." }],
  });
  console.log(next.output_text);
}
```

Compact a long transcript into one `compaction` item, then keep sending the
compacted items in place of what they replace:

```ts
const compacted = await rally.responses.compact({ model: "deepseek/deepseek-v4.1-flash-1214", participants, input: transcript });
transcript = compacted.output;
```

## Sessions: Rally keeps the conversation

A session stores the transcript. Its MCP tools run inside Rally with the
acting person's own token; its function tools are handed back to you, and the
turn waits for the result.

```ts
const session = await rally.sessions.create({
  agent: {
    model: "deepseek/deepseek-v4.1-flash-1214",
    instructions: "You help a small team plan their week.",
    tools: [{ type: "function", name: "create_ticket", parameters: { type: "object", properties: { title: { type: "string" } } } }],
  },
  participants: [
    {
      id: "p_maya",
      name: "Maya",
      tools: [{ type: "mcp", server_label: "calendar", server_url: "https://mcp.example.com/calendar", authorization: mayasToken }],
    },
    { id: "p_theo", name: "Theo" },
  ],
});

const { data } = await rally.sessions.events.create(session.id, {
  events: [{ type: "session.input.message", author: "p_maya", content: "Atlas, what is on my calendar today, and file a ticket for the demo." }],
});

for (const event of data) {
  if (event.type === "session.item.done" && event.item.type === "mcp_call") {
    console.log(`${event.item.name} ran for ${event.item.on_behalf_of}:`, event.item.output);
  }
  if (event.type === "session.requires_action") {
    for (const { call_id } of event.call_ids) {
      await rally.sessions.events.create(session.id, {
        events: [{ type: "session.input.tool_result", call_id, output: "Filed as TICKET-42." }],
      });
    }
  }
}
```

Tokens are write-only: `rally.sessions.retrieve(id)` returns each MCP tool
without its `authorization` or `headers`.

Stream a turn as it happens, and read the stored log later by sequence:

```ts
const stream = await rally.sessions.events.stream(session.id, {
  events: [{ type: "session.input.message", author: "p_theo", content: "Atlas, summarize the plan." }],
});
for await (const event of stream) {
  if (event.type === "session.turn.output_text.delta") process.stdout.write(event.delta);
}

for await (const event of rally.sessions.events.list(session.id, { after: 0 })) {
  console.log(event.sequence, event.type);
}
```

`events.list` is both a promise and an async iterable. `for await` reads the
log to its end and asks for each next page as the loop reaches it. `await` it
for one page, with `data`, `last_sequence` and `has_more`:

```ts
const page = await rally.sessions.events.list(session.id, { after: 0, limit: 100 });
```

Only stored events have a `sequence`; `session.item.added` and text deltas
are sent while streaming and not stored.

The rest of a session's lifecycle:

```ts
await rally.sessions.update(session.id, { budget: { limit: 5 }, metadata: { team: "growth" } });
await rally.sessions.participants.put(session.id, "p_ines", { name: "Ines" });
await rally.sessions.participants.delete(session.id, "p_ines");
await rally.sessions.delete(session.id);
```

## Errors

Every failure is a `RallyError` carrying Rally's `status`, `type`, `code`,
`param` and `message`. `param` names the field Rally rejected. Four
subclasses say where it failed, and `error.name` is the class's name:

| Class | When |
| --- | --- |
| `APIStatusError` | Rally answered with a status that is not 2xx. `status` is a number. |
| `APIConnectionError` | The connection failed, before an answer or while a stream was being read. `cause` is the runtime's error. |
| `APITimeoutError` | An attempt ran past your `timeout`. It is an `APIConnectionError`. |
| `StreamError` | Rally sent an `error` or `response.failed` event, or the stream ended early. |

```ts
import Rally, { APIConnectionError, APIStatusError } from "@juno-ai-labs/rally";

try {
  await rally.responses.create({ model: "", input: "Hello" });
} catch (error) {
  if (error instanceof APIStatusError) {
    console.log(error.status, error.code, error.param); // 400 "invalid_field" "model"
  } else if (error instanceof APIConnectionError) {
    console.log("connection failed:", error.cause);
  } else {
    throw error;
  }
}
```

There is no class for each status: a `catch` takes every error, so branch on
`error.status` or `error.code`.

A failure after Rally accepted a session post, such as the model's provider
failing, comes back in a non-streamed post's `data` as an event of type
`error` with its `code` and `message`, after the events stored before it.

A failure that never reached Rally, such as a refused connection or a client
timeout, has `status: null` and keeps the runtime's error as `cause`. A
streamed `error` or `response.failed` event raises a `StreamError` with its
`code`, and so does a stream that stops inside an event or a response stream
that ends before its final event. A connection that drops while you read a
stream throws `APIConnectionError`; Rally had accepted that request, so the
turn may have run, and the log says whether it did. A stream call answered
with something other than an event stream raises a `RallyError`. A session stream has no final event, so one closed
cleanly between two events ends the loop without an error; read the stored
log with `events.list` to see where the session stands.
Aborting with your own `signal` throws the signal's reason unchanged. No error
message, and nothing printed from the client, contains your API key or an MCP
token.

## Upgrading from 1.x

- `error.name` is the subclass's name (`"APIStatusError"`,
  `"APIConnectionError"`, `"APITimeoutError"`, `"StreamError"`), where 1.x
  always said `"RallyError"`. Test with `instanceof RallyError`, which still
  matches every one.
- `events.list()` still resolves to one page when awaited. Nothing else
  changed shape.

## Types

Items and events are discriminated unions on `type`, so a `switch` narrows
them. Request types accept extra fields, which Rally passes to the model
(`temperature`, `reasoning` and the rest). A newer server may send an item or
event type this version does not name; it arrives unchanged, so keep a
`default` branch.

## Development

```sh
pnpm --filter @juno-ai-labs/rally typecheck
pnpm --filter @juno-ai-labs/rally test   # unit tests, then end-to-end tests against the real server
pnpm --filter @juno-ai-labs/rally build
```

The end-to-end tests start `pnpm --filter @rally/server sdk-test-server`
once per run, over the local Postgres (`pnpm db:start`) or `DATABASE_URL`.

## License

MIT. See [`LICENSE`](LICENSE).
