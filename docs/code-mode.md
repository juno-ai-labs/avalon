# Code Mode

Code Mode gives the agent one tool, `code_execute`, that runs a JavaScript
program. The program calls the turn's other tools through `tools.<name>(args)`,
so the model can make many calls, in parallel or in a loop, in one step
instead of one model round trip per call. It is available in sessions only,
on Cloudflare Workers, and is free in this version (founder decision).

## Where the code lives

| Path | Responsibility |
| --- | --- |
| `packages/server/src/code-mode/runner.ts` | `createCodeRunner`: runs a program, matches its calls to earlier runs, hands out waiting function calls. `QUIET_MS` and the unrepeatable-call check live here. |
| `packages/server/src/code-mode/entry.ts` | `ENTRY_SOURCE`, the isolate's entry module, and `wrapProgram`, which turns the model's code into a module with a `tools` proxy. |
| `packages/server/src/sessions/turn.ts` | `runProgram` and `runCode`: where a turn calls the runner, and how an open program is resumed. |
| `packages/server/src/sessions/definitions.ts` | `checkRoom`: refuses `rally:code` with `code_mode_unavailable` when no loader is configured. |
| `apps/self-host/wrangler.jsonc`, `apps/platform/wrangler.jsonc` | The `worker_loaders` binding, passed in as `codeLoader`. |

## How it works

1. The agent enables Code Mode with a `rally:code` tool in its definition. The
   turn then offers `code_execute`, whose description lists the names of the
   turn's other tools. Each call a program makes is authorized like any other
   call, against the acting participant, and goes through `beforeToolCall`
   once. A refused call throws inside the program and is logged as a
   `rally:refused_call` whose `parent_id` is the program's `rally:code_call`
   id. Rally mints that id when the program first runs and keeps it, open or
   returned; the upstream's `code_execute` call id may be reused, even within
   one turn, so it cannot name the program.
2. The runner loads the program in a fresh isolate through Worker Loader, with
   no network. Its one capability is a `call` function passed over RPC.
3. Each `tools.x(args)` becomes `call("x", args)`. The host gives the call a
   deterministic id: `<program id>_<position>_<first 12 hex of
   sha256(name, NUL, args)>`, where the program id is its `rally:code_call`
   id, and the call's `parent_id`. MCP calls run at once through the turn's normal
   path, with receipts and the acting participant's token: each is shown live
   as it starts, and its receipt is settled by the append that stores the
   program's items. Function calls cannot run in Rally; they wait. A step's
   `code_execute` calls run one after another, beside the step's other
   calls, which run together.
4. When every call in flight has settled and only function calls are left,
   the runner waits `QUIET_MS` (25 ms) for the program to start more, then
   ends the run and hands all waiting function calls to the developer
   together, as the gateway decided them (with any arguments
   `beforeToolCall` rewrote). A run that hands nothing out settles
   `code_execute` with `program_failed` rather than leave it open. Calls started together in `Promise.all` arrive within a few
   milliseconds, which is all the window has to cover.
5. The open program is stored as a `rally:code_call` item with status
   `in_progress`. When the developer posts the last result, the turn runs the
   program again from the start. Each call is matched by position and input
   to a receipt, a posted result, or a refusal or MCP call already in the
   log, and answered from it, so an MCP tool is not called twice, a call is
   not checked or refused twice, and the program reaches the point it
   stopped at.
6. When the program returns, its value is the output of `code_execute` and the
   model continues.

## Invariants

- **A rerun makes the same calls in the same order.** That is what lets
  results be matched by position and hash. A call that does not match its
  first run gets `program_changed` and the program is not continued. Guard:
  the workerd test in `apps/self-host/test/code-mode.test.ts` (acceptance 15)
  fails when receipt replay is broken.
- **A program that calls tools may not read the clock or randomness.** Its
  inputs would differ on the rerun. The runner refuses such a program with
  `program_not_repeatable` before it runs. Guard: a text check in
  `runner.ts`; it is deliberately coarse.
