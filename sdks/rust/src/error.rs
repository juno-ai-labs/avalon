//! The one error type every call returns.

use std::fmt;
use std::time::Duration;

use serde_json::Value;

/// Everything a Rally call can fail with.
///
/// Rally's own refusals are [`Error::Api`], carrying `status`, `type`, `code`,
/// `param` and `message` from its error body, so a caller can branch on
/// [`Error::code`] and read which field [`Error::param`] names. A failure that
/// never reached Rally has no status.
///
/// No variant holds the API key, an MCP token, or anything from a request
/// body, so an error is safe to log.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// Rally answered with an error: a non-2xx status, a 2xx answer to a
    /// streamed call that is not an event stream, or an `error` or
    /// `response.failed` event in a stream.
    #[error(transparent)]
    Api(#[from] ApiError),
    /// The request got no answer: a refused connection, a reset, a TLS
    /// failure. The source is the HTTP library's own error.
    #[error("the connection to Rally failed")]
    Connection(#[source] reqwest::Error),
    /// The attempt took longer than the client's `timeout`.
    #[error("Rally did not answer within {0:?}")]
    Timeout(Duration),
    /// Rally answered with a body this library could not read.
    #[error("Rally answered with a body this client could not read: {0}")]
    Decode(#[source] serde_json::Error),
    /// A stream ended before Rally sent its final event.
    #[error("the stream ended before Rally sent its final event")]
    StreamEnded,
    /// A stream's body stopped in the middle of an event, so the connection
    /// was cut short.
    #[error("the stream ended in the middle of an event")]
    StreamCutOff,
    /// The client is not configured: no base URL, no API key, or one that
    /// cannot be used.
    #[error("{0}")]
    Config(String),
    /// An argument cannot be sent, such as an id that cannot be a URL path
    /// segment. The message names the argument, not its value.
    #[error("{0}")]
    InvalidArgument(String),
}

impl Error {
    /// The HTTP status, when Rally answered with one.
    pub fn status(&self) -> Option<u16> {
        match self {
            Self::Api(error) => error.status,
            _ => None,
        }
    }

    /// Rally's machine-readable reason, such as `invalid_api_key`.
    pub fn code(&self) -> Option<&str> {
        match self {
            Self::Api(error) => error.code.as_deref(),
            _ => None,
        }
    }

    /// The path of the field Rally rejected, such as `participants[1].id`.
    pub fn param(&self) -> Option<&str> {
        match self {
            Self::Api(error) => error.param.as_deref(),
            _ => None,
        }
    }

    /// Rally's error class, such as `authentication_error`.
    pub fn error_type(&self) -> Option<&str> {
        match self {
            Self::Api(error) => error.r#type.as_deref(),
            _ => None,
        }
    }

    /// Rally's own error, when Rally answered with one.
    pub fn as_api(&self) -> Option<&ApiError> {
        match self {
            Self::Api(error) => Some(error),
            _ => None,
        }
    }
}

/// An error Rally answered with, from its body
/// `{"error": {"type", "code", "param", "message"}}`.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub struct ApiError {
    /// The HTTP status. `None` for an error sent inside a stream, whose
    /// status was already 200.
    pub status: Option<u16>,
    /// The error class, such as `invalid_request_error`.
    pub r#type: Option<String>,
    /// The machine-readable reason, such as `invalid_field`.
    pub code: Option<String>,
    /// The path of the rejected field, such as `model`.
    pub param: Option<String>,
    /// The reason, in words. It never repeats a rejected value.
    pub message: String,
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match (self.status, self.code.as_deref()) {
            (Some(status), Some(code)) => {
                write!(f, "Rally answered {status} {code}: {}", self.message)
            }
            (Some(status), None) => write!(f, "Rally answered {status}: {}", self.message),
            (None, Some(code)) => write!(f, "Rally reported {code}: {}", self.message),
            (None, None) => write!(f, "Rally reported an error: {}", self.message),
        }
    }
}

impl std::error::Error for ApiError {}

