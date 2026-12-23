//! End-to-end tests against the real Rally server, started once per run from
//! `pnpm --filter @rally/server sdk-test-server`: the server on Node over a
//! fresh Postgres database, with a scripted model driven by the message text
//! (see the script's header) and an echo MCP server.

use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::OnceLock;
use std::time::Duration;

use futures_util::{StreamExt, TryStreamExt};
use rally::types::{
    AddressingDecision, AddressingSource, Agent, ClientEvent, CompactRequest,
    CreateResponseRequest, CreateSessionRequest, FunctionCallOutput, FunctionTool, InputMessage,
    Item, ListEventsQuery, McpTool, Message, NoReplyReason, Participant, PostEventsRequest,
    PutParticipantRequest, ResponseStreamEvent, SessionEvent, SessionEventData, SessionStatus,
    ToolResult, UpdateSessionRequest,
};
use rally::{Client, Error};
use serde_json::json;

const MODEL: &str = "test/model";

struct Server {
    url: String,
    api_key: String,
    mcp_url: String,
    // Held for the life of the test process. When it exits, the server's
    // stdin pipe closes and the server stops and drops its database.
    _process: Child,
    _stdout: BufReader<ChildStdout>,
}

fn server() -> &'static Server {
    static SERVER: OnceLock<Server> = OnceLock::new();
    SERVER.get_or_init(|| {
        let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let mut process = Command::new("pnpm")
            .args(["--silent", "--filter", "@rally/server", "sdk-test-server"])
            .current_dir(repository)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("start the SDK test server with pnpm");
        let mut stdout = BufReader::new(process.stdout.take().expect("the server's stdout"));
        let mut line = String::new();
        stdout
            .read_line(&mut line)
            .expect("read the server's first line");
        let info: serde_json::Value = serde_json::from_str(&line).unwrap_or_else(|error| {
            panic!("the server's first line is not JSON ({error}): {line:?}")
        });
        let field = |name: &str| {
            info[name]
                .as_str()
                .unwrap_or_else(|| panic!("the server's line has no {name}"))
                .to_owned()
        };
        Server {
            url: field("url"),
            api_key: field("apiKey"),
            mcp_url: field("mcpUrl"),
            _process: process,
            _stdout: stdout,
        }
    })
}

/// A client per test: each test has its own runtime, and a connection pool
/// belongs to the runtime it was made on.
fn client() -> Client {
    let server = server();
    Client::builder()
        .base_url(&server.url)
        .api_key(&server.api_key)
        .build()
        .expect("a client for the test server")
}

fn events_of(events: &[SessionEvent]) -> Vec<&SessionEventData> {
    events.iter().map(|event| &event.data).collect()
}

fn stored_items(events: &[SessionEvent]) -> Vec<&Item> {
    events
        .iter()
        .filter_map(|event| match &event.data {
            SessionEventData::ItemDone(done) => Some(&done.item),
            _ => None,
        })
        .collect()
}

fn assistant_texts(events: &[SessionEvent]) -> Vec<String> {
    stored_items(events)
        .into_iter()
        .filter_map(|item| match item {
            Item::Message(message) if message.role == rally::types::Role::Assistant => {
                Some(message.text())
            }
            _ => None,
        })
        .collect()
}

// 1. A stateless reply, read through `output_text`.
#[tokio::test]
async fn a_stateless_reply_reads_through_output_text() {
    let response = client()
        .responses()
        .create(&CreateResponseRequest::new(MODEL, "hello there"))
        .await
        .unwrap();
    assert_eq!(response.output_text(), "Echo: hello there");
    assert_eq!(response.status, rally::types::ResponseStatus::Completed);
    assert_eq!(response.model, MODEL);
}

// 2. A streamed stateless reply whose text deltas join to the final text.
#[tokio::test]
async fn a_streamed_reply_has_deltas_that_join_to_the_final_text() {
    let mut stream = client()
        .responses()
        .create_stream(&CreateResponseRequest::new(MODEL, "stream me"))
        .await
        .unwrap();
    let mut deltas = Vec::new();
    let mut completed = None;
    let mut types = Vec::new();
    while let Some(event) = stream.next().await {
        let event = event.unwrap();
        types.push(event.type_name().to_owned());
        match event {
            ResponseStreamEvent::OutputTextDelta(delta) => deltas.push(delta.delta),
            ResponseStreamEvent::Completed(done) => completed = Some(done.response),
            _ => {}
        }
    }
    let completed = completed.expect("a response.completed event");
    assert!(
        deltas.len() >= 2,
        "the scripted model streams in pieces: {deltas:?}"
    );
    assert_eq!(deltas.concat(), "Echo: stream me");
    assert_eq!(completed.output_text(), "Echo: stream me");
    assert_eq!(types.first().map(String::as_str), Some("response.created"));
    assert_eq!(types.last().map(String::as_str), Some("response.completed"));
}

