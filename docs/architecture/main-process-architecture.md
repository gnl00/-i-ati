# Main Process Architecture

## Scope

`src/main` is organized around existing runtime, host, orchestration, service,
tool, IPC, and database boundaries. The structure favors direct imports and
small local factories. `main-ipc.ts` and `tools/index.ts` remain the searchable
central registries for IPC handlers and embedded tools.

## Directory ownership

```text
src/main/
  index.ts                 Electron entry
  app/                     startup, activation, shutdown, protocol registration
  agent/                   runtime contracts and agent execution kernel
  hosts/                   chat, Telegram, CLI, and TUI host adapters
  orchestration/           run lifecycle, CLI/TUI sessions, maintenance, and post-run jobs
  services/                reusable main-process capabilities
  tools/                   embedded tool processors and registration
  ipc/                     IPC handler groups
  db/                      database runtime, repositories, and domain facades
  request/                 provider request adapters
  logging/                 main-process logging
```

Small capabilities remain flat within `services`, `tools`, and `ipc`. Larger
capabilities may introduce internal subdirectories when their own file count
and responsibilities justify them.

Agent-core module boundaries, runtime scenarios and type mappings are documented
in [Agent runtime](agent-runtime/README.md).

### Host to agent-core contract surface

`hosts/` consumes the agent core only through `src/main/agent/contracts/`.
The runtime types a host actually needs are re-exported from
`src/main/agent/contracts/HostRuntimeContracts.ts`, so the public surface of
`agent/runtime/` is declared in one reviewable place instead of being implied by
whatever deep path a host imports. Definitions stay in `agent/runtime/`;
`HostRuntimeContracts.ts` performs no mapping and adds no behaviour.

`pnpm run check:main-boundaries` enforces this direction with the rule
"hosts must consume agent core through stable agent contracts": any `hosts/`
module that reaches `src/main/agent/**` outside `agent/contracts/` fails the
check. Adding a name to `HostRuntimeContracts.ts` widens the core's public
surface and belongs in the same review as the host change that needs it.

Composition roots under `orchestration/` and `services/subagent/` still import
`agent/runtime/*` directly, because assembling the runtime is their job.

## Workspace text-file operations

`services/filesystem/FileMutationService.ts` owns UTF-8/BOM/line-ending snapshots,
raw-byte SHA-256 content versions, one process-wide operation queue, and guarded
single-file publication. `tools/fileOperations/FileOperationsProcessor.ts` owns
workspace resolution, bounded Read windows, exact batch Edit matching,
diagnostics, and tool failure mapping. Read, Edit, Write, Mkdir, and Mv enter the
queue before resolving their paths, including renderer IPC and embedded calls.
The queue stays occupied until started filesystem I/O settles.

The explicit `expected_version` contract has no session observation registry.
A successful Read returns the complete raw-file version; existing-file mutations
require it, creation requires `null`, and successful publication returns the next
version. All Edit blocks refer to the same original text view and validate
before publication. Read's final model formatter includes the version and exact
continuation coordinates within a 32,000-character ceiling. Chat persists and
restores the prepared model view together with its text kind, preserving literal
source text during normalization in later turns. See
[ADR-0039](../decisions/0039-versioned-workspace-text-mutations.md) for text views,
permission/link semantics, cancellation, and the remaining external-writer race.

## Application lifecycle

The desktop entry registers privileged protocol schemes, chooses the Electron
profile and acquires its single-instance lock before importing services. Several
service constructors resolve database paths during module evaluation. Managed
A/B launches also hold the supervisor's generation-specific profile lease until
process exit. A second ordinary launch brings the running desktop forward.

`src/main/app/MainApplication.ts` owns startup, activation, and idempotent
shutdown. Startup order is:

```text
logging
  -> database and config
  -> memory and knowledgebase
  -> skills
  -> embedded tools, IPC, and protocols
  -> schedulers
  -> main window
  -> background window pool and Telegram gateway
```

