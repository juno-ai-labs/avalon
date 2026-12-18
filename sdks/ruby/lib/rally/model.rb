# frozen_string_literal: true

require "json"

module Rally
  # An object Rally sent, read through methods for the fields it names and
  # through +[]+ for every field, so a field a newer server adds is kept, not
  # dropped. +to_h+ returns the wire shape, and a model passed back in a
  # request (an output item in the next +input+) is sent unchanged.
  #
  #   response.usage.cost          # a declared field, typed
  #   response[:service_tier]      # any field, as Rally sent it
  #   response.dig(:usage, :cost)  # any depth, by String or Symbol name
  #   case response
  #   in { usage: { cost: } } then ...
  #   end
  class Model
    class << self
      # Declares a reader for +name+. +type+ converts the raw value: a model
      # class, a one-element array (+[Item]+) for a list of them, or +nil+
      # to return the value as sent.
      def field(name, type = nil)
        key = name.to_s
        declared[key] = true
        define_method(name) do
          return @converted[key] if @converted.key?(key)

          @converted[key] = Model.convert(type, @data[key])
        end
      end

      # Whether +key+ (a String) is a declared field of this class or an
      # ancestor.
      def field?(key)
        declared.key?(key) || (superclass < Model && superclass.field?(key))
      end

      # A model of this class for a Hash; any other value unchanged.
      def coerce(value)
        value.is_a?(Hash) ? new(value) : value
      end

      # Converts +value+ by a field type (see +field+).
      def convert(type, value)
        case type
        when nil then value
        when Array then value.is_a?(Array) ? value.map { |entry| convert(type.first, entry) } : value
        else type.coerce(value)
        end
      end

      # A value as pattern matching reads it: a model as it is, a Hash with
      # Symbol keys, at every depth.
      def pattern(value)
        case value
        when Hash then value.to_h { |key, entry| [key.to_sym, pattern(entry)] }
        when Array then value.map { |entry| pattern(entry) }
        else value
        end
      end

      private

      def declared
        @declared ||= {}
      end
    end

    def initialize(data = {})
      @data = data.transform_keys(&:to_s)
      @converted = {}
    end

    # The field as Rally sent it, by String or Symbol name.
    def [](key)
      @data[key.to_s]
    end

    def key?(key)
      @data.key?(key.to_s)
    end

    # Reads a nested field, as +Hash#dig+ does, with each name a String or a
    # Symbol and each list index an Integer.
    def dig(key, *rest)
      [key, *rest].reduce(self) do |value, name|
        case value
        when nil then return nil
        when Model, Array then value[name]
        when Hash then value.fetch(name.to_s) { value[name] }
        else raise TypeError, "#{value.class} does not have #dig method"
        end
      end
    end

    # The wire shape, as a new Hash with String keys.
    def to_h
      Model.deep_dup(@data)
    end

    def to_json(*)
      @data.to_json(*)
    end

    # Pattern matching reads every field with Symbol keys, at every depth. A
    # declared field reads as its method does, so a nested model matches by
    # its fields or by its class.
    def deconstruct_keys(keys)
      names = keys ? keys.map(&:to_s).select { |name| @data.key?(name) } : @data.keys
      names.to_h do |name|
        [name.to_sym, Model.pattern(self.class.field?(name) ? public_send(name) : @data[name])]
      end
    end

    def ==(other)
      other.instance_of?(self.class) && other.wire == @data
    end
    alias eql? ==

    def hash
      [self.class, @data].hash
    end

    def inspect
      "#<#{self.class.name} #{@data.map { |key, value| "#{key}=#{value.inspect}" }.join(' ')}>"
    end
    alias to_s inspect

    # A deep copy of a JSON value.
    def self.deep_dup(value)
      case value
      when Hash then value.to_h { |key, entry| [key, deep_dup(entry)] }
      when Array then value.map { |entry| deep_dup(entry) }
      when String then value.dup
      else value
      end
    end

    protected

    # The fields as sent. Not +data+, which a model may declare as a field.
    def wire
      @data
    end
  end
end
