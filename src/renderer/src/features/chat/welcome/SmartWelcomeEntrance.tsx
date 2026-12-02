import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { getEmotionAssetUrl } from '@renderer/shared/assets/emotions/emotionAssetUrls'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@renderer/shared/components/ui/tooltip'
import { cn } from '@renderer/shared/lib/utils'
import { getActiveSmartMessages } from '@renderer/infrastructure/persistence/SmartMessageRepository'
import { useAppConfigStore } from '@renderer/infrastructure/config/appConfig'
import { pickEmotionEmoji } from '@shared/emotion/emotionAssetCatalog'
import { getMsUntilNextSmartGreetingRefresh, pickSmartGreeting } from './smartGreeting'
import { useWelcomeEmotionState, WELCOME_EMOTION_FALLBACK } from './useWelcomeEmotionState'
import './SmartWelcomeEntrance.css'

const TYPEWRITER_INTERVAL_MS = 56
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

type MessageTone = 'primary' | 'secondary' | 'tertiary'

interface SmartWelcomeEntranceProps {
  className?: string
  isExiting?: boolean
  isComposerFocused?: boolean
  composer?: React.ReactNode
  onSuggestionClick?: (suggestion: string) => void
}

interface SmartStackMessage {
  id: string
  title: string
  body: string
  actionPrompt: string
}

interface EditableUserNameProps {
  username: string
  usernameDraft: string
  isEditingUserName: boolean
  onStartEditing: () => void
  onChangeDraft: (value: string) => void
  onSave: () => void
  onCancel: () => void
}

interface MessageDeckProps {
  messages: SmartStackMessage[]
  onSelect: (message: SmartStackMessage) => void
}

interface MessageCardProps {
  message: SmartStackMessage
  tone: MessageTone
  index: number
  active: boolean
  muted: boolean
  onSelect: (message: SmartStackMessage) => void
  onActivate: () => void
  onRelease: () => void
}

const FALLBACK_MESSAGES: SmartStackMessage[] = [
  {
    id: 'smart-focus-plan',
    title: 'Focused plan',
    body: "Need a focused plan for today's work session?",
    actionPrompt: "Help me create a focused plan for today's work session."
  },
  {
    id: 'smart-flow-review',
    title: 'Flow review',
    body: 'I can review your retry / locking flow and list possible edge cases.',
    actionPrompt: 'Review my retry and locking flow, then list the possible edge cases and failure modes.'
  },
  {
    id: 'smart-follow-ups',
    title: 'Follow-ups',
    body: 'You still have unfinished follow-ups from yesterday. Want me to summarize them into actions?',
    actionPrompt: 'Summarize my unfinished follow-ups into clear action items with priorities.'
  }
]

const getStoredUserName = (): string => {
  if (typeof window === 'undefined') return ''
  return window.localStorage.getItem('username')?.trim() || ''
}

const getMessageTone = (index: number): MessageTone => {
  if (index === 0) return 'primary'
  if (index === 1) return 'secondary'
  return 'tertiary'
}

const getPointerActiveIndex = (
  pointerY: number,
  deckHeight: number,
  messageCount: number
): number | null => {
  if (messageCount <= 0) return null
  if (messageCount === 1) return 0

  const primaryBoundary = deckHeight * 0.31
  const secondaryBoundary = deckHeight * 0.58

  if (pointerY < primaryBoundary) return 0
  if (messageCount === 2 || pointerY < secondaryBoundary) return 1

  return 2
}

const EditableUserName: React.FC<EditableUserNameProps> = ({
  username,
  usernameDraft,
  isEditingUserName,
  onStartEditing,
  onChangeDraft,
  onSave,
  onCancel
}) => {
  const nameButtonRef = useRef<HTMLButtonElement>(null)
  const nameLabelRef = useRef<HTMLSpanElement>(null)
  const restoreFocusRef = useRef(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const displayName = username || 'there'

  useLayoutEffect(() => {
    if (!isEditingUserName && restoreFocusRef.current) {
      restoreFocusRef.current = false
      nameButtonRef.current?.focus()
    }
  }, [isEditingUserName])

  if (isEditingUserName) {
    return (
      <span className="welcome-v2-name welcome-v2-name-editor">
        <span className="welcome-v2-name-label invisible" dir="auto" aria-hidden="true">{displayName}</span>
        <input
          autoFocus
          aria-label="Your name"
          dir="auto"
          value={usernameDraft}
          onChange={event => onChangeDraft(event.target.value)}
          onBlur={onSave}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' || event.key === 'Escape') {
              event.preventDefault()
              restoreFocusRef.current = true
              if (event.key === 'Enter') onSave()
              else onCancel()
            }
          }}
          placeholder="Name"
          className="border-0 border-b border-dashed border-muted-foreground/42 bg-transparent text-foreground outline-hidden focus:border-foreground/70"
        />
      </span>
    )
  }

  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip open={tooltipOpen} onOpenChange={open => {
        const label = nameLabelRef.current
        setTooltipOpen(Boolean(open && label && label.scrollWidth > label.clientWidth))
      }}>
        <TooltipTrigger asChild>
          <button
            ref={nameButtonRef}
            type="button"
            aria-label={username ? undefined : 'Edit your name'}
            onClick={() => {
              setTooltipOpen(false)
              onStartEditing()
            }}
            className={cn(
              'welcome-v2-name rounded-xl border-0 bg-transparent text-muted-foreground',
              'transition-[background-color,color] duration-200 ease-(--welcome-v2-ease)',
              'hover:bg-foreground/[0.045] hover:text-foreground',
              'focus-visible:bg-foreground/[0.055] focus-visible:text-foreground focus-visible:outline-(--app-accent)',
              username && 'text-foreground'
            )}
          >
            <span ref={nameLabelRef} className="welcome-v2-name-label" dir="auto">{displayName}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent className="welcome-v2-name-tooltip motion-reduce:animate-none">
          <span dir="auto" aria-hidden="true">{username}</span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

