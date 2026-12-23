//! `/v1/sessions`: the stateful shape, its participants and its events.

use std::borrow::Cow;
use std::collections::VecDeque;
use std::collections::hash_map::RandomState;
use std::fmt;
use std::future::Future;
use std::hash::{BuildHasher, Hasher};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_core::Stream;
use reqwest::Method;

use crate::client::{Client, RequestOptions, path_id};
use crate::error::Error;
use crate::stream::SessionEventStream;
use crate::types::{
    CreateSessionRequest, DeletedParticipant, DeletedSession, EventList, EventPage,
    ListEventsQuery, PostEventsRequest, PutParticipantRequest, PutParticipantResponse, Session,
    SessionEvent, UpdateSessionRequest, UpdatedSession,
};

/// The stateful shape: Rally keeps the conversation. Get it with
/// [`Client::sessions`].
#[derive(Clone, Copy, Debug)]
pub struct Sessions<'c> {
    client: &'c Client,
}

impl<'c> Sessions<'c> {
    pub(crate) fn new(client: &'c Client) -> Self {
        Self { client }
    }

    /// `POST /v1/sessions`: creates a session.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    ///
    /// It is never retried, whatever `max_retries` says: Rally cannot tell a
    /// repeat from a new request, so a retry after a lost answer would
    /// create a second session.
    pub async fn create(&self, request: &CreateSessionRequest) -> Result<Session, Error> {
        self.client
            .with_options(RequestOptions::new().max_retries(0))
            .json(
                Method::POST,
                self.client.url(&["v1", "sessions"], &[]),
                Some(request),
            )
            .await
    }

    /// `GET /v1/sessions/{session_id}`.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] with code `session_not_found` when there is no such
    /// session, and the transport errors any call can return.
    pub async fn retrieve(&self, session_id: &str) -> Result<Session, Error> {
        let url = self
            .client
            .url(&["v1", "sessions", path_id("session_id", session_id)?], &[]);
        self.client.json::<(), _>(Method::GET, url, None).await
    }

    /// `POST /v1/sessions/{session_id}`: changes the agent, the budget or the
    /// metadata, and returns the session with the events the update wrote.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn update(
        &self,
        session_id: &str,
        request: &UpdateSessionRequest,
    ) -> Result<UpdatedSession, Error> {
        let url = self
            .client
            .url(&["v1", "sessions", path_id("session_id", session_id)?], &[]);
        self.client.json(Method::POST, url, Some(request)).await
    }

    /// `DELETE /v1/sessions/{session_id}`.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] with code `session_not_found` when there is no such
    /// session, and the transport errors any call can return.
    pub async fn delete(&self, session_id: &str) -> Result<DeletedSession, Error> {
        let url = self
            .client
            .url(&["v1", "sessions", path_id("session_id", session_id)?], &[]);
        self.client.json::<(), _>(Method::DELETE, url, None).await
    }

    /// A session's participants.
    pub fn participants(&self, session_id: impl Into<String>) -> Participants<'c> {
        Participants {
            client: self.client,
            session_id: session_id.into(),
        }
    }

    /// A session's events.
    pub fn events(&self, session_id: impl Into<String>) -> Events<'c> {
        Events {
            client: self.client,
            session_id: session_id.into(),
        }
    }
}

/// `/v1/sessions/{session_id}/participants`. Get it with
/// [`Sessions::participants`].
#[derive(Clone, Debug)]
pub struct Participants<'c> {
    client: &'c Client,
    session_id: String,
}

