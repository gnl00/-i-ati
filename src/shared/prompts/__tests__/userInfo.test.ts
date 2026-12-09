import { describe, expect, it } from 'vitest'
import {
  buildUserInfoContextContent,
  buildUserInfoPrompt,
  buildUserInfoSystemPrompt
} from '../userInfo'

describe('buildUserInfoPrompt', () => {
  it('keeps policy static, non-blocking, and free of runtime user profile values', () => {
    const prompt = buildUserInfoSystemPrompt()

    expect(prompt).toContain('<user_info_system>')
    expect(prompt).toContain('global conflict priority')
    expect(prompt).toContain('`user_info`')
    expect(prompt).not.toContain('pause normal response flow')
    expect(prompt).not.toContain('Gn')
    expect(prompt).not.toContain('ati_bot')
  })

  it('adds a non-blocking onboarding hint only when preferredAddress is missing in interactive runs', () => {
    const interactiveMissing = buildUserInfoContextContent({}, { interactiveInputAvailable: true })
    const nonInteractiveMissing = buildUserInfoContextContent({}, { interactiveInputAvailable: false })
    const interactivePresent = buildUserInfoContextContent(
      { preferredAddress: 'Gn' },
      { interactiveInputAvailable: true }
    )

    expect(interactiveMissing).toContain('<onboarding_hint>')
    expect(interactiveMissing).toContain('Answer the user\'s request first')
    expect(nonInteractiveMissing).not.toContain('<onboarding_hint>')
    expect(interactivePresent).not.toContain('<onboarding_hint>')
  })

  it('renders user profile and Telegram runtime data in user_info_context', () => {
    const prompt = buildUserInfoContextContent({
      name: 'Gn',
      preferredAddress: 'Gn',
      basicInfo: 'developer',
      preferences: 'direct answers'
    }, {
      telegram: {
        enabled: true,
        botUsername: 'ati_bot',
        botId: '123456',
        mode: 'polling',
        proactiveMessagingAvailable: true
      }
    })

    expect(prompt).toContain('<user_info_context>')
    expect(prompt).toContain('"name": "Gn"')
    expect(prompt).toContain('"preferredAddress": "Gn"')
    expect(prompt).toContain('"basicInfo": "developer"')
    expect(prompt).toContain('"preferences": "direct answers"')
    expect(prompt).toContain('"enabled": true')
    expect(prompt).toContain('"botUsername": "ati_bot"')
    expect(prompt).toContain('"botId": "123456"')
    expect(prompt).toContain('"mode": "polling"')
    expect(prompt).toContain('"proactiveMessagingAvailable": true')
  })

  it('omits Telegram runtime object when Telegram info is absent', () => {
    const prompt = buildUserInfoContextContent({
      name: 'Gn',
      preferredAddress: 'Gn'
    })

    expect(prompt).not.toContain('"telegram"')
  })

  it('keeps buildUserInfoPrompt as a compatibility composition', () => {
    const prompt = buildUserInfoPrompt({
      name: 'Gn',
      preferredAddress: 'Gn'
    })

    expect(prompt).toContain('<user_info_system>')
    expect(prompt).toContain('<user_info_context>')
    expect(prompt).toContain('"name": "Gn"')
  })
})
