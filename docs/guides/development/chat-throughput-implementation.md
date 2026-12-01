# at-i 对话流畅度与 Agent 吞吐实施指南

这份指南沿一次消息从模型请求到桌面显示、再到持久化的路径说明实现位置、需要保留的行为和复验方法。开发时从相应步骤的测试开始。实测数字、负载定义和验收环境见[本次验收记录](../../archive/2026/chat/2026-12-01-chat-throughput-implementation.md)。

## 实施步骤

| 步骤 | 修改位置与做法 | 验收条件 |
| --- | --- | --- |
| 1. 隔离并发响应 | 在[适配器解析入口](../../../src/main/request/adapters/index.ts)按请求创建适配器。插件定义可共享，消息 ID、未完成工具参数和结束原因归当前响应流。 | 交错送入两条 Claude 流，即使两路都使用工具索引 0，各自的 ID、模型和参数也必须正确。下一次请求重新采用当前插件开关。 |
| 2. 缩减桌面预览 IPC | [主进程传输](../../../src/main/orchestration/chat/run/infrastructure/desktopPreviewTransport.ts)先发首次快照。相同文本或推理段每 16 ms 合并后按偏移发后缀。结构变化、同长修正和重订阅走快照，终态前刷新待发内容。[Renderer 入口](../../../src/renderer/src/features/chat/runtime/chatRunEvent.ts)检查会话、段及偏移，缺前缀时请求回放。 | 逐个分片和整块送入得到相同正文。覆盖前导空白、推理切换、后台会话、取消及重新订阅，提交顺序正确。 |
| 3. 线性合并历史 | [会话状态](../../../src/renderer/src/features/chat/state/chatTranscriptStore.ts)用消息 ID 建立基表位置索引。按版本选择数据库行或内存实体，沿用顺序与稳定引用。 | 旧 revision 不能覆盖流式更新；无 ID 的本地草稿保留。等版本的 10,000 条历史只读取 10,000 个基表 ID。 |
| 4. 缩短显示积压 | [打字机](../../../src/renderer/src/features/chat/message/typewriter/useSegmentTypewriter.ts)按新增内容记录可显示偏移。积压时同一帧显示多个单元，追平后停止申请动画帧。[流式 Markdown](../../../src/renderer/src/features/chat/message/assistant-message/segments/TextSegment.tsx)复用稳定段；可能被后文改变的列表、引用定义、公式和未闭合围栏留在活动尾部。 | 追平、纠正、换段、取消与终态的正文准确。对照完整 Markdown 检查跨段语义，检查浅色和深色、宽窗和紧凑窗。 |
| 5. 增量组装工具参数 | [模型响应解析器](../../../src/main/agent/runtime/model/ModelResponseParser.ts)为每个工具调用维护 JSON 的深度、引号及转义状态。只有可能完整时才交给 JSON.parse，provider 更正快照时重建扫描状态。 | 分片引号、转义、嵌套与替换均正确，同一工具只发布一次 ready。 |
| 6. 复用已计量的请求 | [上下文准备](../../../src/main/agent/runtime/context/ContextManager.ts)与[模型执行器](../../../src/main/agent/runtime/model/ModelStreamExecutor.ts)共享通过预算检查的 provider 正文和序列化结果。同一次请求重试使用相同字节，压缩后重算候选，下一模型步骤重新准备。 | 捕获实际发送的 body 与通过预算检查的字节比较。覆盖超预算、取消、重试、插件变更、主 Agent 与子 Agent。 |
| 7. 一次收尾与压缩规划 | [Chat 收尾](../../../src/main/hosts/chat/ChatAgentAdapter.ts)在原位置替换已提交的回答。由[后台任务](../../../src/main/orchestration/chat/postRun/PostRunJobService.ts)传递压缩计划与计数，进入锁后校验活跃摘要。由[历史读取](../../../src/main/db/dao/MessageDao.ts)检查摘要覆盖，只允许缺口为投递副本。 | 标题输入中最后回答出现一次。活跃摘要未变时只计量整段历史一次，变化时重新计算。显式和老版本 Telegram 副本都能识别，遗漏真实消息或拆散工具配对会回退至原始历史。 |
| 8. 让网页抓取及时补位 | [工具调度器](../../../src/main/agent/runtime/tools/ToolExecutorDispatcher.ts)为连续免审批 web_fetch 保留三个并发槽。每释放一槽立即补入下一项，按模型原调用顺序交回结果。 | 第四个请求可在前两个仍运行时启动。取消或终止后等待已启动请求收尾；需要审批、提问和其他工具均维持执行边界。 |

## 复验命令

从仓库根目录运行。以下 Vitest 参数是测试文件名筛选项。

```sh
pnpm exec vitest run ModelResponseParser.test ModelStreamExecutor.test ContextManager.test ContextCompactor.test request.plugins.test src/main/request/adapters/__tests__/plugins.test.ts
pnpm exec vitest run desktopPreviewTransport.test chatRunIngress.test RenderPipelineGolden.test chatPerChatState.test useSegmentTypewriter.test TextSegment.streaming.test
pnpm exec vitest run ChatAgentAdapter.test MessageRepository.modelHistory.test MessageCompressionService.test CompressionJobService.test PostRunJobService.test ToolExecutorDispatcher.test DefaultMainAgentRuntimeRunner.integration.test
pnpm run check:main-boundaries
pnpm run test:main-architecture
pnpm run check:main-doc-paths
pnpm run check:renderer-boundaries
pnpm run test:renderer-architecture
pnpm run check:renderer-doc-paths
pnpm test:coverage
pnpm build
pnpm run verify:cli
pnpm run verify:tui
```

对本次修改的 TS/TSX 文件逐个运行 ESLint。性能比较使用同一台机器、相同输入、相同版本的 Electron 和独立临时 profile。分别记录预览发送次数及字节、renderer 接收耗时、界面实际显示文字和最终落库正文。并发对比固定每路的分片数量及大小，轮换前后版本执行顺序，按会话核对内容后统计完成吞吐与 p95。

桌面验收使用环回模型和实际聊天输入框。在 A 开始输出后切到 B 并发送第二条消息，让 B 先结束。重开 A，对照两次提交的 ID、最终 DOM 与 SQLite。再让窗口在一条流中隐藏并恢复，检查已显示的前缀能继续播放。同步验证 CLI/TUI 的思考、工具调用、取消与重试。协议边界见[设计决策](../../decisions/0059-streaming-and-tool-throughput.md)。