impl Participants<'_> {
    /// `PUT /v1/sessions/{session_id}/participants/{participant_id}`: adds the
    /// participant, or replaces them whole.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn put(
        &self,
        participant_id: &str,
        request: &PutParticipantRequest,
    ) -> Result<PutParticipantResponse, Error> {
        let url = self.url(participant_id)?;
        self.client.json(Method::PUT, url, Some(request)).await
    }

    /// `DELETE /v1/sessions/{session_id}/participants/{participant_id}`.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] with code `participant_not_found` when there is no such
    /// participant, and the transport errors any call can return.
    pub async fn delete(&self, participant_id: &str) -> Result<DeletedParticipant, Error> {
        let url = self.url(participant_id)?;
        self.client.json::<(), _>(Method::DELETE, url, None).await
    }

    fn url(&self, participant_id: &str) -> Result<reqwest::Url, Error> {
        Ok(self.client.url(
            &[
                "v1",
                "sessions",
                path_id("session_id", &self.session_id)?,
                "participants",
                path_id("participant_id", participant_id)?,
            ],
            &[],
        ))
    }
}

/// `/v1/sessions/{session_id}/events`. Get it with [`Sessions::events`].
#[derive(Clone, Debug)]
pub struct Events<'c> {
    client: &'c Client,
    session_id: String,
}

impl<'c> Events<'c> {
    /// `POST /v1/sessions/{session_id}/events`: posts events, runs any turn
    /// the request takes, and returns every event it wrote once it is done.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn create(&self, request: &PostEventsRequest) -> Result<EventList, Error> {
        let body = self.body(request);
        self.client
            .json(Method::POST, self.url(&[])?, Some(body.as_ref()))
            .await
    }

    /// `POST /v1/sessions/{session_id}/events` with `Accept:
    /// text/event-stream`: returns once Rally accepts the request, then
    /// streams the events as they happen, live text deltas included.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request or answers with
    /// something other than an event stream, and the transport errors any
    /// call can return. The stream's own errors come out of the stream.
    pub async fn create_stream(
        &self,
        request: &PostEventsRequest,
    ) -> Result<SessionEventStream, Error> {
        let body = serde_json::to_vec(self.body(request).as_ref()).map_err(|error| {
            Error::InvalidArgument(format!(
                "The request could not be encoded as JSON: {error}."
            ))
        })?;
        let response = self.client.stream(self.url(&[])?, body.into()).await?;
        Ok(SessionEventStream::session(Box::pin(
            response.bytes_stream(),
        )))
    }

    /// `GET /v1/sessions/{session_id}/events`: the stored events after a
    /// sequence, oldest first.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn list(&self, query: &ListEventsQuery) -> Result<EventPage, Error> {
        let mut pairs = Vec::new();
        if let Some(after) = query.after {
            pairs.push(("after", after));
        }
        if let Some(limit) = query.limit {
            pairs.push(("limit", limit));
        }
        self.client
            .json::<(), _>(Method::GET, self.url(&pairs)?, None)
            .await
    }

    /// Every stored event after `query.after`, oldest first, to the end of
    /// the log, as a [`Stream`]. It reads a page of `query.limit` events at a
    /// time, each when the stream reaches it.
    ///
    /// ```no_run
    /// # async fn run(client: rally::Client) -> Result<(), rally::Error> {
    /// use futures_util::TryStreamExt;
    /// use rally::types::ListEventsQuery;
    ///
    /// let mut log = client.sessions().events("sess_123").list_all(&ListEventsQuery::default());
    /// while let Some(event) = log.try_next().await? {
    ///     println!("{:?} {}", event.sequence, event.type_name());
    /// }
    /// # Ok(())
    /// # }
    /// ```
    ///
    /// A page that fails comes out of the stream as its [`Error`], after the
    /// events before it, and ends the stream.
    pub fn list_all(&self, query: &ListEventsQuery) -> AllEvents<'c> {
        AllEvents {
            events: self.clone(),
            query: *query,
            ready: VecDeque::new(),
            fetching: None,
            done: false,
        }
    }

    fn url(&self, query: &[(&str, u64)]) -> Result<reqwest::Url, Error> {
        Ok(self.client.url(
            &[
                "v1",
                "sessions",
                path_id("session_id", &self.session_id)?,
                "events",
            ],
            query,
        ))
    }

    /// The request as sent: with retries on, each event without an id gets
    /// one, so a retried post is stored once.
    fn body<'r>(&self, request: &'r PostEventsRequest) -> Cow<'r, PostEventsRequest> {
        with_client_ids(request, self.client.retries_enabled())
    }
}

