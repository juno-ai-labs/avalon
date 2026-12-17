//! Typed event streams over the SSE parser.

use std::collections::VecDeque;
use std::fmt;
use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use futures_core::Stream;
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::error::{ApiError, Error};
use crate::sse::{Frame, Parser};
use crate::types::{ResponseStreamEvent, SessionEvent};

type ByteStream = Pin<Box<dyn Stream<Item = Result<Bytes, reqwest::Error>> + Send>>;

/// The events of one streamed call, as a [`Stream`] of results.
///
/// A streamed `error` or `response.failed` event comes out as an
/// [`Error::Api`] and ends the stream. A body that stops in the middle of an
/// event comes out as [`Error::StreamCutOff`]. A stream that needs a final
/// event (a response's `response.completed` or `response.incomplete`) and ends
/// without one comes out as [`Error::StreamEnded`]. Dropping the stream closes
/// the connection.
pub struct EventStream<T> {
    body: Option<ByteStream>,
    parser: Parser,
    ready: VecDeque<Frame>,
    is_terminal: Option<fn(&T) -> bool>,
    terminated: bool,
    /// Set once the stream has yielded its last item, an error included, so
    /// nothing follows it.
    done: bool,
}

/// A streamed response's events, from
/// [`Responses::create_stream`](crate::Responses::create_stream).
pub type ResponseStream = EventStream<ResponseStreamEvent>;

/// A session request's events as they happen, from
/// [`Events::create_stream`](crate::Events::create_stream).
pub type SessionEventStream = EventStream<SessionEvent>;

impl<T> fmt::Debug for EventStream<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EventStream")
            .field("open", &self.body.is_some())
            .field("buffered", &self.ready.len())
            .finish()
    }
}

impl<T> EventStream<T> {
    /// A stream over a body. With `is_terminal`, the stream must see an event
    /// for which it is true before the body ends.
    pub(crate) fn new(body: ByteStream, is_terminal: Option<fn(&T) -> bool>) -> Self {
        Self {
            body: Some(body),
            parser: Parser::default(),
            ready: VecDeque::new(),
            is_terminal,
            terminated: false,
            done: false,
        }
    }

    fn close(&mut self) {
        self.body = None;
        self.ready.clear();
        self.done = true;
    }
}

impl ResponseStream {
    pub(crate) fn responses(body: ByteStream) -> Self {
        Self::new(body, Some(ResponseStreamEvent::is_terminal))
    }
}

impl SessionEventStream {
    pub(crate) fn session(body: ByteStream) -> Self {
        Self::new(body, None)
    }
}

/// Decodes one frame: its JSON, its `type` (from the data, or else the
/// frame's `event` field), and the two event types that are errors.
fn decode<T: DeserializeOwned>(frame: Frame) -> Result<T, Error> {
    let mut value: Value = serde_json::from_str(&frame.data).map_err(Error::Decode)?;
    let Some(object) = value.as_object_mut() else {
        return Err(Error::Decode(serde::de::Error::custom(
            "a stream event is not a JSON object",
        )));
    };
    if !object.contains_key("type") {
        if let Some(event) = frame.event {
            object.insert("type".to_owned(), Value::String(event));
        }
    }
    match value.get("type").and_then(Value::as_str) {
        Some("error") => Err(ApiError::from_stream(
            value.get("error"),
            "Rally reported an error in the stream.",
        )
        .into()),
        Some("response.failed") => {
            let error = value
                .get("response")
                .and_then(|response| response.get("error"));
            Err(ApiError::from_stream(error, "Rally could not finish the response.").into())
        }
        _ => serde_json::from_value(value).map_err(Error::Decode),
    }
}

impl<T: DeserializeOwned> Stream for EventStream<T> {
    type Item = Result<T, Error>;

