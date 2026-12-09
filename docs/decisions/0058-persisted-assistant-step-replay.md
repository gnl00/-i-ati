# ADR 0058: Persist literal assistant steps for Chat replay

Date: 2026-11-02

Status: Accepted

## Context

Within a run, model history contains one assistant response per completed step,
followed by that step's tool results. Chat displays and persists a single folded
assistant message per visible turn. Reimporting that display message merged tool
calls and reasoning from different steps, placed final text before earlier tool
results, and could trim literal text. The next turn therefore changed previously
sent provider messages and reduced reusable prompt prefixes.

## Decision

Keep ordered `assistantSteps` in the existing assistant message JSON. Each entry
contains the completed step's literal `content`, optional `reasoning`, and original
`toolCalls`. The shared host render reducer captures these fields from completed
step facts before display folding. Chat's committed message persists them alongside
its existing display content and segments. Tool progress and terminal render updates
retain the entries; steering starts a new assistant message and step list.

History preparation expands saved steps and interleaves their matching tool results
in call order, before mapping to runtime context records. Each restored assistant
record uses only that step's reasoning. Unmatched calls and orphan results retain
the existing filtering rules. Failed, aborted, and incomplete retry drafts do not
enter an existing completed-step list, matching the runtime transcript boundary.

## Consequences

- No SQL migration is needed. Existing JSON serialization, deletion and fork copying
  carry the metadata. UI content, segments, search and message grouping stay intact.
- Assistant text, reasoning and call arguments are duplicated in local message JSON;
  they follow the same chat retention lifetime. These snapshots contain no additional
  provider credentials or raw tool results.
- Legacy messages without saved steps retain their existing import behavior. Exact
  original steps cannot be guaranteed from folded display data, so there is no
  speculative backfill. Exact replay applies to newly captured steps.
- With unchanged request settings and no context compression, saved completed
  assistant/tool sequences reproduce the runtime provider messages. Thinking-mode
  switches, system/tool changes, context budgeting and provider cache policy remain
  separate sources of prefix changes or cache misses.

## Verification

`ChatHistoryReplay.test.ts` drives real host render events through Chat persistence
mapping, reloads the JSON rows, and compares complete provider message arrays against
runtime records at each completed tool batch and after a new user turn. It covers
thinking enabled/disabled, reversed tool completion order, a textless tool response,
literal whitespace, failure/retry/cancellation, and steering. Preparation tests cover
unmatched calls and orphan results in saved steps.