type PageFuture<'c> = Pin<Box<dyn Future<Output = Result<EventPage, Error>> + Send + 'c>>;

/// A session's stored events across pages, from [`Events::list_all`].
pub struct AllEvents<'c> {
    events: Events<'c>,
    /// The next page to ask for.
    query: ListEventsQuery,
    ready: VecDeque<SessionEvent>,
    fetching: Option<PageFuture<'c>>,
    /// Set once the last page is read or a page failed, so nothing is asked for after it.
    done: bool,
}

impl fmt::Debug for AllEvents<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AllEvents")
            .field("query", &self.query)
            .field("buffered", &self.ready.len())
            .field("done", &self.done)
            .finish()
    }
}

impl Stream for AllEvents<'_> {
    type Item = Result<SessionEvent, Error>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let this = &mut *self;
        loop {
            if let Some(event) = this.ready.pop_front() {
                return Poll::Ready(Some(Ok(event)));
            }
            if this.done {
                return Poll::Ready(None);
            }
            let fetching = this.fetching.get_or_insert_with(|| {
                let events = this.events.clone();
                let query = this.query;
                Box::pin(async move { events.list(&query).await })
            });
            let page = match fetching.as_mut().poll(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(page) => page,
            };
            this.fetching = None;
            match page {
                Ok(page) => {
                    this.query.after = Some(page.last_sequence);
                    // An empty page has nothing to read on from: with a limit
                    // of 0 it would be asked for again forever.
                    this.done = !page.has_more || page.data.is_empty();
                    this.ready = page.data.into();
                }
                Err(error) => {
                    this.done = true;
                    return Poll::Ready(Some(Err(error)));
                }
            }
        }
    }
}

fn with_client_ids(request: &PostEventsRequest, retries: bool) -> Cow<'_, PostEventsRequest> {
    if !retries || request.events.iter().all(|event| event.id().is_some()) {
        return Cow::Borrowed(request);
    }
    let mut request = request.clone();
    for event in &mut request.events {
        event.ensure_id(client_event_id);
    }
    Cow::Owned(request)
}

/// A client event id unique to this post: 128 bits from the process's random
/// hash keys, the clock and a counter.
fn client_event_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let count = COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    let half = |salt: u64| {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(salt);
        hasher.write_u64(count);
        hasher.write_u128(nanos);
        hasher.write_u32(std::process::id());
        hasher.finish()
    };
    format!("evt_client_{:016x}{:016x}", half(0), half(1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{ClientEvent, InputMessage, ToolResult};

    fn request() -> PostEventsRequest {
        PostEventsRequest::new([
            ClientEvent::Message(InputMessage::new("hi").with_author("p_a")),
            ClientEvent::ToolResult(ToolResult {
                id: Some("mine".to_owned()),
                ..ToolResult::new("call_1", "5")
            }),
        ])
    }

    #[test]
    fn without_retries_the_events_are_sent_as_written() {
        let sent = serde_json::to_value(with_client_ids(&request(), false).as_ref()).unwrap();
        assert_eq!(
            sent,
            serde_json::json!({"events": [
                {"type": "session.input.message", "content": "hi", "author": "p_a"},
                {"type": "session.input.tool_result", "id": "mine", "call_id": "call_1", "output": "5"}
            ]})
        );
    }

    #[test]
    fn with_retries_each_event_without_an_id_gets_one_and_ids_are_kept() {
        let request = request();
        let sent = with_client_ids(&request, true);
        let first = sent.events[0].id().unwrap();
        assert!(first.starts_with("evt_client_"), "{first}");
        assert_eq!(first.len(), "evt_client_".len() + 32);
        assert_eq!(sent.events[1].id(), Some("mine"));
    }

    #[test]
    fn client_event_ids_differ() {
        let ids: std::collections::HashSet<String> = (0..1000).map(|_| client_event_id()).collect();
        assert_eq!(ids.len(), 1000);
    }
}
