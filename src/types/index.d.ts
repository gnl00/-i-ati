declare type ModelType = 'llm' | 'vlm' | 'mllm' | 'img_gen'
declare type ThinkingLevel = string
declare type PermissionApprovalMode = 'manual' | 'auto'

declare interface UnifiedRequestThinkingOption {
  enabled: boolean
  effort?: ThinkingLevel
}

declare interface AccountModel {
  id: string
  label: string
  type: ModelType
  modalities?: string[]
  capabilities?: string[]
  contextWindowTokens?: number
  enabled?: boolean
}

declare interface ProviderAccount {
  id: string
  providerId: string
  label: string
  /**
   * API Base URL (up to the version segment; endpoint path is added by the adapter).
   * The endpoint path (e.g., /chat/completions) will be added by the adapter.
   *
   * @example "https://api.openai.com/v1"
   * @example "https://api.anthropic.com/v1"
   * @example "https://openrouter.ai/api/v1"
   * @example "https://api.groq.com/openai/v1"  // Special case: includes provider-specific path
   *
   * ❌ Wrong: "https://api.openai.com/v1/chat/completions"
   * ❌ Wrong: "https://api.openai.com"
   * ✅ Correct: "https://api.openai.com/v1"
   */
  apiUrl: string
  apiKey: string
  models: AccountModel[]
}

declare interface ProviderDefinition {
  id: string
  displayName: string
  adapterPluginId: string
  enabled?: boolean
  iconKey?: string
  defaultApiUrl?: string
  payloadExtensions?: ProviderPayloadExtensions
  requestOverrides?: Record<string, any>
}

declare interface ProviderPayloadExtensions {
  thinking?: string
}

declare interface ModelRef {
  accountId: string
  modelId: string
}

declare interface LocalMcpServerConfig {
  /** Explicit opt-in shared by desktop, TUI and CLI; absent means disabled. */
  enabled?: boolean
  type?: 'streamableHttp'
  url?: string
  description?: string
  version?: string
  command?: string
  args?: string[]
  env?: string[]
}

declare interface McpServerConfig {
  mcpServers?: Record<string, LocalMcpServerConfig>
}

declare interface IAppConfig {
  /** Renderer presentation preference; absent means detailed output. */
  cleanOutput?: boolean
  defaultPermissionApprovalMode?: PermissionApprovalMode
  providerDefinitions?: ProviderDefinition[]
  accounts?: ProviderAccount[]
  tools?: {
    mainModel?: ModelRef
    liteModel?: ModelRef
    visionModel?: ModelRef
    imageGenModel?: ModelRef
    maxWebSearchItems?: number
    memoryEnabled?: boolean
    streamChunkDebugEnabled?: boolean
  }
  skills?: {
    folders?: string[]
    disabledNames?: string[]
  }
  knowledgebase?: KnowledgebaseConfig
  plugins?: {
    items?: AppPluginConfig[]
  }
  compression?: CompressionConfig
  mcp?: McpServerConfig
  telegram?: TelegramChannelConfig
  emotion?: EmotionConfig
  version?: number
  configForUpdate?: IAppConfig
}

declare type KnowledgebaseRetrievalMode = 'auto' | 'tool-first' | 'off'

declare interface KnowledgebaseConfig {
  enabled?: boolean
  folders?: string[]
  autoIndexOnStartup?: boolean
  chunkSize?: number
  chunkOverlap?: number
  maxResults?: number
  retrievalMode?: KnowledgebaseRetrievalMode
}

declare interface EmotionConfig {
  enabled?: boolean
  assetPack?: string
}

declare interface UserInfo {
  name?: string
  preferredAddress?: string
  basicInfo?: string
  preferences?: string
  updatedAt?: number
}

