import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

interface DisclosureChoice {
  expanded: boolean
  sequence: number
}

interface ReasoningDisclosureContextValue {
  choices: ReadonlyMap<string, DisclosureChoice>
  setChoice: (keys: readonly string[], expanded: boolean) => void
}

const ReasoningDisclosureContext = createContext<ReasoningDisclosureContextValue | null>(null)

export function ReasoningDisclosureProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [state, setState] = useState(() => ({ choices: new Map<string, DisclosureChoice>(), sequence: 0 }))
  const setChoice = useCallback((keys: readonly string[], expanded: boolean): void => {
    setState(previous => {
      const sequence = previous.sequence + 1
      const choices = new Map(previous.choices)
      for (const key of keys) choices.set(key, { expanded, sequence })
      return { choices, sequence }
    })
  }, [])
  const value = useMemo((): ReasoningDisclosureContextValue => ({ choices: state.choices, setChoice }), [state.choices, setChoice])

  return (
    <ReasoningDisclosureContext.Provider value={value}>
      {children}
    </ReasoningDisclosureContext.Provider>
  )
}

export function useReasoningDisclosureChoice(
  keys: readonly string[]
): [boolean | undefined, (expanded: boolean) => void] {
  const context = useContext(ReasoningDisclosureContext)
  const [localChoice, setLocalChoice] = useState<boolean>()
  if (!context) return [localChoice, setLocalChoice]

  let mostRecent: DisclosureChoice | undefined
  for (const key of keys) {
    const choice = context.choices.get(key)
    if (choice && (!mostRecent || choice.sequence > mostRecent.sequence)) mostRecent = choice
  }

  return [mostRecent?.expanded, (expanded): void => context.setChoice(keys, expanded)]
}
