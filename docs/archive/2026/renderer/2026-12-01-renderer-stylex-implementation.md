# ati Renderer 样式性能与 StyleX 迁移实施指南

Archived: 2026-12-01<br>
Reason: 完成试点和启动优化验证。StyleX 试点未达到扩面门槛。<br>
Original path: `docs/work/plans/renderer-stylex-implementation.md`<br>
Replaced by: [Renderer 架构](../../../architecture/renderer-architecture.md)<br>
Status: Done<br>
Owner: Renderer maintainers<br>
Started: 2026-12-01<br>
Target: 生产 Electron 窗口中的启动、历史会话和流式交互<br>
Exit criteria: 有可重复的基线和样式试点对照，按实测收益决定扩面范围<br>
Related specs: [设计规范](../../../../DESIGN.md) · [Renderer 架构](../../../architecture/renderer-architecture.md)<br>
Related implementation: [Renderer 入口](../../../../src/renderer/src/main.tsx) · [ChatTitleList](../../../../src/renderer/src/features/chat/title/ChatTitleList.tsx) · [Settings JSON 编辑器](../../../../src/renderer/src/features/settings/common/SettingsJsonEditor.tsx)<br>

## 1. 记录生产基线

从同一份源代码生成两个独立构建输出。先用现有 Tailwind 配置运行 `pnpm exec electron-vite build --outDir "$BASELINE_OUT"`，记录源码版本、Electron 版本、构建日志和入口 CSS、JS 大小。用前台 Electron 的本地 HTML 入口运行，两组共用同一版本 Electron 和同一份可重建的合成数据库夹具。每轮用隔离的用户数据目录，保持窗口尺寸、显示器刷新率、系统资源、主题和日志设置一致。

| 场景 | 主要指标 | 复测条件 |
| --- | --- | --- |
| 冷启动到 Welcome | 首帧和 composer 可输入时刻 | 每次重启进程，预置相同配置，固定主题 |
| Welcome 打开历史会话 | 点击至首个正文呈现的 P50、P95 | 同一目标会话、列表与消息夹具 |
| Chat Sheet 滚动和流式期间输入 | 输入至下一帧的 P95、超预算帧数 | 同一滚动和输入顺序、相同事件内容与时间间隔 |