declare interface TelegramChannelConfig {
  enabled?: boolean
  botToken?: string
  botUsername?: string
  botId?: string
  mode?: 'polling' | 'webhook'
  webhookUrl?: string
  webhookSecret?: string
  dmPolicy?: 'open' | 'allowlist' | 'disabled'
  groupPolicy?: 'open' | 'allowlist' | 'disabled'
  requireMentionInGroups?: boolean
  allowedChatIds?: string[]
  lastUpdateId?: number
}

declare interface AppPluginConfig {
  id: string
  name: string
  description?: string
  enabled?: boolean
  source?: 'built-in' | 'local' | 'remote'
  version?: string
  manifestPath?: string
}

declare type PluginStatus = 'installed' | 'invalid' | 'load_failed' | 'uninstalled'

declare interface PluginCapabilityEntity {
  kind: string
  data?: Record<string, unknown>
}

declare interface PluginEntity {
  pluginId: string
  name: string
  description?: string
  source: 'built-in' | 'local' | 'remote'
  enabled: boolean
  version?: string
  manifestPath?: string
  installRoot?: string
  status: PluginStatus
  lastError?: string
  capabilities: PluginCapabilityEntity[]
}

declare type AppConfigType = Omit<IAppConfig, 'configUpdate'>

declare interface IHeaders {
  accept?: string
  authorization?: string
  'content-type'?: string
  'Access-Control-Allow-Origin'?: string
}

declare interface IChatRequest {
  /** API Base URL (endpoint path will be added by adapter) */
  baseUrl: string
  apiKey: string
  model: string
  prompt?: string
  content: string
  stream?: boolean | undefined
}

declare type ProviderType = string | 'openai' | 'claude' | 'azure-openai'

declare type UnifiedRequestMessageRole = 'system' | 'user' | 'assistant' | 'tool'

declare type UnifiedRequestMessageContent = string | VLMContent[]

declare interface UnifiedSystemRequestMessage {
  role: 'system'
  content: UnifiedRequestMessageContent
}

declare interface UnifiedUserRequestMessage {
  role: 'user'
  content: UnifiedRequestMessageContent
}

declare interface UnifiedAssistantRequestMessage {
  role: 'assistant'
  content: UnifiedRequestMessageContent
  toolCalls?: IToolCall[]
  reasoning?: string
}

declare interface UnifiedToolRequestMessage {
  role: 'tool'
  content: UnifiedRequestMessageContent
  toolCallId: string
  /** Provider-neutral function name for tool result replay. */
  toolName: string
}

declare type UnifiedRequestMessage =
  | UnifiedSystemRequestMessage
  | UnifiedUserRequestMessage
  | UnifiedAssistantRequestMessage
  | UnifiedToolRequestMessage

declare interface IUnifiedRequest {
  adapterPluginId: string
  /** API Base URL (endpoint path will be added by adapter) */
  baseUrl: string
  apiKey: string
  modelType?: string
  model: string
  systemPrompt?: string
  messages: UnifiedRequestMessage[]
  stream?: boolean
  tools?: any[]
  payloadExtensions?: ProviderPayloadExtensions
  requestOverrides?: Record<string, any>
  options?: {
    maxTokens?: number
    thinking?: UnifiedRequestThinkingOption
  }
}

declare interface RequestSnapshot {
  providerDefinition: ProviderDefinition
  account: ProviderAccount
  model: AccountModel
  options?: IUnifiedRequest['options']
  stream?: boolean
}

// 工具调用格式
declare interface IToolCall {
  id: string
  index?: number
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

// Token 使用统计
declare interface ITokenUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
  promptCacheHitTokens?: number
  promptCacheMissTokens?: number
  promptCacheWriteTokens?: number
  reasoningTokens?: number
}

declare interface IUnifiedResponse {
  id: string
  model: string
  timestamp: number
  content: string
  reasoning?: string
  toolCalls?: IToolCall[]
  finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error'
  usage?: ITokenUsage
  raw?: any
}

