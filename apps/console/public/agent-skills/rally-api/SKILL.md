---
name: rally-api
description: Use the Rally API for a conversation with two or more people and one agent. Covers signing up on rallywith.ai over HTTP, creating an API key, getting credits, and making a first call where each message has an author.
---

# Use the Rally API

Rally ([rallywith.ai](https://rallywith.ai)) is an inference and agent API for conversations between two or more people and one agent. `POST /v1/responses` is the OpenAI Responses API plus `participants`, an `author` on each input item, and `addressing`. Full schema: [rallywith.ai/openapi.json](https://rallywith.ai/openapi.json).

## 1. Get a key

Every step is plain HTTP. Errors are `{"error": {"type", "code", "param", "message"}}`.

```bash
# Sign up or sign in; the steps are the same. Rally mails the owner a link.
curl -s https://rallywith.ai/console/api/sign-in \
  -H "Content-Type: application/json" -d '{"email": "owner@example.com"}'
# => {"request": "rq_...", "expires_at": ...}   (milliseconds since 1970)
# To ask again for the same email, send the same "request" too.

# Ask the owner to open the link, press "Show my code" and give you the code.
# code_wrong: try again, five times at most. sign_in_ended: start over.
curl -s https://rallywith.ai/console/api/sign-in/code \
  -H "Content-Type: application/json" \
  -d '{"request": "rq_...", "code": "123456"}'
# => {"token": "rc_...", "created": true}   (a console sign-in)

# Create a key. It is shown once; keep it in a secret store, never in a browser.
curl -s https://rallywith.ai/console/api/keys \
  -H "Authorization: Bearer $CONSOLE_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "backend"}'
# => {"key": "rk_live_...", ...}
```

## 2. Get credits (needs the owner)

A new account has no credit, and API calls answer 402 `insufficient_credits` until it does. `POST /console/api/checkout` with the console token and `{"amount_cents": 1000}` answers `{"url": ...}`, a Stripe page. Give the owner that URL; credit lands once they pay. Credit is the amount less an 8% fee; model calls cost what OpenRouter charges.

`GET /console/api/account` with the console token shows `balance_usd` and the keys.

## 3. Make a first call

```bash
curl -s https://rallywith.ai/v1/responses \
  -H "Authorization: Bearer $RALLY_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "participants": [{"id": "p_maya", "name": "Maya"}, {"id": "p_theo", "name": "Theo"}],
    "addressing": {"agent_name": "Atlas"},
    "input": [{"role": "user", "author": "p_maya", "content": "Atlas, what is 17 times 23?"}]
  }'
```

A message that is not for the agent gets a `rally:no_reply` result instead of an answer. Any OpenRouter model id works as `model`.

## Next

- Keep the conversation on Rally instead of sending it each time: `/v1/sessions` (see [rallywith.ai/docs/sessions.md](https://rallywith.ai/docs/sessions.md)).
- Coming from the OpenAI SDK: [rallywith.ai/docs/openai-sdk.md](https://rallywith.ai/docs/openai-sdk.md).
- Self-host instead: [rallywith.ai/docs/self-hosting.md](https://rallywith.ai/docs/self-hosting.md).
