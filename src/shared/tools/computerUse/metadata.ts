import type { EmbeddedToolMetadataMap } from '../metadata-types'

export const computerUseToolMetadata = {
  computer_use: {
    capability: 'computer_use',
    riskLevel: 'dangerous',
    mutatesWorkspace: false,
    subagent: 'deny',
    actionOverrides: {
      run: { riskLevel: 'dangerous' },
      reset: { riskLevel: 'none' },
      status: { riskLevel: 'none' },
      request_permissions: { riskLevel: 'warning' },
      finish: { riskLevel: 'none' }
    }
  }
} satisfies EmbeddedToolMetadataMap