    fn poll_next(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = self.get_mut();
        loop {
            if let Some(frame) = this.ready.pop_front() {
                return Poll::Ready(Some(match decode::<T>(frame) {
                    Ok(event) => {
                        if this
                            .is_terminal
                            .is_some_and(|is_terminal| is_terminal(&event))
                        {
                            this.terminated = true;
                        }
                        Ok(event)
                    }
                    Err(error) => {
                        this.close();
                        Err(error)
                    }
                }));
            }
            let Some(body) = this.body.as_mut() else {
                // The body has ended and every frame it held has been yielded.
                if !this.done && this.parser.cut_off() {
                    this.done = true;
                    return Poll::Ready(Some(Err(Error::StreamCutOff)));
                }
                if !this.done && this.is_terminal.is_some() && !this.terminated {
                    this.done = true;
                    return Poll::Ready(Some(Err(Error::StreamEnded)));
                }
                this.done = true;
                return Poll::Ready(None);
            };
            match body.as_mut().poll_next(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(Some(Ok(chunk))) => this.ready.extend(this.parser.push(&chunk)),
                Poll::Ready(Some(Err(error))) => {
                    this.close();
                    return Poll::Ready(Some(Err(Error::Connection(error))));
                }
                Poll::Ready(None) => {
                    this.body = None;
                    this.ready.extend(this.parser.finish());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use futures_util::StreamExt;

    use super::*;
    use crate::types::{AddressingDecision, Item, SessionEventData};

    fn body(chunks: &[&'static str]) -> ByteStream {
        let chunks: Vec<Result<Bytes, reqwest::Error>> = chunks
            .iter()
            .map(|chunk| Ok(Bytes::from_static(chunk.as_bytes())))
            .collect();
        Box::pin(futures_util::stream::iter(chunks))
    }

    async fn collect<T: DeserializeOwned>(mut stream: EventStream<T>) -> Vec<Result<T, Error>> {
        let mut out = Vec::new();
        while let Some(item) = stream.next().await {
            out.push(item);
        }
        out
    }

    const RESPONSE: &str = r#"{"id":"resp_1","object":"response","created_at":1,"model":"m","status":"completed","output":[],"usage":null}"#;

    #[tokio::test]
    async fn yields_typed_response_events_until_the_final_one() {
        let created = format!(
            "event: response.created\ndata: {{\"type\":\"response.created\",\"sequence_number\":0,\"response\":{RESPONSE}}}\n\n"
        );
        let delta = "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"sequence_number\":1,\"item_id\":\"msg_1\",\"output_index\":0,\"content_index\":0,\"delta\":\"Hi\",\"logprobs\":[]}\n\n";
        let completed = format!(
            "data: {{\"type\":\"response.completed\",\"sequence_number\":2,\"response\":{RESPONSE}}}\n\n"
        );
        let chunks: Vec<&'static str> = vec![created.leak(), delta, completed.leak()];
        let events = collect(ResponseStream::responses(body(&chunks))).await;
        let types: Vec<String> = events
            .iter()
            .map(|event| event.as_ref().unwrap().type_name().to_owned())
            .collect();
        assert_eq!(
            types,
            [
                "response.created",
                "response.output_text.delta",
                "response.completed"
            ]
        );
        match &events[1] {
            Ok(ResponseStreamEvent::OutputTextDelta(delta)) => assert_eq!(delta.delta, "Hi"),
            other => panic!("expected a text delta, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_response_stream_without_its_final_event_is_an_error() {
        let delta = "data: {\"type\":\"response.output_text.delta\",\"sequence_number\":1,\"item_id\":\"msg_1\",\"output_index\":0,\"content_index\":0,\"delta\":\"Hi\"}\n\n";
        let events = collect(ResponseStream::responses(body(&[delta]))).await;
        assert_eq!(events.len(), 2);
        assert!(events[0].is_ok());
        assert!(
            matches!(events[1], Err(Error::StreamEnded)),
            "got {:?}",
            events[1]
        );
    }

    #[tokio::test]
    async fn a_response_stream_whose_last_frame_ends_at_eof_without_its_final_event_is_an_error() {
        // The last frame's blank line is a bare CR at the end of the body, so
        // the parser only hands the frame over when the body ends.
        let delta = "data: {\"type\":\"response.output_text.delta\",\"sequence_number\":1,\"item_id\":\"msg_1\",\"output_index\":0,\"content_index\":0,\"delta\":\"Hi\"}\n\r";
        let mut stream = ResponseStream::responses(body(&[delta]));
        match stream.next().await {
            Some(Ok(ResponseStreamEvent::OutputTextDelta(delta))) => assert_eq!(delta.delta, "Hi"),
            other => panic!("expected a text delta, got {other:?}"),
        }
        match stream.next().await {
            Some(Err(Error::StreamEnded)) => {}
            other => panic!("expected StreamEnded, got {other:?}"),
        }
        assert!(stream.next().await.is_none(), "the error is reported once");
    }

    #[tokio::test]
    async fn a_failed_response_is_an_error_carrying_its_code() {
        let failed = r#"data: {"type":"response.failed","sequence_number":3,"response":{"status":"failed","error":{"code":"upstream_error","message":"The upstream failed (500): boom"}}}

data: {"type":"response.completed","sequence_number":4}

"#;
        let events = collect(ResponseStream::responses(body(&[failed]))).await;
        assert_eq!(events.len(), 1, "the stream ends at the failure");
        let error = events.into_iter().next().unwrap().unwrap_err();
        assert_eq!(error.code(), Some("upstream_error"));
        assert_eq!(error.status(), None);
        assert_eq!(
            error.to_string(),
            "Rally reported upstream_error: The upstream failed (500): boom"
        );
    }

    /// A stateless stream in the order Rally sends a function call.
    const FUNCTION_CALL: &str = concat!(
        "event: response.created\ndata: {\"type\":\"response.created\",\"sequence_number\":0,\"response\":{\"id\":\"r\",\"object\":\"response\",\"created_at\":1,\"model\":\"m\",\"status\":\"in_progress\",\"output\":[],\"usage\":null,\"addressing\":{\"decision\":\"agent\",\"source\":\"model\",\"model\":\"test/addressing\"}}}\n\n",
        "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"sequence_number\":1,\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"\",\"status\":\"in_progress\"}}\n\n",
        "event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"sequence_number\":2,\"item_id\":\"fc_1\",\"output_index\":0,\"delta\":\"{\\\"city\\\":\"}\n\n",
        "event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"sequence_number\":3,\"item_id\":\"fc_1\",\"output_index\":0,\"delta\":\"\\\"Paris\\\"}\"}\n\n",
        "event: response.function_call_arguments.done\ndata: {\"type\":\"response.function_call_arguments.done\",\"sequence_number\":4,\"item_id\":\"fc_1\",\"output_index\":0,\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\"}\n\n",
        "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"sequence_number\":5,\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\",\"status\":\"completed\"}}\n\n",
        "event: response.completed\ndata: {\"type\":\"response.completed\",\"sequence_number\":6,\"response\":{\"id\":\"r\",\"object\":\"response\",\"created_at\":1,\"model\":\"m\",\"status\":\"completed\",\"output\":[{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_1\",\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\":\\\"Paris\\\"}\",\"status\":\"completed\"}],\"usage\":null,\"addressing\":{\"decision\":\"agent\",\"source\":\"model\",\"model\":\"test/addressing\"}}}\n\n",
    );

    async fn function_call_events() -> Vec<ResponseStreamEvent> {
        collect(ResponseStream::responses(body(&[FUNCTION_CALL])))
            .await
            .into_iter()
            .map(Result::unwrap)
            .collect()
    }

    #[tokio::test]
    async fn a_streamed_function_call_decodes_in_order_with_the_added_item_empty_and_the_arguments_in_the_deltas()
     {
        let events = function_call_events().await;
        let types: Vec<&str> = events.iter().map(|event| event.type_name()).collect();
        assert_eq!(
            types,
            [
                "response.created",
                "response.output_item.added",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.delta",
                "response.function_call_arguments.done",
                "response.output_item.done",
                "response.completed"
            ]
        );
        match &events[1] {
            ResponseStreamEvent::OutputItemAdded(added) => match &added.item {
                Item::FunctionCall(call) => {
                    assert_eq!(call.call_id, "call_1");
                    assert_eq!(call.arguments, "");
                }
                other => panic!("expected a function call, got {other:?}"),
            },
            other => panic!("expected response.output_item.added, got {other:?}"),
        }
        let deltas: Vec<&str> = events
            .iter()
            .filter_map(|event| match event {
                ResponseStreamEvent::FunctionCallArgumentsDelta(delta) => {
                    Some(delta.delta.as_str())
                }
                _ => None,
            })
            .collect();
        assert_eq!(deltas, [r#"{"city":"#, r#""Paris"}"#]);
        match events.last() {
            Some(ResponseStreamEvent::Completed(done)) => match done.response.output.as_slice() {
                [Item::FunctionCall(call)] => assert_eq!(call.arguments, r#"{"city":"Paris"}"#),
                other => panic!("expected one function call, got {other:?}"),
            },
            other => panic!("expected response.completed last, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_stream_reads_addressing_from_the_created_and_the_final_response() {
        let events = function_call_events().await;
        for event in [events.first(), events.last()] {
            match event {
                Some(
                    ResponseStreamEvent::Created(event) | ResponseStreamEvent::Completed(event),
                ) => {
                    let addressing = event
                        .response
                        .addressing
                        .as_ref()
                        .expect("addressing on the response");
                    assert_eq!(addressing.decision, AddressingDecision::Agent);
                    assert_eq!(addressing.model.as_deref(), Some("test/addressing"));
                }
                other => panic!("expected a created or completed event, got {other:?}"),
            }
        }
    }

    #[tokio::test]
    async fn a_session_error_event_is_an_error() {
        let stream = "event: error\ndata: {\"type\":\"error\",\"error\":{\"code\":\"internal_error\",\"message\":\"Rally failed while running this request.\"}}\n\n";
        let events = collect(SessionEventStream::session(body(&[stream]))).await;
        let error = events.into_iter().next().unwrap().unwrap_err();
        assert_eq!(error.code(), Some("internal_error"));
    }

    #[tokio::test]
    async fn a_session_stream_may_end_after_any_event() {
        let stream = "event: session.item.done\ndata: {\"item\":{\"type\":\"message\",\"role\":\"user\",\"id\":\"msg_1\",\"content\":\"(people) hi\",\"author\":\"p_a\"},\"addressing\":{\"decision\":\"people\",\"source\":\"model\"},\"id\":\"evt_1\",\"sequence\":4,\"type\":\"session.item.done\",\"turn_id\":null,\"created_at\":9}\n\n";
        let events = collect(SessionEventStream::session(body(&[stream]))).await;
        assert_eq!(events.len(), 1);
        let event = events.into_iter().next().unwrap().unwrap();
        assert_eq!(event.sequence, Some(4));
        assert_eq!(event.turn_id, None);
        match event.data {
            SessionEventData::ItemDone(done) => {
                assert_eq!(
                    done.addressing.unwrap().decision,
                    AddressingDecision::People
                );
                match done.item {
                    Item::Message(message) => assert_eq!(message.author.as_deref(), Some("p_a")),
                    other => panic!("expected a message, got {other:?}"),
                }
            }
            other => panic!("expected session.item.done, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_session_stream_cut_off_inside_an_event_is_an_error_after_the_whole_events() {
        let whole =
            "event: session.idle\ndata: {\"id\":\"evt_2\",\"sequence\":5,\"turn_id\":null}\n\n";
        let cut = "event: session.item.done\ndata: {\"item\":";
        let mut stream = SessionEventStream::session(body(&[whole, cut]));
        match stream.next().await {
            Some(Ok(event)) => assert_eq!(event.type_name(), "session.idle"),
            other => panic!("expected session.idle, got {other:?}"),
        }
        match stream.next().await {
            Some(Err(error @ Error::StreamCutOff)) => assert_eq!(
                error.to_string(),
                "the stream ended in the middle of an event"
            ),
            other => panic!("expected StreamCutOff, got {other:?}"),
        }
        assert!(stream.next().await.is_none(), "the error is reported once");
    }

    #[tokio::test]
    async fn takes_the_type_from_the_event_field_when_the_data_has_none() {
        let stream =
            "event: session.idle\ndata: {\"id\":\"evt_2\",\"sequence\":5,\"turn_id\":null}\n\n";
        let events = collect(SessionEventStream::session(body(&[stream]))).await;
        assert_eq!(events[0].as_ref().unwrap().type_name(), "session.idle");
    }

    #[tokio::test]
    async fn data_that_is_not_json_is_a_decode_error() {
        let events = collect(SessionEventStream::session(body(&["data: not json\n\n"]))).await;
        assert!(
            matches!(events[0], Err(Error::Decode(_))),
            "got {:?}",
            events[0]
        );
    }
}