交替运行两组，记录每轮样本及同版本波动。单独采集短 Chromium trace，区分 JS、样式重算、布局与绘制。只在定位选择器时开启 Selector Stats。DOM 出现时间和 rAF 间隔可以辅助诊断，正文呈现与掉帧结论需要对应的浏览器帧记录。冷启动的入口资源按应用样式、第三方样式和 JS 分别核对。 [此前历史会话采样](../../../guides/development/chat-history-first-paint-optimization.md) · [Electron trace](https://www.electronjs.org/docs/latest/api/content-tracing) · [Chromium Selector Stats](https://developer.chrome.com/docs/devtools/performance/selector-stats)

## 2. 实施等价试点

首选 `ChatTitleList` 的历史列表行和搜索结果行。根据基线 trace 确认覆盖范围，保持数据读取、React 订阅、DOM、键盘和滚动行为一致。用 StyleX 转换组件局部样式，保留现有根主题及语义 CSS 变量。验证选中、hover、focus、编辑、删除、搜索高亮、Light/Dark、窄窗口和减少动态效果。

编译器仅接入 `electron.vite.config.ts` 的 renderer，放在 React 插件之前。生产提取静态 CSS，确认规则进入本地 HTML 实际加载的入口 CSS，验证 CSS 层级、开发热更新和 Vitest 转换。试点期间 Tailwind 和 StyleX 共存，启动指标可用于检查回归。全量移除 Tailwind 的启动收益在最后一个阶段实测。 [StyleX Vite + React 指南](https://stylexjs.com/docs/learn/installation/vite/vite-react/) · [StyleX 编译器配置](https://stylexjs.com/docs/api/configuration/unplugin/)

## 3. 按结果选择实现范围

扩面的门槛是历史正文首次呈现 P95 至少改善 10% 且 50 ms，或流式交互 P95 至少改善 10% 且超预算帧减少。收益须超过同版本重复运行的波动，其他主指标保持在基线波动范围内。保留可对照的编译体积和 trace 作为归因依据。

试点达标后，依次迁移共享组件及其调用方、Chat、Settings、Artifacts。保留 CSS reset、全局主题变量、Markdown 和第三方 DOM 规则、滚动条、Electron 拖拽区域与复杂动效。核对 Preflight、Typography 和动画插件依赖的计算样式后，再移除 Tailwind 的 Vite 和 PostCSS 接入、配置与失去调用方的工具依赖。

若试点收益落在波动内，保留该次实验记录，优先修复同一生产 trace 中确认的主要耗时，再用相同夹具复测。试点及性能修复可按各自改动单独回退，测试数据留在隔离目录。

## 4. 验证和交付

运行修改文件的 ESLint、受影响的 Vitest、`pnpm run typecheck:web`、`pnpm run check:renderer-boundaries`、`pnpm run test:renderer-architecture`、`pnpm run check:renderer-doc-paths` 和 `git diff --check`。构建并打开生产 Electron 窗口，记录计算样式、截图和对照数据。需要跨平台扩面时，先在 macOS 和 Windows 分别验证开发 CSS、热更新及生产入口样式。每轮把执行结果和剩余验收项记在本页。

## 5. StyleX 试点结果

以 `d6ebcc9e` 的 Renderer 为起点，构建现有 Tailwind、StyleX 试点、CodeMirror 按需加载三组。三组使用字节相同的 Main 和 Preload 产物。机器为 Apple M2 Pro，运行 macOS 15.7.9、Electron 44.11.3 和 Chromium 152。前台窗口固定为 870×925 CSS px，DPR 2。每轮以新进程、隔离用户目录和同一合成夹具启动。夹具含 577 条会话、575 个挂载标题行和目标会话 70 条消息。

试点使用 StyleX 0.19.2 接管历史行、搜索行和标题的布局、containment 与截断。状态色、渐变和关联选择器沿用原有规则。Electron 实测了分组行在 Light/Dark 下的默认、hover 与选中计算样式，两组原生滚轮行程一致。聚焦 Vitest 11 项通过。用 ati 实际 renderer 配置验证了 macOS 开发服务器提取 CSS 和样式热更新。

| 指标 | Tailwind | StyleX 试点 |
| --- | ---: | ---: |
| 点开 Chat Sheet 到标题行 DOM 后下一 rAF，P50 / P95 | 77.4 / 115.8 ms | 99.0 / 112.9 ms |
| 选中历史会话到消息 DOM 后下一 rAF，P50 / P95 | 179.1 / 211.3 ms | 186.4 / 271.8 ms |
| 打开 Chat Sheet 的样式重算，P50 | 33.1 ms | 34.7 ms |
| 流式回放的 rAF 间隔 P95 | 9.3 ms | 9.2 ms |
| 入口 CSS / JS 原始字节数 | 628,684 / 4,071,161 | 630,036 / 4,067,777 |

列表和历史数据来自 10 组配对，P95 取最近秩。两批间隔运行，批间主机波动较大，配对的历史 DOM 指标中位差为 +10.6 ms，Chat Sheet 样式重算中位差约为 0。流式只做了一组真实 IPC 回放，每组 180 次预览更新均显示最终正文。它验证回放路径，帧间隔是诊断指标。历史 DOM 后下一 rAF 与实际呈现存在测量差异。试点数据未达到第 3 节门槛，项目保留 Tailwind，StyleX 试点留在隔离 worktree。

## 6. 实施启动优化

基线 HTML 会预加载 872,533 字节的 CodeMirror chunk。该 chunk 还包含 React 运行时和通用 helper，因此即使编辑器闭合也随入口加载。生产页面的 CDP 重载记录捕获了脚本请求，V8 coverage 记录到该 chunk 内有 206 个函数执行。

让 MCP Servers JSON 与 Provider Request Payload Overrides 使用同一个 Settings 内部的懒加载组件，打开编辑器时才导入 CodeMirror 和 JSON 扩展。移除把 React 依赖一起卷入的 `codemirror` manual chunk，保留编辑区尺寸与加载反馈。原有草稿、校验和保存由各自调用方持有。 [SettingsJsonEditor](../../../../src/renderer/src/features/settings/common/SettingsJsonEditor.tsx) · [构建配置](../../../../electron.vite.config.ts) · [React lazy](https://react.dev/reference/react/lazy)

- 入口脚本及 JS preload 由 6,446,574 字节降至 5,595,175 字节，减少 851,399 字节，约 13.2%。入口 CSS 哈希相同。CDP 在 Welcome 启动时未捕获 CodeMirror 加载，打开 JSON 模式后收到编辑器脚本的成功响应。
- 八组冷启动中，FCP 中位数为 354 → 336 ms，配对中位差为 -2 ms，范围为 -64 至 +72 ms。LCP 中位数为 366 → 350 ms，配对中位差为 -6 ms。时间以 Renderer 导航为起点，观察到的变化落在本机运行波动内。
- 生产 Electron 在 Light、Dark 和 640×700 窄窗口 Dark 下验证了两个编辑器加载、键盘输入和 Provider 取消。交付构建又在 Light 验证了两个入口。隔离数据中未留下测试配置。Windows 未进行本轮实窗验证。

交付复测覆盖 Settings 两个测试文件和 ChatTitleList，共 15 项通过。Node/Web 类型检查、renderer 边界、5 项架构测试、文档路径检查与生产构建通过。涉及文件的 ESLint 在既有 Provider 编辑器中仍报告 6 个 `no-explicit-any` 错误，与基线一致。其余修改文件通过 ESLint 的错误级检查。

```sh
pnpm exec vitest run \
  src/renderer/src/features/settings/common/__tests__/SettingsJsonEditor.test.tsx \
  src/renderer/src/features/settings/providers/__tests__/ProviderConfigurations.test.tsx \
  src/renderer/src/features/chat/title/__tests__/ChatTitleList.performance.test.tsx
pnpm run typecheck:node
pnpm run typecheck:web
pnpm run check:renderer-boundaries
pnpm run test:renderer-architecture
pnpm run check:renderer-doc-paths
pnpm exec electron-vite build --outDir "$DELIVERY_OUT"
git diff --check
```
