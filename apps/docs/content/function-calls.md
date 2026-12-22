---
title: Function calls
description: Let the agent act in your app. Rally hands you each call with the person it acts for, and you run it as them.
---
A function tool is code in your app that the agent can ask for. You describe it, the model decides to call it, and you run it and send back the result.

## With Responses

@sample function-calls

Append `response.output` to your transcript as it is. When you send a call back, keep its `on_behalf_of`. When the request has `participants`, Rally reads it to know whose turn the result continues, and refuses a request without it. The calls you continue in one request must all act for the same person.

## Run it as the right person

In a session, or a request with `participants`, each call carries `on_behalf_of`: the participant it acts for. Run the call with that person's data and rights, not with those of whoever typed last.

Rally sets it to the author of the message the agent is answering, never from anything the model wrote. It is `null` only when no person started the turn, such as a prompt from your own backend.

::: warning
Rally checks who may call a tool. What the call may touch inside your system is yours to check.
:::

## Give a tool to one person

Put a tool in a participant's `tools` and the agent uses it only for that person. When someone else asks, the output holds a `rally:refused_call`, and the agent tells the room who can make the call.

```json title="Theo asked for Maya's tool"
{
  "type": "rally:refused_call",
  "id": "rc_01",
  "call_id": "call_1",
  "name": "run_sql",
  "arguments": "{\"query\":\"select 1\"}",
  "on_behalf_of": "p_theo",
  "code": "tool_belongs_to_another_participant"
}
```

It is not a `function_call`, so a loop that runs every function call never runs it. Keep it in the transcript.

## With a session

The turn stops at `session.requires_action` and waits. Post each result, and the turn goes on in that request.

@sample session-functions

- Post a result within **60 seconds** of the call. Rally refuses a late one with `session.tool_result.rejected`. It notices the time has passed at the next event you post, and tells the model then. Until someone posts, the turn keeps waiting.
- When the function failed, set `is_error: true` and say why in `output`. The model can then explain or try another way.
- A result can lead to more calls. Loop until none are left.
- While a turn waits, people can still talk. New messages for the agent queue behind it.