// 3. A function call handed back, answered with `function_call_output`, and the model's `Result:` reply.
#[tokio::test]
async fn a_function_call_is_handed_back_and_its_output_answered() {
    let client = client();
    let ask = Message::user("call get_weather {\"city\":\"Oslo\"}");
    let request = CreateResponseRequest {
        tools: Some(vec![
            FunctionTool::new("get_weather")
                .with_parameters(
                    json!({"type": "object", "properties": {"city": {"type": "string"}}}),
                )
                .into(),
        ]),
        ..CreateResponseRequest::new(MODEL, vec![ask.clone().into()])
    };
    let first = client.responses().create(&request).await.unwrap();
    let call = match first.output.as_slice() {
        [Item::FunctionCall(call)] => call.clone(),
        other => panic!("expected one function call, got {other:?}"),
    };
    assert_eq!(call.name, "get_weather");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&call.arguments).unwrap(),
        json!({"city": "Oslo"})
    );

    let transcript = vec![
        ask.into(),
        Item::FunctionCall(call.clone()),
        FunctionCallOutput::new(&call.call_id, "12C and clear").into(),
    ];
    let second = client
        .responses()
        .create(&CreateResponseRequest {
            input: Some(transcript.into()),
            ..request
        })
        .await
        .unwrap();
    assert_eq!(second.output_text(), "Result: 12C and clear");
}

fn ann_and_bob() -> Vec<Participant> {
    vec![
        Participant::new("p_ann", "Ann").with_tools([FunctionTool::new("read_mail").into()]),
        Participant::new("p_bob", "Bob"),
    ]
}