// 流式响应增量数据
declare interface IUnifiedStreamResponse {
  id: string
  model: string
  delta?: {
    content?: string
    reasoning?: string
    toolCalls?: IToolCall[]
    finishReason?: 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'error'
  }
  usage?: ITokenUsage
  raw?: any
}

declare interface IChatRequestV2 {
  /** API Base URL (endpoint path will be added by adapter) */
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  messages: ChatMessage[]
  stream?: boolean
  tools?: any[]
}

declare interface MCPTool {
  type: 'function'
  source?: 'embedded' | 'mcp'
  serverName?: string
  originalName?: string
  function: {
    name: string
    description?: string
    parameters?: Record<string, unknown>
  }
}

declare interface McpRuntimeServerStatus {
  name: string
  connected: boolean
  tools: MCPTool[]
  lastError?: string
}

declare interface McpRuntimeSnapshot {
  servers: McpRuntimeServerStatus[]
}

declare interface SkillScanIssue {
  path: string
  kind: 'unavailable' | 'invalid' | 'shadowed'
  message: string
}

declare interface SkillScanResult {
  skills: SkillMetadata[]
  issues: SkillScanIssue[]
}

declare interface SkillMetadata {
  name: string
  enabled?: boolean
  frontmatterName?: string
  description: string
  license?: string
  compatibility?: string
  metadata?: Record<string, string>
  allowedTools?: string[]
  source?: string
  path?: string
}

declare interface ChatEntity {
  id?: number // 自增 id
  uuid: string
  isScheduled?: boolean // Persistent scheduled execution origin
  title: string // 用户名
  messages: number[] // 消息 ID 列表
  msgCount?: number // 消息数量（缓存字段）
  modelRef?: ModelRef // 最近使用的模型引用
  workspacePath?: string // 自定义工作空间路径（绝对路径）
  userInstruction?: string // Chat-level user instruction
  permissionApprovalMode?: PermissionApprovalMode // Session-level app confirmation mode
  hostBindings?: ChatHostBindingSummary[] // Optional host metadata for renderer list display
  parentChatUuid?: string // Immediate source Chat UUID for a physical branch snapshot
  forkedFromMessageId?: number // Source assistant message boundary
  forkedAt?: number // Branch snapshot creation time
  updateTime: number // 更新时间
  createTime: number // 创建时间
}

declare interface ChatForkRequest {
  sourceChatId: number
  sourceChatUuid: string
  forkedFromMessageId: number
}

declare interface ChatForkResult {
  chat: ChatEntity
  messages: MessageEntity[]
}

declare interface ChatSearchRequest {
  scope?: 'regular' | 'scheduled'
  query: string
  limit?: number
}

declare interface ChatSearchResult {
  chat: ChatEntity
  matchSource: 'title' | 'message' | 'title+message'
  matchedMessageId?: number
  matchedTimestamp?: number
  snippet?: string
  messageHitCount: number
  score: number
}

declare interface ChatHostBindingEntity {
  id?: number
  hostType: string
  hostChatId: string
  hostThreadId?: string
  hostUserId?: string
  chatId: number
  chatUuid: string
  lastHostMessageId?: string
  status: 'active' | 'archived'
  metadata?: Record<string, unknown>
  createTime: number
  updateTime: number
}

declare interface ChatTelegramTargetEntity {
  chatId: number
  chatUuid: string
  botId: string
  hostChatId: string
  hostThreadId?: string
  hostUserId?: string
  metadata?: Record<string, unknown>
}

declare interface ChatHostBindingSummary {
  hostType: string
  hostChatId: string
  hostThreadId?: string
  status: 'active' | 'archived'
  metadata?: Record<string, unknown>
}

declare interface MessageEntity {
  /** Main-assigned persistence revision; absent only on unsaved drafts. */
  revision?: number
  id?: number
  chatId?: number
  chatUuid?: string
  body: ChatMessage
  tokens?: number
  tokenUsage?: ITokenUsage
}

