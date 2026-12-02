# 编程 Agent 工作台调研

采集时间为北京时间 2026 年 12 月 2 日。总 Stars 来自 GitHub API，作为后续比较的基线。7 天和 30 天取自同日 GitTrend 历史快照，保留其精度，两者采样时间不同。最近推送用来判断维护是否活跃，具体发布另行核实。

| 项目 | 关系 | 总 Stars | 近 7 天 | 近 30 天 | 建仓日期 | 最近推送 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| [T3 Code](https://api.github.com/repos/pingdotgg/t3code) · [走势](https://gittrend.io/repo/pingdotgg/t3code) | 对标产品 | 86,684 | 约 +6,800 | 约 +44,200 | 2026-02-09 | 12 月 2 日 |
| [Vibe Kanban](https://api.github.com/repos/BloopAI/vibe-kanban) · [走势](https://gittrend.io/repo/BloopAI/vibe-kanban) | 直接，任务、工作区与审阅 | 28,888 | +80 | +388 | 2025-06-15 | 12 月 1 日 |
| [Happy](https://api.github.com/repos/slopus/happy) · [走势](https://gittrend.io/repo/slopus/happy) | 直接，跨端接续与协作 | 24,944 | +119 | +550 | 2025-07-18 | 12 月 2 日 |
| [Nimbalyst](https://api.github.com/repos/nimbalyst/nimbalyst) · [走势](https://gittrend.io/repo/nimbalyst/nimbalyst) | 直接，多会话工作区与差异审阅 | 2,135 | +23 | +129 | 2025-10-31 | 11 月 30 日 |
| [cmux](https://api.github.com/repos/manaflow-ai/cmux) · [走势](https://gittrend.io/repo/manaflow-ai/cmux) | 相邻，终端与 Agent 通知 | 29,060 | +140 | +689 | 2026-01-28 | 12 月 2 日 |
| [OpenCode](https://api.github.com/repos/anomalyco/opencode) · [走势](https://gittrend.io/repo/anomalyco/opencode) | 相邻，Agent 及原生客户端 | 230,552 | 约 +1,500 | 约 +7,400 | 2025-05-01 | 12 月 2 日 |

T3 Code 将桌面、浏览器和手机接到同一个 Agent 服务。用户可沿用现有登录和订阅，在电脑上开工、在手机上确认操作，并回到工作树和 Git 差异审阅结果。价值集中在高频任务及低迁移成本。近 30 天的增长主要集中在 T3 Code，项目关注度和用户留存是不同的指标。从 Stars 无法得知有多少用户在日常使用。 [T3 Code 产品说明](https://github.com/pingdotgg/t3code)

| 候选场景 | 近两周发布信号 | 用户任务与决定 |
| --- | --- | --- |
| 状态排查与交接 | T3 Code 12 月 2 日 Nightly 修复设置影响存量线程、本地保存重试、回滚后停止子 Agent。Codex CLI 11 月 24 日版支持从搜索结果和记录链接打开会话。 | Windows 上打开几条 Codex 或 T3 记录，找出失败和信息不足的会话，把证据交给队友。先做这一条完整流程。可和 T3 Code、Vibe Kanban、Happy、Nimbalyst、cmux 比较。 |
| 多工作区差异审阅 | Vibe Kanban 11 月 29 日稳定版更新本地及自托管工作流。Nimbalyst 11 月 28 日版加入 Workstreams 会话分组、阶段筛选和分支切换。 | 并行修改多条分支时，确认改动来源、比较差异并准备提交。T3 Code、Vibe Kanban、Nimbalyst、cmux 已覆盖工作区流程，先查找具体未满足需求。 |
| 手机接手桌面任务 | T3 Code 12 月 2 日 Nightly 更新线程稳定性，OpenCode 11 月 30 日发布 v2.4.3。 | 离开桌面后把必要状态带到另一设备并继续。T3 Code、Happy、Nimbalyst 有跨设备功能，OpenCode 是相邻客户端。实时连接、断线恢复与权限需要独立验收。 |

[T3 Code Nightly](https://github.com/pingdotgg/t3code/releases/tag/v0.1.14-nightly.20261201.5580) · [Codex 更新日志](https://learn.chatgpt.com/docs/changelog) · [Vibe Kanban 稳定版](https://github.com/BloopAI/vibe-kanban/releases/tag/v0.1.47.1795936102) · [Nimbalyst v0.84.5](https://github.com/nimbalyst/nimbalyst/releases/tag/v0.84.5) · [OpenCode v2.4.3](https://github.com/anomalyco/opencode/releases/tag/v2.4.3)

## 首版用户与验收

优先服务 Windows 上同时开着三到五个 Agent 任务的中文独立开发者和小团队。他们已经有 Codex 或 T3 Code，切换项目或同事接手时需要判断从哪里继续。T3 用户曾报告手机端把离线主机缓存显示成当前状态，cmux 用户报告还在运行就收到完成通知。T3 Code 11 月已经加入简体中文设置，语言属于上手体验的一部分。 [T3 离线状态](https://github.com/pingdotgg/t3code/issues/24530) · [cmux 通知](https://github.com/manaflow-ai/cmux/issues/11975) · [T3 中文设置](https://github.com/pingdotgg/t3code/pull/31313)

首版覆盖下载后打开、中文操作、混合导入、筛选已记录失败和状态不明确的运行、定位步骤，以及只分享选定条目。T3 快照状态明确标为导出时，缺少终态的事件流归为状态不明确。

下一轮验证目标是让 5 位目标用户独立试用，观察首次导入后能否在 90 秒内找到故障、打开步骤、导出指定条目，并记录打不开的输入和误判。浏览器自动化能验证操作和报告内容，实际使用意愿仍待实测。
