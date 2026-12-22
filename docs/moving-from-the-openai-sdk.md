# Moving from the OpenAI SDK

Rally's `POST /v1/responses` is the Responses API with fields for people
added. An app built on an OpenAI SDK moves to Rally without a new client, and
becomes multi-person with a few more fields. The example is
[`examples/openai-migration`](../examples/openai-migration): the same
terminal chat before and after, with every change marked.

## 1. Point the SDK at Rally

The OpenAI SDKs read their base URL and key from the environment, so a
one-person app runs on Rally with no code change:

```bash
OPENAI_BASE_URL=https://<your rally>/v1
OPENAI_API_KEY=<your rally key>
```

Two things differ from OpenAI:

- **Model names are OpenRouter's**, with the provider first:
  `gpt-4o-mini` is `openai/gpt-4o-mini`. Any other OpenRouter model works too,
  such as `deepseek/deepseek-v4.1-flash-1214`.
- **The endpoint stores nothing.** `store: true` and `previous_response_id`
  are refused by name. Send the conversation in `input`, as most apps
  already do, or move to a session (step 6).

## 2. Name the people

Add `participants` to the request and an `author` on each person's message.
The author must be one of the participants; Rally refuses anything else with
`input[N].author: is not one of the request's participants.`

```ts
history.push({ role: "user", content: text, author: "p_maya" });
const response = await client.responses.create({
  model: "deepseek/deepseek-v4.1-flash-1214",
  input: history,
  participants: [
    { id: "p_maya", name: "Maya" },
    { id: "p_theo", name: "Theo" },
  ],
  addressing: { agent_name: "Atlas" },
});
```

The OpenAI SDKs send fields they do not know as they are. In TypeScript,
build the request as a variable typed as OpenAI's params plus Rally's fields,
as [`after.ts`](../examples/openai-migration/src/after.ts) does; in Python,
pass them in `extra_body`.

Take the author from your own sign-in. Rally trusts your key, so whoever you
name wrote the message.

## 3. Let the agent stay quiet

With two or more people, Rally decides for each message whether it was for the
agent. When it was not, the response's whole output is one `rally:no_reply`
item, `output_text` is empty, and no conversation model ran. Show nothing.

Keep appending `response.output` to the history, `rally:no_reply` included.
It is how the agent later knows that message was said to the room rather than
left unanswered. An app that already appends the output needs no change here.

`addressing.mode: "always"` makes the agent answer every message, as before;
`"never"` makes it stay quiet.

## 4. Run each function call as the person it acts for

A one-person app runs a function call as its one user. With several people,
each `function_call` item Rally returns carries `on_behalf_of`, the
participant the call acts for: the author of the message the agent is
answering. Run the call with that person's data and credentials, never as
whoever typed last.

```ts
for (const call of response.output) {
  if (call.type !== "function_call") continue;
  const person = (call as typeof call & { on_behalf_of: string | null }).on_behalf_of;
  history.push({ type: "function_call_output", call_id: call.call_id, output: await run(call, person) });
}
```

Send the call back unchanged with its output, as an app already does: Rally
reads its `on_behalf_of` to know whose turn the results continue, refuses a
continued call without it, and refuses one whose calls act for different
people. Rally sets `on_behalf_of` whenever the request has `participants`,
so a request without them looks exactly as it does at OpenAI.

## 5. Give each person their own tools

A participant can carry their own function `tools`. The agent uses them only
in a turn that person started, and refuses by name when someone else asks for
them. MCP servers with a person's own token need a session (step 6). A
one-person app's `tools` stay where they are, as tools of the agent itself.

## 6. When to move to a session

The stateless endpoint suits an app that already keeps its own history. When
people are on different devices and need each other's messages as they
arrive, or you would rather Rally keep the conversation, use a session:
Rally holds the log, the participants and the turn, and every client reads the
same events. [`building-a-multi-person-chat.md`](building-a-multi-person-chat.md)
walks through two apps built that way on [`@juno-ai-labs/rally`](sdks.md).
