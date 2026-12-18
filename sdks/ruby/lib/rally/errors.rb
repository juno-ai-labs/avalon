# frozen_string_literal: true

require "json"

module Rally
  # Every failure the client raises. A failure Rally answered carries its
  # +status+, +type+, +code+ and +param+; one that never reached Rally (a
  # refused connection, a timeout) has a +nil+ status and keeps the runtime's
  # exception as +cause+.
  #
  # No message the client writes contains the API key or an MCP token.
  class Error < StandardError
    # The HTTP status, or +nil+ when the failure did not come from an answer.
    attr_reader :status
    # Rally's error type, such as +"invalid_request_error"+.
    attr_reader :type
    # Rally's error code, such as +"invalid_field"+. Branch on this.
    attr_reader :code
    # The path of the field Rally rejected, such as +"model"+ or
    # +"events[0].author"+, or +nil+.
    attr_reader :param

    def initialize(message = nil, status: nil, type: nil, code: nil, param: nil)
      super(message)
      @status = status
      @type = type
      @code = code
      @param = param
    end
  end

  # The client could not be made: no API key, no base URL, or a base URL
  # that is not an absolute http or https URL. Its +status+ is +nil+.
  class ConfigurationError < Error; end

  # Rally could not be reached, or the connection failed before an answer.
  class APIConnectionError < Error; end

  # A connect, read or write took longer than the client's +timeout+.
  class APITimeoutError < APIConnectionError; end

  # Rally answered with a status outside 2xx.
  class APIStatusError < Error
    # The error class for an answer's status.
    def self.for_status(status)
      STATUS_CLASSES.fetch(status) { status >= 500 ? InternalServerError : APIStatusError }
    end

    # Builds the error from a non-2xx answer's status and body. Only the
    # fields of Rally's error envelope are read; the body is never quoted.
    def self.from_response(status, body)
      envelope = parse_envelope(body)
      klass = for_status(status)
      return klass.new("Rally answered #{status} without an error body.", status: status) unless envelope

      klass.new(
        envelope["message"].is_a?(String) ? envelope["message"] : "Rally answered #{status}.",
        status: status, type: envelope["type"], code: envelope["code"], param: envelope["param"]
      )
    end

    def self.parse_envelope(body)
      parsed = JSON.parse(body.to_s)
      parsed["error"] if parsed.is_a?(Hash) && parsed["error"].is_a?(Hash)
    rescue JSON::ParserError
      nil
    end
    private_class_method :parse_envelope
  end

  class BadRequestError < APIStatusError; end
  class AuthenticationError < APIStatusError; end
  class PaymentRequiredError < APIStatusError; end
  class PermissionDeniedError < APIStatusError; end
  class NotFoundError < APIStatusError; end
  class ConflictError < APIStatusError; end
  class UnprocessableEntityError < APIStatusError; end
  class RateLimitError < APIStatusError; end
  class InternalServerError < APIStatusError; end

  APIStatusError::STATUS_CLASSES = {
    400 => BadRequestError,
    401 => AuthenticationError,
    402 => PaymentRequiredError,
    403 => PermissionDeniedError,
    404 => NotFoundError,
    409 => ConflictError,
    422 => UnprocessableEntityError,
    429 => RateLimitError
  }.freeze

  # A stream that Rally failed after accepting it: an +error+ event, a
  # +response.failed+ event, or a response stream that ended before its final
  # event. Its +status+ is +nil+, because the answer itself was a 200.
  class StreamError < Error; end
end
