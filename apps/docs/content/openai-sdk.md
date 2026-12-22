---
title: Move from the OpenAI SDK
description: Rally's Responses endpoint is OpenAI's with fields for people added. Keep your SDK, change the base URL, then add the group.
mirrors: docs/moving-from-the-openai-sdk.md, examples/openai-migration/README.md
---
## 1. Point the SDK at Rally

OpenAI's SDKs read their address and key from the environment, so an app for one person needs no code change.

```bash title="Your shell"
export OPENAI_BASE_URL="https://rallywith.ai/v1"
export OPENAI_API_KEY="rk_live_..."
```

Two things differ:

- **Model names** are OpenRouter's, with the provider first: `gpt-4o-mini` becomes `openai/gpt-4o-mini`. Every other OpenRouter model works too.
- **Nothing is stored.** `store: true` and `previous_response_id` are refused with `stateless_only`. Send the conversation in `input`, or use a [session](/docs/sessions).

## 2. Name the people

Add `participants`, and an `author` on each person's message.

```python title="Python, with the openai package"
from openai import OpenAI

client = OpenAI()

response = client.responses.create(
    model="deepseek/deepseek-v4.1-flash-1214",
    input=[{"role": "user", "author": "p_maya", "content": "Atlas, what is 17 times 23?"}],
    extra_body={
        "participants": [
            {"id": "p_maya", "name": "Maya"},
            {"id": "p_theo", "name": "Theo"},
        ],
        "addressing": {"agent_name": "Atlas"},
    },
)
print(response.output_text)
```

In TypeScript, build the request as a variable typed as OpenAI's parameters plus Rally's fields. The [migration example](https://github.com/juno-ai-labs/avalon/tree/main/examples/openai-migration) shows the same app before and after.

## 3. Let the agent stay quiet

With two or more people, the output can be one `rally:no_reply` item and `output_text` is then empty. Show nothing, and keep the item in your history. If you want an answer every time, set `addressing.mode` to `always`.

## 4. Run calls as the right person

Each `function_call` now carries `on_behalf_of`. Run it as that person, and send the call back unchanged with its output. See [Function calls](/docs/function-calls).

## 5. Move to sessions when it helps

Stay on Responses if you already keep your own history. Move to [sessions](/docs/sessions) when people are on different devices, or when they bring their own MCP servers.
