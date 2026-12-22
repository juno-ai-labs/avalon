# frozen_string_literal: true

module Rally
  # Decodes a +text/event-stream+ body fed in chunks of any size, by the
  # WHATWG rules: lines end in CRLF, LF or CR (a CRLF may be split across
  # two chunks), +data+ lines join with newlines, lines starting with a
  # colon are comments, and a block without +data+ is no event. The
  # standard drops an event the body ends inside; Rally ends every event
  # with a blank line, so +finish+ raises instead: such a body was cut off.
  class SSEDecoder
    # One decoded event. +event+ is the +event:+ field, or +nil+.
    Event = Data.define(:event, :data, :id)

    CR = 13
    LF = 10
    BOM = "\xEF\xBB\xBF".b.freeze

    def initialize
      @buffer = +"".b
      @event = nil
      @data = []
      @last_id = nil
      @skip_lf = false
      @started = false
    end

    # Decodes one chunk of bytes; returns the events it completed.
    def decode(chunk)
      @buffer << chunk.b
      strip_prefixes
      events = []
      position = 0
      while (index = @buffer.index(/[\r\n]/n, position))
        line = @buffer.byteslice(position, index - position)
        position = line_end(index)
        event = process(line.force_encoding(Encoding::UTF_8))
        events << event if event
      end
      @buffer = @buffer.byteslice(position..) || +"".b
      events
    end

    # Called once the body has ended. Raises +Rally::StreamError+ when it
    # ended inside an event: a partial line, or fields with no closing blank
    # line.
    def finish
      return if @buffer.empty? && @event.nil? && @data.empty?

      raise StreamError, "The stream ended in the middle of an event."
    end

    private

    # Drops a byte-order mark at the start of the stream, and the LF of a
    # CRLF whose CR ended the previous chunk.
    def strip_prefixes
      unless @started
        return if @buffer.bytesize < BOM.bytesize && BOM.start_with?(@buffer)

        @buffer = @buffer.byteslice(BOM.bytesize..) if @buffer.start_with?(BOM)
        @started = true
      end
      return unless @skip_lf && !@buffer.empty?

      @buffer = @buffer.byteslice(1..) if @buffer.getbyte(0) == LF
      @skip_lf = false
    end

    # Where the next line starts, given the index of a line's CR or LF.
    def line_end(index)
      return index + 1 unless @buffer.getbyte(index) == CR

      if index + 1 < @buffer.bytesize
        @buffer.getbyte(index + 1) == LF ? index + 2 : index + 1
      else
        @skip_lf = true
        index + 1
      end
    end

    def process(line)
      return dispatch if line.empty?
      return nil if line.start_with?(":")

      field, value = line.split(":", 2)
      value = value.nil? ? "" : value.delete_prefix(" ")
      case field
      when "event" then @event = value
      when "data" then @data << value
      when "id" then @last_id = value unless value.include?("\0")
      end
      nil
    end

    def dispatch
      event = @data.empty? ? nil : Event.new(event: @event, data: @data.join("\n"), id: @last_id)
      @event = nil
      @data = []
      event
    end
  end
end
