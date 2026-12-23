//! Retries, headers and cut-off streams, driven through the public client
//! against a real HTTP socket that answers from a script. The Rally test
//! server cannot be made to fail on purpose, so this local server stands in
//! for its failures only.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use futures_util::{StreamExt, TryStreamExt};
use rally::reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use rally::types::{Agent, CreateSessionRequest, InputMessage, ListEventsQuery, PostEventsRequest};
use rally::{Client, Error, RequestOptions};
use serde_json::Value;

const OVERLOADED: Reply = Reply::json(
    503,
    r#"{"error":{"type":"server_error","code":"overloaded","param":null,"message":"Try again."}}"#,
);
const EVENTS: Reply = Reply::json(200, r#"{"object":"list","data":[]}"#);

/// One scripted answer.
#[derive(Clone)]
struct Reply {
    status: u16,
    content_type: &'static str,
    headers: Vec<(&'static str, String)>,
    body: &'static str,
}

impl Reply {
    const fn json(status: u16, body: &'static str) -> Self {
        Self {
            status,
            content_type: "application/json",
            headers: Vec::new(),
            body,
        }
    }

    fn with_header(mut self, name: &'static str, value: String) -> Self {
        self.headers.push((name, value));
        self
    }
}

/// What the server was sent: each request's path and query, its headers,
/// lowercased, and body.
#[derive(Clone, Debug)]
struct Request {
    target: String,
    headers: Vec<(String, String)>,
    body: Value,
}

impl Request {
    fn header(&self, name: &str) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
            .collect()
    }
}

/// A server that answers each connection with the next scripted answer, the
/// last one repeating, and records each request it was sent.
struct Scripted {
    url: String,
    requests: Arc<Mutex<Vec<Request>>>,
}

impl Scripted {
    fn start(answers: Vec<Reply>) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        std::thread::spawn(move || {
            for (index, connection) in listener.incoming().enumerate() {
                let Ok(connection) = connection else { return };
                let reply = &answers[index.min(answers.len() - 1)];
                answer(connection, reply, &recorded);
            }
        });
        Self { url, requests }
    }

    fn client(&self, max_retries: Option<u32>) -> Client {
        let builder = Client::builder().base_url(&self.url).api_key("rk_test");
        match max_retries {
            Some(retries) => builder.max_retries(retries),
            None => builder,
        }
        .build()
        .unwrap()
    }

    fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    fn bodies(&self) -> Vec<Value> {
        self.requests()
            .into_iter()
            .map(|request| request.body)
            .collect()
    }
}

