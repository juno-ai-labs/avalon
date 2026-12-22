//! The one server-sent events parser, used by both streamed routes. It
//! follows the WHATWG event stream format: lines end in CRLF, LF or CR; a
//! blank line ends an event; `data` lines join with LF; a line starting with a
//! colon is a comment. The format drops an event cut off by the end of the
//! stream; Rally ends every event with a blank line, so the parser reports
//! one through [`Parser::cut_off`] for the stream to raise.

/// One event from the stream, before its data is decoded.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Frame {
    /// The `event` field, when there was one.
    pub(crate) event: Option<String>,
    /// The `data` lines, joined with LF.
    pub(crate) data: String,
}

/// Turns chunks of bytes, split anywhere, into frames.
#[derive(Debug, Default)]
pub(crate) struct Parser {
    buffer: Vec<u8>,
    event: Option<String>,
    data: Vec<String>,
    started: bool,
}

impl Parser {
    /// Reads a chunk and returns the frames it completes.
    pub(crate) fn push(&mut self, chunk: &[u8]) -> Vec<Frame> {
        self.buffer.extend_from_slice(chunk);
        let mut frames = Vec::new();
        let mut start = 0;
        while let Some(offset) = self.buffer[start..]
            .iter()
            .position(|&byte| byte == b'\n' || byte == b'\r')
        {
            let end = start + offset;
            let next = match self.buffer[end] {
                b'\r' => match self.buffer.get(end + 1) {
                    Some(b'\n') => end + 2,
                    Some(_) => end + 1,
                    // A CR at the end of the chunk may be half of a CRLF: wait for the next byte.
                    None => break,
                },
                _ => end + 1,
            };
            let line = String::from_utf8_lossy(&self.buffer[start..end]).into_owned();
            start = next;
            if let Some(frame) = self.line(&line) {
                frames.push(frame);
            }
        }
        self.buffer.drain(..start);
        frames
    }

    /// The end of the stream. A final CR still ends its line; an event with
    /// no blank line after it is not returned, and [`Parser::cut_off`] says so.
    pub(crate) fn finish(&mut self) -> Option<Frame> {
        if self.buffer.last() == Some(&b'\r') {
            let line = String::from_utf8_lossy(&self.buffer[..self.buffer.len() - 1]).into_owned();
            self.buffer.clear();
            return self.line(&line);
        }
        None
    }

    /// Whether the bytes so far stop inside an event: a partial line, or
    /// fields with no blank line after them.
    pub(crate) fn cut_off(&self) -> bool {
        !self.buffer.is_empty() || self.event.is_some() || !self.data.is_empty()
    }

    fn line(&mut self, line: &str) -> Option<Frame> {
        let line = if self.started {
            line
        } else {
            self.started = true;
            line.strip_prefix('\u{feff}').unwrap_or(line)
        };
        if line.is_empty() {
            let event = self.event.take();
            if self.data.is_empty() {
                return None;
            }
            let data = std::mem::take(&mut self.data).join("\n");
            return Some(Frame { event, data });
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => self.event = Some(value.to_owned()),
            "data" => self.data.push(value.to_owned()),
            _ => {}
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(event: Option<&str>, data: &str) -> Frame {
        Frame {
            event: event.map(str::to_owned),
            data: data.to_owned(),
        }
    }

    fn parse_all(chunks: &[&[u8]]) -> Vec<Frame> {
        let mut parser = Parser::default();
        let mut frames = Vec::new();
        for chunk in chunks {
            frames.extend(parser.push(chunk));
        }
        frames.extend(parser.finish());
        frames
    }

    const STREAM: &str = "event: response.created\ndata: {\"a\":1}\n\nevent: response.output_text.delta\ndata: {\"delta\":\"h\u{e9}llo\"}\n\n";

    #[test]
    fn reads_whole_events() {
        assert_eq!(
            parse_all(&[STREAM.as_bytes()]),
            vec![
                frame(Some("response.created"), "{\"a\":1}"),
                frame(
                    Some("response.output_text.delta"),
                    "{\"delta\":\"h\u{e9}llo\"}"
                )
            ]
        );
    }

    #[test]
    fn reads_the_same_events_split_at_every_byte() {
        let bytes = STREAM.as_bytes();
        let expected = parse_all(&[bytes]);
        for cut in 1..bytes.len() {
            assert_eq!(
                parse_all(&[&bytes[..cut], &bytes[cut..]]),
                expected,
                "split at byte {cut}"
            );
        }
        let single: Vec<&[u8]> = bytes.chunks(1).collect();
        assert_eq!(parse_all(&single), expected);
    }

    #[test]
    fn joins_data_lines_with_a_newline() {
        assert_eq!(
            parse_all(&[b"data: first\ndata: second\ndata:third\n\n"]),
            vec![frame(None, "first\nsecond\nthird")]
        );
    }

    #[test]
    fn accepts_crlf_and_cr_line_endings_even_split_between_chunks() {
        assert_eq!(
            parse_all(&[
                b"event: a\r\ndata: 1\r",
                b"\n\r",
                b"\nevent: b\rdata: 2\r\r"
            ]),
            vec![frame(Some("a"), "1"), frame(Some("b"), "2")]
        );
    }

    #[test]
    fn skips_comments_and_unknown_fields_and_strips_one_space() {
        assert_eq!(
            parse_all(&[b": keep-alive\nid: 7\nretry: 10\ndata:  two spaces\n\n"]),
            vec![frame(None, " two spaces")]
        );
    }

    #[test]
    fn a_blank_line_with_no_data_dispatches_nothing_and_resets_the_event_name() {
        assert_eq!(
            parse_all(&[b"event: ping\n\ndata: x\n\n"]),
            vec![frame(None, "x")]
        );
    }

    #[test]
    fn an_event_cut_off_by_the_end_of_the_stream_is_not_returned_and_is_reported() {
        for cut in [
            &b"data: whole\n\ndata: cut off\n"[..],
            b"data: whole\n\ndata: cut o",
            b"data: whole\n\nevent: a\n",
        ] {
            let mut parser = Parser::default();
            let mut frames = parser.push(cut);
            frames.extend(parser.finish());
            assert_eq!(frames, vec![frame(None, "whole")]);
            assert!(parser.cut_off(), "{:?}", String::from_utf8_lossy(cut));
        }
    }

    #[test]
    fn a_stream_that_ends_between_events_is_not_cut_off() {
        for whole in [
            &b"data: a\n\n"[..],
            b"data: a\n\r",
            b"data: a\r\n\r\n: done\n",
            b"",
        ] {
            let mut parser = Parser::default();
            parser.push(whole);
            parser.finish();
            assert!(!parser.cut_off(), "{:?}", String::from_utf8_lossy(whole));
        }
    }

    #[test]
    fn strips_a_leading_byte_order_mark() {
        assert_eq!(
            parse_all(&["\u{feff}data: x\n\n".as_bytes()]),
            vec![frame(None, "x")]
        );
    }
}
