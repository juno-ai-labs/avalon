# frozen_string_literal: true

require "test_helper"

class ErrorDecodingTest < Minitest::Test
  INVALID_AUTHOR = JSON.generate(
    error: { type: "invalid_request_error", code: "invalid_field", param: "events[0].author",
             message: "events[0].author: is not a participant of this session." }
  )

  def test_reads_every_field_of_rallys_error_envelope
    error = Rally::APIStatusError.from_response(400, INVALID_AUTHOR)

    assert_instance_of Rally::BadRequestError, error
    assert_equal [400, "invalid_request_error", "invalid_field", "events[0].author"], [error.status, error.type, error.code, error.param]
    assert_equal "events[0].author: is not a participant of this session.", error.message
  end

  def test_picks_the_class_by_status
    classes = [401, 402, 403, 404, 409, 422, 429, 500, 502, 418].map { |status| Rally::APIStatusError.for_status(status) }

    assert_equal [
      Rally::AuthenticationError, Rally::PaymentRequiredError, Rally::PermissionDeniedError, Rally::NotFoundError,
      Rally::ConflictError, Rally::UnprocessableEntityError, Rally::RateLimitError, Rally::InternalServerError,
      Rally::InternalServerError, Rally::APIStatusError
    ], classes
  end

  def test_every_error_is_a_rally_error
    assert_operator Rally::AuthenticationError, :<, Rally::Error
    assert_operator Rally::APITimeoutError, :<, Rally::APIConnectionError
    assert_operator Rally::StreamError, :<, Rally::Error
  end

  def test_a_body_that_is_not_an_envelope_is_named_by_status_and_never_quoted
    error = Rally::APIStatusError.from_response(502, "<html>upstream proxy said rk_live_secret</html>")

    assert_instance_of Rally::InternalServerError, error
    assert_equal "Rally answered 502 without an error body.", error.message
    assert_nil error.code
    assert_nil error.param
  end

  def test_a_null_param_stays_nil
    body = JSON.generate(error: { type: "authentication_error", code: "invalid_api_key", param: nil, message: "m" })
    error = Rally::APIStatusError.from_response(401, body)

    assert_nil error.param
    assert_equal "invalid_api_key", error.code
  end
end
