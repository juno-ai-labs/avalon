//! The client: configuration, URLs, and sending a call with the retries,
//! backoff, timeout and headers the caller set.

use std::collections::hash_map::RandomState;
use std::fmt;
use std::hash::{BuildHasher, Hasher};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use bytes::Bytes;
use reqwest::header::{
    ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, RETRY_AFTER,
    USER_AGENT,
};
use reqwest::{Method, StatusCode, Url};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::error::{ApiError, Error};
use crate::responses::Responses;
use crate::sessions::Sessions;

const API_KEY_ENV: &str = "RALLY_API_KEY";
const BASE_URL_ENV: &str = "RALLY_BASE_URL";
const USER_AGENT_VALUE: &str = concat!("rally-sdk-rust/", env!("CARGO_PKG_VERSION"));

/// The Rally client. Cheap to clone: clones share one connection pool.
///
/// ```no_run
/// # async fn run() -> Result<(), rally::Error> {
/// use rally::types::CreateResponseRequest;
///
/// let client = rally::Client::builder().base_url("https://rally.example.com").api_key("rk_...").build()?;
/// let response = client.responses().create(&CreateResponseRequest::new("openai/gpt-5-mini", "Hello")).await?;
/// println!("{}", response.output_text());
/// # Ok(())
/// # }
/// ```
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

struct Inner {
    http: reqwest::Client,
    base_url: Url,
    authorization: HeaderValue,
    headers: HeaderMap,
    max_retries: Option<u32>,
    retry_delay: Option<RetryDelay>,
    timeout: Option<Duration>,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Client")
            .field("base_url", &self.inner.base_url.as_str())
            .field("api_key", &crate::types::Redacted)
            .field("headers", &HeaderNames(&self.inner.headers))
            .field("max_retries", &self.inner.max_retries)
            .field("retry_delay", &self.inner.retry_delay)
            .field("timeout", &self.inner.timeout)
            .finish()
    }
}

/// The wait before a retry Rally gave no `Retry-After` for: a random
/// duration up to a ceiling that starts at `initial` and doubles with each
/// retry, never past `max`, so clients retrying an overloaded server spread
/// out instead of arriving together. A `max` below `initial` is raised to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct RetryDelay {
    initial: Duration,
    max: Duration,
}

impl RetryDelay {
    fn new(initial: Duration, max: Duration) -> Self {
        Self {
            initial,
            max: max.max(initial),
        }
    }
}

/// Shows a header map's names and never its values, which may be secrets.
struct HeaderNames<'a>(&'a HeaderMap);

impl fmt::Debug for HeaderNames<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.0.keys()).finish()
    }
}

/// Configures a [`Client`]. Anything not set here is read from the
/// environment where it can be, and otherwise left unset.
#[derive(Default)]
pub struct ClientBuilder {
    api_key: Option<String>,
    base_url: Option<String>,
    headers: HeaderMap,
    max_retries: Option<u32>,
    retry_delay: Option<RetryDelay>,
    timeout: Option<Duration>,
    http: Option<reqwest::Client>,
}

impl fmt::Debug for ClientBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ClientBuilder")
            .field(
                "api_key",
                &self.api_key.as_ref().map(|_| crate::types::Redacted),
            )
            .field("base_url", &self.base_url)
            .field("headers", &HeaderNames(&self.headers))
            .field("max_retries", &self.max_retries)
            .field("retry_delay", &self.retry_delay)
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// Options for the calls of one [`Client::with_options`] client. Each one set
/// here overrides the client's option of the same name; headers are added to
/// the client's, replacing any of the same name.
///
/// ```no_run
/// # async fn run(client: rally::Client) -> Result<(), rally::Error> {
/// use std::time::Duration;
/// use rally::RequestOptions;
/// use rally::reqwest::header::{HeaderName, HeaderValue};
/// use rally::types::CreateResponseRequest;
///
/// let options = RequestOptions::new()
///     .timeout(Duration::from_secs(30))
///     .header(HeaderName::from_static("x-request-tag"), HeaderValue::from_static("nightly"));
/// let request = CreateResponseRequest::new("openai/gpt-5-mini", "Hello");
/// let response = client.with_options(options).responses().create(&request).await?;
/// # Ok(())
/// # }
/// ```
#[derive(Clone, Default)]
pub struct RequestOptions {
    headers: HeaderMap,
    max_retries: Option<u32>,
    retry_delay: Option<RetryDelay>,
    timeout: Option<Duration>,
}

