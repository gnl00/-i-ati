# Chat transcript scrolling

Last verified against source: 2026-10-14.

## Ownership

[ChatTranscriptScroller](../../src/renderer/src/features/chat/shell/ChatTranscriptScroller.tsx)
resolves scroll hints, stable row identity, overlay margins and search correction.
The shared [MessageScroller wrapper](../../src/renderer/src/shared/components/ui/message-scroller.tsx)
and provider own following, anchors, manual browsing, prepend preservation and
resize measurement. [ChatWindow](../../src/renderer/src/features/chat/shell/ChatWindow.tsx)
retains the plan overlay measurement, Welcome, side panel and input layout.
TanStack Virtual and the old scroll controller have exited production.

## Native boundary bounce

The [main window](../../src/main/main-window.ts) enables Electron's
`webPreferences.scrollBounce` only on macOS. Chromium owns the boundary
rubber-banding; MessageScroller retains following, anchors and navigation.
The viewport keeps `overflow-y-auto` and `overscroll-contain`, which prevents
scroll chaining to its ancestors while allowing local boundary feedback.
There is no application-level wheel interception or spring animation for bounce.

This preference applies to all scrollable regions in the main window, including
Settings, the chat sheet and nested message content. Each region retains its
existing overflow and chaining rules. Windows and Linux keep their platform
defaults. The preference is applied when the window is created, so main-process
changes require restarting the app. Real trackpad acceptance should cover both
transcript edges, short content, streaming, Scroll to latest, nested scrolling,
and Light/Dark at normal and compact window sizes.

## Provider and items

The provider is keyed by `chatUuid` and uses `autoScroll`,
`defaultScrollPosition="end"`, `scrollEdgeThreshold=80`,
`scrollPreviousItemPeek=24` and the live top-overlay height as `scrollMargin`.
The content also uses this height as `padding-block-start` so the first row has
real layout space at scroll position zero.

Rows use stable string `messageId` values. Renderable user and assistant messages
become items; standalone tool records remain model context and do not create empty
transcript gaps. User items set `scrollAnchor=true`. Pending-to-committed assistant
rows retain their stable React identity.

Restoring a cached conversation reconciles persisted rows and renderer events
through one message-ID index. Rows keep database order and stable references
unless a newer revision replaces them. Buffered rows without IDs append in
arrival order.

When a run publishes a committed assistant message, the renderer upserts it and
clears its chat's ephemeral preview in a single store update. The visible chat
and its buffer use the same result, and a background commit updates only its
own buffer.

All message bodies mount immediately; history does not replace fixed-height
loading placeholders when scrolling into view. History items retain
`content-visibility:auto` and intrinsic size for browser rendering optimization.
React mounting and effects still run for the whole transcript, so long-history
opening cost requires Electron acceptance alongside first upward scroll stability. The current user,
current assistant, pending assistant and explicit search target use real layout
visibility. ResizeObserver recalculates sizes when content expands or wraps.

User-message image attachments render in a bounded thumbnail strip above the
text bubble, inside the same registered MessageScroller item. Image dimensions
do not contribute to text collapse measurement. At most four thumbnails render;
the last tile summarizes the remaining images, while the dialog can navigate
all original URLs. Image-only messages omit the text bubble. Inline Markdown
images remain in the text. This is a renderer presentation split: original
message content/order, model requests, persistence and shared copy operations
retain their existing contracts. The preview uses Radix modal primitives for
focus trapping and Escape, and returns focus to the current image's thumbnail
(or the summary tile for hidden images). The shared [ImageViewer](../../src/renderer/src/shared/components/image-viewer/ImageViewer.tsx),
also used by ChatInput attachments, owns the Radix viewer and delegates motion
to its internal `useImagePreviewMotion` hook. Each caller supplies its thumbnail
and visible bounds; transcript overlay margins and summary-tile mapping remain
in `UserMessageImages`. Attachment replacement or clearing dismisses stale
previews and cancels pending animations. The hook owns cancellable WAAPI animations. Pointer entry expands from contained image pixels
in the thumbnail (220ms); exit remeasures the current thumbnail (180ms). Missing,
offscreen or top-overlay-covered sources fade instead; the visible top boundary
includes the transcript item's computed `scrollMarginBlockStart`. Closing during entry captures the current
computed transform before cancellation. Image navigation stays within the viewer;
keyboard, reduced motion and missing WAAPI use immediate state changes. Resize,
reduced-motion changes and unmount cancel stale animations. No animation changes
the transcript item's layout or scroll anchor.

Long user messages expand and collapse without a height transition. On explicit
collapse, the user-message component checks its registered item's top against
the viewport and the item's top scroll margin. If the top is obscured, it calls
the provider's `scrollToMessage()` with start alignment and instant behavior
after the collapsed DOM commits. A visible top and expansion do not request a
scroll correction; the provider retains scroll ownership and following behavior.

The user-message tests cover short and long content, the overflow buffer,
accessible toggle labels, attachment/text separation, image preview navigation,
load failures, focus return, reversible preview motion, immediate-motion fallbacks,
deferred measurements, and collapse correction with
visible, offscreen, and overlay-obscured item tops. Run the focused suites and
renderer checks with:

