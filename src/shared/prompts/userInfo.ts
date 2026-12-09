type PromptTelegramHostInfo = {
  enabled?: boolean
  botUsername?: string
  botId?: string
  mode?: 'polling' | 'webhook'
  proactiveMessagingAvailable?: boolean
}

type UserInfoRuntime = {
  telegram?: PromptTelegramHostInfo
  interactiveInputAvailable?: boolean
}

type UserInfoContextSnapshot = {
  profile: {
    name: string | null
    preferredAddress: string | null
    basicInfo: string | null
    preferences: string | null
  }
  completeness: {
    hasCoreUserInfo: boolean
    hasPreferredAddress: boolean
  }
  telegram?: {
    enabled: boolean
    botUsername: string | null
    botId: string | null
    mode: 'polling' | 'webhook' | null
    proactiveMessagingAvailable: boolean
  }
}

const normalizeValue = (value?: string): string | null => {
  const trimmed = value?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : null
}

const hasPreferredAddress = (info?: UserInfo): boolean => {
  return Boolean(info?.preferredAddress?.trim())
}

const hasCoreUserInfo = (info?: UserInfo): boolean => {
  if (!info) {
    return false
  }

  return [
    info.name,
    info.preferredAddress,
    info.basicInfo,
    info.preferences
  ].some(value => Boolean(value?.trim()))
}

const hasTelegramRuntimeInfo = (telegram?: PromptTelegramHostInfo): boolean => Boolean(
  telegram?.enabled
  || telegram?.botUsername?.trim()
  || telegram?.botId?.trim()
  || telegram?.mode
)

const PREFERRED_ADDRESS_ONBOARDING_HINT =
  'preferredAddress is unset. Answer the user\'s request first; if natural, briefly ask how they prefer to be addressed, and skip further prompts if they decline.'

export const buildUserInfoSystemPrompt = (): string => [
  '<user_info_system>',
  '- Treat `<user_info_context>` as stable user profile facts under the global conflict priority; keep missing fields unknown.',
  '- Update via `user_info` only when the user clearly shares or changes stable profile facts, preserving unchanged fields.',
  '</user_info_system>'
].join('\n')

export const buildUserInfoContextContent = (
  info?: UserInfo,
  runtime?: UserInfoRuntime
): string => {
  const telegram = runtime?.telegram
  const preferredAddressMissing = !hasPreferredAddress(info)
  const snapshot: UserInfoContextSnapshot = {
    profile: {
      name: normalizeValue(info?.name),
      preferredAddress: normalizeValue(info?.preferredAddress),
      basicInfo: normalizeValue(info?.basicInfo),
      preferences: normalizeValue(info?.preferences)
    },
    completeness: {
      hasCoreUserInfo: hasCoreUserInfo(info),
      hasPreferredAddress: !preferredAddressMissing
    },
    telegram: hasTelegramRuntimeInfo(telegram)
      ? {
          enabled: Boolean(telegram?.enabled),
          botUsername: normalizeValue(telegram?.botUsername),
          botId: normalizeValue(telegram?.botId),
          mode: telegram?.mode ?? null,
          proactiveMessagingAvailable: Boolean(telegram?.proactiveMessagingAvailable)
        }
      : undefined
  }

  return [
    '<user_info_context>',
    JSON.stringify(snapshot, null, 2),
    ...(runtime?.interactiveInputAvailable && preferredAddressMissing
      ? [`<onboarding_hint>${PREFERRED_ADDRESS_ONBOARDING_HINT}</onboarding_hint>`]
      : []),
    '</user_info_context>'
  ].join('\n')
}

export const buildUserInfoPrompt = (
  info?: UserInfo,
  runtime?: UserInfoRuntime
): string => [
  buildUserInfoSystemPrompt(),
  buildUserInfoContextContent(info, runtime)
].join('\n\n')
