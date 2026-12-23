# rallywithai

The Rust client for Rally, an open source inference and agent API for
conversations with two or more people and one agent. It is async, built on
`reqwest` with rustls, and streams with `futures::Stream`. The crate is
`rallywithai`; the library is `rally`.

## Install

```toml
[dependencies]
rallywithai = "1.0"
futures-util = "0.3"
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

## Configure

```rust,no_run
use std::time::Duration;

use rally::RequestOptions;
use rally::reqwest::header::{HeaderMap, HeaderName, HeaderValue};

fn main() -> Result<(), rally::Error> {
    // Reads RALLY_BASE_URL and RALLY_API_KEY.
    let from_env = rally::Client::from_env()?;

    // Or set them, the open limits, and headers for every call yourself.
    let mut headers = HeaderMap::new();
    headers.insert("x-team", HeaderValue::from_static("support"));
    let configured = rally::Client::builder()
        .base_url("https://rally.example.com")
        .api_key(std::env::var("RALLY_API_KEY").unwrap_or_default())
        .max_retries(2)
        .retry_delay(Duration::from_millis(500), Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .default_headers(headers)
        .build()?;

    // Override any of them for some calls; the clients share one connection pool.
    let patient = configured.with_options(
        RequestOptions::new()
            .timeout(Duration::from_secs(300))
            .header(HeaderName::from_static("x-request-tag"), HeaderValue::from_static("batch")),
    );
    println!("{from_env:?} {patient:?}"); // The API key prints as [redacted], header values not at all.
    Ok(())
}
```

There is no default base URL, because Rally is self-hosted first: a client
with no base URL and no `RALLY_BASE_URL` fails to build, with an error that
names both. The base URL is the server's root, without `/v1`; it may carry a
path prefix.

Retries, backoff and timeouts are off unless you set them: a client makes one
attempt and waits as long as the platform does. `max_retries` retries a
refused connection, a timeout, and a 408, 429 or 5xx answer. Each retry waits
as long as the answer's `Retry-After` header asks, in seconds or as an HTTP
date, else a random share of `retry_delay`'s ceiling, which doubles with each
retry up to its maximum; without `retry_delay` it is sent at once. With
retries on, each session event posted without an `id` gets one, so the server
stores a retried post once. `timeout` covers each attempt: the whole body of a
JSON answer, and the headers of a stream.

`default_headers` and `RequestOptions` headers replace a header of the same
name the client sets, `Authorization` and `User-Agent` included.
`client.with_options(options)` applies options to the calls made through the
client it returns, so one call is
`client.with_options(options).responses().create(&request)`.

TLS is rustls with the aws-lc-rs provider, left at its defaults, which offer
the post-quantum hybrid key exchange X25519MLKEM768 first. To change proxies,
roots or connection settings, pass your own `reqwest::Client` with
`ClientBuilder::http_client`.

## A stateless response

You hold the transcript and send it each time.

```rust,no_run
use rally::types::CreateResponseRequest;

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?;
    let request = CreateResponseRequest::new("openai/gpt-5-mini", "Name three uses for a paperclip.");
    let response = client.responses().create(&request).await?;
    println!("{}", response.output_text());
    println!("cost: {:?}", response.usage.map(|usage| usage.cost));
    Ok(())
}
```

`output_text` joins the text of the response's messages. Everything else is
the wire shape: `response.output` holds the items. A request sends only the
fields you set; settings Rally passes to the model, such as `temperature`, go
in `extra`.

## Streaming

```rust,no_run
use futures_util::StreamExt;
use rally::types::{CreateResponseRequest, ResponseStreamEvent};

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?;
    let request = CreateResponseRequest::new("openai/gpt-5-mini", "Write a haiku about Postgres.");
    let mut stream = client.responses().create_stream(&request).await?;
    while let Some(event) = stream.next().await {
        match event? {
            ResponseStreamEvent::OutputTextDelta(delta) => print!("{}", delta.delta),
            ResponseStreamEvent::Completed(done) => println!("\nstatus: {}", done.response.status),
            _ => {}
        }
    }
    Ok(())
}
```

`create_stream` returns once Rally accepts the request, so a refused request
fails there, before the loop. A `response.failed` event comes out of the
stream as an `Error`, and so does a stream that ends before its final event
(`Error::StreamEnded`) or in the middle of one (`Error::StreamCutOff`).
Dropping the stream closes the connection.

## Several people, one agent

Give the people as `participants` and mark each message with its `author`.
With two or more people, Rally decides whether each new message is for the
agent; when it is not, the output is one `rally:no_reply` item. A
participant's own tools are theirs: when the agent calls one for someone
else, Rally refuses the call with `rally:refused_call`, naming the owner.

```rust,no_run
use rally::types::{CreateResponseRequest, FunctionTool, Item, Message, Participant};

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?;
    let request = CreateResponseRequest {
        participants: Some(vec![
            Participant::new("p_maya", "Maya").with_tools([FunctionTool::new("read_calendar").into()]),
            Participant::new("p_sam", "Sam"),
        ]),
        ..CreateResponseRequest::new(
            "openai/gpt-5-mini",
            vec![
                Message::user("Sam, are you free Thursday?").with_author("p_maya").into(),
                Message::user("I think so. Agent, can you check Maya's calendar?").with_author("p_sam").into(),
            ],
        )
    };
    let response = client.responses().create(&request).await?;
    for item in &response.output {
        match item {
            Item::NoReply(no_reply) => println!("not for the agent: {}", no_reply.reason),
            Item::RefusedCall(refused) => println!("refused: {}", refused.message),
            Item::FunctionCall(call) => println!("run {} for {:?}", call.name, call.on_behalf_of),
            Item::Message(message) => println!("{}", message.text()),
            _ => {}
        }
    }
    Ok(())
}
```

A function call the agent makes is handed back to you: run it, then send the
transcript again with the call and a `FunctionCallOutput` for its `call_id`.
Send the call back as Rally returned it: in a conversation with participants,
its `on_behalf_of` says who the continued turn acts for.

## A session

A session keeps the conversation. Each participant can bring an MCP server
with their own token, which Rally calls during a turn with that person's
token; function tools are handed back to you and the turn waits for the
result.

```rust,no_run
use futures_util::TryStreamExt;
use rally::types::{
    Agent, CreateSessionRequest, FunctionTool, InputMessage, Item, ListEventsQuery, McpTool, Participant,
    SessionEventData, ToolResult,
};

