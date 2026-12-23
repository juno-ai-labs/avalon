# Rally Python SDK

The Python client for Rally, the inference and agent API for conversations
with two or more people and one agent. It covers the whole HTTP API: the
stateless `POST /v1/responses` shape with its compact endpoint, and stateful
sessions. A sync `Rally` client and an async `AsyncRally` client share one
implementation; the only runtime dependency is `httpx`.

## Install

Python 3.10 or later:

```sh
uv add rallywithai        # or: pip install rallywithai
```

## Configure

```python
from rally import Rally

client = Rally(api_key="rk_...", base_url="https://rally.example.com")
```

`api_key` and `base_url` fall back to `RALLY_API_KEY` and `RALLY_BASE_URL`.
Rally is self-hosted first, so there is no default server: a client with no
base URL raises `RallyError` when it is built, and so does an API key with
whitespace or a character outside printable ASCII, such as the newline left
by reading a key file.

Retries and timeouts are off unless you set them: a client makes one attempt
and waits as long as the platform does.

```python
client = Rally(max_retries=2, retry_delay=(0.5, 8.0), timeout=30.0, default_headers={"X-Trace": "abc"})
session = client.with_options(timeout=5.0, max_retries=0).sessions.retrieve("sess_123")
```

`max_retries` retries a connection failure, a timeout, and a 408, 429 or 5xx
answer, after the wait a `Retry-After` header asks for. Without one, a retry
is sent at once unless you set `retry_delay=(initial, max)` in seconds, which
waits a random time up to a ceiling that starts at `initial` and doubles with
each retry, never past `max`. Creating a session is never retried, since
Rally cannot tell a repeat from a new request and a retry after a lost answer
would create a second session. With retries on, each posted session event
without an `id` gets one, so the server stores it once however many times it
is sent. A retried post whose earlier attempt was already stored comes back
with no events, so after a retry read the turn with
`client.sessions.events.list(session_id, after=...)` or check
`client.sessions.retrieve(session_id).status` rather than relying on the
returned list.

`timeout` is in seconds and bounds each attempt: for a JSON answer, until its
whole body is read; for a stream, until its headers arrive, so a streamed turn
waiting on a slow tool call is not cut off. `client.with_options(...)` returns
a client for some calls with any of `timeout`, `max_retries`, `retry_delay`
or `default_headers` changed; it shares the original's connections.

Pass `http_client=` to use your own `httpx.Client` for proxies or a custom
transport. That client's own timeout then applies, and httpx's default is 5
seconds, shorter than a session turn often takes; build it with
`timeout=None` unless you want a limit:

```python
import httpx

client = Rally(http_client=httpx.Client(proxy="http://proxy.internal:3128", timeout=None))
```

Use the client as a context manager, or call `client.close()`, to release
its connections.

## A reply

```python
from rally import Rally

client = Rally()
response = client.responses.create(
    model="openai/gpt-5-mini",
    instructions="Answer in one sentence.",
    input="What is a good name for a team offsite?",
)
print(response.output_text)
```

Requests are sent as written: a parameter you leave out is not sent, and the
server applies its own default. Fields Rally passes to the model
(`temperature`, `reasoning` and the rest) are typed parameters; any other
field goes in `extra_body={...}`. Every response object keeps fields this
client does not know yet: read them as attributes or with `.to_dict()`.

## Streaming

```python
from rally.types import ResponseCompletedEvent, ResponseOutputTextDeltaEvent

with client.responses.create(model="openai/gpt-5-mini", input="Tell me a short story.", stream=True) as stream:
    for event in stream:
        if isinstance(event, ResponseOutputTextDeltaEvent):
            print(event.delta, end="", flush=True)
        elif isinstance(event, ResponseCompletedEvent) and event.response.usage is not None:
            print(f"\ncost: {event.response.usage.cost}")
```

A `response.failed` or `error` event raises `rally.StreamError`, and so does a
stream that ends before `response.completed` or `response.incomplete`.

## Several people

List the people in `participants` and mark each message with its `author`.
Rally decides whether the newest message is for the agent; when it is for the
people, the output is a single `rally:no_reply` item. A tool listed under a
participant is theirs: if someone else's turn calls it, the output has a
`rally:refused_call` naming the owner instead.

```python
from rally.types import FunctionCall, InputItemParam, NoReply, ParticipantParam, RefusedCall

participants: list[ParticipantParam] = [
    {
        "id": "p_maya",
        "name": "Maya",
        "tools": [{"type": "function", "name": "read_calendar", "parameters": {"type": "object"}}],
    },
    {"id": "p_leo", "name": "Leo"},
]
transcript: list[InputItemParam] = [
    {"role": "user", "author": "p_maya", "content": "Leo, are you free Friday?"},
    {"role": "user", "author": "p_leo", "content": "Agent, when is Maya free on Friday?"},
]

response = client.responses.create(model="openai/gpt-5-mini", participants=participants, input=transcript)
for item in response.output:
    if isinstance(item, NoReply):
        print("The message was for the people:", item.reason)
    elif isinstance(item, RefusedCall):
        print(f"{item.name} was refused ({item.code}): {item.message}")
    elif isinstance(item, FunctionCall):
        # The call acts for one person (item.on_behalf_of). Run it, then send the
        # call back unchanged with its output to continue the turn.
        transcript += [item, {"type": "function_call_output", "call_id": item.call_id, "output": "Free after 2pm"}]
        response = client.responses.create(model="openai/gpt-5-mini", participants=participants, input=transcript)
print(response.output_text)
```

`client.responses.compact(model=..., participants=..., input=transcript)`
summarizes a long transcript into one `compaction` item followed by the turns
it kept; send its `output` back as the start of the next `input`.

