---
title: Code Mode
description: Let the agent write one short program that calls many tools, instead of one model step per call.
mirrors: docs/code-mode.md
---
With Code Mode the agent gets a `code_execute` tool that runs JavaScript. The program calls the session's other tools, in a loop or all at once, and returns only what matters. That saves model steps and tokens.

## Turn it on

Add `rally:code` to the **agent's** tools in a session.

```json title="POST /v1/sessions"
{
  "agent": {
    "model": "deepseek/deepseek-v4.1-flash-1214",
    "tools": [
      { "type": "mcp", "server_label": "tracker", "server_url": "https://mcp.example.com/tracker" },
      { "type": "rally:code" }
    ]
  }
}
```

The model might then write this:

```typescript title="A program the model wrote"
const issues = await Promise.all(["web", "api", "ios"].map((team) => tools.tracker__list_issues({ team })));
return issues.flat().filter((issue) => issue.priority === "urgent").length;
```

It appears in the log as a `rally:code_call` item. The MCP calls it made come before it in the log, each with a `parent_id`.

## What a program can do

- Call the turn's tools through `tools.<name>(args)`. An MCP tool's name is `<server_label>__<tool>`. Each call follows the same rules as any other: it acts for the same person, and another person's tool is refused.
- Nothing else. It runs in an isolate of its own with no network.

## Function tools in a program

Your functions run in your app, so a program that calls one stops and waits. You get all the waiting calls together in `session.requires_action`. After you post the last result, Rally runs the program again from the start and answers each earlier call from its record, so an MCP call is not made twice.

Because it may run twice, a program that calls tools may not read the clock or random numbers. Rally refuses one that does with `program_not_repeatable`.

## Where it works

Code Mode needs Cloudflare Workers. It works on the hosted API and on a [server you run on Workers](/docs/self-hosting/cloudflare). On Node and Docker, a session that asks for it is refused with `code_mode_unavailable`.