impl fmt::Debug for RequestOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RequestOptions")
            .field("headers", &HeaderNames(&self.headers))
            .field("max_retries", &self.max_retries)
            .field("retry_delay", &self.retry_delay)
            .field("timeout", &self.timeout)
            .finish()
    }
}

impl RequestOptions {
    /// No options: every call is sent as the client would send it.
    pub fn new() -> Self {
        Self::default()
    }

    /// A header to send, replacing a client header of the same name, the
    /// ones this library sets included.
    pub fn header(mut self, name: HeaderName, value: HeaderValue) -> Self {
        self.headers.insert(name, value);
        self
    }

    /// Headers to send, each replacing a client header of the same name, the
    /// ones this library sets included.
    pub fn headers(mut self, headers: HeaderMap) -> Self {
        extend_replacing(&mut self.headers, headers);
        self
    }

    /// Overrides [`ClientBuilder::max_retries`].
    pub fn max_retries(mut self, max_retries: u32) -> Self {
        self.max_retries = Some(max_retries);
        self
    }

    /// Overrides [`ClientBuilder::retry_delay`].
    pub fn retry_delay(mut self, initial: Duration, max: Duration) -> Self {
        self.retry_delay = Some(RetryDelay::new(initial, max));
        self
    }

    /// Overrides [`ClientBuilder::timeout`].
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }
}

/// Adds `from` to `to`; a name in `from` replaces every value `to` had for it.
fn extend_replacing(to: &mut HeaderMap, from: HeaderMap) {
    let mut name = None;
    for (next, value) in from {
        // `HeaderMap`'s iterator names a header once, before its first value.
        if let Some(next) = next {
            to.remove(&next);
            name = Some(next);
        }
        if let Some(name) = &name {
            to.append(name.clone(), value);
        }
    }
}

impl ClientBuilder {
    /// The API key. Default: the `RALLY_API_KEY` environment variable.
    pub fn api_key(mut self, api_key: impl Into<String>) -> Self {
        self.api_key = Some(api_key.into());
        self
    }

