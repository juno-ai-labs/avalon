# Engineering MCP

The engineering MCP is Rally's authenticated operator path to the authoritative
SQLite database inside a workspace, a Canvas's or Sidekick's conversation, or
a reactive web artifact Durable Object, and to each region's D1 databases.
It recreates the useful part of Cloudflare's dashboard database console through
standard MCP tools at `https://mcp.internal.rallywith.ai/mcp`, including deliberate
repair writes. It also runs read-only queries against the
Global analytical lakehouses and the account's Workers Logs and Traces. Product tools create and retire Organizations, send messages
to a Canvas's Chat or a Sidekick's shared conversation, and read their
participant-visible text as a selected user, through the same services as the app. It is not a product API and it is never
available to Rally users by virtue of product membership.

## Where the code lives

- `apps/engineering-mcp/` is the public MCP Worker, Cloudflare Access verifier,
  tool registry, deployment provisioner, and its tests.
- `apps/engineering-mcp/src/tasks.ts` owns task negotiation, the wire schemas,
  and the authenticated task methods. `src/task-do.ts` owns each task's durable
  execution, result, cancellation fence and expiry. `src/worker.ts` exports
  the Worker and its `EngineeringTaskDO` binding.
- `apps/api/src/engineering-inspection-bridge.ts` is the private named
  `WorkerEntrypoint` exported by each regional API Worker.
- `apps/api/src/services/engineering-creation.ts` adapts operator Organization
  creation to regional onboarding.
- `apps/api/src/services/engineering-user-auth.ts` resolves the selected
  user's authority (`engineeringUserAuth`) for every tool that acts as one.
- `apps/api/src/services/engineering-members.ts` adapts
  `WorkspaceService.addMember` to an operator acting as an owner or admin.
- `apps/api/src/services/engineering-messages.ts` adapts the ordinary composer
  and transcript range reader; `conversation-text.ts` formats participant
  prose with shared display and plaintext helpers.
- `apps/api/src/services/engineering-audit.ts` records content-free attempt and
  result events in the existing independent audit database before/after writes.
- `apps/api/src/durable-objects/internally-inspectable-durable-object.ts` owns
  the shared raw-SQL Durable Object RPC.
- `apps/api/src/durable-objects/scheduled-alarms.ts` makes every scheduled
  authority inherit that RPC. WorkspaceDO and AgentLoopDO have the
  capability that way.
- `apps/api/src/durable-objects/artifact-host-do.ts` inherits the same base
  directly. It is not a scheduled authority, so it names the inspectable base in
  its own declaration rather than picking it up from the scheduler. This MCP
  routes all four.
- `packages/contracts/src/engineering-inspection.ts` is the runtime-validated
  RPC vocabulary shared by both Workers.
- `apps/engineering-mcp/src/lakehouse.ts` is the Basin SQL client behind
  `query_data_lake`. It takes bucket and table names from the checked-in
  `config/*-lakehouse.json` manifests.
- `apps/engineering-mcp/src/observability.ts` is the Workers Observability
  client behind `query_worker_observability`.
- `apps/engineering-mcp/src/audit-log.ts` sends the tool-call audit rows to
  their Pipeline; `src/server.ts` routes every tool registration through it.
- `apps/engineering-mcp/src/cloudflare-api.ts` reads both clients' Cloudflare
  response envelope and names a refusal by Cloudflare's own code.
- `.github/workflows/deploy-api.yml` deploys this Worker only after both
  regional API entrypoints are live and healthy.

## How it works

Tool registration passes complete Zod object schemas to the MCP SDK's Standard
Schema interface. Raw shape records belong inside `z.object(...)`; they are a
deprecated SDK compatibility path and can disagree with the application's Zod
types. This preserves the declared fields and parsing behavior without casts.

The initialization response advertises the server's purpose through
`serverInfo.description` and includes usage instructions for resolving product
and storage names, selecting exact users and conversations, paging participant
reads, inspecting schemas, respecting requested mutation scope, retrying with
stable operation IDs, and keeping diagnostic credentials out of output. Clients
can use this metadata for discovery and active-plugin instructions without
inventing a capability summary from individual tools.

Cloudflare Access terminates MCP OAuth and Dynamic Client Registration at the
custom hostname. Dynamic registration accepts installed-client loopback
callbacks and hosted callbacks under the supported Claude, ChatGPT, and Cursor
origins. The MCP transport admits those same hosted request origins after
authentication. The origin independently verifies the signed
`Cf-Access-Jwt-Assertion`, including issuer and this application's dedicated
audience. A verified request reaches the stateless MCP handler; every other
request fails closed. Task execution lives outside that handler in its own
Durable Object, so a new HTTP request can retrieve an earlier result.

The regional bridge uses D1 only for identity and routing:

