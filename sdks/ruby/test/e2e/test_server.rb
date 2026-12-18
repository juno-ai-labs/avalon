# frozen_string_literal: true

require "json"
require "tmpdir"

# The real Rally server over Postgres, with a scripted model and an echo MCP
# server: `pnpm --filter @rally/server sdk-test-server`, started once per test
# run and shared by every end-to-end test. It prints one JSON line (url,
# apiKey, mcpUrl) and stops when its stdin closes, which happens when this
# process exits.
module TestServer
  REPO = File.expand_path("../../../..", __dir__)
  LOG = ENV.fetch("RALLY_TEST_SERVER_LOG", File.join(Dir.tmpdir, "rally-sdk-ruby-test-server-#{Process.pid}.log"))

  class << self
    def info
      @info ||= start
    end

    private

    def start
      stdin_read, @stdin = IO.pipe
      @stdout, stdout_write = IO.pipe
      pid = Process.spawn("pnpm", "--silent", "--filter", "@rally/server", "sdk-test-server",
                          chdir: REPO, in: stdin_read, out: stdout_write, err: LOG)
      stdin_read.close
      stdout_write.close
      line = @stdout.gets
      raise "The Rally test server exited before it was ready; see #{LOG}." unless line

      Minitest.after_run { stop(pid) }
      JSON.parse(line)
    end

    def stop(pid)
      @stdin.close
      Process.wait(pid)
      File.delete(LOG) if File.exist?(LOG) && ENV["RALLY_TEST_SERVER_LOG"].nil?
    end
  end
end
