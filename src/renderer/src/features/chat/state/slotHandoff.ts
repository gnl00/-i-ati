import { z } from 'zod'
import { SLOT_CAPTURE, SLOT_CAPTURED, SLOT_HANDOFF_VERSION, SLOT_RESTORE } from '@shared/constants/slotHandoff'
import { useChatInputQueueStore } from '../input/chatInputQueueStore'
import { captureComposerDraft, restoreComposerDraft } from '../input/composerHandoff'
import { useChatStore } from './chatStore'
import { useSheetStore } from './sheetStore'

const attachment = z.object({ id: z.string(), filename: z.string(), text: z.string() })
const images = z.array(z.string().nullable())
const queueOwner = z.object({
  chatUuid: z.string().nullable(),
  submissionId: z.string().nullable(),
  messages: z.array(z.object({
    id: z.string(), status: z.literal('queued'), text: z.string(),
    images, textAttachments: z.array(attachment).optional()
  })),
  paused: z.boolean(),
  editingMessage: z.null()
})

const snapshotSchema = z.object({
  version: z.literal(SLOT_HANDOFF_VERSION),
  chat: z.object({ id: z.number().int().positive(), uuid: z.string().min(1) }).nullable(),
  view: z.object({
    selectedModelRef: z.object({ accountId: z.string(), modelId: z.string() }).optional(),
    selectedThinkingLevel: z.string().optional(),
    userInstruction: z.string(),
    permissionApprovalMode: z.enum(['manual', 'auto']),
    imageSrcBase64List: images,
    webSearchEnable: z.boolean(),
    tasksPageOpen: z.boolean(),
    artifactsPanelOpen: z.boolean(),
    artifactsActiveTab: z.enum(['stats', 'tools', 'preview', 'files']),
    toolCallInspectorSelection: z.object({
      chatUuid: z.string(), segmentId: z.string(), toolCallId: z.string().optional()
    }).nullable()
  }),
  readingPosition: z.object({ messageId: z.string(), offset: z.number() }).nullable(),
  collapsedChatGroups: z.array(z.string()),
  composer: z.object({
    text: z.string(),
    attachments: z.array(attachment),
    pastePositions: z.array(z.tuple([z.string(), z.number().int().nonnegative()])),
    selection: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).nullable(),
    focused: z.boolean()
  }),
  queues: z.record(z.string(), queueOwner),
  preferences: z.object({ username: z.string().nullable(), theme: z.string().nullable() })
})

function captureReadingPosition(): { messageId: string; offset: number } | null {
  const viewport = document.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]')
  if (!viewport || viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1) return null
  const top = viewport.getBoundingClientRect().top
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const bounds = row.getBoundingClientRect()
    if (row.dataset.messageId && bounds.bottom > top) {
      return { messageId: row.dataset.messageId, offset: bounds.top - top }
    }
  }
  return null
}

export function captureSlotState(): z.infer<typeof snapshotSchema> {
  if (window.electron.hasPendingInvokes()) throw new Error('Wait for pending app operations to finish')
  if (document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) {
    throw new Error('Close the open dialog before switching slots')
  }
  const state = useChatStore.getState()
  const sheet = useSheetStore.getState()
  if (sheet.chatLoading || state.pendingUserMessage || state.runPhase !== 'idle' ||
    Object.values(state.runUiByChatUuid).some(run => run.runPhase !== 'idle' ||
      run.postRunJobs.compression === 'pending' || run.postRunJobs.title === 'pending')) {
    throw new Error('Wait for chat activity to finish')
  }
  if (Boolean(state.currentChatUuid) !== Boolean(state.currentChatId)) {
    throw new Error('Wait for chat selection to finish')
  }
  const queues = useChatInputQueueStore.getState().owners
  if (Object.values(queues).some(owner => owner.submittedDraft || owner.failedDraft || owner.editingMessage ||
    owner.messages.some(message => message.status === 'inserting' || !owner.paused))) {
    throw new Error('Finish editing or sending queued messages before switching slots')
  }
  const {
    selectedModelRef, selectedThinkingLevel, userInstruction, permissionApprovalMode, imageSrcBase64List,
    webSearchEnable, tasksPageOpen, artifactsPanelOpen, artifactsActiveTab, toolCallInspectorSelection
  } = state
  return snapshotSchema.parse({
    version: SLOT_HANDOFF_VERSION,
    chat: state.currentChatId ? { id: state.currentChatId, uuid: state.currentChatUuid } : null,
    view: {
      selectedModelRef, selectedThinkingLevel, userInstruction, permissionApprovalMode, imageSrcBase64List,
      webSearchEnable, tasksPageOpen, artifactsPanelOpen, artifactsActiveTab, toolCallInspectorSelection
    },
    composer: captureComposerDraft(),
    readingPosition: captureReadingPosition(),
    queues,
    collapsedChatGroups: [...sheet.collapsedChatGroups],
    preferences: { theme: localStorage.getItem('vite-ui-theme'), username: localStorage.getItem('username') }
  })
}

export async function restoreSlotState(raw: unknown): Promise<void> {
  const state = snapshotSchema.parse(raw)
  if (state.chat) {
    await useChatStore.getState().hydrateChat(state.chat.id)
    const chat = useChatStore.getState()
    if (chat.currentChatUuid !== state.chat.uuid) throw new Error('Chat identity changed during handoff')
    if (state.readingPosition) {
      const { messageId, offset } = state.readingPosition
      const index = chat.messages.findIndex(row => String(row.id) === messageId)
      if (index >= 0) chat.setScrollHint({
        type: 'conversation-switch', chatUuid: state.chat.uuid, index, align: 'start', viewportOffset: offset
      })
    }
  }
  useChatStore.setState(state.view)
  useChatInputQueueStore.setState({ owners: state.queues })
  useSheetStore.setState({ collapsedChatGroups: new Set(state.collapsedChatGroups) })
  restoreComposerDraft(state.composer)
  // Each packaged slot can have a distinct file URL. Carry the application's origin-local preferences.
  for (const [key, value] of [['username', state.preferences.username], ['vite-ui-theme', state.preferences.theme]] as const) {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  }
}

export async function initializeSlotHandoff(): Promise<void> {
  const ipc = window.electron.ipcRenderer
  const snapshot: unknown = await ipc.invoke(SLOT_RESTORE)
  if (snapshot !== null) await restoreSlotState(snapshot)
  ipc.on(SLOT_CAPTURE, (_event, id: string) => {
    try {
      ipc.send(SLOT_CAPTURED, id, { ok: true, snapshot: captureSlotState() })
    } catch (error) {
      ipc.send(SLOT_CAPTURED, id, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  })
}
