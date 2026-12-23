# rallywithai

The Ruby client for Rally, an open source inference and agent API for
conversations with two or more people and one agent. It needs Ruby 3.3 or
later and uses only the standard library (`net/http`, `json`, `uri`).

## Install

```ruby
# Gemfile
gem "rallywithai"
```

```ruby
require "rally"
```

## Configure

```ruby
rally = Rally::Client.new(
  base_url: "https://rally.example.com", # or RALLY_BASE_URL
  api_key: ENV["RALLY_API_KEY"]          # or RALLY_API_KEY
)
```

There is no default base URL, because Rally is self-hosted first: a client
with no base URL and no `RALLY_BASE_URL` raises `Rally::ConfigurationError` (a
`Rally::Error`) when it is created, and so does a client with no API key. The
base URL is the server's root, without `/v1`. A client is safe to share
between threads, and keeps idle connections for reuse; `rally.close` closes
them.

Retries and timeouts are off unless you set them. A client makes one attempt
and waits as long as the server takes:

```ruby
rally = Rally::Client.new(
  base_url: "https://rally.example.com",
  max_retries: 2,
  retry_delay: { initial: 0.5, max: 8 }, # seconds
  timeout: 30                            # seconds
)
```

`max_retries` retries a failed connection, a timeout, and a 408, 429 or 5xx
answer. It waits as long as a `Retry-After` header asks, else as
`retry_delay` sets: a random wait up to a ceiling that starts at `initial`
and doubles with each retry, never past `max`. Without `retry_delay` a retry
is sent at once. With retries on, each session event you post without an
`id` gets one, so the server stores a retried post once. A stream is retried
only until its headers arrive.

`timeout` bounds each connect, write and wait for an answer. For a stream it
bounds the wait for the headers only: once Rally has accepted the request, a
turn may go quiet for longer while a tool runs, and the stream keeps going.

Every call takes `request_options:`, which overrides the client's
`timeout`, `max_retries` and `retry_delay` for that call and adds `headers`.
It is not sent to Rally:

```ruby
rally.sessions.retrieve(session_id, request_options: { timeout: 5, max_retries: 1, headers: { "x-request-id" => "r-1" } })
```

TLS is left to Ruby's OpenSSL defaults: the client pins no TLS version or
key-exchange group, so it uses post-quantum hybrid key exchange
(X25519MLKEM768) wherever the OpenSSL your Ruby is built against offers it
(OpenSSL 3.5 or later). Check yours with
`ruby -ropenssl -e 'puts OpenSSL::OPENSSL_LIBRARY_VERSION'`.

## A stateless response

You hold the transcript and send it each time.

```ruby
response = rally.responses.create(
  model: "openai/gpt-5-mini",
  input: "Name three uses for a paperclip."
)
puts response.output_text
puts response.usage.cost
```

`output_text` joins the text of the response's messages. Everything else is
the wire shape: `response.output` holds the items, typed by their `type`
(`Rally::Items::Message`, `Rally::Items::FunctionCall` and the rest). Every
keyword is sent as written, so fields Rally passes to the model
(`temperature:`, `reasoning:` and the rest) work too.

## Streaming

```ruby
rally.responses.stream(model: "openai/gpt-5-mini", input: "Write a haiku about Postgres.") do |event|
  case event
  when Rally::ResponseEvents::OutputTextDelta then print event.delta
  when Rally::ResponseEvents::Completed then puts "\ncost: #{event.response.usage.cost}"
  end
end
```

With a block, the call yields each event and closes the connection when the
block is done, as `File.open` does. `responses.create(..., stream: true)`
takes the same block. Without one, the call returns the stream once Rally
accepts the request, so a refused request raises before any loop. A stream is
an `Enumerable`: `stream.each` without a block is an `Enumerator`
(`stream.each.lazy`, `enum.next`), and leaving the loop early or calling
`stream.close` closes the connection. Read a stream on the thread that made
the call; reading it from another thread raises `Rally::Error`.

