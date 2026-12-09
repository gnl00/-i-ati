export const computerUseActions = {
  run: { required: ['code'], optional: ['timeoutMs'] },
  reset: { required: [], optional: [] },
  status: { required: [], optional: [] },
  request_permissions: { required: [], optional: [] },
  finish: { required: [], optional: [] }
} as const

export type ComputerUseAction = keyof typeof computerUseActions
