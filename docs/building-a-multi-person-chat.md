# Building a multi-person chat

Two small examples show the whole shape of a Rally app: a room where several
people and one agent talk. [`examples/cli-chat`](../examples/cli-chat) runs in
a terminal; [`examples/web-chat`](../examples/web-chat) is a Next.js app with
shadcn/ui. Both use [`@juno-ai-labs/rally`](../sdks/typescript); the calls are the same
in every SDK ([`sdks.md`](sdks.md)). Moving an app that already uses an
OpenAI SDK is a shorter path: [`moving-from-the-openai-sdk.md`](moving-from-the-openai-sdk.md).

## The model

A room is a **session**. It holds the agent (model, instructions, the name
people call it) and a **log** of events, each with a sequence number. Rally
keeps the conversation; your app keeps nothing but the session id.

Each person is a **participant** with an id you choose and a name everyone
sees. A participant can also carry their own tools and MCP servers, which the
agent uses on their behalf. Both examples give the agent one function tool
instead, `next_meeting`, which your app runs ([below](#function-calls-run-as-the-person-who-asked)).

When a person speaks, Rally decides whether the message is for the agent.
If it is, the agent's turn runs and its reply joins the log. If the person was
talking to the others, the message is stored with
`addressing.decision: "people"` and no turn runs. Both examples mark such a
message "to the room". That decision is a model call before the agent's
answer starts; an app whose agent should answer every message sets
`addressing: { mode: "always" }` on the agent (or `reply: "always"` on one
message) and skips the call and its latency.

## Five calls

```ts
import Rally from "@juno-ai-labs/rally";
const rally = new Rally(); // RALLY_BASE_URL, RALLY_API_KEY

// 1. A room.
const session = await rally.sessions.create({
  agent: { model: "deepseek/deepseek-v4.1-flash-1214", addressing: { agent_name: "Atlas" } },
});

// 2. People.
await rally.sessions.participants.put(session.id, "p_maya", { name: "Maya" });
await rally.sessions.participants.put(session.id, "p_theo", { name: "Theo" });

// 3. A message. The agent's turn, if any, runs in this request.
await rally.sessions.events.create(session.id, {
  events: [{ type: "session.input.message", author: "p_theo", content: "Atlas, any lunch ideas?" }],
});

// 4. Or the same, streaming the agent's reply as it is written.
const stream = await rally.sessions.events.stream(session.id, { events: [/* ... */] });
for await (const event of stream) {
  if (event.type === "session.turn.output_text.delta") process.stdout.write(event.delta);
}

// 5. Everything after what you have seen, for everyone else's screen.
const page = await rally.sessions.events.list(session.id, { after: 0, limit: 100 });
```

A message is a `session.item.done` event: `item.role` is `user` for a person,
with `item.author` naming them, and `assistant` for the agent.

## Function calls run as the person who asked

Rally runs MCP tools itself, but hands a function call back to your app,
and the turn waits for the result. Each `function_call` item carries
`on_behalf_of`: the participant the call acts for. Run the call as that
person, with their data and their credentials.

Rally sets `on_behalf_of` to the author of the message the agent is
answering, not to whoever spoke last and never from anything the model
said. It is not always the person whose request is running: when Theo asks
while Maya's turn runs, his turn queues and runs inside Maya's request, so
Maya's request is handed Theo's call. Running it as the poster would read
Maya's calendar for Theo. It is null only when no person started the turn
(a prompt from your backend); then the call acts for no one.

```ts
const { data } = await rally.sessions.events.create(session.id, { events: [message] });
const results = data.flatMap((event) =>
  event.type === "session.item.done" && event.item.type === "function_call"
    ? [{ type: "session.input.tool_result", call_id: event.item.call_id, output: runAs(event.item.on_behalf_of, event.item) }]
    : [],
);
if (results.length > 0) await rally.sessions.events.create(session.id, { events: results }); // the turn resumes here
```

The result's request resumes the turn, and may hand back more calls; both
examples loop until none are left. Rally has already checked that the person
may call the tool, and a call the person may not make comes back as a
`rally:refused_call` naming who can. What the call may touch inside your own
system is still yours to check.

## Who sees what

Only the person who sent a message gets its turn's stream. Everyone else
learns about it, and the agent's reply, by reading the log after the last
sequence they have. Both examples poll that once a second, and both dedupe by
item id, because the sender sees an item twice: once streamed, once in the log.

## The terminal example

Each terminal is one person. `--name` picks who; the first run starts a
session and prints the command for the next person. What you type goes out as
a streamed event, so the agent's reply appears as it is written; a loop reads
the log for everything else. When the stream hands back a function call, the
terminal runs it as `on_behalf_of` and streams the result's request the same
way. See [its README](../examples/cli-chat/README.md).

## The browser example

The browser never holds the API key. Four route handlers stand between it and
Rally: start a room, join, post a message, read what is new. The page is a join
card, then a chat built from shadcn's Card, ScrollArea, Avatar, Badge, Textarea
and Button, in light and dark. Messages post through the backend and come back
to every browser, the sender's included, through the same polling route. The
post route runs the agent's function calls, each as the person it acts for. See
[its README](../examples/web-chat/README.md).

## Before shipping

- **Who is speaking is yours to prove.** Rally trusts your key: whatever
  `author` you send is who wrote it. Take the participant from your own
  sign-in, never from what the client sends, as the browser example does for
  brevity.
- **Give each person their own tools** on their participant, with their own
  credentials. The agent acts for the person who asked, and refuses by name a
  call that person may not make.
- **Poll less, or stream.** One request a second per open browser is simple
  and fine for a few people. `events.stream` on a held connection, or a push
  from your backend, is the step after.

## Running them in the test

Both examples have tests that start the SDK test server (the real server over
a fresh database, with a scripted model) and run the example against it: the
terminal one as two processes, the browser one by calling its route handlers.
Each also checks that a function call runs as the person who asked; the
browser one stages Theo's call inside Maya's post. They run with `pnpm --filter @rally/example-cli-chat test` and
`pnpm --filter @rally/example-web-chat test`.