Skill initialization awaits source-folder discovery before embedded tools and IPC
are registered. It reads configured roots directly and publishes an in-memory
catalog; installation copies and recovery are retired. See
[ADR-0047](../decisions/0047-source-folder-skills.md).

IPC registration completes before the main window is created. macOS activation
restores or recreates the window, and `window-all-closed` preserves the usual
menu-bar application behavior. Long-lived services stop during `before-quit`.
`src/main/app/__tests__/MainApplication.test.ts` executes the lifecycle boundary
and verifies one-time registration, startup ordering, activation behavior, and
idempotent service cleanup.

Managed startup requires the memory and knowledgebase stores to open
successfully before the main window is loaded hidden. A renderer that has mounted with its
restored state acknowledges protocol version 1. Reloading or losing that
document before activation rejects the candidate and preserves the snapshot. The candidate prepares its
native window with input disabled, then publishes the trial's durable activation
receipt. Only after publication does it accept input and start the scheduler,
background window pool and Telegram gateway.
Before handing off, the outgoing desktop checks active agent and background
work, disables window input, captures renderer and native window state, flushes
profile storage, and publishes the handoff file by atomic rename. The supervisor
waits for a clean process exit before the next slot opens the same profile.
Preview-server processes keep the outgoing slot busy until the server stops.

## Run event boundary

The stable interfaces `RunEventEmitter`, `RunEventSink`, and `RunEventMeta`
live in `src/main/agent/contracts/RunEvents.ts`. Hosts depend on these contracts.
The Electron/database implementation remains in
`src/main/orchestration/chat/run/infrastructure/event-emitter.ts`.

This direction keeps host and service modules independent from orchestration
infrastructure while preserving the concrete emitter and runtime factories.

