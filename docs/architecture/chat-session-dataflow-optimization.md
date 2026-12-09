# Chat session dataflow

Updated: 2026-10-01. Decision: [ADR-0036](../decisions/0036-runtime-context-manager.md).

## Request

```mermaid
flowchart TD
    H[Host submit / RunService] --> P[ChatPreparationPipeline]
    P --> E[RunEnvironmentService / StepBootstrapService]
    E --> F[RunRequestFactory: system + contextMessages]
    F --> B[buildContextMessages: persisted summary, valid pairs, runtime contexts]
    B --> M[MainAgentLoopInputBootstrapper / mapChatContext]
    M --> C[ContextManager: one runtime record history]
    C --> Q[Token budget / compression / request projection]
    Q --> X[ExecutableRequestAdapter]
    X --> S[ModelStreamExecutor]
    S --> A[Provider adapter / extensions / overrides / dispatch]
```

Host 历史投影修复持久化中断留下的不完整工具配对、排除 transport delivery 副本，
复用仍覆盖当前分支的摘要，保留最新用户消息，处理历史图片和临时上下文。
它返回原生 ChatMessage[]。一次 mapChatContext 后进入 ContextManager，后续上下文只由 manager 持有。
每次模型发送都计量实际 body，包含 tools/system、输出预留和 provider overrides。

## Response and continuation

provider response → ModelResponseStream → ModelResponseParser → AgentStepDraft。
运行进度经 AgentEventBus → HostRenderEventMapper / reducer → responder，Host 保存消息。
稳定 AgentStep 和 normalized ToolResultFact 经普通 record 函数进入 ContextManager。
完整工具 batch、技能 context 和 steering 追加后重新 prepare；未消费组整体保护。

## Persistence and maintenance

终态 snapshot 导出完整事实，不进行历史裁切。Chat Host 维持原有消息 body、modelContent、
工具文件与 UI persistence。Chat Host 按照 [ADR 0058](../decisions/0058-persisted-assistant-step-replay.md) 保存有序 assistantSteps，用于跨轮回放。
RunFinalizer 的 post-run title / compression 保持异步维护；持久化摘要预热共享 compactContext，
前台 manager 每次发送仍独立执行预算检查。前台摘要是 run-local，不写数据库、不覆盖后台摘要。
后台压缩在计划阶段确定未覆盖消息、选区和 token 数；执行时复用该结果。若其他任务已发布新摘要，持锁后按最新覆盖重算。
收尾按已持久化的 assistant ID 原位更新维护任务的输入，保留尾部工具结果的顺序。
模型历史加载只读摘要成员以外的前缀缺口，用共享投递副本规则验证这些行；缺少普通消息、外来 ID 或拆散的工具调用都会触发完整历史回退。

## Verification entry points

- `src/main/agent/runtime/context/__tests__/ContextManager.test.ts`
- `src/main/agent/runtime/context/__tests__/ContextRequest.test.ts`
- `src/main/hosts/chat/preparation/request/__tests__/buildContextMessages.test.ts`
- `src/main/orchestration/chat/run/runtime/__tests__/DefaultMainAgentRuntimeRunner.integration.test.ts`

See [Context architecture](agent-runtime/context/README.md) and [implementation and acceptance record](../archive/2026/chat/2026-10-01-context-manager-implementation.md).
