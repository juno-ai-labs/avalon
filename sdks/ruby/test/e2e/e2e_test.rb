# frozen_string_literal: true

require "test_helper"
require "json"
require "e2e/test_server"

# The eleven behaviors every Rally SDK proves (docs/sdks.md), against the
# real server. The model is scripted by the message text: `call <tool>
# {json}` calls a tool, a tool result makes it say `Result: <output>`,
# `(people)` makes the addressing model answer "people", and anything else
# is echoed as `Echo: <text>`.
class EndToEndTest < Minitest::Test
  MODEL = "test/model"
  PEOPLE = [
    { id: "p_maya", name: "Maya", tools: [{ type: "function", name: "read_calendar" }] },
    { id: "p_li", name: "Li" }
  ].freeze

  def rally
    @rally ||= Rally::Client.new(api_key: TestServer.info.fetch("apiKey"), base_url: TestServer.info.fetch("url"))
  end

  def teardown
    @rally&.close
  end

  def said(author, text)
    { type: "message", role: "user", author: author, content: text }
  end

  def item_events(list)
    list.grep(Rally::SessionEvents::ItemDone).map(&:item)
  end

  # 1
  def test_a_stateless_reply_is_read_through_output_text
    response = rally.responses.create(model: MODEL, input: "hello there")

    assert_equal "Echo: hello there", response.output_text
    assert_equal "completed", response.status
  end

  # 2
  def test_a_streamed_stateless_reply_has_deltas_that_join_to_the_final_text
    events = rally.responses.stream(model: MODEL, input: "stream me").to_a

    deltas = events.grep(Rally::ResponseEvents::OutputTextDelta).map(&:delta)
    final = events.last

    assert_instance_of Rally::ResponseEvents::Completed, final
    assert_operator deltas.size, :>=, 2
    assert_equal "Echo: stream me", deltas.join
    assert_equal "Echo: stream me", final.response.output_text
  end

  # 2, read through an Enumerator: the connection stays open until it is read.
  def test_a_stream_reads_through_a_lazy_enumerator_and_through_next
    deltas = rally.responses.stream(model: MODEL, input: "lazy me").each.lazy
                  .grep(Rally::ResponseEvents::OutputTextDelta).map(&:delta).to_a

    assert_equal "Echo: lazy me", deltas.join

    stream = rally.responses.stream(model: MODEL, input: "next me")
    events = stream.each

    assert_equal %w[response.created response.in_progress], [events.next.type, events.next.type]
  ensure
    stream&.close
  end

  # 3
  def test_a_function_call_is_handed_back_and_its_output_gets_the_models_reply
    tools = [{ type: "function", name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } }]
    input = [{ role: "user", content: 'call get_weather {"city":"Paris"}' }]

    first = rally.responses.create(model: MODEL, input: input, tools: tools)
    call = first.output.grep(Rally::Items::FunctionCall).first

    assert_equal ["get_weather", { "city" => "Paris" }], [call.name, JSON.parse(call.arguments)]

    output = { type: "function_call_output", call_id: call.call_id, output: "Sunny, 21C" }
    second = rally.responses.create(model: MODEL, input: [*input, *first.output, output], tools: tools)

    assert_equal "Result: Sunny, 21C", second.output_text
  end

  # 2 and 3, streamed among people: addressing is on the responses the
  # stream carries, and a function call's arguments arrive once.
  def test_a_streamed_response_carries_addressing_and_a_function_calls_arguments_once
    tools = [{ type: "function", name: "get_weather" }]
    events = rally.responses.stream(model: MODEL, participants: PEOPLE, tools: tools,
                                    input: [said("p_maya", 'call get_weather {"city":"Paris"}')]).to_a

    addressing = [events.first, events.last].map { |event| [event.response.addressing&.decision, event.response.addressing&.source] }

    refute_includes events.map(&:type), "rally:addressing.decided"
    assert_equal [%w[agent model], %w[agent model]], addressing

    added = events.grep(Rally::ResponseEvents::OutputItemAdded).map(&:item).grep(Rally::Items::FunctionCall)
    built = added.map(&:arguments).join + events.grep(Rally::ResponseEvents::FunctionCallArgumentsDelta).map(&:delta).join
    done = events.grep(Rally::ResponseEvents::OutputItemDone).map(&:item).grep(Rally::Items::FunctionCall)

    assert_equal '{"city":"Paris"}', built
    assert_equal ['{"city":"Paris"}'], done.map(&:arguments)
  end

  # 4
  def test_a_message_among_people_returns_no_reply
    response = rally.responses.create(model: MODEL, participants: PEOPLE, input: [said("p_maya", "Li, lunch at noon? (people)")])

    assert_equal [Rally::Items::NoReply], response.output.map(&:class)
    assert_equal "people", response.output.first.reason
    assert_equal "people", response.addressing.decision
  end

  # 5
  def test_a_personal_tool_asked_for_by_someone_else_is_refused_naming_its_owner
    response = rally.responses.create(model: MODEL, participants: PEOPLE, input: [said("p_li", "call read_calendar")])

    refused = response.output.grep(Rally::Items::RefusedCall).first

    refute_nil refused, "expected a rally:refused_call item"
    assert_equal %w[read_calendar p_li tool_belongs_to_another_participant], [refused.name, refused.on_behalf_of, refused.code]
    assert_includes refused.message, "Maya"
    assert_empty response.output.grep(Rally::Items::FunctionCall)
  end

  # 6
  def test_compaction_returns_one_compaction_item
    transcript = [said("p_maya", "Plan the offsite."), { type: "message", role: "assistant", content: "Echo: Plan the offsite." },
                  said("p_li", "What about Friday?")]

    compacted = rally.responses.compact(model: MODEL, participants: PEOPLE, input: transcript)

    compactions = compacted.output.grep(Rally::Items::Compaction)

    assert_equal 1, compactions.size
    refute_empty compactions.first.encrypted_content
    assert_equal "response.compaction", compacted.object
  end

  # 7
  def test_a_sessions_lifecycle_create_get_update_add_and_remove_a_participant_delete
    session = rally.sessions.create(agent: { model: MODEL }, participants: [{ id: "p_maya", name: "Maya" }], metadata: { team: "core" })

    assert_equal ["session", "idle", { "team" => "core" }], [session.object, session.status, session.metadata]

    fetched = rally.sessions.retrieve(session.id)

    assert_equal [session.id, ["p_maya"]], [fetched.id, fetched.participants.map(&:id)]

    updated = rally.sessions.update(session.id, metadata: { team: "growth" }, budget: { limit: 5 })

    assert_equal [{ "team" => "growth" }, 5, []], [updated.metadata, updated.budget.limit, updated.events]

    joined = rally.sessions.participants.put(session.id, "p_li", name: "Li", metadata: { role: "pm" })

    assert_equal ["p_li", "Li", { "role" => "pm" }], [joined.id, joined.name, joined.metadata]
    assert_equal ["session.participant.joined"], joined.events.map(&:type)
    assert_equal %w[p_maya p_li], rally.sessions.retrieve(session.id).participants.map(&:id)

    left = rally.sessions.participants.delete(session.id, "p_li")

    assert left.deleted
    assert_equal %w[p_maya], rally.sessions.retrieve(session.id).participants.map(&:id)

    deleted = rally.sessions.delete(session.id)

    assert_equal [session.id, true], [deleted.id, deleted.deleted]
    error = assert_raises(Rally::NotFoundError) { rally.sessions.retrieve(session.id) }
    assert_equal [404, "session_not_found"], [error.status, error.code]
  end

  # 8
  def test_a_participants_mcp_tool_runs_with_their_token
    mcp = { type: "mcp", server_label: "calc", server_url: TestServer.info.fetch("mcpUrl"), authorization: "tok_maya_secret" }
    session = rally.sessions.create(agent: { model: MODEL }, participants: [{ id: "p_maya", name: "Maya", tools: [mcp] }])

    events = rally.sessions.events.create(session.id,
                                          events: [{ type: "session.input.message", author: "p_maya", content: 'call add {"a":2,"b":3}' }])

    items = item_events(events)
    call = items.grep(Rally::Items::McpCall).first

    refute_nil call, "expected an mcp_call item, got #{items.map(&:type)}"

    assert_equal %w[add p_maya participant 5], [call.name, call.on_behalf_of, call.credential, call.output]
    assert_equal "Result: 5", items.grep(Rally::Items::Message).last.content.first["text"]

    whoami = rally.sessions.events.create(session.id, events: [{ type: "session.input.message", author: "p_maya", content: "call whoami" }])

    assert_equal "Bearer tok_maya_secret", item_events(whoami).grep(Rally::Items::McpCall).first.output

    stored = rally.sessions.retrieve(session.id).participants.first.tools.first

    refute stored.key?("authorization"), "a token must be write-only"
  end

  # 9
  def test_a_session_turn_hands_back_a_function_call_and_completes_with_its_result
    tool = { type: "function", name: "lookup_order", parameters: { type: "object", properties: { id: { type: "string" } } } }
    session = rally.sessions.create(agent: { model: MODEL, tools: [tool] }, participants: [{ id: "p_maya", name: "Maya" }])

    first = rally.sessions.events.create(session.id,
                                         events: [{ type: "session.input.message", author: "p_maya",
                                                    content: 'call lookup_order {"id":"A7"}' }])

    call = item_events(first).grep(Rally::Items::FunctionCall).first

    refute_nil call, "expected a function_call item"
    waiting = first.grep(Rally::SessionEvents::RequiresAction).first

    assert_equal ["lookup_order", "p_maya", [call.call_id]], [call.name, call.on_behalf_of, waiting.call_ids.map(&:call_id)]
    assert_equal "requires_action", rally.sessions.retrieve(session.id).status

    second = rally.sessions.events.create(session.id,
                                          events: [{ type: "session.input.tool_result", call_id: call.call_id, output: "shipped" }])

    assert_equal "Result: shipped", item_events(second).grep(Rally::Items::Message).last.content.first["text"]
    assert_equal 1, second.grep(Rally::SessionEvents::TurnCompleted).size
    assert_equal "idle", rally.sessions.retrieve(session.id).status
  end

  # 10
  def test_streamed_session_events_and_listing_events_after_a_sequence
    session = rally.sessions.create(agent: { model: MODEL })

    streamed = rally.sessions.events.stream(session.id, events: [{ type: "session.input.message", content: "good morning" }]).to_a

    deltas = streamed.grep(Rally::SessionEvents::OutputTextDelta).map(&:delta)

    assert_equal "Echo: good morning", deltas.join
    assert_equal 1, streamed.grep(Rally::SessionEvents::ItemAdded).size
    stored = streamed.select(&:sequence)

    assert_equal (1..stored.size).to_a, stored.map(&:sequence)
    assert_instance_of Rally::SessionEvents::Idle, streamed.last

    page = rally.sessions.events.list(session.id, after: 1, limit: 2)

    assert_equal stored[1, 2].map(&:id), page.map(&:id)
    assert_equal [3, true], [page.last_sequence, page.has_more]
    rest = rally.sessions.events.list(session.id, after: page.last_sequence)

    assert_equal stored.drop(3).map(&:type), rest.map(&:type)
    assert_equal stored.drop(1).map(&:id), page.auto_paging_each.map(&:id)
  end

  # 10, with a block: the events are yielded, and the turn has finished when the call returns
  def test_a_session_stream_given_a_block_yields_each_event
    session = rally.sessions.create(agent: { model: MODEL })
    deltas = []

    rally.sessions.events.stream(session.id, events: [{ type: "session.input.message", content: "good evening" }]) do |event|
      deltas << event.delta if event.is_a?(Rally::SessionEvents::OutputTextDelta)
    end

    assert_equal "Echo: good evening", deltas.join
    assert_equal "idle", rally.sessions.retrieve(session.id).status
  end

  # 11
  def test_a_wrong_key_raises_401_and_an_invalid_field_names_it_in_param
    wrong = Rally::Client.new(api_key: "rk_wrong_key", base_url: TestServer.info.fetch("url"))

    auth = assert_raises(Rally::AuthenticationError) { wrong.responses.create(model: MODEL, input: "hi") }
    assert_equal [401, "authentication_error"], [auth.status, auth.type]
    refute_includes auth.message, "rk_wrong_key"

    invalid = assert_raises(Rally::BadRequestError) { rally.responses.create(model: "", input: "hi") }
    assert_equal [400, "invalid_field", "model"], [invalid.status, invalid.code, invalid.param]

    session = rally.sessions.create(agent: { model: MODEL }, participants: [{ id: "p_maya", name: "Maya" }])
    unknown = assert_raises(Rally::BadRequestError) do
      rally.sessions.events.stream(session.id, events: [{ type: "session.input.message", author: "p_nobody", content: "hi" }])
    end
    assert_equal %w[unknown_participant events[0].author], [unknown.code, unknown.param]
  end
end