## Several people, one agent

Give the people as `participants` and mark each message with its `author`.
With two or more people, Rally decides whether each new message is for the
agent; when it is not, the output is one `rally:no_reply` item. A
participant's tools are personal: when someone else asks for one, Rally
refuses the call with a `rally:refused_call` item that names the owner.

```ruby
participants = [
  { id: "p_maya", name: "Maya", tools: [{ type: "function", name: "read_calendar" }] },
  { id: "p_theo", name: "Theo" }
]
transcript = [
  { role: "user", author: "p_maya", content: "Theo, lunch after this?" },
  { role: "user", author: "p_theo", content: "Sure. Atlas, is Maya free at noon?" }
]

response = rally.responses.create(
  model: "openai/gpt-5-mini",
  participants: participants,
  addressing: { agent_name: "Atlas" },
  input: transcript
)

response.output.each do |item|
  case item
  when Rally::Items::NoReply then puts "The agent stayed out of it: #{item.reason}"
  when Rally::Items::RefusedCall then puts item.message # names Maya, who owns read_calendar
  when Rally::Items::FunctionCall then puts "Run #{item.name} for #{item.on_behalf_of}"
  when Rally::Items::Message then puts response.output_text
  end
end
```

To continue after a function call, send the transcript back with the call,
unchanged, and its output. An item the client returned is sent as Rally sent
it:

```ruby
call = response.output.grep(Rally::Items::FunctionCall).first
if call
  following = rally.responses.create(
    model: "openai/gpt-5-mini",
    participants: participants,
    input: [*transcript, *response.output, { type: "function_call_output", call_id: call.call_id, output: "Free from 12:00 to 13:30." }]
  )
  puts following.output_text
end
```

Compact a long transcript into one `compaction` item, then keep sending the
compacted items in place of what they replace:

```ruby
compacted = rally.responses.compact(model: "openai/gpt-5-mini", participants: participants, input: transcript)
transcript = compacted.output
```

## Sessions: Rally keeps the conversation

A session stores the transcript. Its MCP tools run inside Rally with the
acting person's own token; its function tools are handed back to you, and the
turn waits for the result.

```ruby
session = rally.sessions.create(
  agent: {
    model: "openai/gpt-5-mini",
    instructions: "You help a small team plan their week.",
    tools: [{ type: "function", name: "create_ticket",
              parameters: { type: "object", properties: { title: { type: "string" } } } }]
  },
  participants: [
    { id: "p_maya", name: "Maya",
      tools: [{ type: "mcp", server_label: "calendar", server_url: "https://mcp.example.com/calendar",
                authorization: mayas_token }] },
    { id: "p_theo", name: "Theo" }
  ]
)

events = rally.sessions.events.create(session.id, events: [
  { type: "session.input.message", author: "p_maya", content: "Atlas, what is on my calendar today? File a ticket for the demo." }
])

events.each do |event|
  case event
  when Rally::SessionEvents::ItemDone
    item = event.item
    puts "#{item.name} ran for #{item.on_behalf_of}: #{item.output}" if item.is_a?(Rally::Items::McpCall)
  when Rally::SessionEvents::RequiresAction
    event.call_ids.each do |pending|
      rally.sessions.events.create(session.id, events: [
        { type: "session.input.tool_result", call_id: pending.call_id, output: "Filed as TICKET-42." }
      ])
    end
  end
end
```

Tokens are write-only: `rally.sessions.retrieve(session.id)` returns each MCP
tool without its `authorization` or `headers`.

Stream a turn as it happens, and read the stored log later by sequence:

```ruby
message = { type: "session.input.message", author: "p_theo", content: "Atlas, summarize the plan." }
rally.sessions.events.stream(session.id, events: [message]) do |event|
  print event.delta if event.is_a?(Rally::SessionEvents::OutputTextDelta)
end

rally.sessions.events.list(session.id, after: 0).auto_paging_each do |event|
  puts "#{event.sequence} #{event.type}"
end
```