Ordinary chat runs use one Main submission boundary and a separate shared
output dispatcher. The two flows, caller-specific completion behavior, and
early chat identity binding are shown in the
[chat runtime architecture](chat-runtime-architecture-current.md#run-flow-at-a-glance).
The durable ownership decision is [ADR-0029](../decisions/0029-unified-run-submission.md).

### Active-run steering

Interactive steering uses the main-owned active run queue:

```text
run:steer (submissionId + chatUuid + queueItemId)
  -> IPC shape and payload limits
  -> RunManager exact active-run lookup
  -> bounded AgentRun FIFO
  -> AgentLoop stable checkpoint + next-step budget gate
  -> user transcript record
  -> steering.consumed runtime fact
  -> ChatRenderResponder message boundary split
  -> optional vision observation transcript record
```

A stable checkpoint follows a complete assistant response. Tool-producing
responses reach the checkpoint after the whole tool batch has emitted and
persisted its results. A checkpoint consumes one queue item when the loop budget
admits the following model step. Items remain queued through a terminal budget
boundary and return through `run.steering.returned`. The chat host
persists the inserted user message, resets the render fold, and starts a fresh
assistant draft, preserving `assistant A -> tool results -> inserted user ->
assistant B` ordering. `run.steering.consumed` confirms a specific queue item;
the runtime acknowledges that item after host persistence and event delivery.
`run.steering.returned` releases pending and unacknowledged in-flight ids when
the run reaches a terminal state first.

The IPC boundary validates identifiers, text, data-URL image strings, and null
clipboard placeholders before the request reaches `RunManager`. ArrayBuffer
images require a MIME-aware conversion before steering submission. Each run
accepts up to five pending steering items and enforces per-item and aggregate
byte limits. Recently acknowledged ids use a bounded cache to preserve retry
idempotency.

Image steering uses the same visible user-message persistence boundary. The chat
host creates a hidden `vision_observation` after the visible message, and the
loop appends that model-readable observation before materializing the next
provider request. The sidecar request shares the active run abort signal. Once
the visible user message is persisted, cancellation settles that item as
consumed and moves directly into loop abort cleanup. Raw image parts remain
outside the provider request transcript.

### Active-run cancellation

Interactive Stop uses the main-owned `RunRegistry` as the live-control boundary:

```text
run:cancel ({ submissionId?, chatUuid? })
  -> request validation
  -> RunService
  -> RunManager
  -> exact submission or active chatUuid lookup
  -> AgentRun.cancel()
  -> run.aborted
  -> renderer terminal-state projection
```

`RunManager` returns a structured cancellation result with the resolved
submission identity. Exact submission requests require a matching `chatUuid`
when both identifiers are present. Chat-keyed requests resolve the current
active run for that chat, which keeps Stop effective across renderer remounts,
HMR updates, and window reloads. Pending tool confirmations and user questions
are released for every resolved submission. `RunRegistry` remains in memory
because it owns live `AgentRun` objects and their abort signals; durable
accepted, state, tool, and terminal facts continue through `chat_run_events`.

## Background subagent supervision

`services/subagent/` owns per-child abort controllers, bounded scheduling and
live control and revisioned records. SQLite sessions/runs/messages persist through
`db/subagents.ts`; startup recovery marks abandoned runs interrupted without
restarting them. The existing agent runtime remains the shared execution engine.
`RunManager` registers the parent approval/status bridge before execution and
releases its reference at parent completion; child references keep the channel
alive until the last child settles. Explicit Stop and unsuccessful parent runs
cancel their own children. Normal completion preserves background work and its
pending approvals. CLI uses its own approval/event adapter. Application exits
cancel children and wait for command process-group cleanup before closing their
host resources. See [Subagent lifecycle](subagent-mvp.md) and
[ADR-0050](../decisions/0050-supervised-subagent-lifecycle.md).

## Service and tool direction

Service modules provide reusable application behavior. Tool processors adapt
tool schemas and responses to those services. Production dependencies follow:

```text
tools -> services
services -> db facades / agent contracts / shared types
```

Scheduled task execution follows the durable definition and occurrence model
documented in [Scheduled task architecture](scheduled-tasks.md). Schedule tools
write through `db/planning.ts`; `SchedulerService` claims persisted occurrences
and executes them through the chat run boundary.

`SubagentContextReader` is the narrow seam used by the subagent runtime to read
work context and activity journal data. `WorkContextService` owns the canonical
template and safe database-read semantics used by both the reader and the tool
processor. Missing records and work-context read failures return the template;
activity-journal read failures return an empty list. These optional context
failures preserve subagent execution. The subagent service has no dependency on
the corresponding tool processors.

## Database access

`db/services/DatabaseService.ts` remains a compatibility facade over the
assembled database runtime. Production callers use a small set of domain
facades:

- `db/chat.ts`
- `db/config.ts`
- `db/planning.ts`
- `db/plugins.ts`
- `db/run-events.ts`
- `db/smart-messages.ts`
- `db/runtime.ts`

These facades narrow each caller's available surface and support gradual
migration toward existing database application services. New small features
should reuse the closest domain facade.

The retired Assistant preset capability is removed across its database facade,
repository, service, IPC handlers, and schema. Earlier releases dropped the
retired `assistants` table; current startup no longer repeats that migration.
The transcript `assistant` role, chat-level User
Instruction, Scheduled run instructions, and Subagent execution remain
independent runtime contracts.

### Chat message search projection

Chat title search and the `history_search` tool share an indexed message
retrieval boundary:

```text
ChatTitleList -> IPC -> db/chat.ts
history_search tool ----> db/chat.ts
                         -> ChatService
                         -> MessageRepository
                         -> MessageSearchDao
                         -> message_search_documents + message_search_fts
```

`MessageSearchDao` owns SQL for the structured
`message_search_documents` projection and its external-content FTS5 trigram
index. It returns query/scope/time-filtered message candidates with chat
identity, creation time, BM25 relevance, and highlighted snippets. One- and
two-code-point queries use the structured projection fallback and a
JavaScript-produced Unicode-lowercased text column.

`MessageRepository` owns product semantics above indexed retrieval: visible
user/assistant projection rules, chat-title merging, chat-level aggregation,
history keyword OR semantics, neighboring-message windows, and result contract
mapping. Public limits apply after repository aggregation and ranking, which
preserves complete chat-level and message-level result semantics.
`extractSearchableMessageText()` remains the shared text-extraction boundary.
The `history_search` tool converts highlighted transport snippets to plain text
at its response boundary.

Source message mutations, search document mutations, and FTS row mutations
share one SQLite transaction. `MessageSearchDao` explicitly maintains the
external-content index while the connection uses `trusted_schema = OFF`.
Projection-version metadata drives transactional initial backfill and later
rebuilds from `messages.body`.

The durable decision and delivery record are:

- [ADR 0004: Chat Message FTS5 Search](../decisions/0004-chat-message-fts5-search.md)
- [Chat message FTS5 search optimization plan](../archive/2026/chat/chat-message-fts5-search-optimization-plan.md)

## Executable checks

Run these commands after main-process structure changes:

```bash
pnpm run check:main-boundaries
pnpm run check:main-doc-paths
pnpm run test:main-architecture
pnpm run typecheck:node
```

The boundary check enforces confirmed rules only:

- production services do not import main-process tool processors;
- services and hosts consume stable event contracts instead of run infrastructure;
- hosts consume the agent core through `agent/contracts/` instead of deep
  `agent/runtime/` paths;
- production callers reach `DatabaseService` through approved database facades;
- the root Electron entry depends only on `app/`.

The dependency scanner parses static imports, export-from declarations, dynamic
imports, and TypeScript import-equals declarations. It resolves both `@main`
aliases and relative module paths, normalizes supported JavaScript and
TypeScript source extensions, and applies exact directory boundaries so sibling
names such as `infrastructure-next` remain independent.

The documentation check validates active `src/main` path literals and excludes
archive, reference, and explicitly historical documents.

## CLI Host

The CLI is a separate Electron main entry at `src/main/cli.ts`. The Node
launcher in `scripts/run-cli.mjs` starts `out/main/cli.js`, forwards arguments
and termination signals, and returns the CLI exit code. It does not construct
`MainApplication` or create a renderer window.

The CLI defaults to the desktop application profile and accepts `--profile-dir`
for an explicitly isolated profile. `CliChatProfile` resolves its explicit model
and configured MCP tools. `CliRuntimeRunner` adapts them to `RunService.submit()`;
it no longer assembles AgentRuntime. Shared Chat preparation and rendering persist
user, assistant and tool messages in the selected profile, including request
context snapshots. Session data and JSONL/result/transcript artifacts remain under
the requested output directory.

Main-local submission options preserve the CLI budget, AbortSignal, explicit model
and prompt, immediate `deny`/`auto` confirmation policy, and raw event sink. Parent
and child approvals use the same requester through RunManager's subagent bridge.
CLI-only model request specifications are attached after shared preparation.
Interactive questions follow the noninteractive source's tool availability rules.
The handle's Main-only `outcome` retains host terminal status and complete runtime
evidence; the existing `completion` rejection contract remains unchanged.

Batch CLI disables post-run title/background compression jobs. Runtime context
budgeting remains shared. The CLI output adapter owns redacted JSONL, atomic
artifacts, and exit codes: 0 completed, 1 run/output failure, 2 invalid input,
124 timeout, 130 SIGINT, 143 SIGTERM. A host persistence failure retains available
runtime evidence and exits unsuccessfully. See
[ADR-0053](../decisions/0053-unified-cli-run-orchestration.md).

## Interactive terminal host

`src/main/tui.ts` delegates to `src/main/app/TuiApplication.ts`. The launcher
selects this entry for `pnpm tui`; services run in Electron without a renderer.
`src/main/orchestration/tui/TuiSession.ts` reuses Chat RunService, persisted chat
messages, model configuration, cancellation and human tool interactions.
`src/main/hosts/tui/` owns terminal event projection and Pi-based rendering.

TUI presents the terminal before optional MCP connections. It connects only
explicitly enabled servers in parallel, isolates failures, and aborts pending
discovery on shutdown. Desktop, TUI and CLI share the persisted `enabled` flag;
legacy missing flags default to disabled. See
[ADR-0054](../decisions/0054-mcp-enablement-and-tui-startup.md).

The shared `isInteractiveMessageSource()` predicate treats desktop and `tui` as
interactive when preparing question tools and registering the question handler.
Terminal events are scoped by submission ID and chat UUID. Steering stays in the
visible queue until consumed; failed/interrupted inputs require recovery.
Drafts and pending inputs use configs keys `tui:input:<chatUuid>` on orderly exit
or session switch. No new message or database schema is introduced.

RunService exposes `waitForPostRunJobs()` backed by PostRunJobService's pending
job set. TUI shutdown waits for those jobs and command process cleanup before
closing database/logging. See [the TUI guide](../guides/development/ati-tui.md) and
[ADR 0022](../decisions/0022-interactive-terminal-host.md).

## Telegram transport

`services/telegram/telegram-fetch.ts` supplies the fetch implementation for both
Bot API calls (gateway startup, connection tests, polling and replies) and file
downloads. It uses Electron `net.fetch`, with a global fetch fallback for runtimes
without Electron networking. grammY supplies a polyfill `AbortSignal`; the adapter
converts it to a native signal for Electron, forwards cancellation (including
already aborted signals and their reasons), and removes listeners when fetch
settles.

Transport failures emit `TelegramFetch/request.failed` diagnostics with the
underlying error name and message. Bot credentials and recognized sensitive text
are redacted before logging; request payloads and raw error stacks are excluded.
The original exception is rethrown so grammY retains its existing error behavior.

### Telegram tool notification lifecycle

`hosts/telegram/runtime/TelegramToolMessages.ts` owns the Telegram message ID
shared by approval projection in `TelegramGatewayService` and execution rendering
in `TelegramRenderResponder`. Each submission/tool call/chat/topic combination
sends one message. Execution displays only `tool_call_reason`, with the tool label
as fallback for missing or malformed reasons. Each tool gets a separate message;
repeated events retain the same message. Successful completion leaves its content
unchanged. Failure or timeout edits it to preserve the original reason and append
an escaped HTML code block containing the short error. Reason text is bounded to
800 characters and errors to 2400; raw arguments and result payloads are omitted.

Approval remains authoritative in the versioned run interaction stream. Approval
messages and buttons reuse the same endpoint record; resolution removes buttons,
and execution replaces the approval text with the reason. Denied, expired and
cancelled approvals keep their explanation when an aborted result follows.
User cancellation does not create per-tool cancellation messages.

Pending Telegram approvals offer `Approve`, `Deny`, and `Auto for this chat`.
The Auto action validates the original approval target, expiry and exact active
submission before saving that chat's `permissionApprovalMode`. It preserves the
global default and all other chats. A successful save enables Auto for the live
run, resolves its valid pending approvals and publishes `chat.updated` for desktop
state. Later requests inherit the saved mode until the user selects Manual.
Duplicate, resolved, expired and old-run callbacks cannot change the mode; a save
failure leaves the approval pending for retry.


The transport serializes updates per tool endpoint, suppresses identical content,
and prevents late approval or execution updates from replacing terminal results.
Success advances the internal terminal state without a network edit, including
pruning terminal history to the latest 500 records. Pending and running records
remain until settled. Failed delivery can be retried; failed error edits use the
responder error logger and never create a second notification as fallback.

Assistant text and proactive sends retain safe Markdown rendering; private
streaming uses native drafts, while group replies edit persistent messages.
Tool notifications do not change the current Telegram conversation cursor.
No database schema or agent event contract changes are involved.

## Telegram delivery ownership

Proactive Telegram delivery keeps its receipt and transcript copy in the source
chat. `chat_telegram_targets` stores each chat's outbound recipient separately
from `chat_host_bindings`, which continues to route ordinary inbound messages.
`telegram_delivery_receipts` maps a bot/peer/topic/message tuple back to the
source message. `telegram_conversation_routes` stores the current conversation and
new text-message origins by bot/peer/topic; delivery and explicit replies advance
the current conversation. Commands resolve that same cursor; `/newchat` replaces it.
Existing host bindings remain the fallback and recipient discovery source. Persistence remains behind
`db/chat.ts`; transport handling remains in the Telegram tool and host adapter.
See [ADR 0032](../decisions/0032-telegram-delivery-source-routing.md) for resolution
order, ambiguity handling, failure semantics, and compatibility.
[ADR 0055](../decisions/0055-telegram-current-conversation.md) supersedes its
one-run reply routing rule.


### Telegram rich output and generation cancellation

`services/telegram/telegram-rich-text.ts` parses Markdown with the existing
remark ecosystem and emits a supported HTML subset. Inline code, fenced code
languages, nested emphasis, reference links, tables, lists and formulas retain
structure. Raw HTML is escaped, unsafe URL schemes are discarded, and images
remain alt text; model content cannot create active buttons or upload media.
`TelegramTextDelivery` selects classic HTML for short replies and Rich Messages
for headings, tables, formulas and long replies. Source is split before rendering
so every chunk has balanced tags and intact UTF-16 surrogate pairs. Rich chunks
use a 30000-character source ceiling; classic chunks use 3500. Explicit format
or unsupported-method rejections permit fallback; ambiguous network failures do
not cause automatic resend. Explicit 429 responses honor retry_after, with two
retries. Successfully delivered overflow receipts are retained.

Private previews use `sendRichMessageDraft` with `can_stop` and `keep_on_stop`,
refreshing every 15 seconds during quiet periods. An initial Thinking draft lets
the user stop before the first text token. Committed/terminal output becomes a
persistent message; failed or aborted runs preserve partial output. Group previews
continue editing persistent messages. The gateway explicitly subscribes to
`stopped_message_generation` and validates its private peer, topic and live draft
against the active responder before calling `RunService.cancel(submissionId)`.
The update has no separate user field. Stale, duplicate or finalized draft IDs
cannot cancel a subsequent run. Gateway shutdown disposes responders and cancels
its active submissions; completion clears their timers and tracking records.

Proactive sends allow up to 30000 source characters. Every resulting Telegram
message ID maps to the same source transcript entry. Partial network delivery
returns `success: true`, `deliveryComplete: false` and delivered IDs, displays a
local incomplete-delivery notice, and instructs the caller not to resend the full
message. Local recording success remains separate in `deliveryRecorded`.
See [ADR 0035](../decisions/0035-telegram-rich-output-and-drafts.md).

## Request composition diagnostics

ContextManager logs `context.prepared` for ordinary and compacted requests with
run identity, local token estimate/encoding, serialized provider-body bytes and
content-free protocol section sizes: system, tool schemas, conversation and tool
results. SystemPromptComposer supplies separate policy, Soul, skill catalog,
user and emotion policy sizes; worker specs supply their own policy size. These
metrics do not enter provider payloads or change tool exposure. Provider usage
remains a separate execution fact. Character/byte reductions are not token or cost
claims; candidate disclosure strategies still require fixed-task comparisons.

## Runtime context ownership

[ContextManager](agent-runtime/context/README.md) owns one run-local record history and prepares every model request.
Host maps persistence once and owns database/UI effects. Runtime compression shares compactContext with
persistent-summary prewarming; run-local summaries never write the database. Provider body preparation is
shared between counting and dispatch. See [ADR-0036](../decisions/0036-runtime-context-manager.md).

## Image display

`image_show` uses Main-owned immutable profile snapshots and the existing tool-result
message for Chat rendering and Telegram delivery receipts. Transport responders
connect to the Chat host result updater; receipt revisions flow through existing
message events. See [Image display](image-display.md) and
[ADR 0037](../decisions/0037-image-display-and-host-delivery.md).
