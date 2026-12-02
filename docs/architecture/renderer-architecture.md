# Renderer architecture

Status: Current<br>
Owner: Renderer maintainers<br>
Last verified: 2026-07-30<br>
Scope: `src/renderer/src`<br>
Related specs: [Documentation governance](../specs/documentation-governance.md)<br>
Related implementation: [`src/renderer/src`](../../src/renderer/src)<br>

## Directory boundaries

Message persistence exposes current Renderer operations only; batch lookup by
message IDs remains a Main database operation for request materialization.
File tooling exposes single-file reads; the unused multi-file Renderer invoker,
IPC channel and shared result contract have been retired. Provider icon source
lookups and available-provider lists derive from the descriptor map directly.

The renderer uses domain-first feature ownership with explicit application,
shared, infrastructure, and development boundaries.

| Directory | Responsibility |
| --- | --- |
| `app/` | Bootstrap composition and the application shell |
| `features/` | Complete user-facing capabilities with colocated UI, state, hooks, services, and tests |
| `shared/` | Stable UI primitives, reusable components, assets, providers, contracts, hooks, libraries, and logging |
| `infrastructure/` | Electron IPC clients, renderer persistence adapters, application configuration orchestration, and renderer tool bridges |
| `dev/` | Dormant test pages and visual experiments excluded from production composition |

`main.tsx` is the renderer entry point. It initializes logging and the shared
application configuration store, injects runtime state accessors into renderer
tool bridges, then mounts `app/App.tsx`. The application shell composes feature
entry points such as chat, settings, and artifacts. Shared providers own stable
cross-feature contexts such as the active color theme.

Settings loads CodeMirror and its JSON language extension when either JSON
editor is opened. Both editors use the same Settings-local loading boundary.

A supervised A/B launch restores the selected chat from SQLite before React mounts.
The versioned handoff restores the composer draft and attachments, paused input queues,
per-chat selection and view preferences. A transcript opened mid-history retains its
visible message and relative viewport position. The renderer acknowledges readiness
after restoration. Deferred MCP configuration loads when the supervisor commits the slot.
Open dialogs, active runs, queued sends and pending IPC operations keep the current
window available until they finish. See [renderer handoff](../../src/renderer/src/features/chat/state/slotHandoff.ts).

## Feature ownership

`features/chat/` owns the chat shell, input, message rendering, runtime,
schedule, transcript state, confirmations, and welcome surface. Settings owns
provider, MCP, skill, plugin, memory, and knowledge-base management. Artifacts,
subagents, task planner, and workspace each own their renderer-side state and
behavior.

The chat feature composes `Message` rows inside the shared
`MessageScroller` registry. `ChatTranscriptScroller` is the sole transcript
scroll owner: it receives chat scroll hints, manages provider identity per
conversation, and passes top-occlusion and anchor metadata to the scroller.
Message row components own message content and operations while the shared UI
wrappers own layout primitives and the self-managed jump button. Feature code
keeps message identity stable across pending-to-committed assistant updates;
historical bodies mount immediately alongside their registry shells. Browser
`content-visibility:auto` and intrinsic sizing retain offscreen rendering
optimization without replacing fixed-height placeholders as history enters the
viewport. Local disclosure state remains mounted throughout the conversation.
The registry continues to own scrolling; transcript mounting no longer subscribes
to visibility updates.

`ChatSheet` owns selection request tokens and transient `sheetStore.chatLoading`
feedback. The coordinator owns a transient selection epoch, invalidated by
shell selection, New Chat/reset, and foreground ready-chat application that
changes the selected ID or UUID. A same-identity `CHAT_READY` refresh updates
metadata while preserving the epoch and any pending user selection.
`ChatSheet` captures it before its first await; `hydrateChat` also checks its
epoch and optional current-request predicate before committing state. Loading
cleanup follows the latest sheet request even when an external reset invalidates
its selection, so an obsolete request cannot clear newer feedback.
Stable callbacks and a memoized `ChatTitleList` isolate sheet transitions from
list reconstruction. `ChatWindow` retains its existing surface during loading
and renders loaded history immediately; Welcome exit and message entrance
animations remain scoped to fresh submissions/live responses. Implementation
contracts and acceptance evidence live in the
[history first-paint guide](../guides/development/chat-history-first-paint-optimization.md).

For successful pointer-driven history selection, ChatSheet publishes a transient
presentation request and ChatWindow animates one stable transcript surface using
the native Web Animations API. The 180ms opacity-only entrance leaves message
mounting, scroll ownership, the composer, and Artifacts unchanged. Keyboard and
reduced-motion paths keep immediate presentation. Lifecycle and verification
contracts live in the [window entrance guide](../guides/development/chat-window-entrance-animation.md).

Paused model questions are owned by `features/chat/toolUserQuestion/`, the
colocated `toolUserQuestionStore`, and `UserQuestionCard` in the chat input
surface. The hook hydrates Main-owned pending interactions and consumes their
required/resolved events. The card submits structured answers through the run
IPC adapter while the ordinary chat draft stays local and send actions remain
held.

Chat-level User Instruction remains part of chat session state and request
materialization. The `assistant` message role and assistant-message renderers
remain part of the transcript protocol. Assistant preset selection and
management have been removed from renderer composition and persistence.

