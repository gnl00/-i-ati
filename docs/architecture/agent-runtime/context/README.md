# Context management

Source: [实现目录](../../../../src/main/agent/runtime/context/)<br>
Decision: [ADR-0036](../../../decisions/0036-runtime-context-manager.md)

`ContextManager` 是每次 run 的唯一运行上下文所有者。Host 一次映射历史为 `ContextRecord[]`，
Loop 追加稳定 assistant、工具结果和 steering。原始事实一直完整保留；预算只改变请求视图。

```mermaid
flowchart TD
    H[Host 历史与当前输入] --> C[ContextManager]
    L[AgentLoop 每次模型发送] --> C
    C --> M[计量必需上下文与输出预留]
    M --> F{必需内容能容纳?}
    F -->|否| E[明确预算错误]
    F -->|是| R[加入摘要与最近完整历史]
    R --> B{能容纳?}
    B -->|否| S[压缩旧历史一次]
    S --> O[重新计量，必要时省略历史]
    B -->|是| P[协议请求]
    O --> P
    P --> A[Adapter 与模型]
    A --> L
    L -->|稳定记录| C
```

## 最小接口

- `append(records, timestamp)`：记录完整运行事实。成功 assistant 步骤消费上一批工具；新的工具调用开启新的保护组。
- `prepare(signal)`：计量、选择历史、必要时生成摘要，返回带有最终统一请求的 `ModelStreamExecutorInput`。默认执行器还携带通过预算检查的 provider 请求体和序列化字节。取消向上传递。
- `snapshot()`：复制完整 records 数组为 `ContextSnapshot`。它用于终态产物，不是另一份 live store，也不是深冻结对象。

`ContextRecords.ts` 用普通函数创建 typed records；`ContextRequest.ts` 只读投影协议。
`ContextCompactor.ts` 共享摘要 prompt、调用与取消逻辑，服务于运行时和 Host 的持久化摘要预热。
`RequestTokenizer.ts` 统一计数与预算；实际 adapter、payload extensions、overrides 后的 body 参与计量。

## 保护与退化

必需内容包括 system/tools、当前用户目标及 steering、用户指令、各 source 最新有效上下文、
未消费 assistant 调用和全部匹配结果。预算不足时仅删除完整旧历史单位。
工具 batch 必须为每个唯一 call ID 提供一条同 step 的结果；缺失或重复结果阻止 continuation。
成功下一步骤之前，失败和取消都不能将该组标为已消费。

压缩关闭、失败、返回空摘要、不缩小或仍超窗时省略旧历史；已有摘要在预算允许时继续保留。
合并摘要与旧摘要加本次移除历史的总量比较。缺口标记在 run 内持续保留，提示仅在预算允许时加入。
原始 records、数据库消息、工具 modelContent 和恢复文件保持完整。
当必需上下文本身超窗时明确报错，不截断完整工具结果。

## 计数边界

使用 gpt-tokenizer 的 o200k_base / cl100k_base；未识别模型回退 cl100k_base 并标记估算。
大于 16,384 字符的输入按最多 8,192 字符分段，避免连续 blob 的二次复杂度；
分段边界计数标记估算。序列化 body 计数包含协议开销，不能保证与 provider usage 相等。
未知窗口使用 262,144；输出按有效参数上限预留，缺失时为 min(8,192, 20%窗口)。
已知编码使用 5%余量，估算使用 15%余量。保留输入预算不足时始终失败。
图片经过现有 vision observation 策略；本模块不实现所有 provider 的图像计费公式。

运行摘要留在 manager。跨 run 摘要由 Host 保存，manager 不依赖数据库。
CLI 产物中的 `transcript` 字段保留为终态证据文件名称，不代表仍有 transcript 容器链路。

先计量完整候选请求，预算内只需一次计量；超窗才检查必需内容。最终日志复用已得到的计量结果。
每个候选 provider body 只构建和序列化一次。预算通过后直接发送对应字节，重试复用同一份请求。后续模型步骤重新检查插件启用状态并准备自己的请求；探测用的候选对象仅在本次选择期间存活。tokenizer 缓存最多 128 个、每个不超过
8,192 字符的输入，避免保留多个完整大请求。超窗时以完整历史组的前缀做二分探测，
减少 provider body 构建和计量次数。BPE 边界不保证严格单调，因此不承诺保留数学上
最长的历史；最终请求仍经过预算检查，必需事实和工具批次完整性保持原有规则。
