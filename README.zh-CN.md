# Agent Trace Workbench

[English](README.md) · 简体中文

在 Windows 上同时用几个 AI 编程助手时，把已有的运行记录放进同一个窗口，找出哪些任务先检查、哪里出错、该从哪一步接手。收件箱和导出的交接说明可用简体中文或英文。

## 先试一下

1. [下载离线收件箱](https://github.com/Presche/agent-trace-workbench/raw/refs/heads/main/offline/run-inbox.html)，保存为 `run-inbox.html`，用 Edge 或 Chrome 打开。一个 HTML 文件就能用，无需安装 Node.js 或启动服务。
2. 页面右上角可切换简体中文和 English。点 **试用示例记录**，展开有失败记录的 Codex 会话，再点 **查看步骤**。示例里的首个失败是第 5 行记录的命令，退出码为 2。
3. 点 **试用 T3 Code 快照**，可以看到导出时的等待状态和一条待处理请求。
4. 要检查自己的记录，拖入文件或使用文件选择框，一次最多选 32 个。文件在当前浏览器中处理，可以断网使用。

## 把哪个文件拖进去

| 来源 | 导入文件 | 能看到什么 |
| --- | --- | --- |
| Codex 的已有会话 | 在 Windows 文件资源管理器地址栏输入 `%USERPROFILE%\.codex\sessions`，在日期目录下找 `rollout-*.jsonl` | 已记录的轮次、命令结果、首个失败和最后一次成功 |
| Codex CLI 的结构化日志 | 用 `codex exec --json` 生成的 JSONL | 已记录的步骤、源记录行号和退出码 |
| T3 Code | 在项目中导出线程列表或单条线程，见下方命令 | 项目列表显示各线程导出时的状态和条目数，单条快照还能查看待处理请求数 |
| ACP 客户端或适配器 | 按 [ACP 示例格式](README.md#acp-jsonl) 导出的双向 JSONL 记录 | 请求结果、工具状态、断线与恢复事件 |
| OpenTelemetry | OTLP/HTTP JSON 导出，包含 `resourceSpans` | 跟踪树、已记录的失败和耗时 |

想一次导入项目里的多个线程，在项目目录运行以下命令，再将文件拖入收件箱。

```powershell
t3 thread list --json | Out-File -Encoding utf8 t3-threads.json
```

「T3 线程 2」对应原始 JSON 文件里的第 2 条，页面排序后编号仍然不变。在线程列表中，运行次数、待处理请求数和错误标记没有提供，显示为未知。要看这些字段，先在项目目录运行 `t3 thread list` 查 ID，把下方命令的 `THREAD_ID` 换成目标线程。

```powershell
t3 thread show THREAD_ID --messages 0 --json | Out-File -Encoding utf8 t3-thread.json
```

这份快照表示导出时的状态。待处理请求也可能需要人工回答，具体内容在 T3 Code 里查看。需要看单步执行过程时，请导入对应的 Codex、ACP 或 OTLP 记录。T3 Code 的命令格式来自 [2026 年 12 月 1 日 Nightly 的官方 CLI 源码](https://github.com/pingdotgg/t3code/blob/eca5cb0c0f51c33faeb75d7fc7115729a7f20e28/apps/server/src/cli/thread.ts#L1123-L1162)。

如果需要另跑一次 Codex 任务并保存结构化日志，可在目标项目目录运行下面的命令。

```powershell
codex exec --json "Summarize this repository." | Set-Content -Encoding utf8 run.jsonl
```

这条命令会发起一次新的 Codex 任务。已有会话直接使用上表的历史文件。有关事件格式，见 [Codex 官方文档](https://developers.openai.com/codex/noninteractive)。

## 排查和交接

- 有新记录时，直接继续选文件或拖入页面。当前集合、筛选、展开项和交接报告里的勾选都会保留，整个集合最多 32 个文件。首次导入自己的记录时会替换示例。清空收件箱后可以重新开始。
- 两个项目都生成了 `run.jsonl` 时，用来源编号分辨文件，也可以给每个文件加上项目标签，再按标签搜索。标签留在当前标签页，下载的交接报告不含这些标签。
- 先筛选有失败记录、等待或状态不明确的运行，再按文件名或运行组查找。展开记录能找到首个失败和最后成功的步骤。T3 快照的运行和等待状态对应导出当时。
- 单条运行可以下载 Markdown 交接说明。要分享一部分，展开对应记录并勾选 **纳入所选报告**，再点 **下载所选报告**。也可以保存整个集合。HTML 报告双击打开即可查看，语言和收件箱的选择一致。
- 报告使用归纳后的步骤标签与证据，省略原始提示词、完整命令、命令输出和本机绝对路径。分享前请检查文件名和运行分组名称。

收件箱只查看导入的记录。要发新任务、回复请求或批准操作，请回到原来的编程助手。

## 在终端或 CI 使用

下载或克隆本仓库，安装 Node.js 22 或更新版本，然后在仓库目录运行下面的命令。

```powershell
npm test
npm start
```

打开终端显示的本机地址，就能审阅单次运行、比较同一格式的两份记录，或进入收件箱。项目没有运行时依赖。

```powershell
node src/cli.mjs timeline fixtures/history-candidate.jsonl
node src/cli.mjs inbox fixtures/history-candidate.jsonl fixtures/t3-thread-snapshot.json --html handoff.html
node src/cli.mjs compare fixtures/acp-baseline.jsonl fixtures/acp-candidate.jsonl --json
```

上面的对比示例包含一处工具失败等回归，会以退出码 `1` 结束。成功检查返回 `0`，输入或用法错误返回 `2`。查看失败的运行本身是有效的审阅操作。要让 CI 在发现回归时失败，请使用 `compare`。

要从源码重新生成离线收件箱，运行 `npm run build:inbox`。生成结果位于 `offline/run-inbox.html`。更多命令参数、匹配规则和运行目录定位方法见 [英文参考手册](README.md)。

[产品调研和对比数据](docs/product-research.zh-CN.md)