declare interface ChatEmotionState {
  label: string
  emoji: string
  intensity: number
  source: 'tool' | 'computed'
}

declare interface EmotionStateEntry {
  label: string
  intensity: number
  updatedAt: number
  vector: import('@shared/emotion/emotionVector').EmotionVector
}

declare interface EmotionStateHistoryEntry {
  vector: import('@shared/emotion/emotionVector').EmotionVector
  stimulus: import('@shared/emotion/emotionVector').EmotionStimulus
  label: string
  intensity: number
  timestamp: number
  source: ChatEmotionState['source']
}

declare interface EmotionStateSnapshot {
  current: EmotionStateEntry
  baseline: import('@shared/emotion/emotionVector').EmotionVector
  history: EmotionStateHistoryEntry[]
}

declare interface RunEventTrace {
  id?: number
  submissionId: string
  chatId?: number
  chatUuid?: string
  sequence: number
  type: string
  timestamp: number
  payload?: any
  meta?: any
}

declare interface BaseChatMessage {
  createdAt?: number
  role: string
  content: string | VLMContent[]
  name?: string // for role=function
  toolCallId?: string  // 驼峰命名，发送 API 时映射为 tool_call_id
  toolCalls?: IToolCall[]  // 驼峰命名，发送 API 时映射为 tool_calls
}

declare type MessageUiStatePatch = {
  typewriterCompleted?: boolean
}

declare interface TextAttachment {
  id: string
  filename: string
  text: string
}

declare interface ChatMessage extends BaseChatMessage {
  /** Ordered, literal completed model responses, separate from the folded display message. */
  assistantSteps?: AssistantMessageStep[]
  /** Exact hidden runtime suffix sent with this user turn; replayed without changing content. */
  requestContextSnapshot?: string
  /** Original composer text; content retains the complete API-visible text. */
  composerText?: string
  textAttachments?: TextAttachment[]
  toolResultModelContent?: string
  toolResultModelContentKind?: 'text'
  model?: string
  modelRef?: { accountId: string; modelId: string }
  typewriterCompleted?: boolean,
  source?: string // message source, e.g. 'schedule' | 'telegram'
  emotion?: ChatEmotionState
  host?: ChatMessageHostMeta
  runBoundary?: ChatMessageRunBoundaryMeta
  workStatus?: 'running' | 'completed' | 'incomplete' | 'failed' | 'aborted'
  workEndedAt?: number
  // ==================== Message Segments ====================
  // 使用segments替代原有的content、reasoning、toolCallResults字段
  segments: MessageSegment[]  // 强制字段，所有消息必须有segments
}

declare interface AssistantMessageStep {
  content: string
  reasoning?: string
  toolCalls: IToolCall[]
}

declare interface ChatMessageRunBoundaryMeta {
  status: 'stopped'
  reason: string
  submissionId?: string
  stoppedAt: number
}

declare interface ChatMessageHostMeta {
  type: 'telegram'
  direction: 'inbound' | 'outbound'
  peerId: string
  peerType?: 'private' | 'group' | 'supergroup' | 'channel'
  threadId?: string
  messageId?: string
  replyToMessageId?: string
  userId?: string
  username?: string
  displayName?: string
  attachments?: ChatMessageHostAttachmentMeta[]
}

declare interface ChatMessageHostAttachmentMeta {
  kind: 'photo' | 'document'
  fileId: string
  fileUniqueId?: string
  fileName?: string
  mimeType?: string
  fileSize?: number
  width?: number
  height?: number
}

declare type LLMContent = string;

declare interface VLMContent {
  type: 'image_url' | 'text'
  text?: string;
  image_url?: VLMImgContent;
}

declare interface VLMImgContent {
  url: string;
  detail: 'auto' | 'low' | 'high'
}

declare type ClipbordImg = string | ArrayBuffer | null

declare interface IBaseResponse {
  id: string
  object: string
  created: number
  choices: Array<{
    index: number
    message: {
      role: string
      content: string
    }
    finish_reason: string
  }>
  usage: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
  systemFingerprint: string
}

