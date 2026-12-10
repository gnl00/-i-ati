# Assistant whole-turn work group

Updated: 2026-10-14.

## Presentation contract

The contract below describes detailed output. Desktop Chat also supports Clean
output through the icon-only toggle immediately to the right of Approval in the
composer toolbar. Optional application config `cleanOutput` is persisted through
the existing config repository, defaults to false, and applies to current/history
presentation only. It does not change agent requests or persisted messages.

Clean output mounts only one status row while the current turn is submitting,
streaming or cancelling. Intermediate committed steps and buffered text never
reveal an answer early. Once terminal lifecycle processing leaves those phases
(including post-run title/compression work), successful responses mount all
Markdown and images immediately. `CleanOutputReveal` applies the approved 650ms
continuous downward opacity mask once for an observed live Clean run. Text data
and final layout remain stable. User scroll intent, selection, reduced motion,
or loss of latest position removes the mask immediately. History, post-completion
mode toggles and failed/stopped responses remain immediate. Clean output disables
token playback; persisted typewriter completion is retained. The shared transcript
scroller continues to own anchoring and receives the final content size at mount.
The existing model header remains; answer operations are hidden while
buffering. Approval and user-question controls remain in the composer.

`projectCleanOutputContent()` in the assistant message model owns the independent
answer-selection boundary: initially it keeps visible nonblank text, user image
tools and errors. `projectCleanOutputStatus()` derives semantic progress from
ordered segments, active tool counts and pending interactions, returning an
explicit phase and label. The phase selects the loading or waiting icon independently
of label text. It reuses
`getReasonFromToolCall()` to display the latest active `tool_call_reason`, including
partial streamed JSON args; the reason is the summary and a separate static badge shows `1 tool` / `N tools`,
followed by whole-task elapsed time. Without a reason, the tool name or
`Using tools…` remains. Generic labels are
fallbacks. Reasoning contributes a single-line second-sentence preview only after
that sentence is complete while streaming. Until then the row shows `Thinking…`.
Ended reasoning falls back to its first sentence when no second exists, or
`Working…` when empty. Native Intl sentence segmentation handles sentence boundaries;
further sentences leave the preview stable. Tool and interaction statuses take
priority. Full reasoning, other tool arguments and tool output stay out of the
status label. Failed, stopped and
incomplete runs retain partial text and their outcome; empty results get an
explicit fallback. Switching mode is reversible without data migration.

The active Clean status row uses an optional current-stage detail projection.
Clicking its select-none label expands only current reasoning, active tools, or
current response text. Reasoning/text have no repeated heading; tools reuse
the ordinary Work details `AssistantSupportSegmentList` / `ToolCallGroup` chain
with inline parameter/result expansion. Thinking uses its shared content panel
without another heading. Empty working and interaction states have no expansion action.
Expanded thinking and writing reuse local token typewriter playback; appends
continue the same segment, closing stops it and reopening replays current content.
Reduced motion displays content immediately. This preview never persists final
answer playback completion. Expanded content remains selectable, and the user's open choice survives stage
changes. Completion returns to the existing answer reveal.

The status row coalesces rapid updates into the latest 150ms target, with immediate
waiting/stopping feedback. A persistent glyph-clipped highlight sweeps over the
base label every 2000ms during working/thinking/tools/writing. Approved variant B
strengthens Light/Dark contrast while retaining the 400% background and existing
40/50/60% highlight stops; summary changes use a 150ms fade/blur/vertical swap on an outer layer, then
the inner text begins its delayed shimmer. Metadata and icon stay outside the
swap; unchanged labels keep their animation nodes. Approval, questions, stopping, reduced motion and forced colors
keep readable static text. A LoaderCircle icon rotates during busy states and stays static with reduced motion.
Waiting/stopping keep their static semantic icons. The badge has no
comet animation. Screen readers receive only the atomic status label.
See [Design](../../DESIGN.md) for the visual contract and reference motion.

A single assistant message owns one stable work disclosure from its first visible
support segment. Reasoning, tools and errors remain in transcript order
inside that disclosure. All text segments stay outside in their original text
order, including progress commentary. Later tools or reasoning never move earlier
text into the disclosure. Ordinary text has no reliable commentary/answer marker,
so the renderer preserves its visibility instead of inferring intent from position.
Ordinary text arrivals never close a work window or create another disclosure.

The disclosure is expanded during the run, including answer streaming and tool
execution. It automatically collapses only after normal whole-loop completion.
All text remains outside. Failed, aborted, incomplete and pending-tool
states stay expanded. A user's explicit open/closed choice survives updates;
focusing a control inside the process pins it open so completion cannot hide focus.
A newly failed, aborted or incomplete outcome reopens previously collapsed work.
The same mounted outer panel is retained across status changes.

