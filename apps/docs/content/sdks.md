---
title: SDKs
description: Libraries for TypeScript, Python, Go, Rust and Ruby. Each covers the whole API.
---
Anything that speaks HTTP works with Rally, and so does an [OpenAI SDK](/docs/openai-sdk). The Rally SDKs add types for participants, addressing, sessions and events. They are MIT licensed, so a closed-source app can ship one.

## Install

### TypeScript

Node 22.20 or newer.

```bash title="Terminal"
npm install @juno-ai-labs/rally
```

### Python

Python 3.10 or newer.

```bash title="Terminal"
pip install rallywithai
```

### Go

Go 1.24 or newer.

```bash title="Terminal"
go get github.com/juno-ai-labs/avalon/sdks/go/v2
```

### Rust

Rust 1.85 or newer.

```toml title="Cargo.toml"
[dependencies]
rallywithai = "2.0"
futures-util = "0.3"   # to read streams
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

### Ruby

Ruby 3.3 or newer.

```ruby title="Gemfile"
gem "rallywithai"
```

## Configure

Each client reads two environment variables, or takes the same values as options.

| Variable | Value |
| --- | --- |
| `RALLY_API_KEY` | Your key. |
| `RALLY_BASE_URL` | `https://rallywith.ai`, or your own server's address. No `/v1` at the end. |

There is no default address. A client with none fails when you create it and names both ways to set it.

@sample quickstart

## Handle errors

Every answer that is not a 2xx raises an error with `status`, `type`, `code`, `param` and `message`. Branch on `code`.

@sample errors

Each SDK names its errors the way its language does, and every one of them is still the base type, so code that catches that keeps working.

| SDK | Base type | How to tell failures apart |
| --- | --- | --- |
| TypeScript | `RallyError` | `instanceof APIStatusError`, `APIConnectionError`, `APITimeoutError` or `StreamError`. For a status, branch on `error.status`. |
| Python | `RallyError` | One class for each status, such as `AuthenticationError`, `NotFoundError` and `RateLimitError`, under `APIStatusError`. Also `APIConnectionError`, `APITimeoutError` and `StreamError`. |
| Go | `*rally.Error` | `errors.As`, then `StatusCode` and `Code`. A stream that ends early matches `errors.Is(err, io.ErrUnexpectedEOF)`. |
| Rust | `rally::Error` | `match` on the enum: `Api`, `Connection`, `Timeout`, `StreamCutOff` and the rest. |
| Ruby | `Rally::Error` | `rescue` one class for each status, such as `Rally::NotFoundError` and `Rally::RateLimitError`, under `Rally::APIStatusError`. Also `Rally::APIConnectionError`, `Rally::APITimeoutError` and `Rally::StreamError`. |

A connection that drops while you read a stream is a connection error in every SDK, not a stream error. Rally had accepted that request, so the turn may have run: read the log before you send it again.

[Errors](/docs/api/errors) lists the codes.

## Read a long list

A session's log comes a page at a time. Each SDK can read it to the end for you and asks for the next page only when your loop gets there.

@sample session-lifecycle#list

The page is still there when you want one: `list` answers with `data`, `last_sequence` and `has_more`.

## Retries and timeouts

A client makes one attempt and waits as long as it takes, unless you say otherwise.

@sample retries

- A retry follows a failed connection, a timeout, or a 408, 429 or 5xx answer.
- It waits as long as `Retry-After` says. With no such header it waits a random time up to your retry delay, or retries at once if you set none.
- A timeout covers each attempt: until the whole body of a JSON answer, or until the headers of a stream. A model call may still finish on the server after your client gives up, and you pay for it.
- Creating a session is never retried, because the server cannot tell a repeat from a new request.
- With retries on, session events carry ids of their own, so a retry cannot post a message twice. The retry's answer leaves out events it had already stored: read them with [List events](/docs/api/list-events).

## New fields

An SDK keeps fields and event types it does not know, so a server update never breaks a deployed client.