    /// Where the Rally server is, such as `https://rally.example.com`, without
    /// `/v1`. It may carry a path prefix. Default: the `RALLY_BASE_URL`
    /// environment variable. There is no built-in default, because Rally is
    /// self-hosted first.
    pub fn base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = Some(base_url.into());
        self
    }

    /// How many times to try a call again after a connection failure, a
    /// timeout, or a 408, 429 or 5xx answer. Each retry waits as long as the
    /// answer's `Retry-After` header asks, in seconds or as an HTTP date,
    /// else as [`ClientBuilder::retry_delay`] sets. No default: one attempt.
    /// A stream is retried only until its headers arrive.
    ///
    /// With retries on, each session event posted without an `id` gets one,
    /// so the server stores a retried post once. A stateless response or a
    /// session create that is retried may run twice.
    pub fn max_retries(mut self, max_retries: u32) -> Self {
        self.max_retries = Some(max_retries);
        self
    }

    /// The wait before a retry Rally gave no `Retry-After` for: a random
    /// duration up to `initial`, the ceiling doubling with each retry but
    /// never past `max`, so clients retrying an overloaded server spread out
    /// instead of arriving together. A `max` below `initial` is raised to it.
    /// No default: without it, such a retry is sent at once. Needs a Tokio
    /// runtime with time enabled.
    pub fn retry_delay(mut self, initial: Duration, max: Duration) -> Self {
        self.retry_delay = Some(RetryDelay::new(initial, max));
        self
    }

    /// Headers sent with every call. Each replaces a header of the same name
    /// this library sets, `Authorization` and `User-Agent` included. A value
    /// may be a secret: debug output shows only the names.
    pub fn default_headers(mut self, headers: HeaderMap) -> Self {
        extend_replacing(&mut self.headers, headers);
        self
    }

    /// How long to wait for each attempt: for the whole body of a JSON
    /// answer, and for the headers of a stream. No default: a call waits as
    /// long as the platform does. Needs a Tokio runtime with time enabled.
    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    /// The HTTP client to send with, for proxies, custom roots or connection
    /// settings. Default: a `reqwest::Client` with the library's defaults.
    /// Build it with `rally::reqwest::Client::builder()` so its version
    /// matches this crate's.
    pub fn http_client(mut self, http: reqwest::Client) -> Self {
        self.http = Some(http);
        self
    }

    /// Builds the client.
    ///
    /// # Errors
    ///
    /// [`Error::Config`] when there is no base URL or API key, from the
    /// builder or the environment, or when either cannot be used.
    pub fn build(self) -> Result<Client, Error> {
        self.build_with_env(|name| std::env::var(name).ok())
    }

    fn build_with_env(self, env: impl Fn(&str) -> Option<String>) -> Result<Client, Error> {
        let read = |name: &str| {
            env(name)
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let base_url = self.base_url.or_else(|| read(BASE_URL_ENV)).ok_or_else(|| {
            Error::Config(format!("No Rally base URL. Set one with `ClientBuilder::base_url`, or set the {BASE_URL_ENV} environment variable."))
        })?;
        let api_key = self.api_key.or_else(|| read(API_KEY_ENV)).ok_or_else(|| {
            Error::Config(format!("No Rally API key. Set one with `ClientBuilder::api_key`, or set the {API_KEY_ENV} environment variable."))
        })?;
        let mut base_url = Url::parse(&base_url)
            .map_err(|error| Error::Config(format!("The Rally base URL is not a URL: {error}.")))?;
        if !matches!(base_url.scheme(), "http" | "https") || base_url.cannot_be_a_base() {
            return Err(Error::Config(
                "The Rally base URL must be an http or https URL.".to_owned(),
            ));
        }
        base_url.set_query(None);
        base_url.set_fragment(None);
        let mut authorization =
            HeaderValue::try_from(format!("Bearer {api_key}")).map_err(|_| {
                Error::Config(
                    "The Rally API key holds characters that cannot be sent in a header."
                        .to_owned(),
                )
            })?;
        authorization.set_sensitive(true);
        let http = match self.http {
            Some(http) => http,
            None => reqwest::Client::builder().build().map_err(|error| {
                Error::Config(format!("The HTTP client could not be built: {error}."))
            })?,
        };
        Ok(Client {
            inner: Arc::new(Inner {
                http,
                base_url,
                authorization,
                headers: self.headers,
                max_retries: self.max_retries,
                retry_delay: self.retry_delay,
                timeout: self.timeout,
            }),
        })
    }
}

/// What one attempt ended with, when it did not succeed.
struct Failure {
    error: Error,
    /// Whether another attempt may succeed.
    retryable: bool,
    /// How long the server asked to wait first; `None` when it did not say.
    wait: Option<Duration>,
}

impl Failure {
    fn new(error: Error, retryable: bool) -> Box<Self> {
        Box::new(Self {
            error,
            retryable,
            wait: None,
        })
    }
}

/// What a successful attempt returns.
enum Answer {
    Body(Bytes),
    Stream(reqwest::Response),
}

impl Client {
    /// A client configured from the `RALLY_BASE_URL` and `RALLY_API_KEY`
    /// environment variables. To set either in code, use [`Client::builder`].
    ///
    /// # Errors
    ///
    /// [`Error::Config`] when either is unset or cannot be used.
    pub fn from_env() -> Result<Self, Error> {
        Self::builder().build()
    }