const GreetingSuffix: React.FC<{ text: string; isExiting: boolean }> = ({ text, isExiting }) => {
  const [typedText, setTypedText] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia?.(REDUCED_MOTION_QUERY).matches ? text : ''
  )

  useEffect(() => {
    if (isExiting) return

    const motionPreference = window.matchMedia?.(REDUCED_MOTION_QUERY)
    if (motionPreference?.matches) {
      setTypedText(text)
      return
    }

    let length = 0
    const interval = window.setInterval(() => {
      length += 1
      setTypedText(text.slice(0, length))
      if (length === text.length) window.clearInterval(interval)
    }, TYPEWRITER_INTERVAL_MS)

    const handleMotionChange = (event: MediaQueryListEvent): void => {
      if (!event.matches) return
      window.clearInterval(interval)
      setTypedText(text)
    }

    motionPreference?.addEventListener('change', handleMotionChange)
    return (): void => {
      window.clearInterval(interval)
      motionPreference?.removeEventListener('change', handleMotionChange)
    }
  }, [isExiting, text])

  return (
    <span className="welcome-v2-greeting-suffix">
      <span className="sr-only">{' ' + text}</span>
      <span className="welcome-v2-suffix-size" aria-hidden="true">{text}</span>
      <span className="welcome-v2-suffix-typing" aria-hidden="true">
        {typedText}
        {typedText !== text && !isExiting && <span className="welcome-v2-caret" />}
      </span>
    </span>
  )
}