```sh
pnpm exec vitest run src/renderer/src/features/chat/message/user-message/__tests__/UserMessage.test.tsx src/renderer/src/features/chat/message/user-message/__tests__/UserMessageImages.test.tsx src/renderer/src/features/chat/message/user-message/__tests__/UserMessageImages.motion.test.tsx src/renderer/src/features/chat/shell/__tests__/ChatImageGallery.test.tsx src/renderer/src/features/chat/message/__tests__/ChatMessageComponent.test.tsx src/renderer/src/features/chat/shell/__tests__/ChatTranscriptScroller.primitive.test.tsx
pnpm exec vitest run src/renderer/src/features/chat/shell/__tests__/ChatTranscriptScroller.test.ts src/renderer/src/features/chat/shell/__tests__/ChatTranscriptScroller.mounting.test.tsx src/renderer/src/features/chat/shell/__tests__/ChatWindow.message-scroller.test.tsx
pnpm exec eslint src/renderer/src/features/chat/message/user-message/index.tsx src/renderer/src/features/chat/message/user-message/user-message-images.tsx src/renderer/src/shared/components/image-viewer/use-image-preview-motion.ts src/renderer/src/shared/components/image-viewer/ImageViewer.tsx src/renderer/src/shared/components/image-viewer/PreviewImage.tsx src/renderer/src/features/chat/shell/ChatImageGallery.tsx src/renderer/src/features/chat/message/user-message/__tests__/UserMessage.test.tsx src/renderer/src/features/chat/message/user-message/__tests__/UserMessageImages.test.tsx src/renderer/src/features/chat/message/user-message/__tests__/UserMessageImages.motion.test.tsx
pnpm run typecheck:web
pnpm run check:renderer-boundaries
pnpm run test:renderer-architecture
pnpm run check:renderer-doc-paths
git diff --check
```

## Navigation and user intent

| Trigger | Target and behavior |
| --- | --- |
| Initial transcript mount | Latest position through provider end default |
| Conversation-switch hint | Resolved hint index and alignment |
| User-sent hint | Exact user row; the new user anchor establishes the reading start |
| Search-result hint | Exact message, start alignment, then one layout-frame correction |
| Latest button | Scroll to end and restore following; also complete current static assistant playback |

Hints are consumed once at the transcript boundary. Search first calls
`scrollToMessage()` and then uses `scrollIntoView()` with real target geometry;
scroll margins keep the result below the overlay. Wheel, touch and scroll-key
input pass to the provider. User history browsing releases following; the
`MessageScrollerButton` uses the provider's end state for visibility and recovery.

Manual wheel, touch and scroll-key input immediately cancels the previous
automatic-scroll grace period. Upward or undirected input releases following;
downward wheel/key input at the actual bottom retains or restores it even when
the browser emits no scroll event. An upward scrollbar movement
also releases following, including movement inside the 80px button threshold.
Content resize and queued state commits preserve manual browsing. Following
resumes when the viewport moves downward to the actual bottom (within the
primitive's 0.5px rounding tolerance), or through Scroll to latest. The 80px
threshold continues to control button visibility independently of following.
Downward recovery accepts subpixel movement. While following, a content shrink
that clamps the viewport to its new bottom keeps following active; an upward
movement away from that bottom releases it.
Dragging or selecting text inside expanded reasoning pauses automatic bottom
following and Chromium's native scroll anchoring in that viewport. Existing
user-message anchor and manual-scroll behavior still apply. Clearing the
selection or navigating to the latest message releases the pause.
Interrupting an active automatic scroll also stops the browser's in-flight
smooth scroll at the current position, so its final animation frames cannot
continue moving a manual reader.

## Dependency patch and verification

The local `@shadcn/react@0.3.0` pnpm patch registers existing anchors on initial
content mount. This prevents an equal-size row replacement from being mistaken
for a new user anchor. It also separates the button's edge threshold from
following recovery and clears automatic-scroll state on native input, preventing
small upward scrolls from being pulled back to the bottom on resize. The anchor
patch references shadcn/ui issue #11128. Recheck both fixes on dependency upgrades
and remove each when its upstream fix is present.

[Manual-scroll regression tests](../../src/renderer/src/features/chat/shell/__tests__/MessageScroller.scroll-intent.test.tsx)
exercise the installed, patched primitive with wheel, keyboard, touch and
scrollbar input; queued state commits; content growth and shrink; subpixel
downward recovery; and interruption immediately after Scroll to latest. Run them with:

```sh
pnpm exec vitest run src/renderer/src/features/chat/shell/__tests__/MessageScroller.scroll-intent.test.tsx
```

[ChatWindow integration tests](../../src/renderer/src/features/chat/shell/__tests__/ChatWindow.message-scroller.test.tsx)
and the transcript tests protect provider parameters, row identity and hint
behavior. Previous automated results remain in the
[implementation archive](../archive/2026/chat/2026-09-29-message-scroller-integration.md).
They are historical results. The 2026-10-14 fix also checks the production shared
wrapper in isolated Electron windows with native macOS bounce, Light/Dark and
wide/compact sizes. Physical input in the original conversation, long-history,
live streaming and nested-scroll acceptance remain in
[Electron acceptance](../work/plans/chat/message-scroller-integration-implementation.md).
