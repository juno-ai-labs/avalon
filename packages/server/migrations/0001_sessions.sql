-- The Rally session store. Every row is keyed by account and session, and the
-- store's code adds the account id to every statement (guarantee 6). Times are
-- milliseconds since the epoch, written from one clock per transaction so a
-- test can control it.

CREATE TABLE IF NOT EXISTS rally_sessions (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  status text NOT NULL DEFAULT 'idle',
  agent jsonb NOT NULL,
  -- Money is whole micro-dollars, summed and compared as integers so a
  -- budget is never crossed early or late by float rounding.
  budget_limit_micro bigint,
  usage_cost_micro bigint NOT NULL DEFAULT 0,
  usage_by_participant_micro jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_sequence bigint NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  holder_turn_id text,
  lease_token text,
  lease_expires_at bigint,
  -- The sequence through which the running turn gave its author's steers to
  -- the model: set when a turn is granted the session, advanced by each
  -- renewal. An interrupt repair queues a turn for the steers after it.
  lease_read_through bigint,
  created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS rally_sessions_account ON rally_sessions (account_id);

CREATE TABLE IF NOT EXISTS rally_participants (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  id text NOT NULL,
  name text NOT NULL,
  instructions text,
  tools jsonb NOT NULL DEFAULT '[]'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  joined_sequence bigint NOT NULL DEFAULT 0,
  left_sequence bigint,
  PRIMARY KEY (session_id, id)
);

-- One row per MCP entry. participant_id is '' for the agent's shared entry.
CREATE TABLE IF NOT EXISTS rally_credentials (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  participant_id text NOT NULL,
  server_label text NOT NULL,
  server_url text NOT NULL,
  ciphertext text,
  tool_list jsonb,
  updated_at bigint NOT NULL,
  PRIMARY KEY (session_id, participant_id, server_label)
);

CREATE TABLE IF NOT EXISTS rally_events (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  id text NOT NULL,
  type text NOT NULL,
  turn_id text,
  payload jsonb NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (session_id, sequence)
);
-- The latest compaction, which bounds what `load` reads, without walking the log.
CREATE INDEX IF NOT EXISTS rally_events_compaction ON rally_events (session_id, sequence DESC) WHERE type = 'session.compaction';

-- Every client event id a write accepted, whether or not its entry stored an
-- event: a respond or a cancel stores none, and its retry must still be found.
CREATE TABLE IF NOT EXISTS rally_client_events (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  client_id text NOT NULL,
  PRIMARY KEY (session_id, client_id)
);

CREATE TABLE IF NOT EXISTS rally_turns (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  id text NOT NULL,
  status text NOT NULL,
  on_behalf_of text,
  message_id text,
  message_sequence bigint NOT NULL,
  agent jsonb NOT NULL,
  usage jsonb NOT NULL DEFAULT '{"cost":0,"input_tokens":0,"output_tokens":0}'::jsonb,
  cancel_requested boolean NOT NULL DEFAULT false,
  created_at bigint NOT NULL,
  PRIMARY KEY (session_id, id)
);
CREATE INDEX IF NOT EXISTS rally_turns_queue ON rally_turns (session_id, message_sequence) WHERE status = 'queued';

-- Keyed by Rally's own id for the call (its function_call item's id), not
-- the upstream's call id: an upstream may reuse a call id in a later turn, or
-- in the same turn once the earlier call is answered.
CREATE TABLE IF NOT EXISTS rally_pending_calls (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  id text NOT NULL,
  call_id text NOT NULL,
  turn_id text NOT NULL,
  name text NOT NULL,
  arguments text NOT NULL,
  on_behalf_of text,
  parent_id text,
  status text NOT NULL DEFAULT 'waiting',
  output jsonb,
  is_error boolean NOT NULL DEFAULT false,
  emitted_at bigint NOT NULL,
  PRIMARY KEY (session_id, id)
);
-- The calls a session still waits on, read under the lock by every write.
CREATE INDEX IF NOT EXISTS rally_pending_calls_waiting ON rally_pending_calls (session_id) WHERE status = 'waiting';

CREATE TABLE IF NOT EXISTS rally_tool_receipts (
  session_id text NOT NULL REFERENCES rally_sessions (id) ON DELETE CASCADE,
  turn_id text NOT NULL,
  key text NOT NULL,
  kind text NOT NULL,
  call_id text NOT NULL,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'started',
  result jsonb,
  created_at bigint NOT NULL,
  settled_at bigint,
  PRIMARY KEY (session_id, turn_id, key)
);

CREATE TABLE IF NOT EXISTS rally_migrations (
  name text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