    /// A client configured from `RALLY_BASE_URL` and `RALLY_API_KEY`.
    ///
    /// # Errors
    ///
    /// [`Error::Config`] when either is unset or cannot be used.
    #[deprecated(
        since = "1.1.0",
        note = "use `Client::from_env`, which says where the settings come from"
    )]
    pub fn new() -> Result<Self, Error> {
        Self::from_env()
    }

    /// Configures a client.
    pub fn builder() -> ClientBuilder {
        ClientBuilder::default()
    }

    /// The base URL calls are sent under.
    pub fn base_url(&self) -> &str {
        self.inner.base_url.as_str()
    }

    /// A client whose calls use `options` over this client's own, sharing its
    /// connection pool. For one call:
    /// `client.with_options(options).responses().create(&request)`.
    pub fn with_options(&self, options: RequestOptions) -> Client {
        let inner = &self.inner;
        let mut headers = inner.headers.clone();
        extend_replacing(&mut headers, options.headers);
        Client {
            inner: Arc::new(Inner {
                http: inner.http.clone(),
                base_url: inner.base_url.clone(),
                authorization: inner.authorization.clone(),
                headers,
                max_retries: options.max_retries.or(inner.max_retries),
                retry_delay: options.retry_delay.or(inner.retry_delay),
                timeout: options.timeout.or(inner.timeout),
            }),
        }
    }

    /// The stateless shape: `/v1/responses`.
    pub fn responses(&self) -> Responses<'_> {
        Responses::new(self)
    }

    /// The stateful shape: `/v1/sessions`.
    pub fn sessions(&self) -> Sessions<'_> {
        Sessions::new(self)
    }

    pub(crate) fn retries_enabled(&self) -> bool {
        self.inner.max_retries.unwrap_or(0) > 0
    }

    /// The URL of a route: the base URL, then each part as one path segment,
    /// encoded, then the query.
    pub(crate) fn url(&self, parts: &[&str], query: &[(&str, u64)]) -> Url {
        let mut url = self.inner.base_url.clone();
        if let Ok(mut path) = url.path_segments_mut() {
            path.pop_if_empty().extend(parts);
        }
        if !query.is_empty() {
            url.query_pairs_mut()
                .extend_pairs(query.iter().map(|(name, value)| (*name, value.to_string())));
        }
        url
    }

    pub(crate) async fn json<B, T>(
        &self,
        method: Method,
        url: Url,
        body: Option<&B>,
    ) -> Result<T, Error>
    where
        B: Serialize + ?Sized,
        T: DeserializeOwned,
    {
        let body = body.map(encode).transpose()?;
        match self.send(method, url, body, false).await? {
            Answer::Body(bytes) => serde_json::from_slice(&bytes).map_err(Error::Decode),
            Answer::Stream(_) => unreachable!("a JSON call reads its body"),
        }
    }

    pub(crate) async fn stream(&self, url: Url, body: Bytes) -> Result<reqwest::Response, Error> {
        match self.send(Method::POST, url, Some(body), true).await? {
            Answer::Stream(response) => Ok(response),
            Answer::Body(_) => unreachable!("a stream call does not read its body"),
        }
    }

    async fn send(
        &self,
        method: Method,
        url: Url,
        body: Option<Bytes>,
        stream: bool,
    ) -> Result<Answer, Error> {
        let retries = self.inner.max_retries.unwrap_or(0);
        let mut attempt = 0;
        loop {
            let outcome = match self.inner.timeout {
                Some(timeout) => tokio::time::timeout(
                    timeout,
                    self.attempt(method.clone(), url.clone(), body.clone(), stream),
                )
                .await
                .unwrap_or_else(|_| Err(Failure::new(Error::Timeout(timeout), true))),
                None => {
                    self.attempt(method.clone(), url.clone(), body.clone(), stream)
                        .await
                }
            };
            match outcome {
                Ok(answer) => return Ok(answer),
                Err(failure) if failure.retryable && attempt < retries => {
                    let wait = failure
                        .wait
                        .unwrap_or_else(|| backoff(attempt, self.inner.retry_delay, jitter()));
                    attempt += 1;
                    if !wait.is_zero() {
                        tokio::time::sleep(wait).await;
                    }
                }
                Err(failure) => return Err(failure.error),
            }
        }
    }

    async fn attempt(
        &self,
        method: Method,
        url: Url,
        body: Option<Bytes>,
        stream: bool,
    ) -> Result<Answer, Box<Failure>> {
        let connection = |error| Failure::new(Error::Connection(error), true);
        let mut request = self
            .inner
            .http
            .request(method, url)
            .header(AUTHORIZATION, self.inner.authorization.clone())
            .header(USER_AGENT, USER_AGENT_VALUE)
            .header(
                ACCEPT,
                if stream {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            );
        if let Some(body) = body {
            request = request.header(CONTENT_TYPE, "application/json").body(body);
        }
        if !self.inner.headers.is_empty() {
            // Replaces a header of the same name set above.
            request = request.headers(self.inner.headers.clone());
        }
        let response = request.send().await.map_err(connection)?;
        let status = response.status();
        if !status.is_success() {
            let wait = retry_after(response.headers(), SystemTime::now());
            let bytes = response.bytes().await.map_err(connection)?;
            return Err(Box::new(Failure {
                error: ApiError::from_response(status.as_u16(), &bytes).into(),
                retryable: retryable(status),
                wait,
            }));
        }
        if stream {
            // A session stream has no final event, so a 2xx that is not an
            // event stream (a proxy that dropped `Accept`, a wrong base URL)
            // would otherwise read as a turn with no events and no error.
            return match not_an_event_stream(status, response.headers()) {
                Some(error) => Err(Failure::new(error.into(), false)),
                None => Ok(Answer::Stream(response)),
            };
        }
        response.bytes().await.map(Answer::Body).map_err(connection)
    }
}

