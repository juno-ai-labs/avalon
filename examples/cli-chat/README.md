# Terminal chat

A chat for several people and one agent, one terminal per person, on one
Rally session. About 120 lines over [`@rally/sdk`](../../sdks/typescript).
The walkthrough is in
[`docs/building-a-multi-person-chat.md`](../../docs/building-a-multi-person-chat.md).

## Run it

From the repository root, install and build the SDK once:

```bash
pnpm install
pnpm --filter @rally/sdk build
```

Point it at a Rally server: your own (`apps/self-host`), the hosted platform,
or the test server, which runs the real server with a scripted model and needs
no model key:

```bash
pnpm --filter @rally/server sdk-test-server   # prints {"url": ..., "apiKey": ...}
```

Then, in `examples/cli-chat`:

```bash
export RALLY_BASE_URL=http://127.0.0.1:<port> RALLY_API_KEY=<key>
node src/main.ts --name Maya
```

It prints the command for a second person. Run it in another terminal:

```bash
node src/main.ts --name Theo --session <session id>
```

Talk to the agent by name ("Atlas, ...") or to each other. A message Rally
judged was for the people is marked `(to the room)` and gets no reply. Ctrl+D
leaves the room. `--model` or `RALLY_MODEL` picks the model; the test server
ignores it.

## Test

```bash
pnpm --filter @rally/example-cli-chat test
```

The test starts the test server and two copies of this program, and checks
what each person's terminal shows.