const Greeting: React.FC<{ isExiting: boolean }> = ({ isExiting }) => {
  const [{ timeOfDay, subtitleText }, setGreeting] = useState(pickSmartGreeting)
  const [username, setUsername] = useState(getStoredUserName)
  const [usernameDraft, setUsernameDraft] = useState(username)
  const [isEditingUserName, setIsEditingUserName] = useState(false)

  useEffect(() => {
    let refreshTimer: number

    const refreshAndSchedule = (): void => {
      setGreeting(pickSmartGreeting())
      window.clearTimeout(refreshTimer)
      scheduleNextRefresh()
    }

    const scheduleNextRefresh = (): void => {
      refreshTimer = window.setTimeout(refreshAndSchedule, getMsUntilNextSmartGreetingRefresh())
    }

    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') refreshAndSchedule()
    }

    scheduleNextRefresh()
    window.addEventListener('focus', refreshAndSchedule)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return (): void => {
      window.clearTimeout(refreshTimer)
      window.removeEventListener('focus', refreshAndSchedule)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  const saveUserName = (): void => {
    const next = usernameDraft.trim()
    setUsername(next)
    if (next) {
      window.localStorage.setItem('username', next)
    } else {
      window.localStorage.removeItem('username')
    }
    setIsEditingUserName(false)
  }

  const cancelEditingUserName = (): void => {
    setUsernameDraft(username)
    setIsEditingUserName(false)
  }

  return (
    <header className="welcome-v2-greeting grid w-full min-w-0 gap-3 text-left">
      <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.22em] text-muted-foreground/64">
        @i workbench
      </p>
      <h1 className="welcome-v2-greeting-title m-0 min-h-[1.16em] max-w-[780px] text-[clamp(34px,5.6cqi,62px)] font-semibold leading-[0.98] tracking-[-0.055em] text-foreground">
        <span className="welcome-v2-name-line">
          <EditableUserName
            username={username}
            usernameDraft={usernameDraft}
            isEditingUserName={isEditingUserName}
            onStartEditing={() => setIsEditingUserName(true)}
            onChangeDraft={setUsernameDraft}
            onSave={saveUserName}
            onCancel={cancelEditingUserName}
          />
          <span>,</span>
        </span>
        <GreetingSuffix key={timeOfDay} text={`good ${timeOfDay}.`} isExiting={isExiting} />
      </h1>
      <p className="m-0 max-w-[520px] text-[clamp(14px,1.65cqi,17px)] font-medium leading-6 text-muted-foreground/78">
        {subtitleText}
      </p>
    </header>
  )
}

const EmotionBadge: React.FC<{ active: boolean }> = ({ active }) => {
  const emotionAssetPack = useAppConfigStore(state => state.appConfig.emotion?.assetPack || 'default')
  const emotion = useWelcomeEmotionState()
  const label = emotion?.label
  const intensity = emotion?.intensity
  const [assetFailed, setAssetFailed] = useState(false)
  const emojiLabel = assetFailed ? WELCOME_EMOTION_FALLBACK.label : label
  const emojiIntensity = assetFailed ? WELCOME_EMOTION_FALLBACK.intensity : intensity
  const mainEmoji = pickEmotionEmoji(emojiLabel, emojiIntensity)
  const emotionAssetUrl = getEmotionAssetUrl(
    emotionAssetPack,
    label,
    intensity
  )
  const shouldRenderAsset = Boolean(emotionAssetUrl) && !assetFailed

  useEffect(() => {
    setAssetFailed(false)
  }, [emotionAssetUrl])

  return (
    <div
      className={cn(
        'welcome-v2-emotion pointer-events-none absolute z-3',
        active && 'welcome-v2-emotion-active'
      )}
      aria-hidden="true"
    >
      <div className="welcome-v2-emotion-core">
        {shouldRenderAsset ? (
          <img
            src={emotionAssetUrl}
            alt=""
            className="welcome-v2-emotion-asset"
            onError={() => setAssetFailed(true)}
          />
        ) : emotion ? (
          <span className="welcome-v2-emotion-emoji">{mainEmoji}</span>
        ) : null}
      </div>
    </div>
  )
}

const MessageCard: React.FC<MessageCardProps> = ({
  message,
  tone,
  index,
  active,
  muted,
  onSelect,
  onActivate,
  onRelease
}) => (
  <button
    type="button"
    className={cn(
      'welcome-v2-deck-card absolute left-1/2 top-0 block w-[min(612px,94%)] origin-center',
      'cursor-pointer border-0 bg-transparent p-0 text-left text-inherit',
      'transition-[opacity,filter,transform] duration-320 ease-(--welcome-v2-ease)',
      `welcome-v2-deck-card-${tone}`,
      active && 'welcome-v2-deck-card-active',
      muted && 'welcome-v2-deck-card-muted'
    )}
    style={{ '--welcome-v2-card-index': index } as React.CSSProperties}
    onClick={() => onSelect(message)}
    onFocus={onActivate}
    onBlur={onRelease}
    aria-label={message.title}
  >
    <span
      className={cn(
        'welcome-v2-message relative grid min-h-[118px] content-center gap-2 overflow-hidden rounded-[22px]',
        'border border-(--welcome-v2-card-border) px-6 py-5 shadow-(--welcome-v2-card-shadow)',
        'transition-[background-color,border-color,box-shadow,transform] duration-260 ease-(--welcome-v2-ease)'
      )}
    >
      <span className="relative z-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/66">
        {message.title}
      </span>
      <span className="relative z-1 block max-w-[470px] text-[clamp(15px,2.05cqi,18px)] font-medium leading-[1.45] tracking-[-0.012em] text-foreground/90">
        {message.body}
      </span>
      <span
        className={cn(
          'welcome-v2-message-action absolute bottom-5 right-5 z-1 grid size-8 place-items-center',
          'rounded-full bg-foreground/[0.075] text-foreground/78 opacity-0',
          'transition-[opacity,transform,background-color] duration-220 ease-(--welcome-v2-ease)'
        )}
        aria-hidden="true"
      >
        <ArrowRight className="size-4" />
      </span>
    </span>
  </button>
)

const MessageDeck: React.FC<MessageDeckProps> = ({
  messages,
  onSelect
}) => {
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const activeIndexRef = useRef<number | null>(null)
  const deckRef = useRef<HTMLDivElement>(null)
  const deckRectRef = useRef<DOMRect | null>(null)
  const latestPointerRef = useRef({ x: 0, y: 0 })
  const pointerFrameRef = useRef<number | null>(null)

  const updateActiveIndex = (nextIndex: number | null): void => {
    if (activeIndexRef.current === nextIndex) return
    activeIndexRef.current = nextIndex
    setActiveIndex(nextIndex)
  }

  const schedulePointerWrite = (): void => {
    if (pointerFrameRef.current !== null) return

    pointerFrameRef.current = window.requestAnimationFrame(() => {
      pointerFrameRef.current = null
      const deckEl = deckRef.current
      if (!deckEl) return

      const { x, y } = latestPointerRef.current
      deckEl.style.setProperty('--welcome-v2-pointer-x', String(x))
      deckEl.style.setProperty('--welcome-v2-pointer-y', String(y))
    })
  }

  useEffect(() => {
    const refreshDeckRect = (): void => {
      if (deckRef.current) {
        deckRectRef.current = deckRef.current.getBoundingClientRect()
      }
    }

    window.addEventListener('resize', refreshDeckRect)

    return (): void => {
      window.removeEventListener('resize', refreshDeckRect)
      if (pointerFrameRef.current !== null) {
        window.cancelAnimationFrame(pointerFrameRef.current)
      }
    }
  }, [])

  return (
    <div
      ref={deckRef}
      className="welcome-v2-deck relative h-[clamp(302px,38vh,386px)] w-[min(760px,100%)]"
      onPointerEnter={event => {
        deckRectRef.current = event.currentTarget.getBoundingClientRect()
      }}
      onPointerMove={event => {
        const rect = deckRectRef.current
        if (!rect) return

        const pointerY = event.clientY - rect.top
        latestPointerRef.current = {
          x: (event.clientX - rect.left) / rect.width - 0.5,
          y: (event.clientY - rect.top) / rect.height - 0.5
        }
        schedulePointerWrite()
        updateActiveIndex(getPointerActiveIndex(pointerY, rect.height, messages.length))
      }}
      onPointerLeave={() => {
        deckRectRef.current = null
        latestPointerRef.current = { x: 0, y: 0 }
        schedulePointerWrite()
        updateActiveIndex(null)
      }}
      aria-label="Suggested agent messages"
    >
      {messages.map((message, index) => (
        <MessageCard
          key={message.id}
          message={message}
          tone={getMessageTone(index)}
          index={index}
          active={activeIndex === index}
          muted={activeIndex !== null && activeIndex !== index}
          onSelect={onSelect}
          onActivate={() => updateActiveIndex(index)}
          onRelease={() => {
            if (activeIndexRef.current === index) updateActiveIndex(null)
          }}
        />
      ))}
    </div>
  )
}

const SmartWelcomeEntrance: React.FC<SmartWelcomeEntranceProps> = ({
  className,
  isExiting = false,
  isComposerFocused = false,
  composer,
  onSuggestionClick
}) => {
  const [smartMessages, setSmartMessages] = useState<SmartStackMessage[]>(FALLBACK_MESSAGES)

  useEffect(() => {
    let cancelled = false

    getActiveSmartMessages(3)
      .then(messages => {
        if (cancelled || messages.length === 0) return
        setSmartMessages(messages.map(message => ({
          id: message.id,
          title: message.title,
          body: message.body,
          actionPrompt: message.actionPrompt
        })))
      })
      .catch(() => {
        if (!cancelled) {
          setSmartMessages(FALLBACK_MESSAGES)
        }
      })

    return (): void => {
      cancelled = true
    }
  }, [])

  const handleMessageSelect = (message: SmartStackMessage): void => {
    onSuggestionClick?.(message.actionPrompt)
  }

  return (
    <section
      className={cn(
        'welcome-v2-stage welcome-message relative flex h-full min-h-full grow w-full overflow-hidden text-foreground @container',
        isExiting && 'welcome-v2-exit',
        isComposerFocused && 'welcome-v2-composer-focused',
        className
      )}
    >
      <div className="welcome-v2-bg" aria-hidden="true" />
      <div className="welcome-v2-shell relative z-1 mx-auto flex h-full min-h-0 w-[min(940px,100%)] flex-col px-[clamp(20px,5vw,72px)] pb-[clamp(20px,4vh,46px)] pt-(--welcome-v2-safe-top)">
        <div className="welcome-v2-top relative flex shrink-0 basis-[clamp(134px,20vh,198px)] items-end">
          <Greeting isExiting={isExiting} />
          <EmotionBadge active={isComposerFocused} />
        </div>

        <div className="welcome-v2-middle relative grid min-h-0 flex-1 place-items-center py-[clamp(8px,2vh,22px)]">
          <MessageDeck
            messages={smartMessages}
            onSelect={handleMessageSelect}
          />
        </div>

        <div className="welcome-v2-bottom relative z-10 flex min-h-0 shrink-0 basis-[clamp(112px,18vh,166px)] items-end justify-center">
          {composer}
        </div>
      </div>
    </section>
  )
}

export default SmartWelcomeEntrance