| Tool | Route lookup | Authoritative read or write |
| --- | --- | --- |
| `inspect_org_settings`, `update_org_settings` | Resolve the Organization in exactly one region | Regional D1 [Organization presentation settings](feature-flags.md#organization-model-selector-visibility) |
| `create_org` | Caller names the region | Regional onboarding commits the owner and initial members together, then performs ordinary member seating |
| `send_message` | Resolve the Organization in exactly one region | ConversationService.writableClient and ordinary create_message admission |
| `pause_sidekick`, `resume_sidekick`, `archive_sidekick` | Resolve the Organization in exactly one region | AutomationService.pause, resume or archive, which call HostedSidekick in WorkspaceDO |
| `add_org_member` | Resolve the Organization in exactly one region | WorkspaceService.addMember as the named owner or admin |
| `set_user_shadow_ban` | Caller names the region | Regional D1 `users.shadow_banned_at` ([`shadow-ban.md`](shadow-ban.md)) |
| `archive_canvas` | Resolve the Organization in exactly one region | CanvasService.archive, which calls HostedCanvas in WorkspaceDO |
| `retire_org` | Resolve the Organization in exactly one region | `retireWorkspaceForOperator`, the regional retirement service: the D1 fence, then the graph walk over every object |
| `read_canvas_chat`, `read_sidekick_conversation` | Resolve the Organization in exactly one region | ConversationService.authorizeViewer, a refusal when the parent is the other kind, and the conversation's authorized transcript range reader |
| `list_workspaces` | Regional `workspaces` identity plus the open authority generation | D1 identity inventory from configured deployments |
| `list_orgs`, `search_orgs` | None | D1 `workspaces` and `workspace_members` in every region, filtered there and ordered here |
| `list_users`, `search_users` | None | D1 `users`, `workspace_members` and `workspaces` in every region, filtered there and ordered here |
| `list_canvases` | Regional workspace identity at the open authority generation | `canvas_directory` in WorkspaceDO |
| `list_sidekicks` | Regional workspace identity at the open authority generation | `automation_directory` in WorkspaceDO, every lifecycle |
| `list_artifacts` | Regional workspace identity at the open authority generation | `artifact_registry` in WorkspaceDO |
| `run_workspace_sql` | Resolve, select one region, then revalidate the open workspace authority generation | WorkspaceDO SQLite |
| `run_canvas_sql` | Resolve the parent's active route and, for a child, its registration (the hosted conversation registry a Canvas and a Sidekick share in the Organization object), select one region, then revalidate | AgentLoopDO SQLite |
| `run_artifact_sql` | Resolve the regional workspace identity and `artifact_registry` membership, select one region, then revalidate | ArtifactHostDO SQLite, the supervisor's own |
| `run_d1_sql` | None: the caller names the region and the binding | The named D1 database in that region |

`list_orgs` and `search_orgs` share one bridge method, `searchOrganizations`.
Each region applies the filters in D1 (a name, slug or ID substring, plan,
abandoned state, and a creation window) and returns its matches unordered,
with the active member count, guests excluded, and the latest `last_seen_at`
of any member. The MCP merges the regions, sorts by creation time (newest
first by default), name, member count or last seen, and returns one page, so
ordering and paging run once over the whole set. `list_orgs` includes abandoned Organizations;
`search_orgs` leaves them out unless asked. They read D1 only and open no
Durable Object, so an Organization whose authority is closed still appears.

A result is `{ items, page, pageCount, total, nextPage }`, 200 rows per page
by default; the caller repeats its arguments with `page` set to `nextPage`. A
row can repeat or be skipped if an Organization is created or removed between
calls.

`list_users` and `search_users` work the same way through `searchUsers`. Each
region matches name, email or ID and a creation window, and returns each user
with every membership in that region's Organizations, whatever its status, and
the latest `last_seen_at` of the active ones. Users are regional rows, so a
person with an account in two regions appears once per region. Both tool pairs
share `src/paging.ts`, which orders the merged set and pages it.

`run_canvas_sql` takes the workspace ID and a Canvas or Sidekick ID
(`conversationId`): the conversation object is named by that id, which is a
`workstream` id in storage, and its main conversation, substream `0`. An
optional `substreamId` reaches a registered child instead: a Sidekick run's
conversation or a background agent's, through the parent's
`sidekick_children` and `sidekick_child_projections` in the Organization
object, which a Canvas and a Sidekick share. An
unregistered child is not found rather than materialized. `list_canvases` and
`list_sidekicks` return the workspace and parent IDs together.

A Sidekick's ID is an `AutomationId`: the product renamed the concept, not the
identifier. A Sidekick and a work stream share one parent-ID namespace in
`workstream_authority_routes`, since a Sidekick's conversation is registered
there under the Sidekick's ID, so an active route cannot tell the two apart.

`run_artifact_sql` takes a workspace ID because ArtifactHostDO's name — `<region>:artifact:<uuid>` — carries no
workspace segment at all, so nothing in the name says which workspace may reach
it and every UUID in the account is a valid object name. `artifact_registry`,
which lives in WorkspaceDO beside the resource authority rather than in D1, is
the only thing that says which artifacts a workspace has.

**`run_artifact_sql` opens the supervisor, not the artifact's own data.** A
stateful artifact keeps its tables in a Durable Object *facet* with a separate
SQLite database, and `runInspectionSql` runs against the supervisor's storage:
the current version, viewer sessions, and the bounded error log — which is what
an operator diagnosing a broken artifact wants. The facet's tables are reachable
only through the product's own read-only admitted query path
(`queryData`/`pageData`, behind work-stream authorization), and giving the
console arbitrary SQL there would mean changing the facet host module every
stateful artifact runs. See [`reactive-web-artifacts.md`](reactive-web-artifacts.md).

### Tool-call audit log

Every `tools/call` that reaches a tool handler is recorded in the
`avalon.engineering_mcp_audit` lakehouse table, sent through this Worker's
`ENGINEERING_AUDIT_LAKEHOUSE` Pipeline binding and read with `query_data_lake`.
`config/engineering-mcp-audit-lakehouse-stream-schema.json` holds its columns.
`createEngineeringMcpServer` replaces `server.registerTool` before any tool is
registered, so a tool added later is audited without opting in.

| `event` | Sent | Carries |
| --- | --- | --- |
| `tool_call_started` | Before the handler runs, awaited | `call_id`, the validated `arguments` |
| `tool_call_finished` | After the handler returns, in `waitUntil` | `call_id`, `outcome`, `error_code`, `task_id`, `duration_ms` |
| `task_finished` | When `EngineeringTaskDO` finishes or cancels a task | `task_id`, `outcome`, `error_code` |

Pair a call's rows by `call_id` and a deferred call's execution by `task_id`;
count distinct `event_id`, since a retried send is a second row.

**A call whose started row the stream does not accept does not run.** It
fails as `engineering_audit_unavailable`, with the platform's code when it
gave one (`pipeline_message_too_large` for a row over the binding's 1 MB
limit), or as `engineering_audit_unconfigured` when the Worker has no
binding. Each refusal's text names its fix: redeploy through the API deploy
(or run `--deploy-bindings` before a manual deploy) for a missing binding,
split the call for an oversized row, and retry, then check the stream, for a
refused send (`auditRefusalText`). The finished and task rows follow an effect
that already happened, so a failed send there is only logged as
`engineering_mcp_audit_write_failed`.

Recorded: the arguments as the SDK validated them, which include SQL text and
bindings, Basin queries and message bodies sent with `send_message`. Not
recorded: results, and calls the SDK rejects before a handler runs (an unknown
tool or arguments that fail the input schema). `tasks/*` methods are not tool
calls; a cancellation appears as a `cancelled` `task_finished` row.

`config/engineering-mcp-audit-lakehouse.json` pins the stream and its account
like the other lakehouses
([`inference-lakehouse.md`](inference-lakehouse.md#deployment-bindings-and-explicit-reconciliation)),
and `apps/engineering-mcp/scripts/deploy.mjs` binds that stream ID. In another
account, the API deploy's `--deploy-bindings` step adopts that account's
stream into the checkout first, so the MCP deploy later in the same job binds
it; a deploy run outside that job there binds nothing, and every tool refuses
as `engineering_audit_unconfigured`. Retention is unset, so rows are kept
until someone deletes them; the period is the team's to choose
([`adding-security-defensive-and-other-limits.md`](adding-security-defensive-and-other-limits.md)).

To find who ran what, query the table by `tool`, `actor_email` or
`actor_subject` and an `occurred_at` window, and join a call's two rows on
`call_id`. Select `arguments` only for the calls you need: they hold
production SQL bindings and message bodies.

### Deferred engineering tasks

`query_data_lake` and `retire_org` support the
[MCP Tasks extension, revision 2026-07-28](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks).
`server/discover` advertises `io.modelcontextprotocol/tasks`. Only a request
whose per-request client capabilities include that extension gets a task;
legacy clients and modern clients without it retain synchronous results. Other
tools remain synchronous. This is the current extension, not the older
`execution.taskSupport` / `tasks/result` protocol.

The SDK validates arguments, headers (including encoded `Mcp-Name` values),
and Origins. Task creation returns JSON; other calls retain the transport's
normal automatic response mode. `tasks/get` returns state and the final
`CallToolResult`; `tasks/update` acknowledges unknown input-response keys
because neither operation requests mid-flight input.
The HTTP adapter rewrites only responses whose request actually created a task;
synchronous tool results and polls pass through without buffering or parsing.

Creation commits the input, trusted Access principal, state and execution alarm
before returning a handle. Lakehouse reads can repeat after an interrupted
execution and incur another scan charge. Retirement resumes its existing journal.
`task-schema.ts` uses the shared SQLite migration runner during blocked object
initialization. Versioned, strict tables hold task state and ordered payload
segments; state transitions use synchronous transactions. Alarm writes follow
without an intervening await so they share the platform's atomic write commit.
The regional walk attempts every node in one pass: an incomplete receipt means
failed work, not pagination or expected progress. Cloudflare's native alarm
backoff retries those failures up to six times; this is the published platform
budget, not an elapsed-time deadline. Exhaustion returns the partial receipt as
an `isError: true` result, and a new `retire_org` call can resume it.

Malformed stored inputs complete with a named tool error, erase their input
fragments and schedule retention cleanup. Other catchable alarm failures use the
native retry budget and attempt the same terminal transition on exhaustion.
A provider or regional refusal is also a completed tool error, not a JSON-RPC
`failed` task or proof that no side effect happened. Repeated isolate termination
or unavailable storage can prevent even that terminal write. Such a task can
remain `working` with retained input after platform retries stop; it requires
operator recovery. Seven-day retention begins only once termination is committed.

Every task read, update and cancellation checks both the current Access subject
and application audience against the stored principal. Unknown, expired and
another operator's tasks have the same `task_not_found` response. A task id is
not an authorization credential. No task enumeration endpoint is provided.
Assertions without a stable Access subject retain synchronous execution so
unidentified service callers cannot share ownership of stored results.

Query cancellation makes the task terminal immediately. An already issued
provider read may finish, but its late result cannot overwrite cancellation.
Retirement cancellation acknowledges intent and lets the irreversible operation
continue; it does not strand an Organization halfway through retirement or
promise rollback. Cancellation is cooperative under the extension.

The team selected **seven days after completion** on 2026-11-10. Terminal tasks
retain their result and operator metadata until then. Input arguments are erased
on completion or cancellation. An expiry alarm erases all task storage, and
reads refuse expired tasks even if alarm delivery is delayed. `ttlMs` is null
while working and becomes the total lifetime from creation through expiry when
terminal, as the protocol requires. Results use ordered SQLite text segments,
preserving Unicode boundaries and avoiding the platform's per-row limit without
truncation. Expiry erases task rows and payloads; only the schema and migration
receipts remain. The task stores no provider
credentials and does not log SQL, returned rows, or raw errors.

This object's sole alarm has two mutually exclusive purposes: executing its
one task, then expiring it. It is separate from the regional product objects'
multi-purpose scheduled-alarm coordinator. There is no additional queue,
Workflow, or application retry scheduler. It uses KV storage without an
application SQL migration history.

### Password credentials

`provision_user_password` and `revoke_user_password` administer credentials for
existing Global identities through the audited private bridge. Password sign-in
requires the account’s primary email to have been verified independently.
[Password sign-in](password-login.md) owns secret delivery, rotation, revocation,
storage and attempt limits.

`set_user_shadow_ban` sets or lifts a shadow ban on one regional user row;
[`shadow-ban.md`](shadow-ban.md) owns it.

### Product creation

The tools use today's product names: `orgId` is a stored workspace ID, a
Canvas ID or Sidekick ID names its conversation (a stored workstream ID), and
`creatorUserId` (creation) or `userId` (send/read) selects an existing regional
Rally user. The Access identity remains the audited operator. These product tools
issue no login credential, promote no guest, and never bypass the selected user’s
ordinary product permissions. Password credential administration is the separate
operator capability above. Guests can be selected; actions the app refuses for them
are refused here too.

Every tool that acts as a user resolves that user through
`engineeringUserAuth`, one D1 read of the Organization and the relationship
together. It refuses with one of two codes, and the remedies differ:

- `organization_abandoned`: `workspaces.abandoned_at` is set, the same fence
  that ends every session into the Organization
  ([`workspace-retirement.md`](workspace-retirement.md)). No user passes, so
  trying another one cannot help. `send_message`, the two text reads,
  `pause_sidekick`, `resume_sidekick`, `archive_canvas` and `add_org_member` do
  not work in an abandoned Organization.
- `user_not_active_organization_user`: the named user has no active member or
  guest relationship in the Organization. Another user may pass.

The abandoned check runs first, so an abandoned Organization reports its own
state whoever was named.

`archive_sidekick` is the exception, because it is cleanup: a Sidekick left
paused or in draft in a closed Organization is otherwise out of reach, and
archiving only stops and hides it, where the other tools would be using the
Organization. It passes `abandoned: "admit"`, so it works in an abandoned
Organization as one of its still-active users, and `WorkspaceDO` permits
`sidekickRemove` on a retired object, so it works after `retire_org` too. It
also archives a Sidekick a retired Organization never imported
([`hosted-conversation-parents.md`](hosted-conversation-parents.md)). An
Organization its last member abandoned has no active user left (leaving
suspends them), so nobody can be named there and the tool still refuses with
`user_not_active_organization_user`.

Creation takes a fresh UUID `operationId`, reused with the original arguments
after an uncertain outcome. The Organization's ID is that operation ID, and
its creation uses the onboarding journal. A transient failure can leave member
seating unfinished; replay the original call to resume it. Reusing an ID with
changed arguments is not a new creation.

`create_org` takes `region`, `name`, and `userIds`. The creator becomes its owner;
the existing regional users become initial members, without invitations.
`RegionalOnboardingService.createWorkspaceForMember` accepts the initial member
list, validates it before creation, and commits those memberships alongside the
owner in the shared onboarding batch. A new Organization starts with no
Canvas ([`canvas-seeds.md`](canvas-seeds.md)).
The MCP adapter writes no membership rows of its own.

The private `engineering` principal lets the regional bridge enter existing
product services without a user login session. Authorities recheck the person's
current relationship and permissions. It carries no extra product capability;
operator calls retain the existing non-session exclusion from human-use metrics.

Each write also carries the verified Access subject, audience and informational
email as a separate, required RPC argument supplied by the MCP Worker. It is
never part of a tool's caller-controlled arguments. The regional bridge writes
an `engineering.<action>.attempt` event to `AUDIT_DB.audit_events` before product
effects, then an `engineering.<action>.result` with the represented user,
destination, operation ID and receipt identifiers. Transcript authors stay the
selected product user, as on the existing impersonation path. No prompts,
message bodies or transcript content enter these audit rows.

An unavailable attempt audit prevents the write. A failed cross-authority call
records `failed_or_uncertain` with its diagnostic code; it does not claim no
effect committed. An admitted result means admission, not completed agent
execution. If a result audit cannot be written, the durable attempt still
correlates recovery using the original operation ID.

### Messages and text reads

`send_message` takes `orgId`, `userId`, `conversationId` (a Canvas ID for its
Chat, or a Sidekick ID for its shared conversation), `text`, and a UUID
`operationId`. The other
composer fields reuse CreateMessageRequestSchema: mentions, confirmed participant
additions, attachments, annotations and queue/steer mode. After resolving the
Organization, the adapter uses ConversationService.writableClient and
WorkstreamObjectClient.createMessage, the same boundary as the app's send route;
the parent resolves which kind the id names. There are no transcript inserts,
forced run starts, or scripted replies. Normal
addressing decides whether Rally responds, unless the caller passes
`recordOnly: true`: the message is then admitted the same way but starts no run,
so the conversation holds it as a record for its readers. Reuse the message
operation ID and original arguments after an uncertain result; the ordinary
receipt reports `pending` or `canonical`, not completion of the agent run.

`read_canvas_chat` (by `canvasId`) and `read_sidekick_conversation` (by
`sidekickId`) return plain MCP text, without a JSON envelope, headed
`Canvas:` or `Sidekick:` and the title. Each names the kind it expects, and
the region refuses an id whose parent is the other kind
(`conversation_kind_mismatch`), so an operator never reads a Sidekick's
conversation believing it is a Canvas's.

Conversation reads authorize the selected user through
ConversationService.authorizeViewer, as the app's open does. A generic `read_transcript` product operation exposes
the existing transcript range reader used by socket hydration. It does not boot
the feed or acknowledge read state. The owning Durable Object formats committed participant
prose with frozen author bylines and attachment names, including elicitation
questions, selected option labels and annotation comments, while omitting tool payloads, thinking, internal mailbox messages,
private personal-instruction prefixes and suggested prompts. Live pending-input
and activity overlays are outside this committed-history read. Only that text
and paging metadata cross the RPC boundary, not raw tool blocks or activities.

Omit `limit` for a 20-turn page, set by the team on 2026-10-21 to match the
desktop hydration size. A caller may choose another `limit`. The footer
supplies `afterSequence` and `throughSequence` to continue under the same append
fence. A later call without the fence includes
newer turns.

### Pausing a Sidekick

`pause_sidekick` and `resume_sidekick` call the same AutomationService `pause`
and `resume` as the app's buttons, as the selected user, so HostedSidekick
decides who may manage the Sidekick and refuses with its own codes. Both are
idempotent, so they take no `operationId`; the bridge mints one per call only
to pair the attempt and result audit rows.

`archive_sidekick` calls AutomationService `archive` the same way, in any
lifecycle. It is the one of the three with no undo, so it is marked
destructive. `archive_canvas` calls CanvasService `archive` the same way, and
HostedCanvas's archive takes the Sidekicks made in the Canvas with it. It
refuses an abandoned Organization because the retirement gate does not permit
`canvasArchive`, whose alarms reach the Canvas's conversations and artifact
hosts; admitting it would need that permit first.

### Adding a member

`engineeringUserAuth` reads `adminUserId`'s real role, so `addMember`'s own
checks decide: `workspace_admin_required` for a member, and
`workspace_owner_required` when an admin asks for `role: owner`. A repeat is
refused with `already_workspace_member`, so the tool takes no `operationId`;
the bridge mints one per call to pair the audit rows. The tool does not
suppress the "added you" email, the one product signal that someone was added.

### Retiring an Organization

`retire_org` calls `retireWorkspaceForOperator`, the regional retirement service, through a bridge method, `retireOrg`. So the region check,
`workspaces.abandoned_at`, the tombstones and the resumable walk are all
[`workspace-retirement.md`](workspace-retirement.md)'s, unchanged. The Access
subject goes into the pass as its operator id, so the region's
`workspace_retirement_pass` log names who closed it, and the audit pair targets
the Organization rather than a represented user, since no user acts.

It takes no typed confirmation; its caller supplies the resolved Organization ID.
A synchronous receipt with `complete: false` means parts are still open; calling
again resumes the walk. A task-enabled request resumes incomplete passes through
native alarm retries and reports partial progress through `tasks/get`.

### Retiring Threads

`dump_thread_transcripts`, `convert_threads_to_canvases` and `retire_threads`
retired every Organization's Threads, Breakouts and Channels after the pivot,
and were removed once the operator had run them in every Organization on
2026-11-09 ([`workspace-retirement.md`](workspace-retirement.md#retiring-threads-breakouts-and-channels)).
Their audit rows in `AUDIT_DB` (`engineering.dump_thread_transcripts.*`,
`engineering.convert_threads_to_canvases.*`, `engineering.retire_threads.*`)
stay as written; nothing parses the action names back.

### D1

`run_d1_sql` runs SQL against five of the six D1 databases the regional API
Worker binds: `DB`, `TELEMETRY_DB`, `USAGE_DB`, `PLATFORM_DB` and
`MESSAGE_ISSUES_DB` (Oopsie message issue reports). `AUDIT_DB`
is left out: it records privileged actions such as impersonation and support
access, D1 offers no read-only binding, and this Worker's log does not record
the SQL it ran, so a write there would erase the record without leaving one.
The caller names the region and the binding, and the bridge's `runD1Sql` runs
the statement through that binding. `PLATFORM_DB` is one database every region
binds, so any region reaches the same rows.

Each binding is the live production primary that product traffic writes to,
with no read replica, so an operator's statement competes with that traffic for
the database's capacity. A statement no index answers scans the whole table, and
D1 refuses every caller with `D1 DB is overloaded` until the window passes.
`LIMIT` does not bound that scan when it trims a `GROUP BY` or `ORDER BY`, and
an `OR` across columns uses an index only when every branch has one. Global
telemetry analysis belongs in the `analytics_events` lakehouse, which
`query_data_lake` reads without touching a product database; it holds only
Global acceptances from migration `0095` onward
([analytics lakehouse](analytics-lakehouse.md)), so other regions and older
history still need `TELEMETRY_DB`.

`MESSAGE_ISSUES_DB` holds Oopsie reports in the submitting Organization's region
(only `global` today); the report columns and provenance are documented in
[message issues](message-issues.md#data-model).

The result has the Durable Object tools' shape, with two differences D1
forces. D1 returns rows as objects, so `columns` comes from the first row and is
empty when no row returns; `raw({ columnNames: true })` would name them but
drops `rows_read` and `rows_written`. For the same reason a later column
overwrites an earlier one of the same name, so a JOIN aliases its duplicates. Given several statements, D1 runs them all
only when the last alone has parameters, and answers with the last one's rows
and counters, so `rowsWritten` misses an earlier statement's writes. D1 returns
a BLOB as an array of bytes, which the bridge turns into `{ type: "blob",
base64 }`, and refuses `BEGIN` and `SAVEPOINT`.

### Feature and model configuration

Feature flags and model routes live in centralized API constants with optional
deployment environment overrides. The former four remote flag administration
tools and Ace Service Binding are retired. See [`feature-flags.md`](feature-flags.md).

### Lakehouses

`query_data_lake` sends one statement to Cloudflare's Basin SQL HTTP API
(formerly R2 SQL) for one of the four Global lakehouses: the
[inference](inference-lakehouse.md), [analytics events](analytics-lakehouse.md),
[usage](usage-metering.md) and [tool-call audit](#tool-call-audit-log) tables. Their bucket, namespace and table names
come from `config/*-lakehouse.json`.

Each bucket is its own catalog, so the tool takes the table and picks the
bucket; a query cannot join across lakehouses. Basin SQL is read-only on
Cloudflare's side, so the tool passes the statement through and is annotated
read-only. It returns Cloudflare's `result` unchanged: `schema`, `rows`, and
`metrics` with bytes and files scanned. A refusal is returned to the engineer
with Cloudflare's codes and messages and logged as
`lakehouse_query_failed:<code>`, where the code is Basin SQL's own (for
example `40004`) or `http_<status>` when the response carried none.

The tool does not reach the exact per-event archive in `avalon-global-payloads`.
An `llm_inference` row too large for Pipeline carries only
`payload_object_key`; the [runbook](runbook.md#retrieve-the-exact-archived-record)
still owns reading that object.

The shared Durable Object base waits for the object's checked-in migrations,
runs the supplied statement through `ctx.storage.sql.exec`, and returns column
names, JSON-safe rows, and the platform's physical `rowsRead` and `rowsWritten`
counters. SQLite BLOB results are represented as `{ type: "blob", base64 }`.

### Worker logs and traces

`query_worker_observability` sends one query to Cloudflare's Workers
Observability API (`/workers/observability/telemetry/query`), the store behind
the dashboard's Query Builder. It reaches every Worker on the account, so a
query narrows to one with a `$metadata.service` filter. The `view` picks the
shape: `events` (one row per log line or span), `traces` (one row per trace),
`invocations` (events grouped by request) or `calculations` (aggregates with
group-bys). One trace's spans and logs are the `events` view filtered on
`$metadata.traceId`.

The tool takes Cloudflare's own filter, calculation and group-by vocabulary
with one level of filter grouping, which is what every saved view in
[`runbook.md`](runbook.md#log-shape) uses. It sends
`dry: true` so runs stay out of the account's query history, and returns
Cloudflare's `result` unchanged. A refusal is returned with Cloudflare's codes
and messages and logged as `observability_query_failed:<code>`. The audit row
names the view only; filter values and the needle can quote product data.

## Invariants and contracts

- D1 locates authority; it never substitutes for Durable Object product state.
- The bridge accepts workspace identity only in the current
  `durable_object_open` generation with a compatible serving contract.
  The regional `workspaces` row is the deterministic WorkspaceDO route;
  migration 0115 removed the completed per-workspace cutover ledger so it
  cannot be mistaken for live authority. Work-stream targets still require
  their active current-generation route. A closed or incompatible regional
  authority and pending, importing, verified, quarantined, or stale work-stream
  routes cannot obtain a Durable Object stub.
- SQL resolves configured deployments without mutation, refuses a duplicate target, and
  executes against exactly one selected binding. The selected bridge rechecks
  the generation so a cutover between resolution and execution fails closed.
- Main substream `0` needs no directory row: route activation happens only after
  creation or import initializes that object. Child substreams still require a
  directory membership row before their stub is obtained, and so does every
  artifact.
- **An inspection tool never materializes an object that does not exist, with one stated
  exception.** An artifact's registry row is written *before*
  `pointArtifactAtVersion` initializes its supervisor, so between those two
  calls — and permanently if the second never returns — `run_artifact_sql`
  against that artifact creates an empty supervisor. Closing it needs a
  readiness fact written after the supervisor exists, which is a WorkspaceDO
  migration and a product write; until then the empty supervisor an operator
  finds, with schema and no `artifact_state` row, is itself the diagnosis of the
  half-finished publish.
- The origin verifies Access JWT provenance. A header's presence alone is not
  authentication.
- The Access application has its own audience, policy, and identity providers,
  all preserved at deployment.
- SQL tools are annotated non-read-only, destructive, and non-idempotent. The
  list tools are read-only.
- The SQL text, bindings, returned rows, and error message never enter Worker
  logs. Audit events contain Access subject/email, tool name, target IDs, and a
  fixed outcome code only. SQL text and bindings, and every other argument, do
  enter the tool-call audit table; returned rows never do.
- No tool runs without a `tool_call_started` row accepted by the audit lakehouse's stream.
- The private regional entrypoint has no HTTP route. Only a Worker with the
  named Service Binding can call it.
- **A per-object-kind id on the SQL result is optional and omitted, never a
  required nullable field.** The MCP parses every regional response through a
  strict schema and deploys *after* the regional Workers, so a key the previous
  build did not know is an unknown key mid-rollout and strict parsing rejects
  it. Adding the next object kind's id as a required field breaks every existing
  SQL tool for the length of the deployment window.

- The lakehouse token reaches only Basin SQL, from inside this Worker. It never
  crosses to a client, and its permissions are scoped to the four lakehouse
  buckets, not the account.
- The Workers Observability token is likewise used only from inside this Worker
  and holds only Workers Observability permission.

## Boundaries and non-goals

This is an unrestricted engineering console, not a domain RPC. It intentionally
permits schema reads, arbitrary queries, and mutations because production
inspection and repair are the product requirement. Product code must continue
to use typed domain RPCs and must never depend on this surface.

A Sidekick has two inspectable halves and they are reached by different tools.
Its definition revisions, schedules and run history are the Organization's
`sidekick_*` tables, read with `run_workspace_sql` filtered by `sidekick_id`.
Its *conversations* are AgentLoopDO objects, reached with `run_canvas_sql`
under the Sidekick's ID: its shared conversation with no `substreamId`
(substream `0`), or a run's conversation with that run's registered
`substreamId`.

A Canvas's parent state lives in WorkspaceDO, in `canvas_directory` and the
`parent_*` tables keyed by `parent_id`
([`hosted-conversation-parents.md`](hosted-conversation-parents.md)), so
`run_workspace_sql` is the tool for it; its Chat is reached with
`run_canvas_sql` under the Canvas's ID.

`list_canvases` lists every Canvas in the Organization, private ones
included: listing is operator inspection, like `run_workspace_sql`. Reading a
Chat is still the selected user's, through ordinary admission.

`run_canvas_sql` checks the parent's route, not its kind: a retired Thread's
id still resolves there, since its D1 anchor stays, and reaches its
tombstoned Main through the permitted inspection door; nothing else in this
MCP names one.

A stateful artifact's facet database is outside this MCP for the reason above:
its contents are reachable only through the product's admitted read path.

`MigrationProbeDO` holds no product state by design.

Synchronous calls retain no query history or results. Deferred tasks retain
their inputs while working and their results for seven days after completion;
these are private execution receipts, not a reusable query cache or a database
copy. The Worker provides no D1 fallback. Creation explicitly names the Rally identity to act as;
Access identity is never silently mapped to a product user.

## Failure modes and limits

- A missing or invalid Access assertion returns a refusal from the origin; an
  unauthenticated MCP client receives Cloudflare Access's OAuth challenge before
  reaching it.
- A missing D1 workspace identity or child route returns not found without
  creating an object.
- A SQLite error is returned to the authenticated caller and logged as
  `tool_failed:<platform>` when `platformErrorCode` recognises it, otherwise
  `tool_failed`.
- An input or row the regional bridge's schema rejects fails the tool as
  `<method>_invalid:<path>:<issue>`, where `<method>` is the bridge method that
  parsed it, in snake_case.
- A regional Service Binding failure fails the tool. There is no one-region
  fallback because the absent response could hide an ambiguous identity.
- There is no repository-defined query, row, statement, or execution limit.
  Cloudflare's current Worker RPC and response limits are the effective ceiling;
  adding a defensive limit requires a separately chosen product value. The same
  holds for `query_worker_observability`: Cloudflare caps a page at 2,000 rows
  and keeps seven days, and this Worker adds no window or row limit of its own.
- `query_worker_observability` fails as `observability_token_unconfigured`
  until its secret is installed.

## Operations tools

| Tool | Behavior |
| --- | --- |
| `inspect_queues` | Lists account queue backlog metrics and active dead-letter relationships; `deadLettersOnly` restricts the result. |
| `inspect_dead_letters` | Non-consuming peek of a queue ID returned by the queue list, after revalidating that a live consumer names it as a dead-letter queue. No acknowledge, pull, replay, or delete operation is exposed. |
| `inspect_usage_plan` | Resolves an Organization to exactly one region and reads its authoritative plan, quota remaining, reset, and overage. |
| `inspect_org_billing`, `change_subscription`, `refund_payment`, `correct_invoice` | Inspect provider billing, administer an existing paid subscription, refund owned payments, or correct invoices through native Stripe credit notes/voiding. Writes share the Organization billing actor, independent audit and permanent retry receipts. |
| `inspect_billing_catalog`, `create_billing_price`, `create_billing_coupon`, `configure_billing_catalog` | Inspect and version regional commercial settings, create Stripe resources, and publish Checkout/Portal choices while retaining retired mappings. [Stripe billing](stripe-billing.md#billing-administration-through-engineering-mcp) owns financial semantics and recovery. |
| `grant_trial_months` | Grants additional calendar months of base subscription-fee waiver through Stripe, after existing paid/trial/pilot coverage. Keeps plan allowance and opted-in metered overages active. Uses an immutable operation receipt and independent operator audit. |
| `inspect_overage_credits`, `grant_overage_credit`, `expire_overage_credit` | Read Stripe credit balances (optionally by original operation ID for recovery), issue promotional USD credit scoped only to the overage price, or expire unused credit. Writes go through the Organization billing actor and independent operator audit; grant retries reuse their operation ID. [Stripe billing](stripe-billing.md#overage-credits) owns expiration policy, configuration and financial semantics. |
| `change_usage_plan` | Uses the regional metering service, records an explicit override that Stripe reconciliation preserves, updates this week's quota and history, and publishes the new meter. |
| `inspect_migration_progress` | Queries regional Worker logs for forced-migration outcomes, failures, invalid/deleted/misrouted commands, with optional run and object filters and provider pagination. |

Queue inspection uses `apps/engineering-mcp/src/queues.ts`. Set the deployment
secret `ENGINEERING_MCP_QUEUES_API_TOKEN` to a dedicated account Queue API token
with permissions for queue inventory, metrics, and message peek (Cloudflare
Queues Edit for the peek endpoint). Deployment installs it as the runtime secret
`QUEUES_API_TOKEN`. It is separate from deployment credentials. Until configured,
queue tools refuse with `queues_token_unconfigured`; other tools remain available.
Queue messages can contain customer payloads and are visible only behind the
existing engineering Access boundary. Neither payloads nor token values enter
MCP audit metadata. Queue metrics are fetched independently; a failed queue
returns `metrics: null` and a named `metricsError` while other queues remain visible.

Usage methods are part of `EngineeringInspectionBridge` and its shared contracts.
Plan changes record an independent audit attempt and result with the authenticated
Access actor. The receipt records the requested plan even if another change
lands before the current-state snapshot is read. The service updates the usage ledger and regional workspace record;
a cross-authority failure can follow a committed change, so inspect the plan
before retrying an uncertain response. Publication is post-commit and best effort.

Migration inspection uses the existing Workers Observability runtime credential.
It returns logged outcomes and schema-versus-expected-version fields, not a fleet
inventory or proof that every dormant object is current. Logs expire after seven
days. Pair a run-filtered query with command backlog and dead-letter inspection;
use the [CLI](forced-migrations.md) to execute a migration pass.

## Testing

`apps/api/test-workers/engineering-mcp-tasks.test.ts` covers HTTP negotiation,
encoded headers, real task storage/alarms, eviction, damaged input, cancellation,
expiry, and real retirement/auditing. Basin HTTP is the only provider double.
The test wrapper imports the engineering Worker into the API runtime suite to
exercise real regional authorities. Its explicit API export list has a type
check for drift; the Node transport suite covers legacy synchronous clients.

`apps/api/test-workers/engineering-creation.test.ts` drives the regional bridge
against real D1 and Durable Objects: Organization creation with its initial
membership and seating and stable-ID retries, unknown users and a mismatched
region refused, and the rejected field kept across the RPC boundary; then, in a
Canvas's Chat, member and guest sends with normal execution, retry dedupe and
author snapshots, a send and a read refused to somebody the Canvas does not
admit, a record-only message that starts no run, and default and fenced history
paging, a Canvas read as a Sidekick's conversation refused by name, and a
Canvas archived through the bridge.
`engineering-sidekick-inspection.test.ts` posts a record-only message to a
Sidekick's shared conversation and reads it back, refuses it read as a Canvas,
and reaches a run conversation through `run_canvas_sql`'s registry check.
Audit coverage reads operator and receipt attribution from the real audit
database and refuses product writes when the attempt cannot be persisted.
`apps/api/test/engineering-user-auth.test.ts` covers whom a tool may act as,
over the checked-in migrations, and `engineering-sidekick-inspection.test.ts`
covers the archive in a retired Organization.
Only the external model provider is doubled. The text formatter's unit tests
cover bylines, display text, attachments, elicitation, annotations and hidden
internal content; the desktop transcript suite covers the extracted display helper.
The MCP transport suite checks annotations, regional routing, ambiguous-target
refusal, plain-text results, trusted operator forwarding and content-free logging.

`apps/api/test-workers/engineering-inspection.test.ts` calls the inherited RPC
on real WorkspaceDO and AgentLoopDO instances under workerd.
It proves bound writes, reads, SQLite metadata, and BLOB serialization.

`apps/api/test-workers/engineering-d1-inspection.test.ts` proves binding-selected
D1 writes and reads, including `MESSAGE_ISSUES_DB`, and that `AUDIT_DB` is refused
before execution.

`apps/api/test-workers/engineering-workspace-inspection.test.ts` proves that a
workspace is inventoried as active, resolves at the open generation, and
executes against its initialized WorkspaceDO from regional identity alone. It
also proves that a stored row and an input the bridge rejects each fail as a
`list_canvases_invalid:<path>:<issue>` code the MCP's `isDiagnosticCode` admits.

`apps/api/test-workers/engineering-org-retirement.test.ts` retires an
Organization through the bridge and reads back the D1 fence, the tombstone and
the audit pair; an id the region does not hold is
refused as `workspace_not_found` and audited as failed.

`apps/api/test-workers/engineering-sidekick-inspection.test.ts` lists a
Sidekick created through the real path and reaches its run conversation only
through the Sidekick's own registry.

The same file pauses and resumes a published hourly Sidekick through the
bridge as its author, reading its lifecycle and schedule alarm from the real
WorkspaceDO and its audit rows from `AUDIT_DB`, and proves a member who cannot
manage it is refused with `sidekick_forbidden` and leaves it running.

`apps/api/test-workers/engineering-artifact-inspection.test.ts` does the same
for an artifact published through `registerArtifact` and `recordPublish`, and
additionally proves the facet boundary: after a real request through the facet
writes the model's own table, the supervisor's inspection SQL still sees only
the supervisor's. Both files seed their D1 route from
`test-workers/helpers/engineering-inspection-fixture.ts`.

`apps/engineering-mcp/test/server.test.ts` exercises the production Agents SDK
MCP handler, tool discovery, cross-region aggregation, destructive annotations,
single-region SQL execution, and proof that a duplicate-region resolution makes
no SQL call. `apps/api/test/engineering-inspection-routes.test.ts` exercises the
checked-in regional D1 schema and proves that lifecycle, serving-contract, and
generation fences admit only the current active authority. `apps/engineering-mcp/test/access.test.ts` owns JWT signature, issuer,
audience, cookie, header, and fail-closed configuration verification against
the local verifier.

`apps/api/test-workers/engineering-d1-inspection.test.ts` writes and reads a
D1 database through `runD1Sql`, BLOBs included, and proves the call reached
the named binding and not another.

The deployment workflow dry-runs the MCP bundle during verification and, after
deployment, requires a non-browser `401` carrying an OAuth protected-resource
challenge.

## Regional impact

Both regional API Workers execute SQL locally against their own D1 routes and
Durable Objects. The shared Worker never receives a database handle or a copy of
the SQLite file, only the requested result.

## Security and trust model

The SQL capability is production-destructive by design. Access membership is
therefore equivalent to database-console access across both Rally regions.
It also grants read access to every lakehouse row, including the raw prompts,
connector data and model output in `llm_inference`, which the
[runbook's handling rules](runbook.md#inspecting-a-runs-raw-inference) cover.
Access membership also grants every Worker's logs and traces, and retiring
any Organization for good. Cloudflare
records the full request URL on invocation logs and spans, which carries a
connector OAuth callback's one-time `code` and a WebSocket `ticket`, and the
platform's Durable Object SQL spans carry their bindings, which for Avalon
means message text ([`runbook.md`](runbook.md#log-shape)).

Policy changes, identity-provider changes, and client approval belong in the
Cloudflare Access application, not in application code.

The tool-call audit table holds every argument an operator sent, so it holds
production SQL with its bindings and the text of messages sent as a user.
Anyone with Access membership reads it through `query_data_lake`, as they can
already read the production data those arguments name. This Worker only
writes to it through its Pipeline binding.

`BASIN_SQL_API_TOKEN` is a runtime credential, not
the deployment token. Basin SQL requires R2 storage read/write on the buckets it
reads, so create it as an R2 API token restricted to the four lakehouse
buckets with Basin SQL Read, Basin Catalog Read, and R2 Storage Write. Never
widen it to the account or reuse `CLOUDFLARE_API_TOKEN`.

`WORKERS_OBSERVABILITY_API_TOKEN` is a runtime credential too: an account API
token with only Workers Observability Write, which Cloudflare requires to run a
query even though the tool only reads. Never reuse `CLOUDFLARE_API_TOKEN` for
it.

## Operations

Operator connection instructions for Codex, Claude Code, and Cursor Desktop,
including the first safe schema query and OAuth troubleshooting, live in
[`internal-admin-mcp-server.md`](internal-admin-mcp-server.md).

The provisioner also injects the account ID as a Worker variable and, when the
`ENGINEERING_MCP_BASIN_SQL_API_TOKEN` and
`ENGINEERING_MCP_WORKERS_OBSERVABILITY_API_TOKEN` GitHub secrets are set in the
`api-production` environment, installs them as `BASIN_SQL_API_TOKEN` and
`WORKERS_OBSERVABILITY_API_TOKEN`. Without a secret the deploy keeps whatever
token the Worker already has, and its tool fails as
`lakehouse_token_unconfigured` or `observability_token_unconfigured` if it has
none: the MCP deploys inside the API release, and a missing read credential
should not turn that release red.
## Access provisioning

Before the first deployment, create a **Self-hosted** application in Cloudflare
Zero Trust → Access → Applications for `mcp.internal.rallywith.ai` in the deployment
account. Select the approved organization identity provider, configure the team's
session duration, and add an Allow policy restricted to the authorized engineering
operators. Do not use an Allow Everyone or Bypass policy: membership grants
production database write access. Verify the intended operator can authenticate
and an unauthorized identity is refused before deploying.

The deployment token needs Access application read/edit permissions as well as
Worker deployment permissions. The deploy script requires this app and a nonempty
policy list, preserves its session duration and identity providers, enables the
hosted-client OAuth redirect configuration, and injects the app's audience into
the Worker. It does not create an Access app or import another app's policy.


## Changelog

### 2026-12-02 — Name a rejected row on every bridge method

**What changed:** Every public `EngineeringInspectionBridge` method now runs
inside `productOperation`. Before, it covered only the writes and some reads.
The methods parse their input with `Schema.parse` rather than the
`rpc-contracts` `parseRpcInput`. `productOperation` composes its label in
snake_case.

**Why:** On 2026-12-01 three `list_canvases` failures were logged only as
`tool_failed`. The trace showed the WorkspaceDO's SQL succeeded and the bridge
then threw, but which field it rejected was lost: a ZodError crosses the
Service Binding as a bare `Error`, which `toolErrorCode` cannot read. The
existing camelCase labels (`createOrg_invalid:…`) were lost the same way,
because `isDiagnosticCode` admits only `[a-z][a-z0-9_]*_invalid:`. So was the
`ApiError("invalid_rpc_input")` from `parseRpcInput`, which reduced to that
constant without the field.

**Considered and rejected:** Decoding the issue JSON on the MCP side, since that
message is not a contract and could carry a rejected value. Widening
`DIAGNOSTIC_CODE` to admit camelCase, since `diagnosticErrorCode` and the alarm
notice share that pattern. Wrapping every prototype method automatically, the
way `object-retirement.ts` gates a class, is left for a follow-up.

**Consequences:** A new bridge method belongs inside `productOperation`; nothing
enforces that yet. A SQLite or D1 error passes through unchanged, so an
engineer running SQL keeps the real message. When a write calls
`resolveWorkspace` inside its own wrap, a rejection there reports
`resolve_workspace_invalid:…`.

Shipped in [#1719](https://github.com/juno-ai-labs/avalon/pull/1719).

### 2026-11-23 — Warn that `run_d1_sql` reads the live primary

**What changed:** `run_d1_sql` now warns that every binding is the production
primary and sends Global telemetry analysis to the `analytics_events` lakehouse.

**Why:** At 02:23 UTC on 2026-11-23 an ad-hoc `run_d1_sql` aggregation over
global `TELEMETRY_DB`'s `telemetry_accepted_events`, filtered on an `OR` of
three columns only one of which is indexed, read 753,900 rows in five seconds. For the next eleven seconds D1
refused live writes with `D1 DB is overloaded`, and product usage events from a
running Canvas were dropped (`product_usage_telemetry_failed:d1_overloaded`).
Nothing in the tool told its caller, often an agent, that the database was
shared with product writes.

**Rejected:** a row or time cap on the statement, since a limit's number is the
team's to set and D1 exposes no per-query budget to enforce one with; and an
index for the columns that query filtered on, since it served one ad-hoc
question and every telemetry write would pay for it.

**Consequences:** This is guidance, not a guard: a caller can still run the
same scan. If an overload recurs, the next step is a guard, not more wording.

### 2026-11-19 — Add a member to an existing Organization

**What changed:** `add_org_member` adds a person by email as a named owner or
admin through `WorkspaceService.addMember`, over a new bridge method
`addOrgMember`.

**Why:** An operator asked to fold two one-person Organizations from the same
firm into one and add a staff member. `create_org` seats members only at
creation, and the only other route was inserting `workspace_members` rows,
which the 2026-10-21 entry in [`multiple-workspaces.md`](multiple-workspaces.md)
already rejected: it skips the relationship dispatch, directory push and
seating the product's own add performs.

**Considered and rejected:** Acting as the operator rather than a member of
the Organization. Every write tool here acts as a selected user so the
product's own permission check decides; adding by operator authority would be
the first tool to bypass it.

**Consequences:** The added person is always emailed, naming `adminUserId`.
Anything that changes what `addMember` does reaches this tool unchanged.

### 2026-11-13 — Record every tool call in a lakehouse

Worker logs carried who ran which tool but, by design, never what it ran, and
the `AUDIT_DB` rows cover only product writes and stay content-free. Nothing
recorded the SQL an operator ran against production or the Basin query they
ran over raw inference data. Each call now sends its validated arguments as a
row before it runs, and its outcome after.

The rows go through a Pipeline into an Iceberg table rather than into plain R2
objects, so the log answers questions ("every `run_d1_sql` by this operator
last week") with one `query_data_lake` statement instead of a bucket listing,
which plain objects cannot. Workers Analytics Engine was rejected because it samples writes,
and an audit log cannot drop rows. D1 was rejected because rows can be large
(a statement or a message body) and keeping them out of `AUDIT_DB` keeps that
database content-free.

The hook wraps `server.registerTool` rather than the `tool` helper, because a
task-creating call returns before `tool` runs and a future tool may not use the
helper. The started send is awaited and fails the call closed, at the cost of
one Pipeline ingest of latency per call; this holds because `send()` resolves
only after the stream confirms ingestion. The finished send uses `waitUntil`
so it adds none. A row over the Pipeline's 1 MB record limit is refused
rather than spilled to R2 the way the inference lakehouse does: a call that
large is rare, and an audit row that omits its arguments would defeat the
log. The binding is the MCP Worker's own, so the API deploy
provisions it with `--deploy-bindings` but leaves it out of the API Worker's
configs. Retention is left open for the team to set.

### 2026-11-12 — Use the MCP SDK object-schema interface

Legacy raw-shape registrations failed type checking against the installed MCP
SDK, blocking repository release checks. Wrapping those shapes in Zod objects
uses the supported Standard Schema overload and preserves field validation;
loosening types or skipping the release gate would hide the incompatibility.


### 2026-11-12 — Administer billing in Stripe

Added operator-only trial-month grants and overage-credit grant, inspect and expire tools, using the regional billing
actor and independent attempt/result audit. Customer administrators can read
balances but cannot issue their own credits. Stripe owns the financial ledger;
Rally retains immutable operation receipts so retries cannot grant money twice.
A separate customer-facing write route was rejected because Organization
membership is not authority to issue promotional money. Subscription changes,
refunds and invoice corrections now use that same boundary, with explicit resource
ownership and immutable request receipts. Catalog writes route to a dedicated
regional billing actor and require a revision, preserving retired mappings and
keeping Portal choices aligned with Checkout. Raw Stripe proxy calls were rejected
because they would bypass those ownership and recovery rules. Billing tools retain
strict schemas through MCP registration so unsupported flags cannot silently turn
a preview request into a financial write. Catalog inspection includes live amounts,
intervals, tax behavior, currency options and coupon terms for informed edits.

### 2026-11-10 — Archive in an abandoned Organization, and name its refusal

**What changed:** `engineeringUserAuth` refuses an abandoned Organization as
`organization_abandoned` (409) and keeps `user_not_active_organization_user`
(403) for a missing or inactive relationship. It is still one D1 read: the
Organization row with the relationship left-joined, where it was an inner join
that required `abandoned_at IS NULL`. `archive_sidekick` passes
`abandoned: "admit"` and so works in an abandoned Organization, and
`WorkspaceDO` permits `sidekickRemove` on a retired object.

**Why:** The inner join returned no row for either cause, and the one code it
threw blamed the user. On 2026-11-10 `archive_sidekick` refused five calls
that way in two retired Organizations whose acting users were active, one of
them the owner, and sent the operator to try users who could not pass either.
Those five Sidekicks were then out of reach of any tool except hand-written
SQL, which the archive tool exists to replace. The owner asked for archive to
work there.

**Considered and rejected:** Admitting every tool into an abandoned
Organization, for the reason the body gives. Clearing
`abandoned_at` by hand to archive and setting it back, which reopens sign-in
for the window. A second query run only after a refusal to find its cause: the
joined read costs the same one round trip.

**Not done:** An Organization its last member abandoned has no active user to
name, because leaving suspends them. Archiving there would need the tool to
act without a user, which nobody has asked for.

**Consequences:** A change to this read must keep the two causes apart, and
must tell a matched guest (role `NULL`) from no relationship by the member's
id, not by the role. A new tool is refused in an abandoned Organization unless
it asks; add `abandoned: "admit"` only for one that cleans up.
[`workspace-retirement.md`](workspace-retirement.md) owns the permit.

### 2026-11-10 — Archive a Sidekick as a user

**What changed:** `archive_sidekick` archives a Sidekick as a selected user
through AutomationService `archive`, over a new bridge method
`archiveSidekick`, audited as `archive_sidekick`.

**Why:** An operator asked to archive every paused and draft Sidekick on the
platform. The server could pause and resume but not archive, and the only
other route was a SQL update of `lifecycle`, which skips the run stop, the
alarm cancellation, the registration clearing and the list refresh the
product's archive does. A change here must keep the tool on the product's own
path for that reason.

### 2026-11-10 — Defer lakehouse queries and Organization retirement

**What changed:** The two tools return durable MCP task handles to clients that
advertise the current extension. Each task persists its operator, progress and
result in versioned SQLite tables, supports authenticated polling and cooperative cancellation, and erases
terminal data after the team's chosen seven days. Existing clients retain the
synchronous contract.

**Why:** Lakehouse scans should survive a client disconnect, and retirement's
existing resumable journal should be driven without asking the caller to issue
the same operation repeatedly after a partial pass.

**Considered and rejected:** Making every tool asynchronous adds latency to
ordinary reads. An in-memory task map or `waitUntil` cannot provide durable
results after the request ends. A separate queue or Workflow adds another
execution lifecycle to these two operations. One native alarm and the task's
own storage are sufficient; retirement already owns its durable progress.

**Consequences:** Task results add a short-lived, operator-private copy of
production data. Read-only queries may repeat on platform redelivery; retirement
reuses its journal. Cancellation never rolls back retirement. SDK upgrades must
preserve the actual `resultType: "task"` wire response and remove the carrier
adapter when the SDK can emit it directly.

### 2026-11-10 — Retire administration apps

Added queue/dead-letter inspection, typed usage-plan operations with regional
audit records, and migration-log inspection to retain useful operator actions
without another site. Removed private-access management completely at the
product owner's request, including invitation grant links. Removed the unused
workspace HTTP write routes so retirement and operator plan changes use the
audited MCP surface. Queue inspection preserves partial results and named
failures; plan receipts retain the caller's requested plan under concurrency.

The engineering MCP retains the Access verifier and its authentication tests
after the tracker was deleted. Deployment preserves its own Access application
and policy rather than depending on another app's provisioner.

### 2026-11-09 — Retire remote flag administration tools

**What changed:** Removed the four feature/model flag tools and the Ace flag
administration binding.

**Why:** Runtime flags now resolve from code and deployment variables. Remote
writes would no longer affect the configuration agents or clients receive.

**Considered and rejected:** Retaining the old tools would advertise controls
whose writes have no product effect.

**What future changes must respect:** Edit the API's centralized defaults or
optional deployment overrides; retain its complete-route and pin semantics.
### 2026-11-09 — Remove the Thread operations

**What changed:** `dump_thread_transcripts`, `convert_threads_to_canvases` and
`retire_threads` are gone from the MCP, the regional bridge
(`dumpThreadTranscripts`, `convertThreadsToCanvases`, `retireThreads`) and the
contracts, with the `confirm` check only they used
(`thread_retirement_unconfirmed`). The audit helper's action union loses their
names. `run_canvas_sql` finds a child conversation in the hosted conversation
registry alone, since no Thread parent tables are left to read.

**Why:** The operator ran all three in every live Organization on 2026-11-09,
and WorkspaceDO migration 141 drops the tables they read, so each would fail
with `no such table` if called again.

**Considered and rejected:** Keeping them as no-ops that report nothing to do:
a tool that can only answer zero is surface an operator has to reason about.
Keeping the action names in a read-side schema: `audit_events.action` is free
text that nothing parses back into the union, so the stored rows stay readable
without one.

**Consequences:** Retiring Threads again would need new code; the dumps under
`retired-conversations/` in `PAYLOADS` are the record of what was retired.

Shipped in juno-ai-labs/avalon#1494. Design:
`docs/PRDs/2026-11-06_canvases-and-sidekicks/plan.md`.

### 2026-11-09 — Retire an Organization

**What changed:** `retire_org` retires an Organization through a new bridge
method, `retireOrg`, which calls Ace's operator door,
`retireWorkspaceForOperator`. The audit helper's represented user is now
optional; a write without one targets the Organization.

**Why:** An engineer had to retire the live demos and the demo template, and
only Ace's workspaces tab could. The console offered SQL, and retiring by hand
is not a row update: the walk closes every object child-first, tombstones each,
and stamps the demo register, so a hand-written `abandoned_at` would leave every
room, Sidekick and socket still running.

**Considered and rejected:** Calling Ace over a Service Binding, as the flag
tools do. Those go through Ace because Ace holds the Flagship token and fans
out the client notice; retirement has no such step in Ace, and the door already
runs in the regional Worker the bridge lives in. Asking for the id twice, as
Ace does, for the reason in [Retiring an Organization](#retiring-an-organization).

**Consequences:** Access membership now also grants permanent closure of any
Organization. A change to the retirement door changes this tool with it.

### 2026-11-06 — Pause and resume a Sidekick

**What changed:** `pause_sidekick` and `resume_sidekick` call the app's own
AutomationService pause and resume as a selected user, through a new bridge
method, `setSidekickPaused`. The bridge's error mapping now uses `asApiError`,
so an ApiError thrown inside a Durable Object keeps its code across the RPC hop.

**Why:** An engineer had to pause Sidekicks that were spending heavily, for
people who were not at hand, and the console offered only SQL. A pause is more
than `lifecycle = 'paused'`: it stops runs, cancels alarms, bumps the stop
generation and clears registrations in other objects, so a hand-written update
would show a paused Sidekick whose work kept going. Adding the tool also
showed that `productOperation` tested `instanceof ApiError`, which is false
for any error raised in an object, so a Sidekick's `sidekick_forbidden`
reached the operator as bare message text and the log as `tool_failed`; the
other write tools had the same gap for their objects' refusals.

**Considered and rejected:** Copying `pauseByPerson` into SQL, for the reason
above; a tool that acts as the operator rather than a selected user, which
would need an operator-only manager exception in HostedSidekick.

**Consequences:** Resume exists so a pause made here can be undone here.
Errors from any product write, and their audit rows, now carry the object's
code: `diagnosticErrorCode` also rebuilds an ApiError that crossed an RPC.

### 2026-11-04 — Post a message that starts no run

**What changed:** `send_message` and the bridge's `sendMessage` accept an
optional `recordOnly: true`. The Thread's storage object treats it as it treats
a Breakout merge: the message is admitted, written and delivered to readers, and
no run starts.

**Why:** Relay, an internal experiment outside this repository, records
decisions from a person's Claude Code sessions as messages in a Rally Thread and
asks Rally's agent to reconcile them only when more than one session is
involved. Every such Thread has one participant, and in a one-person Thread
admission starts a run on every message without asking the addressing
classifier, so each recorded decision would have cost a run and a reply.

**Considered and rejected:** Reusing the `merge` tag, which also renders a
merged-result card and needs a Breakout source; adding a second participant so
the addressing classifier would usually decline, which depends on a model's
guess per message.

**Consequences:** The flag reaches the object only through the bridge's RPC;
the app's message route schema has no such field.

### 2026-10-23 — Inspect Oopsie reports through the D1 console

Added `MESSAGE_ISSUES_DB` to the shared D1 allowlist and tool description because
Oopsie reports have their own regional store but the console still admitted
only the earlier databases. Reuse the existing binding-selected SQL path rather
than adding a separate report tool or copying feedback into another database.
Deploy the regional API bridge before the MCP Worker so both accept the new
binding; the audit database remains excluded.

### 2026-10-22 — Advertise purpose and operator guidance in initialization

The Engineering MCP supplied individual tool descriptions but no server-level
purpose or instructions. Clients could therefore connect successfully and still
lack the context for selecting it or mapping Channels, Threads and Breakouts to
storage IDs. Initialization now describes its investigation and administration
capabilities and supplies concise operator guidance. Preserve normal app access
checks and idempotent operation IDs; metadata describes usage and grants no
additional authority.

### 2026-10-21 — Exercise product workflows as a named user

**What changed:** Operator tools create Organizations, Channels and Threads,
send messages, read Channel/Thread/Breakout text, and list the selected user's
visible Channels, Threads and Breakouts. They adapt shared onboarding,
SpaceService, WorkstreamObjectCreationService, ConversationService and ordinary
message admission. Onboarding accepts initial members in its existing atomic
creation batch; a generic product read exposes the existing transcript range
reader. User-visible lists reuse the socket directory and the existing paged
conversation query, with server-selected kind and attention filters applied
before pagination. The selected member or guest keeps their normal permissions.
Writes persist the Access operator and represented user in the independent
audit database, and text reads format at their authority with a team-selected
20-turn default page. Elicitation answers reuse the desktop label formatter.

**Why:** Engineers need realistic product behavior through MCP, including
identity, visibility, retries, placement, notifications and agent execution.
Copied state writes or operator-only permission exceptions would produce objects
and messages that behave differently from the app.

**Considered and rejected:** Direct product-table writes, synthetic transcript
insertion, extra guest permissions, and minting user login credentials. Reuse the
existing entryways and extend their inputs where a second caller needs them.

**Consequences:** Writes can execute connected tools as the selected user. Retry
with the same operation ID and original arguments. Reads return committed prose;
Channel pagination and explicit conversation sequence fences remain visible.
Product-use metrics continue excluding non-session operator actions.
Audit attempts precede product effects; their operation IDs correlate uncertain
outcomes. Text-only RPC responses avoid shipping hidden payloads across hops.

### 2026-10-19 — Read and write D1

**What changed:** `run_d1_sql` runs SQL against a named region's `DB`,
`TELEMETRY_DB`, `USAGE_DB` or `PLATFORM_DB` through a new bridge method,
`runD1Sql`, and returns the Durable Object tools' result shape.

**Why:** The console reached every Durable Object database but not D1, so
reading or repairing a user, membership or route row meant `wrangler d1
execute` with a deployment token, or the Cloudflare dashboard.

**Considered and rejected:** Cloudflare's D1 HTTP API from this Worker, which
needs an account token able to write every D1 database in the account; the
regional Worker already holds these bindings. Reaching `AUDIT_DB` too, which
would let any Access member erase the impersonation and support-access record
untraced; a read-only check on D1's `rows_written` runs only after the write.
One tool per
database, which repeats one call for what is one argument. Resolving the
region from an ID, as the object tools do: a D1 row has no single owning ID,
so the caller names the region.

**Consequences:** Access membership now includes writing every regional D1
database but the audit trail, the usage ledger and the shared platform routing
table included. A new D1 binding on the API Worker is reachable once it is
added to `ENGINEERING_D1_DATABASES`; reading `AUDIT_DB` here needs a read-only
path D1 does not provide today.

### 2026-10-19 — Query Workers Logs and Traces

**What changed:** `query_worker_observability` runs Workers Observability
queries (logs, traces, invocations, calculations) for every Worker on the
account, with a token that holds only Workers Observability permission. The
Cloudflare response handling `query_data_lake` had is now shared by both tools.

**Why:** Reading logs or a trace meant a Cloudflare dashboard login with account
access, or a hand-built API call with a personal token. Engineers already reach
production state and the lakehouses through this MCP.

**Considered and rejected:** Cloudflare's hosted observability MCP server, which
needs each engineer to hold a dashboard login with account access. Reading the
Global Worker's OTLP copy in PostHog, which covers only that one Worker. Separate
log and trace tools, which would repeat one API call for what is one `view`
choice. A recursive filter schema matching Cloudflare's four levels of nesting,
which some MCP clients receive as an unresolved `$ref`; one level is what every
saved view needs.

**Consequences:** Access membership now includes request URLs carrying one-time
OAuth codes and socket tickets, and span bindings carrying message text. The
token needs Workers Observability Write because Cloudflare requires it to run a
query. There is no repository-defined window or row limit.

### 2026-10-18 — List and search users with their Organizations

**What changed:** `list_users` and `search_users` call a new bridge method,
`searchUsers`, that returns each user with their memberships in one
JSON-aggregating D1 query per region. Ordering and page-number paging moved
out of the Organization tools into a shared `src/paging.ts`, which both pairs
use.

**Why:** Finding a person and the Organizations they belong to meant a
`run_workspace_sql` per Organization or a direct D1 query.

**Considered and rejected:** A second copy of the Organization ordering and
paging code for users. Separate calls per user for memberships, which would
cost one query per row.

**Consequences:** A new listing tool supplies only its sort keys to
`orderAndPage`. Users carry email addresses, which every Access member could
already read through the SQL tools.

### 2026-10-18 — List and search Organizations

**What changed:** `list_orgs` and `search_orgs` call a new bridge method,
`searchOrganizations`, that filters `workspaces` in each region's D1 and adds
member count and last-seen time. The MCP orders the merged set and pages it
by number.

**Why:** `list_workspaces` returns every Organization sorted by name with no
filter, plan, age or activity, so finding one meant reading the whole list.

**Considered and rejected:** Adding fields and filters to `listWorkspaces`.
The MCP parses each regional answer strictly and deploys after the regional
Workers, so a new key breaks the live MCP's `list_workspaces` for the length of
the rollout. A new method is one the old MCP never calls. An opaque paging cursor was
rejected because models garble long random tokens when they copy them back,
and the product's four-word page IDs need storage this stateless Worker does
not have. The 200-row default page, about 12-16k tokens, is sized for a large
context window so most searches fit on one page.

**Consequences:** `list_workspaces` remains for existing clients and could be
retired. A new filter goes into the D1 query and the input schema together; a
new sort key goes into the MCP only. Page numbers trade stability across a
concurrent insert for a token a model copies reliably.

### 2026-10-18 — Query the Global lakehouses

**What changed:** `query_data_lake` runs read-only Basin SQL against
`llm_inference`, `analytics_events`, or `usage_events`, using a bucket-scoped
token installed as a Worker secret.

**Why:** Reading a lakehouse meant minting a personal token, keeping it in
`.env.local`, and hand-building curl requests from the runbook. Engineers
already reach production through this MCP, behind the same Access policy.

**Considered and rejected:** One tool per lakehouse, which would repeat the
same code three times for what is one table choice. Proxying through a regional
API Worker, which adds a hop and puts the token on a product Worker. Fetching
the `PAYLOADS` archive too: it needs an R2 binding to a bucket that holds far
more than inference records, and nobody has asked yet.

**Consequences:** Access membership now includes reading raw inference
content. The token needs R2 Storage Write because Basin SQL requires it, so it
must stay restricted to the lakehouse buckets. The tool uses the `basin-sql`
path; Cloudflare says the `r2-sql` path the runbook names still works but will
be deprecated.

### 2026-10-06 — The Sidekick tools go with `SidekickDO`

**What changed:** `run_sidekick_sql` and `retry_sidekick_import` are removed,
with the bridge's `runSidekickSql`, `retrySidekickImport` and `resolveSidekick`
and their contract types. A Sidekick's run conversations are found only in the
Organization's `sidekick_children`.

**Why:** `SidekickDO` is deleted and every Sidekick's rows are in its
Organization object, so `run_workspace_sql` reaches all of them. The tools
existed only for the legacy object and its import.

**Consequences:** No tool opens a Sidekick by its own ID any more. A future
per-Sidekick tool reads the Organization object filtered by `sidekick_id`.

### 2026-10-05 — Retry a stuck Sidekick import

**What changed:** `retry_sidekick_import` calls a new bridge method and
`WorkspaceDO.retrySidekickImport`, fenced like `run_sidekick_sql`, and returns
the Sidekick's `sidekick_imports` state and last code. A Sidekick's run
conversations are found in the Organization's `sidekick_children` first.

**Why:** Sidekicks move from `SidekickDO` into `WorkspaceDO` the way Channels
did, and the legacy object freezes before the import commits, so a refused
export needs a repair and a re-run that SQL cannot express. The
2026-09-25 entry's reasoning for `retry_parent_import` applies unchanged.

**Consequences:** `run_sidekick_sql` now reads a frozen copy for an imported
Sidekick; `run_workspace_sql` is the live source. Both Sidekick tools are
deleted with the legacy class.

### 2026-10-02 — Read and change managed flags through Ace

**What changed:** `list_feature_flags`, `update_feature_flag`,
`list_model_flags` and `update_model_flag` call a new `FlagAdministration`
entrypoint on Ace over a Service Binding.

**Why:** Engineers working through an MCP client had no way to see or change a
flag without leaving for the Ace pages.

**Considered and rejected:** Giving this Worker its own Flagship token and
calling the API directly. That is a second write path that would skip the
client notification queue unless it rebuilt it, and a second Worker holding a
token that can change every flag. Calling Ace's HTTP routes was also rejected:
they sit behind a different Access audience and a same-origin check written for
a browser.

**Consequences:** Ace stays the one place that writes a
managed flag. A new flag kind is added to Ace's catalog and entrypoint first;
this Worker only forwards. The MCP deploys from the API workflow and Ace from
its own, so for the length of a rollout the flag tools can fail with a missing
entrypoint until Ace is live. A Flagship refusal crosses the RPC as its status
only; Flagship's own error text stays in Ace.

Shipped in #1070.

### 2026-09-28 — Reach a Sidekick's run conversations

**What changed:** `run_substream_sql` accepts a child substream of a Sidekick
when the Sidekick's own `conversation_children` registers it. Before, a child
was accepted only when the Organization's hosted-parent tables listed it, and a
Sidekick's children are never there.

**Why:** Phase 3 of the search-audience work needed every conversation woken so
its migration could re-project search rows. A Sidekick's run conversations
could not be woken through the tools, so their rows stayed invisible to search.

**Considered and rejected:** Reading every SidekickDO for every lookup. The
Organization's tables are still asked first, and a SidekickDO is opened only for
an ID the workspace directory already lists as a Sidekick, so no lookup can name
an object that does not exist.

**What a future change has to respect:** Keep the directory check before naming
a SidekickDO, for the reason the 2026-09-18 entry gives.

### 2026-09-26 — Remove the legacy parent tools

**What changed:** `retry_parent_import`, `run_workstream_sql` and
`run_space_sql` are gone, with the bridge's `retryParentImport`,
`runWorkstreamSql`, `runSpaceSql`, `resolveWorkstream` and `resolveSpace`, and
`list_substreams` no longer falls back to a legacy object's
`substream_directory`.

**Why:** `WorkstreamDO` and `SpaceDO` are deleted
([`hosted-conversation-parents.md`](hosted-conversation-parents.md#changelog)).
The three tools opened those objects or re-ran their import, and nothing is
left for either to reach. Channel and Space parent state is read with
`run_workspace_sql`.

**Consequences:** The MCP and the regional Workers deploy separately, so for
the length of a rollout an MCP of either build may call a bridge of the other.
An old MCP calling a removed bridge method fails that one tool call; no other
tool changes shape.

### 2026-09-25 — Retry a stuck Channel or Space import

**What changed:** `retry_parent_import` calls a new bridge method and
`WorkspaceDO.retryParentImport`, fenced like `run_workspace_sql`, and returns
the parent's `parent_imports` row.

**Why:** Moving Channel and Space parents into `WorkspaceDO` freezes the legacy
object before the import commits, so an import that fails deterministically (a
row SQLite refuses, a stored row the replay cannot parse) left the Channel
unavailable with no way to re-run it after a repair short of waiting for the
alarm's backoff or a user opening it.

**Considered and rejected:** An SQL convention (clear `not_before` and wait for
the alarm) was rejected: it waits up to the alarm's backoff and gives the
operator no answer. A general "call any RPC" tool was rejected as a product API
in disguise; this is one named repair.

**Consequences:** This console now holds one typed domain call beside the SQL
tools. The next such call needs the same justification: a repair SQL cannot
express.

### 2026-09-20 — Remove the completed workspace cutover ledger

**What changed:** Regional migration 0115 drops
`workspace_product_authority_routes`. Workspace inventory and resolution now
have one model: regional workspace identity plus the region-wide open generation
and serving-contract fence. The deployment classifies this as Worker-first, so
the compatible bridge is live before D1 removes the table it replaced.

**Why:** The table had no writer after the one-time WorkspaceDO cutover, yet its
route-shaped name and retained rows repeatedly led operators and agents to treat
it as current authority. That produced false reports that newer Organizations
had no WorkspaceDO authority.

**Considered and rejected:** Keeping the inert table with stronger comments was
rejected because the prior inspection bug showed that documentation did not
neutralize the misleading schema. Backfilling new rows was rejected because it
would revive a second routing system beside deterministic WorkspaceDO identity.

**Consequences:** Current schema inspection cannot discover or depend on the old
ledger. Immutable historical migrations and the migration-0090 baseline still
name it as evidence of the cutover they performed; all live code, local
bootstrap tooling, fixtures, and authority guards do not.

### 2026-09-20 — Resolve post-cutover workspaces from their regional identity

**Superseded later the same day:** the completed cutover ledger described below
was removed entirely by migration 0115; the entry above is the current model.

**What changed at that intermediate point:** Workspace inventory and resolution
began using the regional `workspaces` identity under the open compatible
authority generation. A retained `workspace_product_authority_routes` row was
temporarily treated as an additional active/current-generation fence; its
absence no longer made a workspace uninspectable. Migration 0115 later removed
that table and temporary fence entirely.

**Why:** That table was populated for the one-time WorkspaceDO cutover, and its
population trigger was removed when legacy product tables were retired. Every
workspace created afterward correctly went straight to its deterministic
WorkspaceDO, but the engineering MCP mislabeled it as having unknown authority
and refused every workspace-owned inspection tool.

**Considered and rejected:** Restoring writes to the cutover ledger was rejected
because it would turn historical migration evidence into a second live routing
system. Ignoring retained rows entirely was also rejected because a quarantined
or stale cutover row is still useful evidence that a historical workspace must
not be opened through the console.

**Consequences at that intermediate point:** Post-cutover Organizations became
visible and inspectable without backfilling synthetic migration rows. The
regional open-generation and serving-contract fences remained mandatory, while
historical workspace rows temporarily retained their stricter activation fence.

### 2026-09-19 — Route SpaceDO, fenced on the object's own identity row, and reach a Space's Main through the directory row

**What changed:** `list_spaces` and `run_space_sql` reach a Space's own object.
`run_space_sql` resolves the D1 workspace-authority anchor every other target
starts from, then requires the object's `workstream_metadata` row to name this
workspace and this Space id.

`list_spaces` reads `workspace_space_directory` and
`run_space_sql` fences on it, replacing the identity read the entry below
describes. Nothing else about the tools moved.

**Why:** A `SpaceDO` is unreachable from every existing tool — it is not a
WorkspaceDO, not a WorkstreamDO in `WORKSTREAM_DOS`, and not a conversation — so
an operator holding a Space id had nothing to open it with.

That entry named this as the change that would close its window, and
WorkspaceDO migration 61 is what made the row exist. Reading it from an object
that is already open means an unknown Space id is refused without naming
anything in `SPACE_DOS`, so a typo stops creating an object and a tracker row.

**Considered and rejected:** The Sidekick fence, which is the right one and is
not yet available: it reads the workspace-held directory row that proves the
object exists, and the Space directory projection does not exist. Also rejected:
waiting for that projection before adding the tools, which would have left the
release that creates Spaces also adding the only way to inspect one.

**Consequences:** The fence costs exactly what the Sidekick fence exists to
avoid — a miss has already named, and thereby created, an empty object. It
creates it in `SPACE_DOS`, where an empty object reaches no product path and is
confusable with nothing, unlike a work-stream id resolved in `AUTOMATION_DOS`;
the visible cost is a row in the migration tracker's `SpaceDO` count. A future
change replaces the identity read with the directory row and closes the window.
`list_spaces` answers an empty list, which is true rather than a placeholder
while no product path creates a Space.

A Space's hidden main conversation is now reachable through
the substream tools as well, under the Space id as the parent — not a change to
this MCP but a consequence of `SpaceService.create` writing the
`workstream_authority_routes` row those tools resolve through. It is the only
way to inspect a Space's participants and resources.

### 2026-09-18 — Route ArtifactHostDO, and stop at the facet

**What changed:** `list_artifacts` and `run_artifact_sql` open a reactive web
artifact's supervisor. `ArtifactHostDO` now extends
`InternallyInspectableDurableObject` directly — it is the first inspectable
object that is not a scheduled authority — and `EngineeringSqlLookup` carries an
optional `artifactId`.

**Why:** The supervisor holds the bounded log of what a model's server module
threw, which is what turns "the artifact page is broken" into a diagnosis, plus
the current version and the viewer sessions. None of it was reachable: the class
skipped the inspectable base, so the object had no inspection RPC at all.

**Considered and rejected:** Routing the facet as well, so the tools reached a
stateful artifact's own tables. The facet is a separate SQLite database behind
Rally's facet host module, whose only SQL surface is the read-only admitted
`rallyQuery` the product's Data view uses; arbitrary operator SQL there means
editing the module every stateful artifact runs and loading the artifact's own
code just to inspect it, which can fail for reasons that have nothing to do with
the inspection. The boundary is documented instead, and the tool description says
so, because an operator's natural assumption is the opposite.

**Consequences:** The two new ids on the SQL result are optional and omitted
rather than nullable, so the three pre-existing results stay byte-identical for
the window in which an upgraded regional Worker answers an MCP that has not
deployed yet. `viewer_sessions` is now operator-readable and writable. It
stores only digests, so nothing there reconstructs a live cookie, but an
admitted operator can mint artifact access by writing a row — inside this
console's stated destructive authority rather than beyond it, and worth knowing
it is there. A publish that has not yet written its `artifact_registry` row is
refused, matching the Sidekick fence.

### 2026-09-18 — Route SidekickDO, fenced on workspace directory membership

**What changed:** `list_sidekicks` and `run_sidekick_sql` open a Sidekick's own
object. Every inspectable class is now routed. A Sidekick resolves through its
workspace's active route plus an `automation_directory` row, and
`EngineeringSqlLookup` carries an optional `sidekickId` beside the work-stream
and substream IDs.

**Why:** SidekickDO inherited the inspection RPC when the shared base was added
but was left unrouted, so a Sidekick's definition revisions, schedules, and run
history were the one authoritative SQLite database an operator could not open —
the substream tools reach only its conversations.

**Considered and rejected:** Resolving a Sidekick from its own row in
`workstream_authority_routes`, the way `run_workstream_sql` resolves a work
stream, was rejected outright. That table is keyed by parent ID whatever the
parent's kind, and a Sidekick's conversation occupies it under the Sidekick's
own ID, so an active route proves a parent exists and not which kind it is.
Passing a work-stream ID would then have named — and thereby created — an empty
SidekickDO, breaking the invariant that a tool never materializes an absent
object. D1 carries no parent-kind column to fix that, and adding one to make an
operator console's lookup cheaper was not worth a product migration.

**Consequences:** The directory is a projection, so a Sidekick created since the
last projection landed is refused until its row arrives. That is deliberate:
refusing an object that exists is recoverable in a way that materializing one
that does not is not. Each Sidekick SQL call also costs one WorkspaceDO
inspection read before execution, the same shape a child substream's parent
check already pays. `SlackReactionTicker` remains unroutable because it does not
inherit the RPC; reaching it is a change to its class, and nobody has asked.

### 2026-08-30 — Admit hosted origins to the MCP transport

**What changed:** The stateless MCP handler now admits request `Origin` headers
from the supported Claude, ChatGPT, and Cursor hosted providers. Redirect URI
patterns and transport-origin hostnames now share one checked-in provider
registry.

**Why:** Managed OAuth successfully authorized Claude Code on the web, but the
Agents SDK rejected Claude's subsequent MCP handshake because its default
origin policy for a custom domain admits only localhost-class origins. Claude
reported the resulting `403` as an authorized account with no MCP server.

**Considered and rejected:** Disabling origin validation with `"*"` was rejected
because the Access redirect policy already defines the hosted providers Rally
intends to trust. Maintaining a second provider list inside the Worker was
rejected because it would drift from the deployment allowlist.

**Consequences:** Hosted handshakes from the registered providers reach the MCP
server after Access authentication. Other browser origins remain rejected, and
adding a provider requires one registry change that updates both OAuth
registration and transport admission.

### 2026-08-30 — Admit hosted MCP clients through Managed OAuth

**What changed:** The Access provisioner now permits Dynamic Client Registration
callbacks on every path under the hosted Claude, ChatGPT, and Cursor origins,
while retaining installed-client localhost and loopback callbacks and preserving
administrator-added HTTPS entries.

**Why:** Claude Code on the web registered through an Anthropic-hosted callback,
but the initial Access application admitted only callbacks on the user's own
machine. Client registration therefore failed before company sign-in.

**Considered and rejected:** A single exact Claude callback was rejected because
hosted clients can move callback paths and the operator requirement is to admit
all supported hosted surfaces. An undocumented global HTTPS wildcard was
rejected because Cloudflare documents path wildcards only after a concrete
HTTPS origin.

**Consequences:** Any OAuth client hosted on an admitted provider origin can
dynamically register, but it still receives no database access unless the user
passes the Ace-derived Cloudflare Access policy. Adding another hosted provider
requires a provisioner change and deployment.

### 2026-08-30 — Fence SQL execution behind read-only regional resolution

**What changed:** SQL tools now resolve both regional authorities before they
execute, select exactly one Service Binding, and pass its authority generation
back for a final regional check. All object-routing lookups now require an
active route in the current open, serving-compatible generation. The Access
provisioner now paginates both application and policy inventory, and BLOB
serialization uses bounded chunks instead of per-byte string growth.

**Why:** The first implementation issued SQL to configured deployments concurrently and
only rejected ambiguity after both calls returned. A duplicate route could
therefore apply one destructive statement twice, and maintenance or stale
routes could address an object that was not the current serving authority.

**Considered and rejected:** Running read-only SQL in configured deployments and parsing
the statement was rejected because SQLite text is not a reliable capability
boundary and the tools deliberately permit arbitrary statements. Choosing the
first successful region was rejected because a second route is an authority
defect that must remain visible.

**Consequences:** Every SQL call adds one read-only regional resolution round
trip before execution. If authority changes between those phases, the tool
fails without issuing SQL and the operator must retry against the new route.

### 2026-08-30 — Add the Access-protected cross-region SQLite console

**What changed:** Rally gained a stateless remote MCP Worker with six initial
inventory and SQL tools, a private named bridge in both regional API Workers,
and a shared inspectable Durable Object superclass beneath the scheduler.

**Why:** Cloudflare's dashboard can inspect one Durable Object SQLite database,
but engineering agents need the same capability through an authenticated,
discoverable protocol and must be able to find the correct object across both
regions without guessing its name or jurisdiction.

**Considered and rejected:** Cloudflare account APIs were not used as the data
path because they do not expose the dashboard's live arbitrary Durable Object
SQL console as a supported application API. Copying product tables back to D1
would create a second authority. HTTP routes on each object, a shared secret,
and product OAuth were rejected because they widen the raw-SQL boundary or mix
operator identity with Rally membership.

**Consequences:** Access admission now grants deliberate destructive database
console authority across configured deployments. The MCP must deploy after both named
regional entrypoints, raw query material must never be logged or persisted, and
future product callers must not reuse the inspection RPC in place of a typed
domain contract.