/// Reads one request, records it, then answers it and closes the connection.
/// Recording first means a test that has its answer sees it.
fn answer(connection: TcpStream, reply: &Reply, recorded: &Mutex<Vec<Request>>) {
    let mut reader = BufReader::new(connection);
    let mut length = 0;
    let mut headers = Vec::new();
    let mut first = true;
    let mut target = String::new();
    loop {
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if std::mem::take(&mut first) {
            target = line.split(' ').nth(1).unwrap_or_default().to_owned();
            continue;
        }
        if let Some((name, value)) = line.split_once(':') {
            let name = name.trim().to_ascii_lowercase();
            let value = value.trim().to_owned();
            if name == "content-length" {
                length = value.parse().unwrap();
            }
            headers.push((name, value));
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    recorded.lock().unwrap().push(Request {
        target,
        headers,
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    });
    let mut connection = reader.into_inner();
    let extra: String = reply
        .headers
        .iter()
        .map(|(name, value)| format!("{name}: {value}\r\n"))
        .collect();
    write!(
        connection,
        "HTTP/1.1 {} Scripted\r\ncontent-type: {}\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{}",
        reply.status,
        reply.content_type,
        reply.body.len(),
        reply.body
    )
    .unwrap();
}

fn message() -> PostEventsRequest {
    PostEventsRequest::from(InputMessage::new("hi").with_author("p_ann"))
}

fn event_ids(bodies: &[Value]) -> Vec<Value> {
    bodies
        .iter()
        .map(|body| body["events"][0]["id"].clone())
        .collect()
}

#[tokio::test]
async fn a_retried_event_post_succeeds_and_sends_one_client_event_id_on_every_attempt() {
    let server = Scripted::start(vec![OVERLOADED, OVERLOADED, EVENTS]);
    let list = server
        .client(Some(2))
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap();
    assert_eq!(list.object, "list");

    let ids = event_ids(&server.bodies());
    assert_eq!(ids.len(), 3, "one attempt and two retries: {ids:?}");
    let first = ids[0].as_str().expect("the event was given an id");
    assert!(first.starts_with("evt_client_"), "{first}");
    assert!(ids.iter().all(|id| id == &ids[0]), "{ids:?}");
}

#[tokio::test]
async fn creating_a_session_is_never_retried() {
    let server = Scripted::start(vec![OVERLOADED]);
    let error = server
        .client(Some(2))
        .sessions()
        .create(&CreateSessionRequest::new(Agent::new("m")))
        .await
        .unwrap_err();
    assert_eq!(error.status(), Some(503));
    assert_eq!(server.bodies().len(), 1, "one attempt, no retry");
}

#[tokio::test]
async fn retries_stop_at_max_retries_and_return_the_last_error() {
    let server = Scripted::start(vec![OVERLOADED]);
    let error = server
        .client(Some(1))
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap_err();
    assert_eq!(error.status(), Some(503));
    assert_eq!(error.code(), Some("overloaded"));
    assert!(matches!(error, Error::Api(_)), "{error:?}");
    assert_eq!(server.bodies().len(), 2, "one attempt and one retry");
}

#[tokio::test]
async fn without_retries_a_call_is_sent_once_and_its_events_keep_no_id() {
    let server = Scripted::start(vec![OVERLOADED, EVENTS]);
    let error = server
        .client(None)
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap_err();
    assert_eq!(error.status(), Some(503));
    assert_eq!(event_ids(&server.bodies()), [Value::Null]);
}

#[tokio::test]
async fn a_session_stream_answered_with_json_is_an_error_not_an_empty_turn() {
    let server = Scripted::start(vec![Reply::json(
        200,
        r#"{"object":"list","data":[{"type":"session.idle","sequence":1}]}"#,
    )]);
    let error = server
        .client(Some(2))
        .sessions()
        .events("sess_1")
        .create_stream(&message())
        .await
        .expect_err("a JSON answer to a stream call is refused");
    assert_eq!(error.status(), Some(200));
    assert_eq!(
        error.to_string(),
        "Rally answered 200: the answer was application/json instead of an event stream."
    );
    assert_eq!(server.bodies().len(), 1, "the refusal is not retried");
}

#[tokio::test]
async fn a_retry_waits_until_the_http_date_retry_after_names() {
    let at = SystemTime::now() + Duration::from_secs(2);
    let server = Scripted::start(vec![
        OVERLOADED.with_header("retry-after", httpdate::fmt_http_date(at)),
        EVENTS,
    ]);
    let started = Instant::now();
    server
        .client(Some(1))
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap();
    // The date has whole seconds, so the wait is between one and two.
    let waited = started.elapsed();
    assert!(waited >= Duration::from_secs(1), "waited {waited:?}");
    assert_eq!(server.bodies().len(), 2);
}

#[tokio::test]
async fn default_and_per_call_headers_are_sent_and_a_per_call_one_replaces_a_default() {
    let server = Scripted::start(vec![EVENTS]);
    let mut defaults = HeaderMap::new();
    defaults.insert("x-team", HeaderValue::from_static("blue"));
    defaults.insert("x-tag", HeaderValue::from_static("default"));
    let client = Client::builder()
        .base_url(&server.url)
        .api_key("rk_test")
        .default_headers(defaults)
        .build()
        .unwrap();
    client
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap();
    client
        .with_options(RequestOptions::new().header(
            HeaderName::from_static("x-tag"),
            HeaderValue::from_static("this-call"),
        ))
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap();

    let requests = server.requests();
    assert_eq!(requests[0].header("x-team"), ["blue"]);
    assert_eq!(requests[0].header("x-tag"), ["default"]);
    assert_eq!(requests[0].header("authorization"), ["Bearer rk_test"]);
    assert_eq!(requests[1].header("x-team"), ["blue"]);
    assert_eq!(requests[1].header("x-tag"), ["this-call"]);
}

#[tokio::test]
async fn per_call_retries_override_a_client_without_them() {
    let server = Scripted::start(vec![OVERLOADED, EVENTS]);
    server
        .client(None)
        .with_options(RequestOptions::new().max_retries(1))
        .sessions()
        .events("sess_1")
        .create(&message())
        .await
        .unwrap();
    let ids = event_ids(&server.bodies());
    assert_eq!(ids.len(), 2, "one attempt and one retry: {ids:?}");
    assert!(ids[0].is_string() && ids[0] == ids[1], "{ids:?}");
}

#[tokio::test]
async fn a_session_stream_cut_off_inside_an_event_ends_in_an_error() {
    let server = Scripted::start(vec![Reply {
        status: 200,
        content_type: "text/event-stream",
        headers: Vec::new(),
        body: "event: session.idle\ndata: {\"id\":\"evt_1\",\"sequence\":1,\"turn_id\":null}\n\nevent: session.item.done\ndata: {\"item\":",
    }]);
    let mut stream = server
        .client(None)
        .sessions()
        .events("sess_1")
        .create_stream(&message())
        .await
        .unwrap();
    let first = stream.next().await.unwrap().unwrap();
    assert_eq!(first.type_name(), "session.idle");
    let error = stream.next().await.unwrap().unwrap_err();
    assert!(matches!(error, Error::StreamCutOff), "{error:?}");
    assert!(stream.next().await.is_none());
}

const FIRST_PAGE: Reply = Reply::json(
    200,
    r#"{"object":"list","data":[{"type":"session.in_progress","id":"evt_2","sequence":2},{"type":"session.idle","id":"evt_3","sequence":3}],"last_sequence":3,"has_more":true}"#,
);
const LAST_PAGE: Reply = Reply::json(
    200,
    r#"{"object":"list","data":[{"type":"session.idle","id":"evt_4","sequence":4}],"last_sequence":4,"has_more":false}"#,
);
const GONE: Reply = Reply::json(
    404,
    r#"{"error":{"type":"not_found_error","code":"session_not_found","param":null,"message":"No such session."}}"#,
);

fn targets(server: &Scripted) -> Vec<String> {
    server
        .requests()
        .into_iter()
        .map(|request| request.target)
        .collect()
}

#[tokio::test]
async fn list_all_reads_to_the_end_of_the_log_a_page_at_a_time() {
    let server = Scripted::start(vec![FIRST_PAGE, LAST_PAGE]);
    let client = server.client(None);
    let log = client
        .sessions()
        .events("sess_1")
        .list_all(&ListEventsQuery {
            after: Some(1),
            limit: Some(2),
        });

    let sequences: Vec<Option<u64>> = log
        .map_ok(|event| event.sequence)
        .try_collect()
        .await
        .unwrap();

    assert_eq!(sequences, [Some(2), Some(3), Some(4)]);
    assert_eq!(
        targets(&server),
        [
            "/v1/sessions/sess_1/events?after=1&limit=2",
            "/v1/sessions/sess_1/events?after=3&limit=2"
        ]
    );
}

#[tokio::test]
async fn list_all_asks_for_a_page_only_when_the_stream_reaches_it() {
    let server = Scripted::start(vec![FIRST_PAGE, LAST_PAGE]);
    let client = server.client(None);
    let mut log = client
        .sessions()
        .events("sess_1")
        .list_all(&ListEventsQuery::default());
    assert_eq!(targets(&server), Vec::<String>::new());

    let first = log.try_next().await.unwrap().unwrap();
    let second = log.try_next().await.unwrap().unwrap();

    assert_eq!((first.sequence, second.sequence), (Some(2), Some(3)));
    assert_eq!(targets(&server), ["/v1/sessions/sess_1/events"]);
}

#[tokio::test]
async fn list_all_yields_a_later_pages_error_after_the_events_before_it_then_ends() {
    let server = Scripted::start(vec![FIRST_PAGE, GONE]);
    let client = server.client(None);
    let mut log = client
        .sessions()
        .events("sess_1")
        .list_all(&ListEventsQuery::default());

    let mut seen = Vec::new();
    let error = loop {
        match log.next().await.expect("the error comes before the end") {
            Ok(event) => seen.push(event.sequence),
            Err(error) => break error,
        }
    };

    assert_eq!(seen, [Some(2), Some(3)]);
    assert_eq!(
        (error.status(), error.code()),
        (Some(404), Some("session_not_found"))
    );
    assert!(log.next().await.is_none());
    assert_eq!(server.requests().len(), 2);
}

#[tokio::test]
async fn list_all_ends_on_an_empty_page_that_says_there_is_more() {
    let server = Scripted::start(vec![Reply::json(
        200,
        r#"{"object":"list","data":[],"last_sequence":0,"has_more":true}"#,
    )]);
    let client = server.client(None);
    let log = client
        .sessions()
        .events("sess_1")
        .list_all(&ListEventsQuery {
            after: None,
            limit: Some(0),
        });

    let events: Vec<_> = log.try_collect().await.unwrap();

    assert_eq!(events.len(), 0);
    assert_eq!(targets(&server), ["/v1/sessions/sess_1/events?limit=0"]);
}