fn encode<B: Serialize + ?Sized>(body: &B) -> Result<Bytes, Error> {
    serde_json::to_vec(body).map(Bytes::from).map_err(|error| {
        Error::InvalidArgument(format!(
            "The request could not be encoded as JSON: {error}."
        ))
    })
}

/// The error for a 2xx stream answer whose media type is not
/// `text/event-stream`; `None` when it is one. Only the media type is
/// repeated, not its parameters.
fn not_an_event_stream(status: StatusCode, headers: &HeaderMap) -> Option<ApiError> {
    let media_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    if media_type.as_deref() == Some("text/event-stream") {
        return None;
    }
    let what = media_type.unwrap_or_else(|| "no content type".to_owned());
    Some(ApiError::not_an_event_stream(status.as_u16(), &what))
}

fn retryable(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::REQUEST_TIMEOUT | StatusCode::TOO_MANY_REQUESTS
    ) || status.is_server_error()
}

/// The wait a `Retry-After` header asks for, as a number of seconds or an
/// HTTP date, counted from `now`. A time already past asks for none. `None`
/// when there is no header or it cannot be read.
fn retry_after(headers: &HeaderMap, now: SystemTime) -> Option<Duration> {
    let value = headers.get(RETRY_AFTER)?.to_str().ok()?.trim();
    if let Some(seconds) = value
        .parse::<f64>()
        .ok()
        .filter(|seconds| seconds.is_finite())
    {
        return Duration::try_from_secs_f64(seconds.max(0.0)).ok();
    }
    let date = httpdate::parse_http_date(value).ok()?;
    Some(date.duration_since(now).unwrap_or(Duration::ZERO))
}

/// The wait before retry number `retry` (0 for the first) when Rally named
/// none: `random`, a number in `[0, 1)`, times a ceiling of `initial` doubled
/// `retry` times and capped at `max`. Zero without a retry delay.
fn backoff(retry: u32, delay: Option<RetryDelay>, random: f64) -> Duration {
    let Some(delay) = delay else {
        return Duration::ZERO;
    };
    let ceiling = delay
        .initial
        .saturating_mul(2u32.saturating_pow(retry))
        .min(delay.max);
    ceiling.mul_f64(random)
}

/// A random number in `[0, 1)` for backoff jitter, from the process's random
/// hash keys, which differ for each `RandomState`.
fn jitter() -> f64 {
    let bits = RandomState::new().build_hasher().finish() >> 11;
    bits as f64 / (1u64 << 53) as f64
}

