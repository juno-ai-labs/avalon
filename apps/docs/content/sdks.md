---
title: SDKs
description: Libraries for TypeScript, Python, Go, Rust and Ruby. Each covers the whole API.
mirrors: docs/sdks.md, sdks/typescript/README.md, sdks/python/README.md, sdks/go/README.md, sdks/rust/README.md, sdks/ruby/README.md
---
Anything that speaks HTTP works with Rally, and so does an [OpenAI SDK](/docs/openai-sdk). The Rally SDKs add types for participants, addressing, sessions and events. They are MIT licensed, so a closed-source app can ship one.

## Install

::: note
The SDKs are not on the package registries yet. These commands install them from the public repository.
:::

### TypeScript

Node 22 or newer. Build the package from a checkout, then install it in your app.

```bash title="Terminal"
git clone https://github.com/juno-ai-labs/avalon
cd avalon && pnpm install --frozen-lockfile && pnpm --filter @juno-ai-labs/rally build
cd ../your-app && npm install ../avalon/sdks/typescript
```

### Python

Python 3.10 or newer.

```bash title="Terminal"
uv pip install "rallywithai @ git+https://github.com/juno-ai-labs/avalon#subdirectory=sdks/python"
```

### Go

Go 1.24 or newer.

```bash title="Terminal"
go get github.com/juno-ai-labs/avalon/sdks/go
```

### Rust

Rust 1.85 or newer.

```toml title="Cargo.toml"
[dependencies]
rallywithai = { git = "https://github.com/juno-ai-labs/avalon" }
futures-util = "0.3"   # to read streams
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

### Ruby

Ruby 3.3 or newer.

```ruby title="Gemfile"
gem "rallywithai", git: "https://github.com/juno-ai-labs/avalon", glob: "sdks/ruby/*.gemspec"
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

Every answer that is not a 2xx raises one error type with `status`, `type`, `code`, `param` and `message`. Branch on `code`. In a stream, a failure raises the same type.

@sample errors

[Errors](/docs/api/errors) lists the codes.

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