#[tokio::main]
async fn main() -> Result<(), rally::Error> {
    let client = rally::Client::from_env()?;
    let agent = Agent::new("openai/gpt-5-mini").with_tools([FunctionTool::new("lookup_order").into()]);
    let maya = Participant::new("p_maya", "Maya").with_tools([McpTool::new("calendar", "https://mcp.example.com/calendar")
        .with_authorization(std::env::var("MAYA_CALENDAR_TOKEN").unwrap_or_default())
        .into()]);
    let session = client
        .sessions()
        .create(&CreateSessionRequest::new(agent).with_participants([maya, Participant::new("p_sam", "Sam")]))
        .await?;

    let events = client.sessions().events(&session.id);
    let posted = events.create(&InputMessage::new("What's on my calendar, and where is order 42?").with_author("p_maya").into()).await?;
    for event in &posted.data {
        match &event.data {
            SessionEventData::ItemDone(done) => match &done.item {
                Item::McpCall(call) => println!("{} ran for {:?}: {:?}", call.name, call.on_behalf_of, call.output),
                Item::Message(message) => println!("{}", message.text()),
                _ => {}
            },
            SessionEventData::RequiresAction(action) => {
                for waiting in &action.call_ids {
                    events.create(&ToolResult::new(&waiting.call_id, "Order 42 shipped Monday.").into()).await?;
                }
            }
            _ => {}
        }
    }

    let mut log = events.list_all(&ListEventsQuery { after: Some(0), ..Default::default() });
    while let Some(event) = log.try_next().await? {
        println!("{} {}", event.sequence.unwrap_or_default(), event.type_name());
    }
    Ok(())
}
```

`events(id).list_all(&query)` is a `Stream` of the log from `after` to its
end. It asks for a page only when polled past the last one, so `take(10)` or
dropping it stops the requests. `try_next` comes from
`futures_util::TryStreamExt`. `events(id).list(&query)` returns one page,
with `data`, `last_sequence` and `has_more`.

`events(id).create_stream(&request)` posts the same events and streams the
turn as it runs, live text deltas included (`SessionEventData::OutputTextDelta`).
A failure after Rally accepted a streamed post is an `error` event, which
ends the stream as an `Error::Api`; an `error` event in a list is typed as
`SessionEventData::Error`. A stream cut off in the middle of an event ends
with `Error::StreamCutOff`.
`sessions().retrieve`, `update` and `delete`, and `participants(id).put` and
`delete`, cover the rest. A session never returns a token.

## Errors

Every call returns `rally::Error`. Rally's own refusals are `Error::Api`,
carrying the `status`, `type`, `code`, `param` and `message` of Rally's error
body, so you can branch on the code and read which field was rejected.

```rust,no_run
use rally::types::CreateResponseRequest;

#[tokio::main]
async fn main() {
    let client = rally::Client::from_env().expect("RALLY_BASE_URL and RALLY_API_KEY");
    match client.responses().create(&CreateResponseRequest::new("", "Hello")).await {
        Ok(response) => println!("{}", response.output_text()),
        Err(error) if error.code() == Some("invalid_field") => {
            println!("Rally rejected {:?}: {error}", error.param());
        }
        Err(error) if error.status() == Some(401) => println!("check RALLY_API_KEY"),
        Err(rally::Error::Connection(source)) => println!("no connection: {source}"),
        Err(error) => println!("{error}"),
    }
}
```

A failure that never reached Rally (`Connection`, `Timeout`) has no status.
An error never holds the API key, an MCP token or a request body, and the
client's and an MCP tool's `Debug` output redact them, so both are safe to log.

## Upgrading from 1.x

`Client::new()` is gone. `Client::from_env()` does what it did: it reads
`RALLY_BASE_URL` and `RALLY_API_KEY` and returns a `Result`.

## Development

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

`cargo test` runs the unit tests and the end-to-end tests. The end-to-end
tests start `pnpm --filter @rally/server sdk-test-server` from the repository
root once per run, which needs the repository's Node dependencies and a
Postgres (see `docs/dev-environment.md`).

## License

MIT. See [`LICENSE`](LICENSE).
