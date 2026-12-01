# Desktop streaming previews

The model loop emits ordered facts. The host reducer folds visible text, reasoning,
and tool changes into a preview. A response ID, model name, usage, or finish reason
does not change the displayed segment. Usage still reaches its own host event.

The desktop transport sends the first preview and each structural change immediately
as `preview.updated`. For appends to an open text or reasoning segment it retains
the latest cumulative patch for up to 16 ms. It sends the new suffix once as
`preview.segment.appended`, with the segment ID and UTF-16 offset. Text appends
also carry the expected offset in the message body. Whitespace counts towards
both offsets. Other host adapters keep their existing ordered projections.

Before a structural, tool, commit, clear, or terminal event, the transport flushes
the previous append. A correction replaces the preview with a snapshot. Renderer
ingress applies the new suffix to the matching chat and segment immediately.

When the renderer subscribes, it requests live snapshots via `run:preview:replay`.
A missing segment or offset mismatch requests a snapshot of that run. Main sends
the latest preview, including any unflushed text, on the same ordered event
channel. Clear and terminal events release the cached snapshot and timer.
Persistent transcript rows and run traces retain their existing commit boundaries.

Implementation: [desktop transport](../../src/main/orchestration/chat/run/infrastructure/desktopPreviewTransport.ts),
[renderer ingress](../../src/renderer/src/features/chat/runtime/chatRunEvent.ts),
and [segment updates](../../src/shared/run/messagePatch.ts).
