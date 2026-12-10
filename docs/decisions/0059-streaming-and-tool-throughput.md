# ADR 0059 — Request state, desktop previews and fetch scheduling

Status: Accepted<br>
Date: 2026-12-01

## Context

The Agent can serve overlapping chats and subagents. Provider parsers retain message
identity and partial tool arguments. Desktop needs timely progress and a complete
recovery point, while the host must persist completed steps and deliver ordered
tool events. Under the original schedule in [ADR 0044](0044-bounded-web-fetch-batch-concurrency.md),
one slow page also kept otherwise free content windows idle.

## Decision

- Each logical model request owns its adapter and its measured provider payload.
  A retry of that request can reuse the prepared bytes. Subsequent model steps
  prepare against the current plugin configuration. Credentials and prepared
  payloads remain run-local.
- Keep preview batching in the desktop transport. Deliver the first visible
  content promptly, coalesce subsequent appends and carry offsets. Structural
  changes and recovery use a full preview. A renderer that lacks the matching
  prefix can reacquire the current snapshot. Required message persistence,
  canonical step events and other host transports keep their ordering.
- Desktop step commits replace the corresponding preview through the existing
  committed-message event. Main retires that run's recovery snapshot when it
  delivers the commit. The renderer upserts the message and clears the preview in
  one transcript update, preserving the mounted assistant turn. Standalone clears
  and terminal lifecycle notifications keep their existing semantics.
- Schedule consecutive approval-free web fetches with a maximum of three in
  flight. A completion frees its slot. Non-fetch tools, approvals and user
  questions bound the eligible range. Deliver terminal progress per call and
  return results in model order. Stop admitting work on cancellation or a
  terminal tool outcome, then await the calls already in flight.

## Consequences

Streaming IPC carries additional text once per flush. The desktop retains one
recoverable preview per active stream. A slow page can finish after calls later
in its batch. Recovery and cancellation therefore use message and tool identity
instead of transport timing. Persisted assistant step replay and old chat rows keep
their existing formats. See the [implementation and acceptance guide](../guides/development/chat-throughput-implementation.md).