`events.list` returns one page, an `Enumerable` of its own events with
`last_sequence` and `has_more`. `page.auto_paging_each` reads from that page
to the end of the log and asks for each next page as the loop reaches it;
without a block it is an `Enumerator`, so `auto_paging_each.lazy.first(10)`
stops asking after ten. `page.next_page?` and `page.next_page` step one page
at a time.

Only stored events have a `sequence`; `session.item.added` and text deltas
are sent while streaming and not stored.

The rest of a session's lifecycle:

```ruby
rally.sessions.update(session.id, budget: { limit: 5 }, metadata: { team: "growth" })
rally.sessions.participants.put(session.id, "p_ines", name: "Ines")
rally.sessions.participants.delete(session.id, "p_ines")
rally.sessions.delete(session.id)
```

## Errors

Every failure is a `Rally::Error` carrying Rally's `status`, `type`, `code`,
`param` and `message`. `param` names the field Rally rejected. A subclass
names the status: `Rally::BadRequestError` (400),
`Rally::AuthenticationError` (401), `Rally::PaymentRequiredError` (402),
`Rally::NotFoundError` (404), `Rally::RateLimitError` (429),
`Rally::InternalServerError` (5xx) and the rest.

```ruby
begin
  rally.responses.create(model: "", input: "Hello")
rescue Rally::BadRequestError => e
  puts [e.status, e.code, e.param].inspect # [400, "invalid_field", "model"]
rescue Rally::Error => e
  puts "#{e.class}: #{e.message}"
end
```

A failure that never reached Rally, such as a refused connection or a client
timeout, raises `Rally::APIConnectionError` (or its subclass
`Rally::APITimeoutError`) with a `nil` status and the runtime's exception as
`cause`. A streamed `error` or `response.failed` event raises
`Rally::StreamError` with its `code`; so does a response stream that ends
before its final event, and any stream cut off in the middle of an event. A
client that cannot be made, with no API key or base URL, raises
`Rally::ConfigurationError`. No error message, and no `inspect` of the client,
contains your API key or an MCP token.

## Upgrading from 1.x

Nothing you wrote for 1.x breaks. A streamed call without a block still
returns the stream, and `events.list` still returns one page.

## Types

Every object Rally returns is a `Rally::Model`: declared fields are methods
(`response.usage.cost`), and every field, including one a newer server adds,
is readable by name (`response[:service_tier]`) and at any depth
(`response.dig(:usage, :cost)`). `to_h` returns the wire shape, with String
keys. Pattern matching reads every field with Symbol keys, at every depth:

```ruby
case response.output.first
in { type: "function_call", name:, call_id: } then puts "#{name} (#{call_id})"
in { type: "rally:no_reply", reason: } then puts "no reply: #{reason}"
in { type: "message", content: [{ text: }, *] } then puts text
else nil
end
```

Yes-or-no fields also read as predicates: `output.error?` on a function
call's output, `call.error?` on a code call, `deleted.deleted?` on what a
delete returns, and `page.next_page?`.

Items and events are typed by `type`. A newer server may send an item or
event type this version does not name; it arrives as a plain `Rally::Item`,
`Rally::ResponseEvent` or `Rally::SessionEvent` with all its fields, so keep
an `else` branch.

## Development

```sh
cd sdks/ruby
bundle install   # minitest, rake and rubocop, for development only
rake test:unit   # no server needed
rake test:e2e    # starts the real server once: pnpm --filter @rally/server sdk-test-server
rake test        # both
rubocop          # the gem does not depend on it
```

The end-to-end tests run against the local Postgres (`pnpm db:start`, started
for you when `DATABASE_URL` is unset), so run `pnpm install` at the repository
root first.

## License

MIT. See [`LICENSE`](LICENSE).
