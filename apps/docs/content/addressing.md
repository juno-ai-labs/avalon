---
title: Addressing
description: How Rally decides whether a message is for the agent or for the people, and how to take that decision yourself.
mirrors: docs/rally-server.md, docs/building-a-multi-person-chat.md
---
In a group, most messages are not for the agent. Rally asks a small decision model about each new message before the agent's model runs. If the message is for the people, the agent stays quiet.

@sample no-reply

```json title="The answer"
{
  "output": [{ "type": "rally:no_reply", "id": "nr_01", "reason": "people" }],
  "addressing": { "decision": "people", "source": "model", "model": "typesafe/jev-1.14" }
}
```

## Name your agent

Set `addressing.agent_name` to what people call the agent. Then "Atlas, pull the numbers" reads as a message to it.

## Modes

| `mode` | What happens | Extra model call |
| --- | --- | --- |
| `auto` | Rally decides per message. The default with two or more participants. | Yes |
| `always` | The agent answers every message. The default with one participant or none. | No |
| `never` | The agent answers nothing. The message is still stored. | No |

::: tip
The decision runs before the answer starts, so `auto` adds a little time and cost. If your agent should answer everything, set `always` and skip both.
:::

In a session, a message can override the mode with `reply`: set it to `always` when someone presses an "Ask the agent" button.

## Decisions

| `decision` | Meaning | Does the agent answer? |
| --- | --- | --- |
| `agent` | The agent should act. | Yes |
| `both` | The agent and a person each have something to do. | Yes |
| `people` | It is for the people, or only conversation. | No |
| `unclear` | Rally cannot tell. | Only if the agent spoke last |

`source` says where the decision came from: `model`, `forced` for `always` and `never`, or `fallback` when the decision model failed and Rally let the agent answer.

## Why the agent did not answer

A `rally:no_reply` item carries a `reason`.

| `reason` | Meaning |
| --- | --- |
| `people` | The message was for the people. |
| `unclear` | Rally could not tell, and the agent had not spoken last. |
| `forced` | The mode was `never`. |
| `budget_reached` | The session has spent its [budget](/docs/credits-and-costs#give-a-session-a-budget). Sessions only. |
| `insufficient_credits` | The account has no credit. Sessions only. |

Keep the item in your transcript when you use Responses. A session keeps it for you.

## Ask for an answer after all

When the agent stayed quiet and someone wants its view, post `session.input.respond` to the session. The agent answers the newest message from a person, or the one you name in `message_id`.

```json title="POST /v1/sessions/{session_id}/events"
{ "events": [{ "type": "session.input.respond" }] }
```

With Responses, send the transcript again with `addressing.mode` set to `always`, and leave out the `rally:no_reply` that follows the message.
