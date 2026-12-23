//! The Rust client for Rally, an open source inference and agent API for
//! conversations with two or more people and one agent.
//!
//! Rally has two shapes. The stateless one, [`Client::responses`], takes what
//! OpenAI's Responses API takes plus `participants`, `author` and
//! `addressing`; the developer holds the transcript. The stateful one,
//! [`Client::sessions`], keeps the conversation: a session has an agent,
//! participants with their own tools and MCP tokens, and an ordered event log.
//!
//! ```no_run
//! # async fn run() -> Result<(), rally::Error> {
//! use rally::types::CreateResponseRequest;
//!
//! // Reads RALLY_BASE_URL and RALLY_API_KEY.
//! let client = rally::Client::from_env()?;
//! let response = client.responses().create(&CreateResponseRequest::new("openai/gpt-5-mini", "Hello")).await?;
//! println!("{}", response.output_text());
//! # Ok(())
//! # }
//! ```
//!
//! Every call returns [`Error`] on failure; Rally's own refusals carry its
//! `status`, `code` and `param`. Retries, backoff and timeouts are off unless
//! set on the [`ClientBuilder`], or for some calls with
//! [`Client::with_options`]. TLS is left to rustls's defaults, which prefer the
//! post-quantum hybrid key exchange X25519MLKEM768 where the server offers it.

mod client;
mod error;
mod responses;
mod sessions;
mod sse;
mod stream;
pub mod types;

/// The HTTP library this crate sends with, re-exported so a custom client
/// passed to [`ClientBuilder::http_client`] is built from the same version.
pub use reqwest;

pub use client::{Client, ClientBuilder, RequestOptions};
pub use error::{ApiError, Error};
pub use responses::Responses;
pub use sessions::{AllEvents, Events, Participants, Sessions};
pub use stream::{EventStream, ResponseStream, SessionEventStream};

/// Compiles the README's examples, so they keep matching the library.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

#[cfg(test)]
mod tests {
    use crate::types::{CreateResponseRequest, ListEventsQuery, PostEventsRequest};

    fn assert_send<T: Send>(_: &T) {}

    #[test]
    fn calls_and_streams_can_move_between_threads() {
        let client = crate::Client::builder()
            .base_url("http://127.0.0.1:9")
            .api_key("k")
            .build()
            .unwrap();
        let request = CreateResponseRequest::new("m", "hi");
        assert_send(&client.responses().create(&request));
        assert_send(&client.responses().create_stream(&request));
        let events = client.sessions().events("sess_1");
        assert_send(&events.create_stream(&PostEventsRequest::default()));
        assert_send(&events.list(&ListEventsQuery::default()));
        assert_send(&events.list_all(&ListEventsQuery::default()));
        fn sync_and_send<T: Send + Sync>() {}
        sync_and_send::<crate::Client>();
        sync_and_send::<crate::Error>();
        fn send<T: Send>() {}
        send::<crate::ResponseStream>();
        send::<crate::SessionEventStream>();
    }
}