`NextTaskSummary` appears above New Chat while ChatSheet is open. It shows only
the earliest pending task; running tasks are not treated as the next run.
Clicking the summary closes the sheet and sets transient `tasksPageOpen` view
state. Home presents `TasksPage` in the main content area, keeping ChatWindow
mounted. Only its chat body becomes inert and invisible at its existing size;
the shared Header and ChatSheetHover remain available. Selecting a chat or New
Chat leaves Tasks. The full page offers All / Active / History filters and a
compact responsive task list, starting directly with filters beneath the global
Header. There is no duplicate page heading or dedicated back button. Returning
via chat navigation restores the same
chat tree, including the composer draft and transcript scroll position.

The summary and full board reuse `useScheduledTasks`: each visible surface
reads a fresh global snapshot and subscribes to updates, releasing subscriptions
on unmount. Events during the initial read override that snapshot. Updates do
not navigate. TasksPage owns the full board and its existing cancel/dismiss
controls. Rows disclose the goal, schedule rule, timezone, full local timestamp,
and an execution-chat link. Without a result message the chat field displays `--`;
with a result it resolves that message’s chat UUID rather than the source chat.
Fixed UI copy and date formatting use English. Daily cron rules have a readable label; other
expressions remain literal. Relative day labels refresh every minute. Chat links
resolve the result message and persisted execution chat and use workspace setup plus guarded `hydrateChat`;
missing chats report an error and stale navigation is ignored. Artifacts has no Tasks tab. No database or IPC contracts change.

Tests remain beside the capability they verify. Every top-level feature owns an
`index.ts` public entry. Feature code imports another feature through that
entry, while imports inside the same feature may address its internal modules.
Reusable primitives move to `shared/` when ownership is broader than one
feature.

## Infrastructure boundaries

`infrastructure/ipc/` exposes a small capability-based module set:

- `system.ts` for window, path, directory, and emotion operations
- `integrations.ts` for MCP, skills, web, Telegram, and knowledge base
- `persistence.ts` for durable entity operations
- `providers.ts` for provider configuration and model discovery
- `run.ts` for chat-run commands and maintenance
- `events.ts` for shared IPC event subscriptions

`infrastructure/ipc/index.ts` is the public aggregation entry. The event module
maintains one Electron listener per channel and fans events out to renderer
subscribers. `infrastructure/persistence/` contains renderer adapters that call
the main-process database through this IPC boundary; renderer code does not own
the database connection.

`infrastructure/config/appConfig.ts` owns configuration hydration, persistence,
provider mutations, and configuration event subscriptions. Shared model
selectors consume the stable `shared/config/modelTypes.ts` contract, keeping
their dependency surface independent from configuration side effects.

Renderer tool bridges read optional chat and configuration context through the
accessor contract in `infrastructure/tools/runtimeContext.ts`. `main.tsx`
provides those accessors from the existing Zustand stores during composition.
This keeps tool transport independent from feature and shared stores while
preserving live state lookup and store singleton identity.

## Dependency rules

The dependency direction is `app -> features -> shared`. App and features may
consume infrastructure adapters at system boundaries. Shared code depends on
shared renderer modules. Infrastructure code depends on shared renderer modules
and external contracts. Application composition injects state accessors when an
infrastructure adapter needs live runtime context.

`pnpm run check:renderer-boundaries` scans all renderer TypeScript modules and
resolves alias, relative, export-from, and dynamic imports. It enforces these
rules:

- Production composition and application layers do not consume `dev/` modules.
- `features/`, `shared/`, and `infrastructure/` stay independent from the root
  `main.tsx` composition entry and `app/` composition modules.
- `shared/` depends on `shared/` renderer modules.
- `infrastructure/` depends on `shared/` renderer modules and external modules.
- `features/` depends on shared and infrastructure modules; each cross-feature
  dependency resolves through the target feature `index.ts`.
- `app/` is the composition root and may compose every renderer layer.

Add a public feature export deliberately when another feature needs a
capability; keep implementation modules behind their owner boundary.

`pnpm run check:renderer-doc-paths` scans active Markdown outside
`docs/archive/` and `docs/reference/`. It verifies every literal
`src/renderer/src` path in prose, Markdown links, inline code, and fenced code
blocks. It also verifies `@renderer/*` aliases in inline and fenced code. Alias
references resolve extensionless modules, index modules, explicit files, and
directories from `src/renderer/src`; trailing sentence punctuation and source
line suffixes remain outside literal filesystem paths. Update documentation
paths in the same change that moves renderer source files.

Production component names describe their stable role. Standalone design
prototypes keep their implementation in the `dev/` layer.

## Verification

Directory migrations must preserve IPC channel payloads, Zustand singleton
identity, Vitest mock targets, and renderer aliases. Run these gates after a
structural change:

```bash
pnpm run typecheck
pnpm run check:renderer-boundaries
pnpm run check:renderer-doc-paths
pnpm run test:renderer-architecture
pnpm test:run
pnpm build
git diff --check
```

### Renderer run ingress and message revisions

Home owns one app-lifetime run ingress. Desktop submit registers its control context; scoped external runs are observed automatically. Schedule notifications no longer own ordinary run message consumption. Transcript snapshots merge with buffers by the Main-assigned `messages.revision`; older messages cannot replace newer committed state. See [ADR 0028](../decisions/0028-renderer-run-ingress-and-message-revisions.md).
