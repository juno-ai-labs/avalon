---
title: Credits and costs
description: What a request costs on the hosted API, where to read it, and how to cap what a session spends.
---
## What you pay

You buy credits first, and model calls spend them at the price OpenRouter charges, with nothing added. Buying credits has an 8% fee: $100 buys $92 of credit. Sales tax, where it applies, is added at checkout, and [purchases are final](/refunds.html). There is no subscription.

[Self-hosting](/docs/self-hosting) is free. You pay OpenRouter directly.

## Read the cost of a request

Every response carries it in US dollars.

```json title="usage"
{
  "input_tokens": 1840,
  "output_tokens": 212,
  "total_tokens": 2052,
  "cost": 0.004131,
  "cost_details": { "upstream_inference_cost": 0.004101, "addressing_cost": 0.00003 },
  "participant": "p_maya"
}
```

`addressing_cost` is the decision that a message was for the agent. `participant` is the person the answer acted for, so you can split costs by person. A session adds up each person's turns in `usage.by_participant`. Addressing decisions belong to no one there, nor do turns no person started, so they are only in `usage.cost`.

On the hosted platform, [Activity](/#/settings/activity) in the console lists your model calls and what each one cost. Filter them by model, kind, API key or date, and pick a column heading to order them by time, tokens or cost. The total at the foot covers every call that matches, on all pages. "Not reported" means the upstream sent no cost for that call, not that the call was free. No credit was taken for it, and the total leaves it out.

## Give a session a budget

@sample session-lifecycle#update

Rally checks the budget after each model call, so the last call can go a little past it. At the limit the turn ends with `session.turn.failed` and the code `budget_reached`, unless it had already answered. New messages for the agent get a `rally:no_reply` with the reason `budget_reached`. People can still talk to each other. Raise the limit, or set `budget` to `null`, to go on.

## When credits run out

A request with no credit is refused with `402 insufficient_credits`. A turn that uses up the last of it stops before its next model call: a session sends `session.turn.failed` with the code `insufficient_credits`, and a response comes back `incomplete` with that reason. After you buy more, the next event on the session starts any turn that waited.

## Spend less

- Set `addressing.mode` to `always` when every message is for the agent. That saves the decision call.
- [Compact](/docs/compaction) long transcripts.
- Pick a smaller model. Any OpenRouter model id works.
