---
title: Quickstart
description: Get a key, send a message from one of two people, and watch the agent stay quiet when a message is not for it.
mirrors: README.md, docs/sdks.md
---
## 1. Get a key

[Sign in with your email](/#/settings/keys) and make an API key. There is no password: Rally mails you a link, and your first sign-in creates the account. Buy a few dollars of [credits](/docs/credits-and-costs) to pay for model calls. If you would rather run the server, follow [Self-hosting](/docs/self-hosting) and use a key you made.

```bash title="Your shell"
export RALLY_BASE_URL="https://rallywith.ai"
export RALLY_API_KEY="rk_live_..."
```

::: warning
Keep the key on your backend. It can speak as any participant, so it must never reach a browser or a phone.
:::

## 2. Install an SDK

Skip this step if you use `curl`. [SDKs](/docs/sdks) has the install command for each language.

## 3. Send a message

Two people are in the room, and Maya asks the agent something.

@sample quickstart

The answer is a Responses object, plus three things Rally adds: `addressing`, `usage.cost` in US dollars, and `usage.participant`.

```json title="Response"
{
  "id": "resp_01",
  "object": "response",
  "status": "completed",
  "model": "deepseek/deepseek-v4.1-flash-1214",
  "output": [
    {
      "type": "message",
      "id": "msg_01",
      "role": "assistant",
      "status": "completed",
      "content": [{ "type": "output_text", "text": "17 times 23 is 391.", "annotations": [] }]
    }
  ],
  "addressing": { "decision": "agent", "source": "model", "model": "typesafe/jev-1.14" },
  "usage": {
    "input_tokens": 214,
    "output_tokens": 12,
    "total_tokens": 226,
    "cost": 0.000061,
    "cost_details": { "upstream_inference_cost": 0.000031, "addressing_cost": 0.00003 },
    "participant": "p_maya"
  }
}
```

## 4. Now talk to someone else

Send a message meant for Theo. The agent stays quiet, and the model that writes answers never runs.

@sample no-reply

```json title="The whole output"
[{ "type": "rally:no_reply", "id": "nr_01", "reason": "people" }]
```

Show nothing in your app, and keep the item in your transcript. It tells the agent later that this message was said to the room, not left unanswered.

## Next steps

::: cards
- [Core concepts](/docs/concepts) Participants, authors and the person an answer acts for.
- [Function calls](/docs/function-calls) Let the agent act in your app, as the right person.
- [Sessions](/docs/sessions) Have Rally keep the conversation.
:::