impl ApiError {
    /// The error for a non-2xx answer, from its status and body. A body that
    /// is not Rally's error envelope (a proxy's page, say) is not repeated.
    pub(crate) fn from_response(status: u16, body: &[u8]) -> Self {
        let parsed = serde_json::from_slice::<Value>(body).ok();
        match parsed
            .as_ref()
            .and_then(|body| body.get("error"))
            .filter(|error| error.is_object())
        {
            Some(error) => {
                Self::from_fields(Some(status), error, || format!("Rally answered {status}."))
            }
            None => Self {
                status: Some(status),
                r#type: None,
                code: None,
                param: None,
                message: format!("Rally answered {status} without an error body."),
            },
        }
    }

    /// The error for a 2xx answer to a stream call that is not an event
    /// stream. `what` is its media type, or "no content type".
    pub(crate) fn not_an_event_stream(status: u16, what: &str) -> Self {
        Self {
            status: Some(status),
            r#type: None,
            code: None,
            param: None,
            message: format!("the answer was {what} instead of an event stream."),
        }
    }

    /// The error a stream reported: an `error` event's `error` object, or a
    /// failed response's.
    pub(crate) fn from_stream(error: Option<&Value>, fallback: &str) -> Self {
        match error.filter(|error| error.is_object()) {
            Some(error) => Self::from_fields(None, error, || fallback.to_owned()),
            None => Self {
                status: None,
                r#type: None,
                code: None,
                param: None,
                message: fallback.to_owned(),
            },
        }
    }

    fn from_fields(status: Option<u16>, error: &Value, fallback: impl FnOnce() -> String) -> Self {
        let field = |name: &str| error.get(name).and_then(Value::as_str).map(str::to_owned);
        Self {
            status,
            r#type: field("type"),
            code: field("code"),
            param: field("param"),
            message: field("message").unwrap_or_else(fallback),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_field_of_rallys_error_body() {
        let error = ApiError::from_response(
            400,
            br#"{"error":{"type":"invalid_request_error","code":"invalid_field","param":"participants[1].id","message":"participants[1].id: appears twice in the roster."}}"#,
        );
        assert_eq!(
            error,
            ApiError {
                status: Some(400),
                r#type: Some("invalid_request_error".to_owned()),
                code: Some("invalid_field".to_owned()),
                param: Some("participants[1].id".to_owned()),
                message: "participants[1].id: appears twice in the roster.".to_owned(),
            }
        );
        assert_eq!(
            error.to_string(),
            "Rally answered 400 invalid_field: participants[1].id: appears twice in the roster."
        );
    }

    #[test]
    fn a_null_param_is_none() {
        let error = ApiError::from_response(
            401,
            br#"{"error":{"type":"authentication_error","code":"invalid_api_key","param":null,"message":"The API key is missing or not valid."}}"#,
        );
        assert_eq!(error.param, None);
        assert_eq!(error.code.as_deref(), Some("invalid_api_key"));
    }

    #[test]
    fn a_body_that_is_not_rallys_is_not_repeated() {
        let error = ApiError::from_response(502, b"<html>Bad gateway: upstream secret-host</html>");
        assert_eq!(error.message, "Rally answered 502 without an error body.");
        assert_eq!(error.code, None);
        assert_eq!(Error::from(error).status(), Some(502));
    }

    #[test]
    fn an_error_without_a_message_says_its_status() {
        let error = ApiError::from_response(500, br#"{"error":{"code":"internal_error"}}"#);
        assert_eq!(error.message, "Rally answered 500.");
        assert_eq!(error.code.as_deref(), Some("internal_error"));
    }

    #[test]
    fn a_streamed_error_has_no_status() {
        let body: Value = serde_json::from_str(
            r#"{"code":"upstream_error","message":"The upstream failed (502): busy"}"#,
        )
        .unwrap();
        let error = Error::from(ApiError::from_stream(Some(&body), "unused"));
        assert_eq!(error.status(), None);
        assert_eq!(error.code(), Some("upstream_error"));
        assert_eq!(
            error.to_string(),
            "Rally reported upstream_error: The upstream failed (502): busy"
        );
    }

    #[test]
    fn a_streamed_error_without_an_object_uses_the_fallback() {
        let error = ApiError::from_stream(
            Some(&Value::from("nope")),
            "Rally reported an error in the stream.",
        );
        assert_eq!(error.message, "Rally reported an error in the stream.");
    }
}
