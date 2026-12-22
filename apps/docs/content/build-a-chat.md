---
title: Build a multi-person chat
description: From an empty room to several people and an agent that acts for each of them.
mirrors: docs/building-a-multi-person-chat.md, examples/web-chat/README.md, examples/cli-chat/README.md
---
Two complete apps show the result: [a terminal chat](https://github.com/juno-ai-labs/avalon/tree/main/examples/cli-chat) and [a Next.js chat](https://github.com/juno-ai-labs/avalon/tree/main/examples/web-chat). This guide builds the same thing step by step. The Next.js example trusts the person's id that the browser sends, so replace that with your own sign-in before real people use it.

## The plan

<figure>
<div class="flow">
<div><b>1. Browser</b>Someone types. The page posts to your backend.</div>
<div><b>2. Your backend</b>It checks who they are and posts the event to Rally.</div>
<div><b>3. Rally</b>It stores the message, decides if it is for the agent, and runs the turn.</div>
<div><b>4. Every browser</b>Each one reads the log after its last sequence.</div>
</div>
<figcaption>The browser talks to your backend, your backend talks to Rally, and every browser reads the same log.</figcaption>
</figure>

The API key stays on your backend. Your database needs one new column: the session's id for each room.

## 1. Open a room

@sample session#create

When someone joins later, add them.

@sample session-lifecycle#put-participant

## 2. Post what people say

Take the author from your own sign-in.

@sample session-streaming

If the message is for the agent, its answer streams back. If not, the request ends with a `rally:no_reply` and you show nothing more. The two example apps mark such a message "to the room".

## 3. Show it to everyone

Each browser asks your backend for events after the last sequence it has. Check that the person belongs to the room before you return them.

@sample session-lifecycle#list

A message is a `session.item.done` event with an `item` of type `message`. `role` is `user` for a person, with their id in `author`, and `assistant` for the agent. Skip item ids you have already shown.

## 4. Let the agent act

Give the agent a function tool, then run each call as the person in `on_behalf_of`.

@sample session-functions

::: warning
The call may not be for the person whose request you are in. If Theo asks while Maya's turn runs, Maya's request receives Theo's call. Use `on_behalf_of` every time.
:::

## 5. Let people bring their own tools

When Maya connects her calendar in your app, put her MCP server and token on her participant. See [Personal tools](/docs/personal-tools).

## Before you ship

- Prove who is speaking with your own sign-in.
- Give event posts an `id`, so a retry never posts twice.
- Set a [budget](/docs/credits-and-costs#give-a-session-a-budget) on each session.
- Read [Going to production](/docs/production).
