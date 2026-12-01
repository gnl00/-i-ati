import type { ReactCodeMirrorProps } from '@uiw/react-codemirror'
import { lazy, Suspense, type ReactElement } from 'react'
import { SettingsLoadingState } from './SettingsLayout'

type SettingsJsonEditorProps = Omit<ReactCodeMirrorProps, 'extensions'>

const JsonEditor = lazy(async () => {
  const [{ default: CodeMirror }, { json }] = await Promise.all([
    import('@uiw/react-codemirror'),
    import('@codemirror/lang-json')
  ])
  const extensions = [json()]

  return {
    default: (props: SettingsJsonEditorProps): ReactElement =>
      <CodeMirror {...props} extensions={extensions} />
  }
})

export function SettingsJsonEditor(props: SettingsJsonEditorProps): ReactElement {
  return (
    <Suspense fallback={(
      <SettingsLoadingState role="status" style={{ height: props.height }}>
        Loading editor...
      </SettingsLoadingState>
    )}>
      <JsonEditor {...props} />
    </Suspense>
  )
}