/// Checks that an id can be one URL path segment. `""`, `"."` and `".."`
/// cannot: a URL drops or resolves them, so the call would reach another route.
pub(crate) fn path_id<'a>(name: &str, id: &'a str) -> Result<&'a str, Error> {
    if matches!(id, "" | "." | "..") {
        return Err(Error::InvalidArgument(format!(
            "{name}: an empty, \".\" or \"..\" id cannot be sent in a URL path."
        )));
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[test]
    fn without_a_base_url_the_error_names_both_ways_to_set_it() {
        let error = Client::builder()
            .api_key("rk_test")
            .build_with_env(env(&[]))
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            "No Rally base URL. Set one with `ClientBuilder::base_url`, or set the RALLY_BASE_URL environment variable."
        );
    }

    #[test]
    fn without_an_api_key_the_error_names_both_ways_to_set_it() {
        let error = Client::builder()
            .base_url("https://rally.example.com")
            .build_with_env(env(&[]))
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            "No Rally API key. Set one with `ClientBuilder::api_key`, or set the RALLY_API_KEY environment variable."
        );
    }

    #[test]
    fn reads_the_environment_when_the_builder_sets_nothing() {
        let client = Client::builder()
            .build_with_env(env(&[
                ("RALLY_BASE_URL", " https://env.example.com/rally "),
                ("RALLY_API_KEY", "rk_env"),
            ]))
            .unwrap();
        assert_eq!(client.base_url(), "https://env.example.com/rally");
    }

    #[test]
    fn the_builder_wins_over_the_environment() {
        let client = Client::builder()
            .base_url("https://builder.example.com")
            .build_with_env(env(&[
                ("RALLY_BASE_URL", "https://env.example.com"),
                ("RALLY_API_KEY", "rk_env"),
            ]))
            .unwrap();
        assert_eq!(client.base_url(), "https://builder.example.com/");
    }

    #[test]
    fn an_empty_environment_variable_is_unset() {
        let error = Client::builder()
            .base_url("https://rally.example.com")
            .build_with_env(env(&[("RALLY_API_KEY", "  ")]))
            .unwrap_err();
        assert!(matches!(error, Error::Config(_)));
    }

    #[test]
    fn a_base_url_that_is_not_http_is_refused() {
        let error = Client::builder()
            .base_url("ftp://rally.example.com")
            .api_key("k")
            .build_with_env(env(&[]))
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            "The Rally base URL must be an http or https URL."
        );
    }

    #[test]
    fn an_api_key_that_cannot_be_a_header_is_refused_without_repeating_it() {
        let error = Client::builder()
            .base_url("https://rally.example.com")
            .api_key("rk_secret\nvalue")
            .build_with_env(env(&[]))
            .unwrap_err();
        assert_eq!(
            error.to_string(),
            "The Rally API key holds characters that cannot be sent in a header."
        );
    }

    #[test]
    fn debug_output_never_shows_the_api_key() {
        let builder = Client::builder()
            .base_url("https://rally.example.com")
            .api_key("rk_live_secret");
        assert!(!format!("{builder:?}").contains("rk_live_secret"));
        let client = builder.build_with_env(env(&[])).unwrap();
        let shown = format!("{client:?}");
        assert!(!shown.contains("rk_live_secret"), "{shown}");
        assert_eq!(
            shown,
            "Client { base_url: \"https://rally.example.com/\", api_key: [redacted], headers: [], max_retries: None, retry_delay: None, timeout: None }"
        );
    }

    #[test]
    fn debug_output_names_headers_and_never_shows_their_values() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-proxy-token",
            HeaderValue::from_static("proxy_secret_value"),
        );
        let builder = Client::builder()
            .base_url("https://rally.example.com")
            .api_key("k")
            .default_headers(headers.clone());
        let shown = format!("{builder:?}");
        assert!(!shown.contains("proxy_secret_value"), "{shown}");
        let client = builder.build_with_env(env(&[])).unwrap();
        let options = RequestOptions::new().headers(headers);
        assert_eq!(
            format!("{options:?}"),
            "RequestOptions { headers: [\"x-proxy-token\"], max_retries: None, retry_delay: None, timeout: None }"
        );
        let shown = format!("{:?}", client.with_options(options));
        assert!(!shown.contains("proxy_secret_value"), "{shown}");
        assert!(shown.contains("headers: [\"x-proxy-token\"]"), "{shown}");
    }

    #[test]
    fn options_override_the_clients_and_add_to_its_headers() {
        let mut defaults = HeaderMap::new();
        defaults.insert("x-team", HeaderValue::from_static("a"));
        defaults.append("x-tag", HeaderValue::from_static("one"));
        defaults.append("x-tag", HeaderValue::from_static("two"));
        let client = Client::builder()
            .base_url("https://rally.example.com")
            .api_key("k")
            .default_headers(defaults)
            .max_retries(1)
            .timeout(Duration::from_secs(9))
            .build_with_env(env(&[]))
            .unwrap();
        let derived = client.with_options(
            RequestOptions::new()
                .max_retries(3)
                .retry_delay(Duration::from_secs(2), Duration::from_secs(1))
                .header(
                    HeaderName::from_static("x-tag"),
                    HeaderValue::from_static("three"),
                ),
        );
        let inner = &derived.inner;
        assert_eq!(inner.max_retries, Some(3));
        assert_eq!(inner.timeout, Some(Duration::from_secs(9)));
        assert_eq!(
            inner.retry_delay,
            Some(RetryDelay {
                initial: Duration::from_secs(2),
                max: Duration::from_secs(2)
            })
        );
        let tags: Vec<&HeaderValue> = inner.headers.get_all("x-tag").iter().collect();
        assert_eq!(tags, [&HeaderValue::from_static("three")]);
        assert_eq!(inner.headers["x-team"], "a");
        assert_eq!(
            client.inner.max_retries,
            Some(1),
            "the original is unchanged"
        );
        assert_eq!(client.inner.headers.get_all("x-tag").iter().count(), 2);
    }

    fn client(base_url: &str) -> Client {
        Client::builder()
            .base_url(base_url)
            .api_key("k")
            .build_with_env(env(&[]))
            .unwrap()
    }

    #[test]
    fn builds_route_urls_under_the_base_url() {
        assert_eq!(
            client("https://rally.example.com")
                .url(&["v1", "responses"], &[])
                .as_str(),
            "https://rally.example.com/v1/responses"
        );
        assert_eq!(
            client("https://rally.example.com/")
                .url(&["v1", "sessions"], &[])
                .as_str(),
            "https://rally.example.com/v1/sessions"
        );
    }

    #[test]
    fn keeps_a_base_url_path_prefix_and_drops_its_query() {
        let url = client("https://example.com/api/rally/?x=1#top")
            .url(&["v1", "sessions", "sess_1"], &[]);
        assert_eq!(
            url.as_str(),
            "https://example.com/api/rally/v1/sessions/sess_1"
        );
    }

    #[test]
    fn encodes_each_id_as_one_path_segment() {
        let url = client("https://rally.example.com")
            .url(&["v1", "sessions", "s/1 ?#", "participants", "p%2F"], &[]);
        assert_eq!(
            url.as_str(),
            "https://rally.example.com/v1/sessions/s%2F1%20%3F%23/participants/p%252F"
        );
    }

    #[test]
    fn adds_the_query_after_the_path() {
        let url = client("https://rally.example.com").url(
            &["v1", "sessions", "sess_1", "events"],
            &[("after", 12), ("limit", 3)],
        );
        assert_eq!(
            url.as_str(),
            "https://rally.example.com/v1/sessions/sess_1/events?after=12&limit=3"
        );
    }

    #[test]
    fn refuses_ids_a_url_would_drop_or_resolve() {
        for id in ["", ".", ".."] {
            let error = path_id("session_id", id).unwrap_err();
            assert_eq!(
                error.to_string(),
                "session_id: an empty, \".\" or \"..\" id cannot be sent in a URL path."
            );
        }
        assert_eq!(path_id("session_id", "...").unwrap(), "...");
    }

    #[test]
    fn retries_408_429_and_5xx_only() {
        let retried: Vec<u16> = [400, 401, 404, 408, 409, 422, 429, 500, 502, 503]
            .into_iter()
            .filter(|code| retryable(StatusCode::from_u16(*code).unwrap()))
            .collect();
        assert_eq!(retried, [408, 429, 500, 502, 503]);
    }

    #[test]
    fn reads_retry_after_in_seconds_or_as_an_http_date() {
        // Wed, 21 Oct 2015 07:28:00 GMT
        let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_445_412_480);
        let wait = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(RETRY_AFTER, HeaderValue::from_static(value));
            retry_after(&headers, now)
        };
        assert_eq!(wait("2"), Some(Duration::from_secs(2)));
        assert_eq!(wait(" 0.5 "), Some(Duration::from_millis(500)));
        assert_eq!(wait("-1"), Some(Duration::ZERO));
        assert_eq!(
            wait("Wed, 21 Oct 2015 07:28:30 GMT"),
            Some(Duration::from_secs(30))
        );
        assert_eq!(
            wait("Wednesday, 21-Oct-15 07:29:00 GMT"),
            Some(Duration::from_secs(60))
        );
        assert_eq!(
            wait("Wed Oct 21 07:28:05 2015"),
            Some(Duration::from_secs(5))
        );
        assert_eq!(wait("Wed, 21 Oct 2015 07:00:00 GMT"), Some(Duration::ZERO));
        assert_eq!(wait("soon"), None);
        assert_eq!(wait("NaN"), None);
        assert_eq!(wait(""), None);
        assert_eq!(retry_after(&HeaderMap::new(), now), None);
    }

    #[test]
    fn backoff_is_a_share_of_a_doubling_ceiling_capped_at_its_max() {
        let delay = Some(RetryDelay::new(
            Duration::from_millis(100),
            Duration::from_millis(350),
        ));
        let ceilings: Vec<Duration> = (0..4).map(|retry| backoff(retry, delay, 1.0)).collect();
        assert_eq!(ceilings, [100, 200, 350, 350].map(Duration::from_millis));
        assert_eq!(backoff(1, delay, 0.5), Duration::from_millis(100));
        assert_eq!(backoff(0, delay, 0.0), Duration::ZERO);
        assert_eq!(backoff(40, delay, 1.0), Duration::from_millis(350));
        assert_eq!(backoff(3, None, 0.9), Duration::ZERO);
    }

    #[test]
    fn jitter_is_in_the_unit_interval_and_varies() {
        let draws: Vec<f64> = (0..100).map(|_| jitter()).collect();
        assert!(draws.iter().all(|draw| (0.0..1.0).contains(draw)));
        assert!(draws.windows(2).any(|pair| pair[0] != pair[1]));
    }

    #[test]
    fn an_event_stream_media_type_is_accepted_with_parameters_and_any_case() {
        let headers = |value: &'static str| {
            let mut headers = HeaderMap::new();
            headers.insert(CONTENT_TYPE, HeaderValue::from_static(value));
            headers
        };
        assert_eq!(
            not_an_event_stream(StatusCode::OK, &headers("text/event-stream")),
            None
        );
        assert_eq!(
            not_an_event_stream(StatusCode::OK, &headers("Text/Event-Stream; charset=utf-8")),
            None
        );
    }

    #[test]
    fn a_stream_answer_that_is_not_an_event_stream_names_its_media_type() {
        let mut headers = HeaderMap::new();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json; charset=utf-8"),
        );
        assert_eq!(
            not_an_event_stream(StatusCode::OK, &headers)
                .unwrap()
                .to_string(),
            "Rally answered 200: the answer was application/json instead of an event stream."
        );
        assert_eq!(
            not_an_event_stream(StatusCode::ACCEPTED, &HeaderMap::new())
                .unwrap()
                .to_string(),
            "Rally answered 202: the answer was no content type instead of an event stream."
        );
    }
}
