export { BaseAdapter } from './base'
export { OpenAIAdapter, OpenAIImage1Adapter, OpenAIResponsesAdapter } from './openai/index'
export { ClaudeAdapter } from './claude'
export { GeminiAdapter } from './gemini'
export {
  getRequestAdapterPluginById,
  isRequestAdapterPluginEnabled
} from './plugins'

import { createBuiltInRequestAdapter } from './plugins'
import type { BaseAdapter } from './base'

export async function resolveAdapterForRequest(adapterPluginId: string): Promise<BaseAdapter> {
  const adapter = createBuiltInRequestAdapter(adapterPluginId)
  if (!adapter) throw new Error(`No built-in adapter found for plugin id: ${adapterPluginId}`)
  return adapter
}