// 2 and 3, streamed among people: addressing is on the responses the
// stream carries, and a function call's arguments arrive once.
#[tokio::test]
async fn a_streamed_response_carries_addressing_and_a_function_calls_arguments_once() {
    let request = CreateResponseRequest {
        participants: Some(ann_and_bob()),
        tools: Some(vec![FunctionTool::new("get_weather").into()]),
        ..CreateResponseRequest::new(
            MODEL,
            vec![
                Message::user("call get_weather {\"city\":\"Paris\"}")
                    .with_author("p_ann")
                    .into(),
            ],
        )
    };
    let mut stream = client().responses().create_stream(&request).await.unwrap();
    let mut events = Vec::new();
    while let Some(event) = stream.next().await {
        events.push(event.unwrap());
    }

    assert!(
        events
            .iter()
            .all(|event| event.type_name() != "rally:addressing.decided"),
        "no rally:addressing.decided event"
    );
    for event in [events.first(), events.last()] {
        match event {
            Some(ResponseStreamEvent::Created(event) | ResponseStreamEvent::Completed(event)) => {
                let addressing = event
                    .response
                    .addressing
                    .as_ref()
                    .expect("addressing on the response");
                assert_eq!(addressing.decision, AddressingDecision::Agent);
                assert_eq!(addressing.source, AddressingSource::Model);
            }
            other => panic!("expected a created or completed event, got {other:?}"),
        }
    }

    let mut built = String::new();
    let mut done = Vec::new();
    for event in &events {
        match event {
            ResponseStreamEvent::OutputItemAdded(added) => {
                if let Item::FunctionCall(call) = &added.item {
                    built.clone_from(&call.arguments);
                }
            }
            ResponseStreamEvent::FunctionCallArgumentsDelta(delta) => built.push_str(&delta.delta),
            ResponseStreamEvent::OutputItemDone(item) => {
                if let Item::FunctionCall(call) = &item.item {
                    done.push(call.arguments.clone());
                }
            }
            _ => {}
        }
    }
    assert_eq!(built, r#"{"city":"Paris"}"#);
    assert_eq!(done, [r#"{"city":"Paris"}"#]);
}

// 4. A message among people returns `rally:no_reply`.
#[tokio::test]
async fn a_message_among_people_returns_no_reply() {
    let request = CreateResponseRequest {
        participants: Some(ann_and_bob()),
        ..CreateResponseRequest::new(
            MODEL,
            vec![
                Message::user("(people) Bob, lunch at noon?")
                    .with_author("p_ann")
                    .into(),
            ],
        )
    };
    let response = client().responses().create(&request).await.unwrap();
    match response.output.as_slice() {
        [Item::NoReply(no_reply)] => assert_eq!(no_reply.reason, NoReplyReason::People),
        other => panic!("expected one rally:no_reply, got {other:?}"),
    }
    assert_eq!(
        response.addressing.as_ref().unwrap().decision,
        AddressingDecision::People
    );
    assert_eq!(response.output_text(), "");
}

// 5. A personal tool asked for by someone else returns `rally:refused_call` naming its owner.
#[tokio::test]
async fn a_personal_tool_asked_for_by_someone_else_is_refused_naming_its_owner() {
    let request = CreateResponseRequest {
        participants: Some(ann_and_bob()),
        ..CreateResponseRequest::new(
            MODEL,
            vec![Message::user("call read_mail").with_author("p_bob").into()],
        )
    };
    let response = client().responses().create(&request).await.unwrap();
    let refused = response
        .output
        .iter()
        .find_map(|item| match item {
            Item::RefusedCall(refused) => Some(refused),
            _ => None,
        })
        .unwrap_or_else(|| panic!("expected a rally:refused_call in {:?}", response.output));
    assert_eq!(refused.name, "read_mail");
    assert_eq!(refused.code, "tool_belongs_to_another_participant");
    assert_eq!(refused.on_behalf_of.as_deref(), Some("p_bob"));
    assert!(
        refused.message.contains("Ann"),
        "the refusal names the owner: {}",
        refused.message
    );
    assert_eq!(
        response.usage.unwrap().participant.as_deref(),
        Some("p_bob")
    );
}

// 6. Compaction returns one `compaction` item.
#[tokio::test]
async fn compaction_returns_one_compaction_item() {
    let transcript: Vec<Item> = vec![
        Message::user("We picked Tuesday for the launch.")
            .with_author("p_ann")
            .into(),
        Message::assistant("Noted: the launch is on Tuesday.").into(),
    ];
    let request = CompactRequest {
        participants: Some(ann_and_bob()),
        ..CompactRequest::new(MODEL, transcript)
    };
    let compacted = client().responses().compact(&request).await.unwrap();
    match compacted.output.as_slice() {
        [Item::Compaction(compaction)] => assert!(
            compaction.encrypted_content.starts_with("rally1."),
            "{}",
            compaction.encrypted_content
        ),
        other => panic!("expected one compaction item, got {other:?}"),
    }
    assert_eq!(compacted.object, "response.compaction");
}

// 7. A session's lifecycle: create, get, update, add and remove a participant, delete.
#[tokio::test]
async fn a_session_is_created_read_updated_changed_and_deleted() {
    let client = client();
    let sessions = client.sessions();
    let mut create =
        CreateSessionRequest::new(Agent::new(MODEL).with_instructions("Keep it short."))
            .with_participants(ann_and_bob());
    create.metadata = Some(json!({"room": "launch"}).as_object().unwrap().clone());
    let created = sessions.create(&create).await.unwrap();
    assert_eq!(created.status, SessionStatus::Idle);
    assert_eq!(
        created.agent.instructions.as_deref(),
        Some("Keep it short.")
    );
    assert_eq!(
        created
            .participants
            .iter()
            .map(|p| p.id.as_str())
            .collect::<Vec<_>>(),
        ["p_ann", "p_bob"]
    );

    let read = sessions.retrieve(&created.id).await.unwrap();
    assert_eq!(read, created);

    let update = UpdateSessionRequest {
        metadata: Some(json!({"room": "retro"}).as_object().unwrap().clone()),
        budget: Some(Some(rally::types::Budget { limit: 5.0 })),
        ..UpdateSessionRequest::default()
    };
    let updated = sessions.update(&created.id, &update).await.unwrap();
    assert_eq!(updated.session.metadata["room"], json!("retro"));
    assert_eq!(
        updated.session.budget.as_ref().map(|budget| budget.limit),
        Some(5.0)
    );
    assert!(updated.events.is_empty(), "{:?}", updated.events);

    let participants = sessions.participants(&created.id);
    let put = participants
        .put("p_cy", &PutParticipantRequest::new("Cy"))
        .await
        .unwrap();
    assert_eq!(
        (put.participant.id.as_str(), put.participant.name.as_str()),
        ("p_cy", "Cy")
    );
    assert!(
        matches!(events_of(&put.events)[..], [SessionEventData::ParticipantJoined(joined)] if joined.participant.id == "p_cy")
    );
    assert_eq!(
        sessions
            .retrieve(&created.id)
            .await
            .unwrap()
            .participants
            .len(),
        3
    );

    let removed = participants.delete("p_cy").await.unwrap();
    assert!(removed.deleted);
    assert!(
        matches!(events_of(&removed.events)[..], [SessionEventData::ParticipantLeft(left)] if left.participant.id == "p_cy")
    );
    assert_eq!(
        sessions
            .retrieve(&created.id)
            .await
            .unwrap()
            .participants
            .len(),
        2
    );

    let deleted = sessions.delete(&created.id).await.unwrap();
    assert!(deleted.deleted);
    let gone = sessions.retrieve(&created.id).await.unwrap_err();
    assert_eq!(
        (gone.status(), gone.code()),
        (Some(404), Some("session_not_found"))
    );
}

// 8. A session turn where a participant's MCP tool runs with their token (`mcp_call` with `on_behalf_of`), then `Result: 5`.
#[tokio::test]
async fn a_participants_mcp_tool_runs_with_their_token() {
    let client = client();
    let ann =
        Participant::new("p_ann", "Ann").with_tools([McpTool::new("calc", &server().mcp_url)
            .with_authorization("tok-ann")
            .into()]);
    let session = client
        .sessions()
        .create(
            &CreateSessionRequest::new(Agent::new(MODEL))
                .with_participants([ann, Participant::new("p_bob", "Bob")]),
        )
        .await
        .unwrap();
    assert!(
        !serde_json::to_string(&session).unwrap().contains("tok-ann"),
        "a session never returns a token"
    );
    let events = client.sessions().events(&session.id);

    let added = events
        .create(
            &InputMessage::new("call add {\"a\":2,\"b\":3}")
                .with_author("p_ann")
                .into(),
        )
        .await
        .unwrap();
    let call = stored_items(&added.data)
        .into_iter()
        .find_map(|item| match item {
            Item::McpCall(call) => Some(call.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("expected an mcp_call in {:?}", added.data));
    assert_eq!(
        (
            call.server_label.as_str(),
            call.name.as_str(),
            call.on_behalf_of.as_deref()
        ),
        ("calc", "add", Some("p_ann"))
    );
    assert_eq!(call.output.as_deref(), Some("5"));
    assert_eq!(assistant_texts(&added.data), ["Result: 5"]);
    assert!(events_of(&added.data).iter().any(|data| matches!(data, SessionEventData::TurnCompleted(ended) if ended.usage.participant.as_deref() == Some("p_ann"))));

    let whoami = events
        .create(&InputMessage::new("call whoami").with_author("p_ann").into())
        .await
        .unwrap();
    assert_eq!(assistant_texts(&whoami.data), ["Result: Bearer tok-ann"]);
}

// 9. A session turn that hands back a function call (`requires_action`), the tool result posted, and the turn completing.
#[tokio::test]
async fn a_session_turn_waits_on_a_function_result_and_completes() {
    let client = client();
    let agent = Agent::new(MODEL).with_tools([FunctionTool::new("lookup").into()]);
    let session = client
        .sessions()
        .create(&CreateSessionRequest::new(agent).with_participants(ann_and_bob()))
        .await
        .unwrap();
    let events = client.sessions().events(&session.id);

    let asked = events
        .create(
            &InputMessage::new("call lookup {\"q\":\"launch date\"}")
                .with_author("p_bob")
                .into(),
        )
        .await
        .unwrap();
    let call = stored_items(&asked.data)
        .into_iter()
        .find_map(|item| match item {
            Item::FunctionCall(call) => Some(call.clone()),
            _ => None,
        })
        .unwrap_or_else(|| panic!("expected a function_call in {:?}", asked.data));
    assert_eq!(
        (call.name.as_str(), call.on_behalf_of.clone()),
        ("lookup", Some(Some("p_bob".to_owned())))
    );
    let waiting = asked
        .data
        .iter()
        .find_map(|event| match &event.data {
            SessionEventData::RequiresAction(action) => Some(
                action
                    .call_ids
                    .iter()
                    .map(|waiting| waiting.call_id.clone())
                    .collect::<Vec<_>>(),
            ),
            _ => None,
        })
        .expect("a session.requires_action event");
    assert_eq!(waiting, std::slice::from_ref(&call.call_id));
    assert_eq!(
        client
            .sessions()
            .retrieve(&session.id)
            .await
            .unwrap()
            .status,
        SessionStatus::RequiresAction
    );

    let answered = events
        .create(&ToolResult::new(&call.call_id, "Tuesday").into())
        .await
        .unwrap();
    assert_eq!(assistant_texts(&answered.data), ["Result: Tuesday"]);
    assert!(
        events_of(&answered.data)
            .iter()
            .any(|data| matches!(data, SessionEventData::TurnCompleted(_)))
    );
    assert_eq!(
        client
            .sessions()
            .retrieve(&session.id)
            .await
            .unwrap()
            .status,
        SessionStatus::Idle
    );
}

// 10. Streamed session events, and listing events after a sequence.
#[tokio::test]
async fn session_events_stream_as_they_happen_and_list_after_a_sequence() {
    let client = client();
    let session = client
        .sessions()
        .create(&CreateSessionRequest::new(Agent::new(MODEL)).with_participants(ann_and_bob()))
        .await
        .unwrap();
    let events = client.sessions().events(&session.id);

    let request = PostEventsRequest::new([ClientEvent::from(
        InputMessage::new("what is on today").with_author("p_ann"),
    )]);
    let mut stream = events.create_stream(&request).await.unwrap();
    let mut streamed = Vec::new();
    while let Some(event) = stream.next().await {
        streamed.push(event.unwrap());
    }
    let deltas: String = streamed
        .iter()
        .filter_map(|event| match &event.data {
            SessionEventData::OutputTextDelta(delta) => Some(delta.delta.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(deltas, "Echo: what is on today");
    assert_eq!(assistant_texts(&streamed), ["Echo: what is on today"]);
    assert!(
        matches!(
            streamed.last().map(|event| &event.data),
            Some(SessionEventData::Idle(_))
        ),
        "the stream ends idle: {streamed:?}"
    );

    let stored: Vec<u64> = streamed.iter().filter_map(|event| event.sequence).collect();
    assert!(
        stored.windows(2).all(|pair| pair[0] < pair[1]),
        "stored events stream in sequence order: {stored:?}"
    );
    let message_sequence = stored[0];

    let page = events
        .list(&ListEventsQuery {
            after: Some(message_sequence),
            limit: None,
        })
        .await
        .unwrap();
    assert_eq!(
        page.data
            .iter()
            .filter_map(|event| event.sequence)
            .collect::<Vec<_>>(),
        stored[1..]
    );
    assert!(!page.has_more);
    assert_eq!(page.last_sequence, *stored.last().unwrap());

    let first_two = events
        .list(&ListEventsQuery {
            after: Some(message_sequence),
            limit: Some(2),
        })
        .await
        .unwrap();
    assert_eq!(
        first_two
            .data
            .iter()
            .filter_map(|event| event.sequence)
            .collect::<Vec<_>>(),
        stored[1..3]
    );
    assert!(first_two.has_more);
    assert_eq!(first_two.last_sequence, stored[2]);

    let all: Vec<Option<u64>> = events
        .list_all(&ListEventsQuery {
            after: Some(message_sequence),
            limit: Some(2),
        })
        .map_ok(|event| event.sequence)
        .try_collect()
        .await
        .unwrap();
    assert_eq!(
        all.into_iter().flatten().collect::<Vec<_>>(),
        stored[1..],
        "two at a time, to the end of the log"
    );
}

// Retries are safe for session events: a post repeated with the same client
// event id, as a retry sends it, is stored once.
#[tokio::test]
async fn an_event_posted_twice_with_one_client_id_is_stored_once() {
    let client = client();
    let session = client
        .sessions()
        .create(&CreateSessionRequest::new(Agent::new(MODEL)).with_participants(ann_and_bob()))
        .await
        .unwrap();
    let events = client.sessions().events(&session.id);
    let request = PostEventsRequest::from(InputMessage {
        id: Some("evt_client_once".to_owned()),
        ..InputMessage::new("(people) Bob, lunch at noon?").with_author("p_ann")
    });
    events.create(&request).await.unwrap();
    events.create(&request).await.unwrap();

    let page = events.list(&ListEventsQuery::default()).await.unwrap();
    let messages: Vec<String> = stored_items(&page.data)
        .into_iter()
        .filter_map(|item| match item {
            Item::Message(message) => Some(message.text()),
            _ => None,
        })
        .collect();
    assert_eq!(messages, ["(people) Bob, lunch at noon?"]);
}

// 11. A wrong key raises the error type with status 401; an invalid field raises it with `param` naming the field.
#[tokio::test]
async fn a_wrong_key_is_a_401_and_an_invalid_field_is_named_by_param() {
    let server = server();
    let wrong = Client::builder()
        .base_url(&server.url)
        .api_key("rk_wrong_key_value")
        .build()
        .unwrap();
    let error = wrong
        .responses()
        .create(&CreateResponseRequest::new(MODEL, "hi"))
        .await
        .unwrap_err();
    assert_eq!(
        (error.status(), error.code(), error.error_type()),
        (
            Some(401),
            Some("invalid_api_key"),
            Some("authentication_error")
        )
    );
    assert!(
        !error.to_string().contains("rk_wrong_key_value")
            && !format!("{error:?}").contains("rk_wrong_key_value")
    );

    let invalid = client()
        .responses()
        .create(&CreateResponseRequest::new("", "hi"))
        .await
        .unwrap_err();
    assert_eq!(
        (invalid.status(), invalid.code(), invalid.param()),
        (Some(400), Some("invalid_field"), Some("model"))
    );

    let twice = CreateSessionRequest::new(Agent::new(MODEL)).with_participants([
        Participant::new("p_ann", "Ann"),
        Participant::new("p_ann", "Ann again"),
    ]);
    let duplicate = client().sessions().create(&twice).await.unwrap_err();
    assert_eq!(
        (duplicate.status(), duplicate.param()),
        (Some(400), Some("participants[1].id"))
    );

    let mut streamed = CreateResponseRequest::new(MODEL, "hi");
    streamed.extra.insert("store".to_owned(), json!(true));
    let refused = client()
        .responses()
        .create_stream(&streamed)
        .await
        .unwrap_err();
    assert_eq!(
        (refused.status(), refused.code(), refused.param()),
        (Some(400), Some("stateless_only"), Some("store"))
    );
}

#[tokio::test]
async fn a_server_that_is_not_there_is_a_connection_error_with_no_status() {
    let closed = Client::builder()
        .base_url("http://127.0.0.1:9")
        .api_key("k")
        .build()
        .unwrap();
    let error = closed.sessions().retrieve("sess_1").await.unwrap_err();
    assert!(matches!(error, Error::Connection(_)), "{error:?}");
    assert_eq!(error.status(), None);
}

#[tokio::test]
async fn a_timeout_bounds_a_json_answer_but_only_the_headers_of_a_stream() {
    let server = server();
    let client = Client::builder()
        .base_url(&server.url)
        .api_key(&server.api_key)
        .timeout(Duration::from_millis(500))
        .build()
        .unwrap();
    // The scripted model takes 1.5 seconds over a message that says `slow`.
    let request = CreateResponseRequest::new(MODEL, "a slow answer");

    let error = client.responses().create(&request).await.unwrap_err();
    assert!(
        matches!(error, Error::Timeout(after) if after == Duration::from_millis(500)),
        "{error:?}"
    );
    assert_eq!(error.status(), None);

    let mut stream = client.responses().create_stream(&request).await.unwrap();
    let mut last = None;
    while let Some(event) = stream.next().await {
        last = Some(event.unwrap());
    }
    match last {
        Some(ResponseStreamEvent::Completed(done)) => {
            assert_eq!(done.response.output_text(), "Echo: a slow answer")
        }
        other => panic!("expected the stream to complete, got {other:?}"),
    }
}