## Sessions

A session keeps the conversation on the server. MCP tools run inside Rally
with the token of the participant whose turn it is; function tools are handed
back to you and the turn waits for the result.

```python
from rally.types import FunctionCall, ItemDoneEvent, McpCall, RequiresActionEvent

session = client.sessions.create(
    agent={
        "model": "openai/gpt-5-mini",
        "tools": [{"type": "function", "name": "lookup_order", "parameters": {"type": "object"}}],
    },
    participants=[
        {
            "id": "p_maya",
            "name": "Maya",
            "tools": [
                {
                    "type": "mcp",
                    "server_label": "calendar",
                    "server_url": "https://mcp.example.com/mcp",
                    "authorization": "maya-oauth-token",
                }
            ],
        },
        {"id": "p_leo", "name": "Leo"},
    ],
)

events = client.sessions.events.create(
    session.id,
    events=[{"type": "session.input.message", "author": "p_maya", "content": "What's on my calendar today?"}],
)
for event in events:
    if isinstance(event, ItemDoneEvent) and isinstance(event.item, McpCall):
        print(f"{event.item.name} ran for {event.item.on_behalf_of}: {event.item.output}")

events = client.sessions.events.create(
    session.id,
    events=[{"type": "session.input.message", "author": "p_leo", "content": "Where is order 1042?"}],
)
calls = [event.item for event in events if isinstance(event, ItemDoneEvent) and isinstance(event.item, FunctionCall)]
if any(isinstance(event, RequiresActionEvent) for event in events):
    client.sessions.events.create(
        session.id,
        events=[{"type": "session.input.tool_result", "call_id": call.call_id, "output": "Shipped"} for call in calls],
    )
```

Stream a turn with `stream=True`: the same events arrive as they happen, plus
`ItemAddedEvent` and `TurnOutputTextDeltaEvent`, which are not stored. A
session stream has no final event and ends when the request's work is done; a
stream cut off in the middle of an event raises `rally.StreamError`.

```python
from rally.types import TurnOutputTextDeltaEvent

with client.sessions.events.create(
    session.id,
    events=[{"type": "session.input.message", "author": "p_leo", "content": "Thanks! Anything else today?"}],
    stream=True,
) as stream:
    for event in stream:
        if isinstance(event, TurnOutputTextDeltaEvent):
            print(event.delta, end="", flush=True)

for event in client.sessions.events.list(session.id, after=0).auto_paging_iter():
    print(event.sequence, event.type)
```

`events.list` returns one page, with `data`, `last_sequence` and `has_more`.
`page.auto_paging_iter()` reads from that page to the end of the log and asks
for each next page as the loop reaches it; `page.next_page()` fetches one.
With `AsyncRally` the same two are `async for` and `await`.

The rest of a session's life: `client.sessions.retrieve(id)`,
`client.sessions.update(id, metadata=..., budget={"limit": 5})` (`budget=None`
removes it), `client.sessions.participants.put(id, "p_ana", name="Ana")` to add
or replace a participant, `client.sessions.participants.delete(id, "p_ana")`,
and `client.sessions.delete(id)`. Rally never returns an MCP token.

## Errors

Every failure raises a `rally.RallyError`, and its class says what failed, so
an `except` clause picks the ones you can handle:

```text
RallyError
├── APIStatusError            Rally answered, and not with a 2xx
│   ├── BadRequestError           400
│   ├── AuthenticationError       401
│   ├── PaymentRequiredError      402
│   ├── PermissionDeniedError     403
│   ├── NotFoundError             404
│   ├── ConflictError             409
│   ├── UnprocessableEntityError  422
│   ├── RateLimitError            429
│   └── InternalServerError       500 and above
├── APIConnectionError        the connection failed; the httpx exception is its __cause__
│   └── APITimeoutError       an attempt ran past your timeout
└── StreamError               Rally sent an error event, or the stream ended early
```

```python
import rally

try:
    client.sessions.events.create(
        session.id, events=[{"type": "session.input.message", "author": "p_nobody", "content": "Hi"}]
    )
except rally.BadRequestError as error:
    print(error.status, error.code, error.param)  # 400 unknown_participant events[0].author
except rally.RateLimitError:
    ...  # wait, then try again
except rally.APIConnectionError as error:
    print("connection failed:", error.__cause__)
```

An `APIStatusError` carries `status`, `type`, `code`, `param` (the field Rally
rejected) and `message`. Any other status than those listed is a plain
`APIStatusError`. A `StreamError` has a `code` and no `status`; a connection
failure has neither, and a timeout's message names the `timeout` it ran past.
A connection that drops while you read a stream raises `APIConnectionError`
too. Rally had accepted that request, so the turn may have run: read the log
with `events.list` before you send it again.
A client built with no base URL raises the base `RallyError`. A failure after
Rally accepted a non-streamed event post is not raised: the returned list
ends with a `SessionErrorEvent` carrying its `error.code` and
`error.message`. Neither the API key nor an MCP token is ever part of an
error.

## Async

`AsyncRally` has the same methods, awaited. A streamed call returns an
`AsyncStream` to read with `async for`.

```python
import asyncio

from rally import AsyncRally


async def main() -> None:
    async with AsyncRally() as client:
        stream = await client.responses.create(model="openai/gpt-5-mini", input="Hello", stream=True)
        async with stream:
            async for event in stream:
                print(event.type)


asyncio.run(main())
```

## Development

```sh
uv sync
uv run ruff check && uv run ruff format --check
uv run mypy
uv run pytest tests/unit
uv run pytest tests/e2e   # starts the SDK test server; needs pnpm and Postgres, see docs/dev-environment.md
```

## License

MIT. See [`LICENSE`](LICENSE).
