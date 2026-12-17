#!/bin/bash
# Prepare a remote agent sandbox for work on Rally: activate the pinned pnpm,
# install dependencies and start the local Postgres the tests use.
#
# Best-effort by design. Every step reports and continues on failure, because a
# session that starts with one broken step is worth more than a session that
# fails to start. Idempotent: a warm container re-runs this in a few seconds.

# Only run in remote environments; a workstation owns its own setup.
if [ "$CLAUDE_CODE_REMOTE" != "true" ]; then
  exit 0
fi

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
cd "$repository_root" || exit 0

log() {
  echo "[session-start] $*"
}

# One log for the whole run, truncated once here and appended to by each step.
log_file="/tmp/rally-session-start.log"
: >"$log_file"

run_step() {
  local description="$1"
  shift
  printf '\n=== %s ===\n' "$description" >>"$log_file"
  if "$@" >>"$log_file" 2>&1; then
    log "$description: ok"
    return 0
  fi
  log "$description: FAILED, see $log_file"
  tail -n 15 "$log_file"
  return 1
}

# The image ships a pnpm that predates the `packageManager` pin, which would
# resolve dependencies differently from the pnpm CI gates on.
if command -v corepack >/dev/null 2>&1; then
  run_step "corepack enable" corepack enable
fi

run_step "pnpm install" pnpm install --frozen-lockfile || exit 0

# The tests start this themselves when DATABASE_URL is unset; starting it here
# only moves the wait to session start.
run_step "pnpm db:start" pnpm db:start

log "ready: see docs/dev-environment.md to run the server"
exit 0
