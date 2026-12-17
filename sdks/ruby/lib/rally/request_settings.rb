# frozen_string_literal: true

module Rally
  # What one call runs with: +timeout+ and +retry_delay+ in seconds (or
  # +nil+), +max_retries+, and the headers sent with it. The client's
  # settings are built once; a call's +request_options:+ are merged over
  # them.
  #
  # @api private
  RequestSettings = Data.define(:timeout, :max_retries, :retry_delay, :headers) do
    # The keys +request_options:+ may set.
    self::OPTION_KEYS = %i[timeout max_retries retry_delay headers].freeze
    # How each option other than +headers+ is checked.
    self::CHECKS = { timeout: :check_timeout, max_retries: :check_retries, retry_delay: :check_retry_delay }.freeze

    # The client's settings, checked. Retries default to none.
    def self.build(timeout:, max_retries:, retry_delay:, headers:)
      new(timeout: check_timeout(timeout), max_retries: check_retries(max_retries) || 0,
          retry_delay: check_retry_delay(retry_delay), headers: headers.transform_keys(&:to_s).freeze)
    end

    def self.check_timeout(value)
      return nil if value.nil?
      raise ArgumentError, "timeout: must be a positive number of seconds, or nil." unless value.is_a?(Numeric) && value.positive?

      value
    end

    def self.check_retries(value)
      return nil if value.nil?
      raise ArgumentError, "max_retries: must be a whole number of zero or more, or nil." unless value.is_a?(Integer) && value >= 0

      value
    end

    # +{initial:, max:}+ in seconds, each zero or more; a +max+ below
    # +initial+ is raised to it.
    def self.check_retry_delay(value)
      return nil if value.nil?

      delay = value.is_a?(Hash) ? value.transform_keys(&:to_sym) : {}
      initial = delay[:initial]
      max = delay[:max]
      unless delay.keys.sort == %i[initial max] && [initial, max].all? { |n| n.is_a?(Numeric) && !n.negative? }
        raise ArgumentError, "retry_delay: must be { initial:, max: } in seconds, each zero or more, or nil."
      end

      { initial: initial, max: [max, initial].max }.freeze
    end

    # The wait in seconds before retry number +retry_index+ (0 for the first)
    # when Rally named none: a random share (+random.rand+, in [0, 1)) of
    # +initial+ doubled +retry_index+ times, never past +max+. Zero without a
    # delay.
    def self.backoff(retry_index, delay, random)
      return 0 if delay.nil? || !delay[:initial].positive?

      ceiling = [delay[:initial] * (2.0**retry_index), delay[:max]].min
      random.rand * ceiling
    end

    # These settings with a call's +request_options:+ (a Hash, or +nil+) in
    # their place. A +nil+ option keeps the client's setting; +headers+ add
    # to the client's.
    def merge(options)
      options = check_options(options)
      changes = options.slice(*self.class::CHECKS.keys).compact.to_h do |key, value|
        [key, self.class.public_send(self.class::CHECKS[key], value)]
      end
      changes[:headers] = headers.merge(options[:headers].transform_keys(&:to_s)).freeze if options[:headers]
      with(**changes)
    end

    private

    def check_options(options)
      return {} if options.nil?
      raise ArgumentError, "request_options: must be a Hash, or nil." unless options.is_a?(Hash)

      options = options.transform_keys(&:to_sym)
      unknown = options.keys - self.class::OPTION_KEYS
      unless unknown.empty?
        raise ArgumentError, "Unknown request option #{unknown.first.inspect}; the options are #{self.class::OPTION_KEYS.join(', ')}."
      end
      raise ArgumentError, "request_options: headers must be a Hash." unless options[:headers].nil? || options[:headers].is_a?(Hash)

      options
    end
  end
end