- **An MCP tool runs once per call id.** The receipt written before the call
  is the answer on every rerun. Guard: acceptance 15 asserts the MCP server
  received exactly one call.
- **A program's call is checked once and its refusal logged once.** The
  gateway's decision is what is handed out, and a rerun answers a refused
  call from its `rally:refused_call`. Guard:
  `packages/server/test/code-mode-calls.test.ts`.

## Boundary

The runner owns running programs and matching calls. It does not authorize
tools (the turn does, per call, as for any tool call), hold credentials, or
store anything: the turn stores the open program and the results. It needs
Cloudflare's Worker Loader; on Node a session that asks for `rally:code` is
refused with `code_mode_unavailable`.

## Failure modes and limits

- **The program throws.** `code_execute` returns the error as its output and
  the model sees it.
- **The program changes between runs.** `program_changed`, as above.
- **No loader.** `code_mode_unavailable` at session creation or update.
- **`QUIET_MS` is 25 ms by founder decision**, sized to how fast parallel
  calls reach the host rather than measured. If it is too short, parallel
  function calls are handed out in two batches rather than one; nothing is
  lost.
- **CPU and memory** are Worker Loader's own limits. Rally sets none.

## Testing

Two suites run Code Mode, and they split what each can prove.

- **workerd.** `pnpm --filter @rally/self-host test`
  (`apps/self-host/test/code-mode.test.ts`) builds the self-host bundle with
  `wrangler deploy --dry-run` and runs it in Miniflare 4 with a
  `workerLoaders` binding, against the test Postgres, a fake upstream and the
  echo MCP server. It is the only suite that runs the isolate itself: no
  network, values crossing by RPC, and `ENTRY_SOURCE` as the loader starts
  it. It covers a program's function calls handed out together, an MCP call
  replayed from its receipt, the entry's contract (`names`, the probed
  property names, `code = "tool_error"` on a tool error) and a refusal logged
  once across reruns. The template sets no `beforeToolCall`, so that port is
  not exercised here.
- **Node.** `packages/server/test/code-mode-calls.test.ts` and
  `code-mode-failures.test.ts` cover the turn's side of a program
  (`beforeToolCall` once per call, refusals, reruns, an MCP call replayed
  from the log when it failed before its receipt) with
  `test/helpers/code-loader.ts`. That stand-in evaluates the real
  `ENTRY_SOURCE` and the wrapped program in the test process, rewriting only
  their imports and the entry's `export default`, so the entry's contract is
  the real one. It has no isolate and no RPC: a program could reach `fetch`
  there, and a result is not cloned. Anything that depends on those belongs
  in the workerd suite.

Miniflare is pinned to major version 4 because version 5 changed
its configuration shape, and the compatibility date is 2026-08-01 because
the pinned workerd supports dates only up to early August 2026.

## Changelog

### 2026-12-17 — Code Mode hands function calls back instead of running saved tools

Code Mode came from the old product, where it ran Sidekick custom tools
inside a Durable Object. In the API, function tools belong to the developer
and can only run on their backend, so a program cannot wait for them inside
one request without holding it open. Rejected: holding the request until the
developer answers, which ties a turn to one connection for an unbounded time.
Chosen: end the run, hand out the calls, and replay the program from
receipts. A future change must keep programs repeatable, or replace replay
with a runtime that can be suspended. Review found that a program's calls
were checked by `beforeToolCall` twice and its refusals never logged, so the
gateway's decision is now the one handed out and a refusal is a
`rally:refused_call` that a rerun answers from, as the tool policy requires. A
later review found a program's calls named, and their `parent_id` set, from
the upstream's `code_execute` call id, which an upstream that numbers call
ids per response reuses within a turn, and a returned program stored under a
new id that nothing named. A program now has one id Rally mints, open or
returned: its calls are named from it and their `parent_id` is it. When a
latency review made a step's tool calls run together, programs stayed
serial among themselves, so their receipts and appends keep the order a
rerun matches against.
