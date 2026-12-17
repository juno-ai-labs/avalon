use serde_json::{Value, json};

use super::*;

fn round_trip<T: serde::Serialize + serde::de::DeserializeOwned>(value: Value) -> (T, Value) {
    let decoded: T = serde_json::from_value(value).unwrap();
    let encoded = serde_json::to_value(&decoded).unwrap();
    (decoded, encoded)
}

#[test]
fn an_item_of_an_unknown_type_is_kept_whole() {
    let item = json!({"type": "reasoning", "id": "rs_1", "summary": [{"type": "summary_text", "text": "thought"}]});
    let (decoded, encoded) = round_trip::<Item>(item.clone());
    assert_eq!(decoded.type_name(), "reasoning");
    assert!(matches!(decoded, Item::Other(_)));
    assert_eq!(encoded, item);
}

#[test]
fn an_unknown_field_on_a_known_item_is_kept() {
    let item = json!({"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "f", "arguments": "{}", "status": "completed", "added_later": {"x": 1}});
    let (decoded, encoded) = round_trip::<Item>(item.clone());
    match decoded {
        Item::FunctionCall(call) => assert_eq!(call.extra["added_later"], json!({"x": 1})),
        other => panic!("expected a function call, got {other:?}"),
    }
    assert_eq!(encoded, item);
}

#[test]
fn a_message_without_a_type_is_a_message() {
    let decoded: Item =
        serde_json::from_value(json!({"role": "user", "content": "hi", "author": "p_a"})).unwrap();
    match decoded {
        Item::Message(message) => {
            assert_eq!(message.role, Role::User);
            assert_eq!(message.text(), "hi");
            assert_eq!(message.author.as_deref(), Some("p_a"));
        }
        other => panic!("expected a message, got {other:?}"),
    }
}

#[test]
fn a_function_calls_on_behalf_of_keeps_null_apart_from_absent() {
    let base = json!({"type": "function_call", "call_id": "c", "name": "f", "arguments": "{}"});
    let mut with_null = base.clone();
    with_null["on_behalf_of"] = Value::Null;
    let mut with_person = base.clone();
    with_person["on_behalf_of"] = json!("p_a");
    for value in [base, with_null, with_person] {
        let (_, encoded) = round_trip::<Item>(value.clone());
        assert_eq!(encoded, value);
    }
}

#[test]
fn a_built_user_message_serializes_as_written() {
    let item: Item = Message::user("hello").with_author("p_ann").into();
    assert_eq!(
        serde_json::to_value(item).unwrap(),
        json!({"type": "message", "role": "user", "content": "hello", "author": "p_ann"})
    );
}

#[test]
fn a_request_sends_only_the_fields_it_sets_and_passes_extra_fields_through() {
    let mut request = CreateResponseRequest::new("openai/gpt-5-mini", "Hello");
    request.extra.insert("temperature".to_owned(), json!(0.2));
    assert_eq!(
        serde_json::to_value(&request).unwrap(),
        json!({"model": "openai/gpt-5-mini", "input": "Hello", "temperature": 0.2})
    );
}

#[test]
fn a_multi_person_request_serializes_rallys_fields() {
    let request = CreateResponseRequest {
        model: "m".to_owned(),
        input: Some(Input::Items(vec![
            Message::user("(people) lunch?").with_author("p_a").into(),
        ])),
        participants: Some(vec![
            Participant::new("p_a", "Ann").with_tools([FunctionTool::new("read_mail").into()]),
            Participant::new("p_b", "Bob"),
        ]),
        addressing: Some(Addressing {
            mode: Some(AddressingMode::Auto),
            ..Addressing::default()
        }),
        ..CreateResponseRequest::default()
    };
    assert_eq!(
        serde_json::to_value(&request).unwrap(),
        json!({
            "model": "m",
            "input": [{"type": "message", "role": "user", "content": "(people) lunch?", "author": "p_a"}],
            "participants": [
                {"id": "p_a", "name": "Ann", "tools": [{"type": "function", "name": "read_mail"}]},
                {"id": "p_b", "name": "Bob"}
            ],
            "addressing": {"mode": "auto"}
        })
    );
}

const RESPONSE: &str = r#"{"id":"resp_1","object":"response","created_at":1797491473,"model":"m","previous_response_id":null,"instructions":null,
"tools":[{"description":"Belongs to Ann.","parameters":null,"strict":null,"type":"function","name":"read_mail"}],"tool_choice":"auto","temperature":1,
"status":"completed","completed_at":1797491473,"error":null,"incomplete_details":null,
"output":[
  {"type":"rally:refused_call","id":"rc_1","call_id":"call_4_0","name":"read_mail","arguments":"{}","on_behalf_of":"p_b","code":"tool_belongs_to_another_participant","message":"`read_mail` is a personal tool of Ann."},
  {"type":"message","id":"msg_5","role":"assistant","status":"completed","content":[{"type":"output_text","text":"Ann can ","annotations":[]},{"type":"refusal","refusal":"no"},{"type":"output_text","text":"ask.","annotations":[]}]},
  {"type":"message","id":"msg_6","role":"assistant","status":"completed","content":[{"type":"output_text","text":" Done.","annotations":[]}]}
],
"addressing":{"decision":"agent","source":"model","model":"typesafe/jev-1.14"},
"usage":{"input_tokens":20,"input_tokens_details":{"cached_tokens":3},"output_tokens":10,"output_tokens_details":{"reasoning_tokens":2},"total_tokens":30,"cost":0.0021,"cost_details":{"upstream_inference_cost":0.002,"addressing_cost":0.0001},"participant":"p_b"}}"#;

#[test]
fn decodes_a_response_with_rallys_fields_typed() {
    let response: Response = serde_json::from_str(RESPONSE).unwrap();
    assert_eq!(response.status, ResponseStatus::Completed);
    assert_eq!(
        response.addressing.as_ref().unwrap().decision,
        AddressingDecision::Agent
    );
    assert_eq!(
        response.addressing.as_ref().unwrap().source,
        AddressingSource::Model
    );
    let usage = response.usage.as_ref().unwrap();
    assert_eq!(
        (
            usage.cost,
            usage.cost_details.addressing_cost,
            usage.input_tokens_details.cached_tokens
        ),
        (0.0021, 0.0001, 3)
    );
    assert_eq!(usage.participant.as_deref(), Some("p_b"));
    assert_eq!(response.extra["temperature"], json!(1));
    match &response.output[0] {
        Item::RefusedCall(refused) => {
            assert_eq!(refused.code, "tool_belongs_to_another_participant");
            assert_eq!(refused.on_behalf_of.as_deref(), Some("p_b"));
        }
        other => panic!("expected a refused call, got {other:?}"),
    }
    assert!(
        matches!(&response.tools[0], Tool::Function(tool) if tool.description.as_deref() == Some("Belongs to Ann."))
    );
}

#[test]
fn output_text_joins_the_text_parts_of_every_message() {
    let response: Response = serde_json::from_str(RESPONSE).unwrap();
    assert_eq!(response.output_text(), "Ann can ask. Done.");
}

#[test]
fn a_value_this_version_does_not_know_is_kept() {
    let (status, encoded) = round_trip::<SessionStatus>(json!("paused"));
    assert_eq!(status, SessionStatus::Other("paused".to_owned()));
    assert_eq!(encoded, json!("paused"));
    assert_eq!(
        NoReplyReason::from("budget_reached"),
        NoReplyReason::BudgetReached
    );
}

#[test]
fn mcp_tool_debug_output_hides_the_token_and_header_values() {
    let mut tool =
        McpTool::new("calendar", "https://mcp.example.com").with_authorization("tok_secret_ann");
    tool.headers = Some([("x-api-key".to_owned(), "hdr_secret".to_owned())].into());
    let shown = format!("{tool:?}");
    assert!(
        !shown.contains("tok_secret_ann") && !shown.contains("hdr_secret"),
        "{shown}"
    );
    assert!(shown.contains("authorization: Some([redacted])"), "{shown}");
    assert!(shown.contains("\"x-api-key\": [redacted]"), "{shown}");
    let request = CreateSessionRequest::new(Agent::new("m"))
        .with_participants([Participant::new("p_a", "Ann").with_tools([tool.into()])]);
    assert!(!format!("{request:?}").contains("tok_secret_ann"));
}

#[test]
fn an_mcp_tool_sends_its_token() {
    let tool: Tool = McpTool::new("calc", "http://127.0.0.1:1/mcp")
        .with_authorization("tok")
        .with_allowed_tools(["add"])
        .into();
    assert_eq!(
        serde_json::to_value(tool).unwrap(),
        json!({"type": "mcp", "server_label": "calc", "server_url": "http://127.0.0.1:1/mcp", "authorization": "tok", "allowed_tools": ["add"]})
    );
}

#[test]
fn an_update_can_remove_the_budget_or_leave_it() {
    let remove = UpdateSessionRequest {
        budget: Some(None),
        ..UpdateSessionRequest::default()
    };
    assert_eq!(
        serde_json::to_value(remove).unwrap(),
        json!({"budget": null})
    );
    let set = UpdateSessionRequest {
        budget: Some(Some(Budget { limit: 5.0 })),
        ..UpdateSessionRequest::default()
    };
    assert_eq!(
        serde_json::to_value(set).unwrap(),
        json!({"budget": {"limit": 5.0}})
    );
    assert_eq!(
        serde_json::to_value(UpdateSessionRequest::default()).unwrap(),
        json!({})
    );
}

#[test]
fn client_events_serialize_with_their_type() {
    let request = PostEventsRequest::new([
        InputMessage::new("call add {\"a\":2}")
            .with_author("p_a")
            .into(),
        ToolResult::new("call_9", "found").into(),
        Respond::default().into(),
        Cancel {
            turn_id: Some("turn_1".to_owned()),
            ..Cancel::default()
        }
        .into(),
    ]);
    assert_eq!(
        serde_json::to_value(&request).unwrap(),
        json!({"events": [
            {"type": "session.input.message", "author": "p_a", "content": "call add {\"a\":2}"},
            {"type": "session.input.tool_result", "call_id": "call_9", "output": "found"},
            {"type": "session.input.respond"},
            {"type": "session.input.cancel", "turn_id": "turn_1"}
        ]})
    );
}

#[test]
fn decodes_a_stored_session_event_and_its_envelope() {
    let event: SessionEvent = serde_json::from_value(json!({
        "item": {"type": "mcp_call", "id": "mcp_1", "call_id": "call_7_0", "server_label": "calc", "name": "add", "arguments": "{\"a\":2,\"b\":3}",
                 "on_behalf_of": "p_a", "credential": "participant", "output": "5", "error": null},
        "id": "evt_1", "sequence": 4, "type": "session.item.done", "turn_id": "turn_1", "created_at": 1797491481
    }))
    .unwrap();
    assert_eq!(
        (
            event.id.as_deref(),
            event.sequence,
            event.turn_id.as_deref(),
            event.created_at
        ),
        (Some("evt_1"), Some(4), Some("turn_1"), Some(1797491481))
    );
    match event.data {
        SessionEventData::ItemDone(ItemDone {
            item: Item::McpCall(call),
            ..
        }) => {
            assert_eq!(
                (
                    call.on_behalf_of.as_deref(),
                    call.output.as_deref(),
                    call.error
                ),
                (Some("p_a"), Some("5"), None)
            );
        }
        other => panic!("expected an MCP call, got {other:?}"),
    }
}

#[test]
fn a_session_event_of_an_unknown_type_is_kept_whole() {
    let value = json!({"id": "evt_9", "sequence": 9, "type": "session.something_new", "turn_id": null, "created_at": 5, "detail": [1, 2]});
    let (event, encoded) = round_trip::<SessionEvent>(value.clone());
    assert_eq!(event.type_name(), "session.something_new");
    match &event.data {
        SessionEventData::Other(map) => assert_eq!(map["detail"], json!([1, 2])),
        other => panic!("expected an unknown event, got {other:?}"),
    }
    assert_eq!(encoded, value);
}

#[test]
fn decodes_requires_action_with_its_waiting_calls() {
    let event: SessionEvent = serde_json::from_value(json!({
        "call_ids": [{"call_id": "call_9_0", "expires_at": 1797491541}], "id": "evt_2", "sequence": 12,
        "type": "session.requires_action", "turn_id": "turn_1", "created_at": 1797491481
    }))
    .unwrap();
    match event.data {
        SessionEventData::RequiresAction(action) => {
            assert_eq!(
                action
                    .call_ids
                    .iter()
                    .map(|call| (call.call_id.as_str(), call.expires_at))
                    .collect::<Vec<_>>(),
                [("call_9_0", 1797491541)]
            );
        }
        other => panic!("expected requires_action, got {other:?}"),
    }
}

#[test]
fn decodes_a_participant_put_with_its_events() {
    let put: PutParticipantResponse = serde_json::from_value(json!({
        "id": "p_c", "object": "session.participant", "name": "Cy", "tools": [], "metadata": {},
        "events": [{"participant": {"id": "p_c", "name": "Cy", "instructions": null, "tools": [], "metadata": {}},
                    "id": "evt_3", "sequence": 18, "type": "session.participant.joined", "turn_id": null, "created_at": 1}]
    }))
    .unwrap();
    assert_eq!(
        (put.participant.id.as_str(), put.participant.name.as_str()),
        ("p_c", "Cy")
    );
    assert!(
        put.participant.extra.is_empty(),
        "{:?}",
        put.participant.extra
    );
    match &put.events[0].data {
        SessionEventData::ParticipantJoined(joined) => assert_eq!(joined.participant.name, "Cy"),
        other => panic!("expected participant.joined, got {other:?}"),
    }
}

#[test]
fn decodes_an_updated_session_with_its_events() {
    let updated: UpdatedSession = serde_json::from_value(json!({
        "id": "s_1", "object": "session", "status": "in_progress", "agent": {"model": "m"},
        "participants": [], "budget": {"limit": 3.0, "used": 1.0}, "last_sequence": 4, "metadata": {}, "created_at": 1,
        "events": [{"id": "evt_4", "sequence": 4, "type": "session.turn.created", "turn_id": "t_1", "created_at": 1, "on_behalf_of": null}]
    }))
    .unwrap();
    assert_eq!(updated.session.id, "s_1");
    assert_eq!(updated.session.status, SessionStatus::InProgress);
    assert!(
        updated.session.extra.is_empty(),
        "{:?}",
        updated.session.extra
    );
    assert_eq!(updated.events.len(), 1);
    assert!(
        matches!(updated.events[0].data, SessionEventData::TurnCreated(_)),
        "{:?}",
        updated.events[0]
    );
}

#[test]
fn a_failure_names_the_kind_of_object_and_the_field() {
    let error = serde_json::from_value::<Item>(
        json!({"type": "function_call", "name": "f", "arguments": "{}"}),
    )
    .unwrap_err();
    assert_eq!(error.to_string(), "function_call: missing field `call_id`");
}

#[test]
fn a_posted_requests_error_event_decodes_typed_in_its_list() {
    let list = json!({"object": "list", "data": [
        {"type": "error", "error": {"code": "upstream_error", "message": "The upstream failed (502): busy"}}
    ]});
    let (decoded, encoded) = round_trip::<EventList>(list);
    let event = &decoded.data[0];
    assert_eq!(event.type_name(), "error");
    assert_eq!(event.id, None);
    match &event.data {
        SessionEventData::Error(failed) => {
            assert_eq!(failed.error.code.as_deref(), Some("upstream_error"));
            assert_eq!(
                failed.error.message.as_deref(),
                Some("The upstream failed (502): busy")
            );
        }
        other => panic!("expected an error event, got {other:?}"),
    }
    assert_eq!(
        encoded["data"][0],
        json!({"type": "error", "turn_id": null, "error": {"code": "upstream_error", "message": "The upstream failed (502): busy"}})
    );
}
