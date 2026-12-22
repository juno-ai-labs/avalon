# frozen_string_literal: true

require "test_helper"

class SSEDecoderTest < Minitest::Test
  Event = Rally::SSEDecoder::Event

  def decode_all(*chunks)
    decoder = Rally::SSEDecoder.new
    chunks.flat_map { |chunk| decoder.decode(chunk) }
  end

  def test_decodes_an_event_with_its_name_and_data
    events = decode_all("event: response.created\ndata: {\"a\":1}\n\n")

    assert_equal [Event.new(event: "response.created", data: "{\"a\":1}", id: nil)], events
  end

  def test_gives_the_same_events_whatever_the_chunk_boundaries
    body = "event: one\ndata: first\n\nevent: two\r\ndata: second\r\n\r\n"
    expected = [Event.new(event: "one", data: "first", id: nil), Event.new(event: "two", data: "second", id: nil)]

    (1..body.bytesize).each do |size|
      assert_equal expected, decode_all(*body.b.scan(/.{1,#{size}}/mn)), "chunks of #{size} bytes"
    end
  end

  def test_joins_multi_line_data_with_newlines
    assert_equal ["line one\nline two\n"], decode_all("data: line one\ndata: line two\ndata\n\n").map(&:data)
  end

  def test_reads_cr_only_line_endings
    assert_equal %w[a b], decode_all("data: a\r\rdata: b\r\r").map(&:data)
  end

  def test_a_crlf_split_across_chunks_ends_one_line_not_two
    assert_equal ["a\nb"], decode_all("data: a\r", "\ndata: b\r", "\n\r", "\n").map(&:data)
  end

  def test_skips_comments_and_blocks_without_data
    assert_equal ["kept"], decode_all(": keep-alive\n\nevent: empty\n\ndata: kept\n\n").map(&:data)
  end

  def test_a_block_without_data_does_not_leak_its_event_name
    assert_equal [nil], decode_all("event: ignored\n\ndata: x\n\n").map(&:event)
  end

  def test_removes_only_one_leading_space_from_a_value
    assert_equal [" two", "none"], decode_all("data:  two\n\ndata:none\n\n").map(&:data)
  end

  def test_keeps_a_multi_byte_character_split_across_chunks
    bytes = "data: caf\u00e9 \u{1F600}\n\n".b

    events = decode_all(*bytes.chars)

    assert_equal ["caf\u00e9 \u{1F600}"], events.map(&:data)
    assert_equal Encoding::UTF_8, events.first.data.encoding
  end

  def test_strips_a_byte_order_mark_even_when_split
    assert_equal ["x"], decode_all("\xEF".b, "\xBB\xBFdata: x\n\n".b).map(&:data)
  end

  def test_carries_the_last_event_id
    assert_equal %w[7 7], decode_all("id: 7\ndata: a\n\ndata: b\n\n").map(&:id)
  end

  def test_a_body_that_ends_inside_an_event_raises_on_finish
    decoder = Rally::SSEDecoder.new

    assert_equal ["done"], decoder.decode("data: done\n\ndata: cut off").map(&:data)
    error = assert_raises(Rally::StreamError) { decoder.finish }
    assert_equal "The stream ended in the middle of an event.", error.message
  end

  def test_fields_without_their_closing_blank_line_are_a_cut_event
    decoder = Rally::SSEDecoder.new
    decoder.decode("event: session.idle\ndata: {}\n")

    assert_raises(Rally::StreamError) { decoder.finish }
  end

  def test_a_body_that_ends_between_events_finishes_cleanly
    decoder = Rally::SSEDecoder.new
    decoder.decode("data: a\r\n\r\n: keep-alive\n")

    assert_nil decoder.finish
  end
end