The header uses quiet secondary text and a small chevron, with elapsed seconds and
a tool count when available. Both values use subtle neutral badges (`9s`,
`3 tool calls`) without dot separators. The two independent Soft badges have a
20px height, 5px corner radius, 6px horizontal padding, 10.5px tabular text and
a 5px gap. Light uses the inset surface at 45% opacity; Dark uses the raised
Chat surface at 55%. Secondary text uses 85% opacity in both themes. The badge
group stays 8px from the label and shares the header's disclosure action. The
header reserves 32px so the first tool badge fits in the existing row.
Labels and disclosure actions use English.
It has no card border. Current reasoning uses one 32px disclosure row and one 32px
line of recent text. The existing desktop preview batches appear immediately,
with a 100ms opacity transition on newly appended inline text. A corrected preview
and reduced-motion mode show immediately. When a tool appears, the active preview
settles to one summary row and the tool occupies the second row in the same update.
Tool rows emphasize the action reason or tool name and retain inline parameters
and output. Pending, running and completed tool summaries share a 32px height.
Standalone tool inspectors and Clean output keep their existing layouts.

An explicit reasoning disclosure choice is scoped to the mounted assistant turn
and keyed by its generated step and reasoning block. Adjacent reasoning blocks
keep their member identities and use their most recent explicit choice. Expanded
reasoning uses full Markdown through the tool handoff. Dragging or selecting text
pauses updates to that panel and automatic bottom following. The panel resumes
the latest content when the selection clears.

## Completion ownership and compatibility

Main's `AgentRenderStateReducer` derives `workStatus` and `workEndedAt` from terminal
loop events. Step completion alone saves `running`. A completed loop whose final
step has unified `finishReason: stop` saves `completed`; other finish reasons save
`incomplete`. Failed and aborted loops retain their own statuses. The host emits a
committed-message update before terminal lifecycle notification. `ChatRenderMapper`
copies these optional fields into the JSON message body, so history preserves the
same distinction without a database schema migration.

The renderer keeps the current message open while its run is active even if the
terminal message update has arrived. A persisted `running` message without a live
run is shown as incomplete. Legacy messages without metadata use visible answer,
error and pending-tool evidence; old histories cannot recover lost finish reasons.
Metadata does not enter provider prompts or change the agent loop's continuation.

Provider normalization uses the existing adapters. Responses checks for client
function calls before completion. Gemini non-success finish reasons and Claude
pause/refusal/context-limit reasons must not become a normal stop. This change
preserves Claude `pause_turn` as a non-success outcome; automatic server-tool
continuation is outside this presentation change.

## Implementation and verification

- `assistantSupportGrouping.ts` only merges adjacent reasoning and groups adjacent
  tools; ordinary text remains an ordering boundary, never a completion signal.
- `AssistantMessageBody.tsx` keeps all text outside one support-only work panel.
- `AssistantCompletedWorkGroup.tsx` owns expansion, focus preservation and timing.
- On Desktop, a step commit replaces its preview in one transcript update.
  Pending and persisted rows share the same mounted assistant component. An
  equivalent reasoning block retains its disclosure and selection, and a
  tool-only commit keeps the assistant footer hidden until there is committed
  answer text or the run settles.
- The transcript scroller owns following. The compact preview uses a clipped
  line of text and changes only opacity as content arrives.

Tests cover terminal metadata, provider finish reasons, one stable group, answer
streaming, text followed by tools/reasoning and closing text, pending/error states,
manual expansion, native selection and focused controls. Verify the
Electron surface in Light/Dark at normal and compact widths, including completion,
reopen, failure and viewport anchoring. For renderer-only text visibility changes,
run the assistant-message suites, web typecheck and affected ESLint. Run the
applicable architecture and documentation path checks when imports or paths change.
Changes to shared terminal metadata or render lifecycles also require both
typechecks and full coverage.

Tool rows use `ToolCallGroup`, including single-tool fallback and development
previews. The standalone `ToolCallResult` card is removed; its module retains
shared trigger, timing, approval and inspector presentation used by the group
and Tools inspector. Tool rows expand inline rather than opening the Tools tab.

Both work headers share a neutral tool-count badge followed by plain muted
tabular duration, with no dot separators. Work details counts cumulative calls
and total run duration. Clean mode counts active calls and uses the same workStartedAt / workEndedAt
as Work details for whole-task elapsed time. Phase and summary updates never
restart the timer, including waiting/stopping states.

`WorkProgressMetadata` owns the shared Work details duration calculation and
clock for both modes. Neither header keeps a separate timer. Live preview uses
the current turn user-message timestamp (or pending submission timestamp), so
missing assistant createdAt does not hide the total time.

Clean mode places total duration immediately after the state icon and before
the changing summary; the active-tool badge stays after the summary. Both
metadata placements reuse WorkProgressMetadata, with only the leading duration
instance running the clock.

### Content-only assistant records

When an assistant record has no raw segments, transcript projection uses its
nonempty `content` text (including text parts in array content). This supports
Telegram delivery records and older content-only messages in both clean and
expanded output. Existing segments remain authoritative, including segments
hidden from the transcript; their presence disables the content fallback.
