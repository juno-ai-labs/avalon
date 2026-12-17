# Browser chat

A chat room for several people and one agent, in Next.js with
[shadcn/ui](https://ui.shadcn.com) components, over
[`@rally/sdk`](../../sdks/typescript). The walkthrough is in
[`docs/building-a-multi-person-chat.md`](../../docs/building-a-multi-person-chat.md).

## Run it

From the repository root, install and build the SDK once, and start a Rally
server (here the test server, which runs the real server with a scripted
model and needs no model key):

```bash
pnpm install
pnpm --filter @rally/sdk build
pnpm --filter @rally/server sdk-test-server   # prints {"url": ..., "apiKey": ...}
```

Then, in `examples/web-chat`:

```bash
RALLY_BASE_URL=http://127.0.0.1:<port> RALLY_API_KEY=<key> pnpm dev
```

Open http://localhost:3000, start a room, pick a name, and open the invite
link in a second browser (or a private window) as a second person. `RALLY_MODEL`
picks the model; the test server ignores it.

## How it is put together

| File | What it does |
| --- | --- |
| `lib/rally.ts` | The one Rally client, server side only, and turning events into chat messages. |
| `app/api/rooms/route.ts` | Starts a room: one Rally session with the agent. |
| `app/api/rooms/[roomId]/participants/route.ts` | Adds a person by name. |
| `app/api/rooms/[roomId]/messages/route.ts` | Posts a person's message; the agent's turn runs in this request. |
| `app/api/rooms/[roomId]/events/route.ts` | What is new after a sequence number, and whether the agent is busy. |
| `app/room/[roomId]/room.tsx` | Join card, then the chat: polls the events route once a second. |
| `components/ui/` | shadcn components, added with `pnpm dlx shadcn add`. |

The API key never reaches the browser. Rally trusts the caller to say who
wrote a message, so in a real product the messages route takes the person
from your own sign-in, not from the request body as this example does.

## Test

```bash
pnpm --filter @rally/example-web-chat test
```

The test calls the route handlers as Next does, against the test server.