// ==================== Message Segment Types ====================

declare interface MessageSegmentPresentationMeta {
  transcriptVisible?: boolean
}

// 文本片段
declare interface TextSegment {
  type: 'text'
  segmentId: string
  content: string
  timestamp: number
  presentation?: MessageSegmentPresentationMeta
}

// 推理片段（thinking过程）
declare interface ReasoningSegment {
  type: 'reasoning'
  segmentId: string
  content: string
  timestamp: number
  endedAt?: number
  presentation?: MessageSegmentPresentationMeta
}

// 工具调用片段
declare interface ToolCallSegment {
  type: 'toolCall'
  segmentId: string
  name: string
  content: any
  executionStartedAt?: number
  cost?: number
  latencyCost?: number
  isError?: boolean
  timestamp: number
  toolCallId?: string  // 工具调用唯一标识（LLM 返回）
  toolCallIndex?: number  // 工具调用索引（数组位置）
  presentation?: MessageSegmentPresentationMeta
}

// 错误片段
declare interface ErrorSegment {
  content?: string
  type: 'error'
  segmentId: string
  presentation?: MessageSegmentPresentationMeta
  error: {
    name: string
    message: string
    stack?: string
    code?: string
    cause?: {
      name?: string
      message?: string
      stack?: string
      code?: string
    }
    timestamp: number
  }
}

// 联合类型
declare type MessageSegment = TextSegment | ReasoningSegment | ToolCallSegment | ErrorSegment

// ==================== Compression Types ====================

/**
 * 压缩摘要实体
 */
declare interface CompressedSummaryEntity {
  id?: number
  chatId: number
  chatUuid: string

  // 压缩范围
  messageIds: number[]  // 被压缩的消息 ID 列表
  startMessageId: number
  endMessageId: number

  // 压缩内容
  summary: string

  // 元数据
  originalTokenCount?: number
  summaryTokenCount?: number
  usedTokenCountAtCompression?: number
  compressionRatio?: number

  // 压缩信息
  compressedAt: number
  compressionModel?: string
  compressionVersion?: number

  // 状态
  status?: 'active' | 'superseded' | 'invalid'
}

declare type SmartMessageStatus = 'active' | 'stale' | 'dismissed' | 'failed'

declare interface SmartMessageEntity {
  id: string
  chatId?: number
  chatUuid?: string
  sourceSummaryIds: number[]
  sourceHash: string
  title: string
  body: string
  actionPrompt: string
  reason?: string
  priorityScore: number
  status: SmartMessageStatus
  generatedAt: number
  expiresAt?: number
  modelId?: string
  generationVersion: number
}

declare interface SmartMessageGenerationResult {
  generated: number
  skipped: number
  error?: string
}

/**
 * 压缩配置
 */
declare interface CompressionConfig {
  enabled: boolean              // 是否启用压缩
  triggerTokenRatio?: number    // 触发压缩的 token 使用比例（默认 0.7）
  compressionModel?: ModelRef   // 用于压缩的模型（默认使用当前模型）
  autoCompress: boolean         // 是否自动压缩（默认 true）
}

/**
 * 压缩结果
 */
declare interface CompressionResult {
  success: boolean
  summaryId?: number
  summary?: string
  messageIds?: number[]
  originalTokenCount?: number
  summaryTokenCount?: number
  usedTokenCount?: number
  contextWindowTokens?: number
  triggerTokenRatio?: number
  compressionRatio?: number
  error?: string
}

/**
 * 压缩策略应用结果
 */
declare interface CompressionStrategy {
  shouldCompress: boolean       // 是否需要压缩
  messagesToCompress: number[]  // 需要压缩的消息 ID
  messagesToKeep: number[]      // 保留的消息 ID
  existingSummaries: CompressedSummaryEntity[]  // 已有的压缩摘要
}
