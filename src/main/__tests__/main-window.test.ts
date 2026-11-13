import { describe, expect, it, vi } from 'vitest'
import { openExternalWebUrl } from '../main-window'

const { openExternal } = vi.hoisted(() => ({
  openExternal: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined)
}))

vi.mock('electron', () => ({ shell: { openExternal } }))
vi.mock('@electron-toolkit/utils', () => ({ is: {}, platform: {} }))
vi.mock('../../../build/icon.png?asset', () => ({ default: '' }))

describe('openExternalWebUrl', () => {
  it.each(['https://example.com/', 'http://example.com/'])('opens %s', async url => {
    openExternal.mockClear()
    await openExternalWebUrl(url)
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url)
  })

  it.each(['file:///tmp/example', 'mailto:user@example.com', 'custom:example', '//example.com', 'invalid', null])(
    'rejects %s before calling the system shell',
    async value => {
      openExternal.mockClear()
      await openExternalWebUrl(value)
      expect(openExternal).not.toHaveBeenCalled()
    }
  )
})
