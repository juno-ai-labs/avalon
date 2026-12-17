# frozen_string_literal: true

require "socket"

# A scripted HTTP/1.1 server for the unit tests of what the real Rally server
# cannot be made to do on demand: answer 503, then 200; hang. Each answer is
# [status, headers, body], raw bytes as a String, a Proc that writes to the
# socket itself, or :hang to accept and never answer. It records each
# request's method, path, headers and body.
class FakeHTTP
  Request = Struct.new(:verb, :path, :headers, :body)

  attr_reader :requests

  def initialize(answers)
    @answers = answers.dup
    @requests = []
    @server = TCPServer.new("127.0.0.1", 0)
    @thread = Thread.new { serve }
  end

  def url
    "http://127.0.0.1:#{@server.addr[1]}"
  end

  def stop
    @thread.kill
    @server.close
  end

  private

  def serve
    loop do
      socket = @server.accept
      Thread.new(socket) { |client| handle(client) }
    end
  end

  def handle(client)
    while (request = read_request(client))
      @requests << request
      answer = @answers.shift || [500, {}, ""]
      return sleep if answer == :hang
      next client.write(answer) if answer.is_a?(String)
      next answer.call(client) if answer.is_a?(Proc)

      status, headers, body = answer
      head = ["HTTP/1.1 #{status} X", "content-length: #{body.bytesize}", *headers.map { |k, v| "#{k}: #{v}" }]
      client.write("#{head.join("\r\n")}\r\n\r\n#{body}")
    end
  ensure
    client.close
  end

  def read_request(client)
    line = client.gets("\r\n") or return nil
    method, path = line.split
    headers = {}
    while (header = client.gets("\r\n")) && header != "\r\n"
      name, value = header.chomp.split(": ", 2)
      headers[name.downcase] = value
    end
    length = headers.fetch("content-length", "0").to_i
    Request.new(method, path, headers, length.positive? ? client.read(length) : "")
  end
end
