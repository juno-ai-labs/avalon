---
title: Build agents that work with a whole group
label: Overview
description: Rally is an open source inference and agent API for conversations with two or more people and one agent. It knows who said what, whose tools to use, and when to stay quiet.
mirrors: README.md
---
<p class="home-actions"><a class="button primary large" href="/docs/quickstart">Start in five minutes</a><a class="button ghost large" href="/docs/api">API reference</a></p>

@sample quickstart

## What Rally adds

Most model APIs assume one person and one assistant. Rally starts from a group.

::: cards
- [Every message has an author](/docs/concepts) The model sees who said what, and nobody can type their way into being someone else.
- [The agent knows when to stay quiet](/docs/addressing) Rally decides if a message is for the agent or for the people.
- [Each person brings their own tools](/docs/personal-tools) The agent uses Maya's calendar for Maya, and refuses it to Theo by name.
:::

## Choose how to start

::: cards
- [I am new to Rally](/docs/quickstart) Get a key and send a first request.
- [I use an OpenAI SDK today](/docs/openai-sdk) Change the base URL, then add people.
- [I am building a group chat](/docs/build-a-chat) Rooms, streaming and function calls, from start to finish.
- [I want to run it myself](/docs/self-hosting) Docker, Node or Cloudflare Workers, with your own Postgres.
:::

## Two ways to call it

| | Responses | Sessions |
| --- | --- | --- |
| Endpoint | `POST /v1/responses` | `/v1/sessions` |
| Who keeps the conversation | You | Rally |
| Function tools | Yes | Yes |
| MCP servers with a person's own token | No | Yes |
| Best for | An app that has its own history | A live room on several devices |

Both know people, authors and addressing. See [Core concepts](/docs/concepts).

## For coding agents

Every page here is also plain Markdown: add `.md` to its address (this one is [index.md](/docs/index.md)). The [OpenAPI document](/openapi.json) describes every endpoint, and [llms.txt](/llms.txt) is a short summary of the whole API.
