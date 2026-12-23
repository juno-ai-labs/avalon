package rally_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"testing"

	rally "github.com/juno-ai-labs/avalon/sdks/go/v2"
)

// testServer is packages/server/scripts/sdk-test-server.ts: the real Rally
// server on Node over a fresh Postgres database, with a scripted model and
// an echo MCP server. One runs per test binary, started by the first
// end-to-end test and stopped in TestMain.
type testServer struct {
	URL    string `json:"url"`
	APIKey string `json:"apiKey"`
	MCPURL string `json:"mcpUrl"`

	cmd    *exec.Cmd
	stdin  io.WriteCloser
	stderr *bytes.Buffer
}

var (
	serverOnce sync.Once
	server     *testServer
	serverErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if server != nil {
		server.stop()
	}
	os.Exit(code)
}

// e2e returns a client for the shared test server, starting it on first
// use. Without pnpm the test is skipped, since the server cannot start.
func e2e(t *testing.T) (*rally.Client, *testServer) {
	t.Helper()
	if _, err := exec.LookPath("pnpm"); err != nil {
		t.Skip("pnpm is not on PATH: the end-to-end tests start Rally's test server with `pnpm --filter @rally/server sdk-test-server`")
	}
	serverOnce.Do(func() { server, serverErr = startServer() })
	if serverErr != nil {
		t.Fatalf("starting the Rally test server: %v", serverErr)
	}
	client, err := rally.NewClient(rally.WithBaseURL(server.URL), rally.WithAPIKey(server.APIKey))
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	return client, server
}

func startServer() (*testServer, error) {
	root, err := filepath.Abs(filepath.Join("..", ".."))
	if err != nil {
		return nil, err
	}
	s := &testServer{stderr: &bytes.Buffer{}}
	s.cmd = exec.Command("pnpm", "--silent", "--filter", "@rally/server", "sdk-test-server")
	s.cmd.Dir = root
	s.cmd.Stderr = s.stderr
	// The server stops when its stdin closes, so it goes with this process
	// even if the process dies before TestMain stops it.
	if s.stdin, err = s.cmd.StdinPipe(); err != nil {
		return nil, err
	}
	stdout, err := s.cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := s.cmd.Start(); err != nil {
		return nil, err
	}
	line, err := bufio.NewReader(stdout).ReadBytes('\n')
	if err != nil {
		s.stop()
		return nil, fmt.Errorf("reading its first line: %w; stderr:\n%s", err, s.stderr)
	}
	if err := json.Unmarshal(line, s); err != nil || s.URL == "" {
		s.stop()
		return nil, fmt.Errorf("its first line is not {url, apiKey, mcpUrl}: %q", line)
	}
	go func() { _, _ = io.Copy(io.Discard, stdout) }()
	return s, nil
}

func (s *testServer) stop() {
	_ = s.stdin.Close()
	_ = s.cmd.Wait()
}
