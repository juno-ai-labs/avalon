# From a one-person OpenAI SDK app to a multi-person one

Two versions of one terminal chat, both on the [`openai`](https://www.npmjs.com/package/openai)
package:

- [`src/before.ts`](src/before.ts): one person and an assistant, on OpenAI.
- [`src/after.ts`](src/after.ts): several people and one agent, on Rally.
  Every change is marked `CHANGED`.

The walkthrough is in
[`docs/moving-from-the-openai-sdk.md`](../../docs/moving-from-the-openai-sdk.md).

## Run it

Start a Rally server. The test server runs the real server with a scripted
model and needs no model key:

```bash
pnpm install
pnpm --filter @rally/server sdk-test-server   # prints {"url": ..., "apiKey": ...}
```

Then, in `examples/openai-migration`, the unchanged app runs on Rally once its
environment points there:

```bash
export OPENAI_BASE_URL=http://127.0.0.1:<port>/v1 OPENAI_API_KEY=<key>
MODEL=openai/gpt-4o-mini node src/before.ts
```

And the multi-person version, with the room's members as arguments:

```bash
node src/after.ts Maya Theo
Maya: Theo, lunch at noon?
Theo: Atlas, where should we go?
```

Atlas answers Theo and stays quiet for Maya, who was talking to Theo. (The
test server's model decides that only for messages containing `(people)`; a
real model decides from the words.)

## Test

```bash
pnpm --filter @rally/example-openai-migration test
```
