// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureSlotState, restoreSlotState } from '../slotHandoff'
import { useChatStore } from '../chatStore'
import { useChatInputQueueStore } from '../../input/chatInputQueueStore'
import { getInitialComposerDraft, registerComposerCapture, type ComposerHandoff } from '../../input/composerHandoff'

const draft: ComposerHandoff = {
  text: '未发送的 draft',
  attachments: [{ id: 'a', filename: 'pasted-text-1.txt', text: 'attachment' }],
  pastePositions: [['a', 2]], selection: [2, 5], focused: true
}

beforeEach(() => {
  vi.stubGlobal('electron', { hasPendingInvokes: () => false })
  useChatStore.setState(useChatStore.getInitialState(), true)
  useChatInputQueueStore.setState({ owners: {} })
  registerComposerCapture(() => draft)
  document.body.replaceChildren()
  localStorage.clear()
})

describe('slot handoff', () => {
  it('round-trips the selected chat, draft, attachments, view, and paused queue through JSON', async () => {
    localStorage.setItem('vite-ui-theme', 'dark')
    localStorage.setItem('username', 'Ada')
    useChatStore.setState({
      currentChatId: 19, currentChatUuid: 'chat-19', artifactsPanelOpen: true,
      imageSrcBase64List: ['data:image/png;base64,QQ=='], userInstruction: 'Use the repo'
    })
    const queue = {
      chatUuid: 'chat-19', submissionId: 'previous', paused: true, editingMessage: null,
      messages: [{ status: 'queued' as const, id: 'q', text: 'follow up', images: [] }]
    }
    useChatInputQueueStore.setState({ owners: { 'chat:chat-19': queue } })
    const snapshot = JSON.parse(JSON.stringify(captureSlotState()))
    localStorage.clear()
    const hydrateChat = vi.fn(async (id: number): Promise<void> => {
      useChatStore.setState({ currentChatId: id, currentChatUuid: 'chat-19' })
    })
    useChatStore.setState({ ...useChatStore.getInitialState(), hydrateChat }, true)
    useChatInputQueueStore.setState({ owners: {} })

    await restoreSlotState(snapshot)
    expect(hydrateChat).toHaveBeenCalledWith(19)
    expect(getInitialComposerDraft()).toEqual(draft)
    expect(useChatStore.getState()).toMatchObject({
      artifactsPanelOpen: true, userInstruction: 'Use the repo', imageSrcBase64List: ['data:image/png;base64,QQ==']
    })
    expect(useChatInputQueueStore.getState().owners['chat:chat-19']).toEqual(queue)
    expect(localStorage.getItem('vite-ui-theme')).toBe('dark')
    expect(localStorage.getItem('username')).toBe('Ada')
  })

  it('rejects invalid state and a chat ID reused by another UUID', async () => {
    const snapshot = captureSlotState()
    await expect(restoreSlotState({ ...snapshot, version: 2 })).rejects.toThrow()
    useChatStore.setState({ hydrateChat: async (): Promise<void> => {} })
    await expect(restoreSlotState({ ...snapshot, chat: { id: 2, uuid: 'wrong' } })).rejects.toThrow('identity changed')
  })

  it('keeps the active slot when work, edits or IPC are outstanding', () => {
    useChatStore.setState({ runPhase: 'submitting' })
    expect(() => captureSlotState()).toThrow('chat activity')
    useChatStore.setState({ runPhase: 'idle' })
    const dialog = document.createElement('dialog')
    dialog.open = true
    document.body.append(dialog)
    expect(() => captureSlotState()).toThrow('open dialog')
    dialog.remove()
    vi.stubGlobal('electron', { hasPendingInvokes: () => true })
    expect(() => captureSlotState()).toThrow('pending app operations')
  })
})
