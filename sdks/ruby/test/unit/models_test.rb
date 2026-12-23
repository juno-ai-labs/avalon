# frozen_string_literal: true

require "test_helper"
require "json"

class ModelsTest < Minitest::Test
  RESPONSE = {
    "id" => "resp_1", "object" => "response", "status" => "completed", "service_tier" => "default",
    "output" => [
      { "type" => "reasoning", "id" => "rs_1", "summary" => [] },
      { "type" => "message", "id" => "msg_1", "role" => "assistant",
        "content" => [{ "type" => "output_text", "text" => "Hello, " }, { "type" => "refusal", "refusal" => "no" }] },
      { "type" => "function_call", "id" => "fc_1", "call_id" => "call_1", "name" => "lookup", "arguments" => "{}", "on_behalf_of" => nil },
      { "type" => "message", "id" => "msg_2", "role" => "assistant", "content" => [{ "type" => "output_text", "text" => "Maya." }] }
    ],
    "usage" => { "cost" => 0.0021, "cost_details" => { "upstream_inference_cost" => 0.002, "addressing_cost" => 0.0001 } },
    "addressing" => { "decision" => "agent", "source" => "model", "model" => "m" }
  }.freeze

  def response
    Rally::Response.new(JSON.parse(JSON.generate(RESPONSE)))
  end

  def test_output_text_joins_the_text_parts_of_every_message
    assert_equal "Hello, Maya.", response.output_text
  end

  def test_output_text_of_a_response_without_messages_is_empty
    assert_equal "", Rally::Response.new("output" => [{ "type" => "rally:no_reply", "id" => "nr_1", "reason" => "people" }]).output_text
  end

  def test_items_are_typed_by_their_type
    assert_equal [Rally::Item, Rally::Items::Message, Rally::Items::FunctionCall, Rally::Items::Message], response.output.map(&:class)
  end

  def test_rally_items_are_typed
    items = [{ "type" => "rally:no_reply", "reason" => "people" }, { "type" => "rally:refused_call", "code" => "c" },
             { "type" => "compaction", "encrypted_content" => "rally1.x" }, { "type" => "mcp_call", "credential" => "participant" }]

    assert_equal([Rally::Items::NoReply, Rally::Items::RefusedCall, Rally::Items::Compaction, Rally::Items::McpCall],
                 items.map { |item| Rally::Item.coerce(item).class })
  end

  def test_an_unknown_item_keeps_every_field
    item = response.output.first

    assert_equal "reasoning", item.type
    assert_equal [], item[:summary]
  end

  def test_an_unknown_field_is_kept_and_read_by_name
    assert_equal "default", response[:service_tier]
    assert_equal "default", response["service_tier"]
  end

  def test_nested_fields_are_typed
    assert_in_delta 0.0001, response.usage.cost_details.addressing_cost
    assert_equal "model", response.addressing.source
  end

  def test_a_null_on_behalf_of_is_told_apart_from_a_missing_one
    call = response.output[2]

    assert_nil call.on_behalf_of
    assert_predicate call, :on_behalf_of?
    refute_predicate Rally::Item.coerce("type" => "function_call"), :on_behalf_of?
  end

  def test_a_model_sent_back_in_a_request_is_its_wire_shape
    sent = JSON.parse(JSON.generate({ input: response.output }))

    assert_equal RESPONSE["output"], sent["input"]
  end

  def test_to_h_is_a_copy
    copy = response.to_h
    copy["output"].clear

    assert_equal 4, response.output.size
  end

  def test_pattern_matching_reads_the_wire_fields
    matched =
      case response.output[2]
      in { type: "function_call", name:, call_id: } then [name, call_id]
      end

    assert_equal %w[lookup call_1], matched
  end

  def test_a_message_without_a_type_is_a_message
    assert_instance_of Rally::Items::Message, Rally::Item.coerce(role: "user", content: "hi")
  end

  def test_session_and_response_events_each_have_their_own_registry
    assert_instance_of Rally::SessionEvents::Error, Rally::SessionEvent.coerce("type" => "error")
    assert_instance_of Rally::ResponseEvents::Error, Rally::ResponseEvent.coerce("type" => "error")
    assert_instance_of Rally::SessionEvent, Rally::SessionEvent.coerce("type" => "response.created")
  end

  def test_an_unknown_session_event_keeps_its_fields
    event = Rally::SessionEvent.coerce("type" => "session.something_new", "sequence" => 9, "detail" => "x")

    assert_equal [Rally::SessionEvent, 9, "x"], [event.class, event.sequence, event[:detail]]
  end

  def test_an_updated_session_types_the_events_it_stored
    updated = Rally::SessionUpdated.new("id" => "s_1", "status" => "in_progress", "budget" => { "limit" => 3, "used" => 1 },
                                        "events" => [{ "type" => "session.turn.created", "turn_id" => "t_1" }])

    assert_equal ["s_1", 3, [Rally::SessionEvents::TurnCreated], ["t_1"]],
                 [updated.id, updated.budget.limit, updated.events.map(&:class), updated.events.map(&:turn_id)]
  end

  def test_requires_action_types_its_pending_calls
    event = Rally::SessionEvent.coerce("type" => "session.requires_action",
                                       "call_ids" => [{ "call_id" => "call_1",
                                                        "expires_at" => 1_797_492_529 }])

    assert_equal([["call_1", 1_797_492_529]], event.call_ids.map { |call| [call.call_id, call.expires_at] })
  end

  # Shapes from the server's session turn (turn.ts): a call a Code Mode
  # program made names that program in +parent_id+.
  def test_tool_calls_read_their_parent_program_and_credential
    mcp = Rally::Item.coerce("type" => "mcp_call", "call_id" => "c2", "credential" => "shared", "parent_id" => "code_1")
    function = Rally::Item.coerce("type" => "function_call", "call_id" => "c3", "parent_id" => "code_1")

    assert_equal [%w[shared code_1], "code_1"], [[mcp.credential, mcp.parent_id], function.parent_id]
  end

  def test_a_completed_turn_reads_why_it_is_incomplete
    event = Rally::SessionEvent.coerce("type" => "session.turn.completed", "incomplete_details" => { "reason" => "max_output_tokens" })

    assert_equal({ "reason" => "max_output_tokens" }, event.incomplete_details)
  end

  def test_models_with_the_same_fields_are_equal
    assert_equal Rally::Addressing.new("decision" => "agent"), Rally::Addressing.new(decision: "agent")
  end

  def test_dig_reads_every_level_by_symbol_or_string
    assert_in_delta 0.0021, response.dig(:usage, :cost)
    assert_equal "Hello, ", response.dig(:output, 1, :content, 0, :text)
    assert_equal "agent", response.dig("addressing", "decision")
    assert_nil response.dig(:usage, :missing, :deeper)
  end

  def test_pattern_matching_reads_nested_fields
    matched =
      case response
      in { usage: { cost_details: { addressing_cost: } }, output: [_, { content: [{ text: }, *] }, *] } then [addressing_cost, text]
      end

    assert_equal [0.0001, "Hello, "], matched
  end

  def test_pattern_matching_reads_a_declared_nested_field_as_its_model
    matched =
      case response
      in { addressing: Rally::Addressing => addressing } then addressing.decision
      end

    assert_equal "agent", matched
  end

  def test_boolean_fields_have_predicates
    failed = Rally::Item.coerce({ "type" => "function_call_output", "call_id" => "c1", "output" => "boom", "is_error" => true })
    fine = Rally::Item.coerce({ "type" => "function_call_output", "call_id" => "c2", "output" => "ok" })
    deleted = Rally::SessionDeleted.new({ "id" => "sess_1", "deleted" => true })
    removed = Rally::ParticipantDeleted.new({ "id" => "p_ines", "deleted" => true, "events" => [] })

    assert_equal [true, false, true, true], [failed.error?, fine.error?, deleted.deleted?, removed.deleted?]
  end

  def test_event_lists_with_the_same_events_are_equal
    page = { "object" => "list", "data" => [{ "type" => "session.idle", "sequence" => 1 }], "has_more" => false }

    assert_equal Rally::EventList.new(page), Rally::EventList.new(JSON.parse(JSON.generate(page)))
  end
end
