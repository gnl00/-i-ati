// @vitest-environment happy-dom

import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SettingsJsonEditor } from '../SettingsJsonEditor'

const editorLoad = vi.hoisted(() => Promise.withResolvers<void>())

vi.mock('@uiw/react-codemirror', async () => {
  await editorLoad.promise
  return {
    default: ({ value, onChange }: { value: string; onChange: (value: string) => void }): ReactElement => (
      <button type="button" onClick={() => onChange('{"updated":true}')}>{value}</button>
    )
  }
})

it('reserves the editor area while loading and then edits the current draft', async () => {
  const previousActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const container = document.createElement('div')
  const root = createRoot(container)
  const onChange = vi.fn()

  try {
    await act(async () => {
      root.render(<SettingsJsonEditor value="{}" height="220px" onChange={onChange} />)
    })

    const status = container.querySelector<HTMLElement>('[role="status"]')
    expect(status?.textContent).toContain('Loading editor')
    expect(status?.style.height).toBe('220px')

    await act(async () => {
      root.render(<SettingsJsonEditor value='{"latest":true}' height="220px" onChange={onChange} />)
      editorLoad.resolve()
      await vi.dynamicImportSettled()
    })

    const editor = container.querySelector('button')
    expect(editor?.textContent).toBe('{"latest":true}')
    await act(async () => { editor?.click() })
    expect(onChange).toHaveBeenCalledWith('{"updated":true}')
  } finally {
    await act(async () => root.unmount())
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment
  }
})
