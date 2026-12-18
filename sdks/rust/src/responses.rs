//! `/v1/responses`: the stateless shape.

use reqwest::Method;
use serde_json::Value;

use crate::client::Client;
use crate::error::Error;
use crate::stream::ResponseStream;
use crate::types::{CompactRequest, CompactResponse, CreateResponseRequest, Response};

/// The stateless shape. The developer holds the transcript and sends it each
/// time. Get it with [`Client::responses`].
#[derive(Clone, Copy, Debug)]
pub struct Responses<'c> {
    client: &'c Client,
}

impl<'c> Responses<'c> {
    pub(crate) fn new(client: &'c Client) -> Self {
        Self { client }
    }

    /// `POST /v1/responses`: runs the model and returns the whole response.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn create(&self, request: &CreateResponseRequest) -> Result<Response, Error> {
        self.client
            .json(
                Method::POST,
                self.client.url(&["v1", "responses"], &[]),
                Some(request),
            )
            .await
    }

    /// `POST /v1/responses` with `stream: true`: returns once Rally accepts
    /// the request, so a refused request fails here, then streams its events.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request or answers with
    /// something other than an event stream, and the transport errors any
    /// call can return. The stream's own errors come out of the stream.
    pub async fn create_stream(
        &self,
        request: &CreateResponseRequest,
    ) -> Result<ResponseStream, Error> {
        let mut body = serde_json::to_value(request).map_err(|error| {
            Error::InvalidArgument(format!(
                "The request could not be encoded as JSON: {error}."
            ))
        })?;
        if let Some(object) = body.as_object_mut() {
            object.insert("stream".to_owned(), Value::Bool(true));
        }
        let body = serde_json::to_vec(&body).map_err(|error| {
            Error::InvalidArgument(format!(
                "The request could not be encoded as JSON: {error}."
            ))
        })?;
        let response = self
            .client
            .stream(self.client.url(&["v1", "responses"], &[]), body.into())
            .await?;
        Ok(ResponseStream::responses(Box::pin(response.bytes_stream())))
    }

    /// `POST /v1/responses/compact`: summarizes a transcript into one
    /// `compaction` item, keeping the newest messages and any call still
    /// waiting for a result as they are.
    ///
    /// # Errors
    ///
    /// [`Error::Api`] when Rally refuses the request, and the transport
    /// errors any call can return.
    pub async fn compact(&self, request: &CompactRequest) -> Result<CompactResponse, Error> {
        self.client
            .json(
                Method::POST,
                self.client.url(&["v1", "responses", "compact"], &[]),
                Some(request),
            )
            .await
    }
}
