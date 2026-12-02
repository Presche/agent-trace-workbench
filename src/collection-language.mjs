const english = {
  skip: 'Skip to run collection',
  single: 'Single-run review',
  language: 'Language',
  title: 'Run inbox',
  intro: 'Find failed runs, see who was waiting when the record was saved, and share the evidence.',
  importLabel: 'Import captures',
  choose: 'Choose or drop run files',
  chooseMore: 'Add run files',
  limits: 'Up to 32 local Codex, ACP, OTLP or T3 Code files in JSON or JSONL',
  fileSlots: remaining => remaining === 0 ? 'Inbox full. Clear it to start a new collection.'
    : remaining === 1 ? 'Space for 1 more file. Current runs stay in the inbox.' : 'Space for ' + remaining + ' more files. Current runs stay in the inbox.',
  clearInbox: 'Clear inbox',
  cleared: 'Inbox cleared. Choose files or open an example to start again.',
  sample: 'Try a sample collection',
  sampleT3: 'Try a T3 Code snapshot',
  cancel: 'Cancel import',
  localReading: 'Capture files are processed in this browser tab.',
  overview: 'Collection overview',
  stateFilters: 'Filter by recorded state',
  failed: 'Failed',
  waiting: 'Waiting at export',
  recordedActive: 'Active at export',
  finished: 'Finished',
  stopped: 'Stopped',
  unclear: 'State unclear',
  unreadable: 'Unreadable',
  filesUnits: count => count === 1 ? 'file' : 'files',
  runsUnits: count => count === 1 ? 'run' : 'runs',
  unreadableUnits: 'unreadable',
  freshness: 'States reflect saved records. Open the original agent for live status or to reply.',
  downloadAll: 'Download full report',
  downloadSelected: 'Download selected report',
  reportDescription: 'Reports include filenames, group labels, and summaries. Expand an entry to select it for sharing.',
  sourceLabels: 'Label imported files',
  sourcePrivacy: 'Labels help you find runs in this tab. Reports use the original filenames.',
  sourceFile: number => 'File ' + number,
  sourceLabelInput: number => 'Label for file ' + number,
  sourcePlaceholder: 'Optional label',
  find: 'Find a run',
  show: 'Show',
  searchPrompt: 'Filename, file label, group or ID',
  all: 'All results',
  previous: 'Previous',
  next: 'Next',
  closeSteps: 'Close steps',
  recordedSteps: 'Recorded steps',
  stepNav: 'Step timeline navigation',
  previousSteps: 'Previous steps',
  nextSteps: 'Next steps',
  firstFailureButton: 'Go to first failure',
  tooMany: max => 'Select up to ' + max + ' files at a time. This selection was not imported.',
  tooManyToAdd: remaining => remaining === 0 ? 'Inbox full. Clear it to import more files.'
    : 'Select at most ' + remaining + (remaining === 1 ? ' more file.' : ' more files.') + ' Your current inbox is unchanged.',
  importError: 'Could not finish the import. Choose the files again or try a smaller collection.',
  loadingDemo: 'Opening the sample collection…',
  loadingFiles: 'Opening the selected captures…',
  readingFile: (current, total) => 'Reading file ' + current + ' of ' + total + '…',
  groupLimit: max => ' At least one capture would exceed the ' + max.toLocaleString('en-US') +
    '-group limit. Review skipped files in smaller batches.',
  reviewed: (totals, note) => 'Reviewed ' + totals + '.' + note,
  readerError: 'Could not open the local reader. Reload this page and try again.',
  stepOk: 'Successful',
  stepError: 'Failed',
  stepPending: 'Pending',
  stepEvent: 'Observed',
  stepLine: line => 'Line ' + line,
  stepExit: code => 'Exit code ' + code,
  firstFailure: 'First failure',
  stepPage: (start, end, total, page, pages) =>
    'Steps ' + start + '–' + end + ' of ' + total + ' · Page ' + page + ' of ' + pages,
  noSteps: 'No steps recorded in this group.',
  readingSteps: 'Reading recorded steps…',
  timelineError: 'Could not read this timeline. Close it and import the capture again.',
  noEvidence: 'None recorded',
  reportSaved: 'Full report download requested.',
  selectedSaved: 'Selected report download requested.',
  handoffSaved: 'Markdown handoff download requested.',
  selectedCount: number => number + ' selected',
  chooseRun: 'Include in selected report',
  skipped: 'Skipped file',
  unavailable: 'Unreadable file',
  limitAdvice: 'If this file alone exceeds the limit, export its traces in smaller batches.',
  unreadableAdvice: 'Check that the file contains a supported UTF-8 Codex, ACP, OTLP or T3 Code capture, then import it again.',
  firstObservedFailure: 'First observed failure',
  lastSuccess: 'Last successful step',
  groupId: 'Group ID',
  inspect: 'Inspect steps',
  downloadHandoff: 'Download Markdown handoff',
  noMatches: 'No results match these filters.',
  range: (start, end, total) => total ? start + '–' + end + ' of ' + total + ' results' : '0 results',
  cancelExisting: 'Import cancelled. Showing the previous collection.',
  cancelNew: 'Import cancelled. Choose files to start again.',
};

const chinese = {
  skip: '跳到运行收件箱',
  single: '单次运行审阅',
  language: '语言',
  title: '运行收件箱',
  intro: '找到失败的运行和导出时仍在等待的线程，把相关证据整理成报告。',
  importLabel: '导入运行记录',
  choose: '选择或拖入运行记录',
  chooseMore: '继续添加运行记录',
  limits: '每次最多 32 个本地 Codex、ACP、OTLP 或 T3 Code 的 JSON 或 JSONL 文件',
  fileSlots: remaining => remaining === 0 ? '收件箱已满。清空后可开始新一组导入。'
    : '还可添加 ' + remaining + ' 个文件，已导入的记录会保留。',
  clearInbox: '清空收件箱',
  cleared: '已清空收件箱。可以重新选择文件或打开示例。',
  sample: '试用示例记录',
  sampleT3: '试用 T3 Code 快照',
  cancel: '取消导入',
  localReading: '运行记录在当前浏览器标签页内处理。',
  overview: '运行概览',
  stateFilters: '按记录中的状态筛选',
  failed: '有失败',
  waiting: '导出时等待',
  recordedActive: '导出时进行中',
  finished: '已完成',
  stopped: '已停止',
  unclear: '状态不明',
  unreadable: '无法读取',
  filesUnits: '个文件',
  runsUnits: '条运行',
  unreadableUnits: '个无法读取',
  freshness: '这里显示保存下来的状态。查看实时进度或回复请求，请打开原 Agent。',
  downloadAll: '下载完整报告',
  downloadSelected: '下载所选报告',
  reportDescription: '报告包含文件名、分组名称和摘要。展开一条记录即可将它选入分享报告。',
  sourceLabels: '给已导入的文件加标签',
  sourcePrivacy: '标签仅用于在当前标签页查找运行。导出的报告使用原文件名。',
  sourceFile: number => '文件 ' + number,
  sourceLabelInput: number => '文件 ' + number + ' 的标签',
  sourcePlaceholder: '可选，填写项目名等',
  find: '查找运行',
  show: '筛选',
  searchPrompt: '文件名、文件标签、分组名称或 ID',
  all: '全部记录',
  previous: '上一页',
  next: '下一页',
  closeSteps: '关闭时间线',
  recordedSteps: '已记录的步骤',
  stepNav: '时间线导航',
  previousSteps: '上一页步骤',
  nextSteps: '下一页步骤',
  firstFailureButton: '跳到首次失败',
  tooMany: max => '每次最多选择 ' + max + ' 个文件。这次选中的文件未导入。',
  tooManyToAdd: remaining => remaining === 0 ? '收件箱已满。清空后可重新导入。'
    : '还可添加 ' + remaining + ' 个文件。此次选择超限，当前记录已保留。',
  importError: '未能完成导入。请重新选择文件，或减少每批导入的数量。',
  loadingDemo: '正在打开示例…',
  loadingFiles: '正在打开所选记录…',
  readingFile: (current, total) => '正在读取第 ' + current + ' 个文件，共 ' + total + ' 个…',
  groupLimit: max => ' 至少一个文件会超出 ' + max.toLocaleString('zh-CN') + ' 个分组的上限，请将跳过的文件分批审阅。',
  reviewed: (totals, note) => '已审阅 ' + totals + '。' + note,
  readerError: '无法启动本地读取器。请刷新页面后重试。',
  stepOk: '成功',
  stepError: '失败',
  stepPending: '结果未记录',
  stepEvent: '已记录',
  stepLine: line => '第 ' + line + ' 行',
  stepExit: code => '退出码 ' + code,
  firstFailure: '首次失败',
  stepPage: (start, end, total, page, pages) =>
    '第 ' + start + '–' + end + ' 步，共 ' + total + ' 步 · 第 ' + page + ' 页，共 ' + pages + ' 页',
  noSteps: '这个分组没有步骤记录。',
  readingSteps: '正在读取步骤记录…',
  timelineError: '无法读取时间线。请关闭窗口后重新导入该文件。',
  noEvidence: '无记录',
  reportSaved: '已请求下载完整报告。',
  selectedSaved: '已请求下载所选报告。',
  handoffSaved: '已请求下载 Markdown 交接说明。',
  selectedCount: number => '已选 ' + number + ' 条',
  chooseRun: '纳入所选报告',
  skipped: '已跳过',
  unavailable: '文件无法读取',
  limitAdvice: '如果单个文件就超过上限，请将跟踪记录分批导出。',
  unreadableAdvice: '请确认文件是受支持的 UTF-8 Codex、ACP、OTLP 或 T3 Code 记录，再重新导入。',
  firstObservedFailure: '首次记录的失败',
  lastSuccess: '最后完成的步骤',
  groupId: '分组 ID',
  inspect: '查看步骤',
  downloadHandoff: '下载 Markdown 交接说明',
  noMatches: '没有符合筛选条件的记录。',
  range: (start, end, total) => total ? '第 ' + start + '–' + end + ' 条，共 ' + total + ' 条' : '共 0 条',
  cancelExisting: '导入已取消。当前显示之前的记录。',
  cancelNew: '导入已取消。重新选择文件即可开始。',
};

const outcomeChinese = {
  invalid: '记录有缺失或格式有误',
  failed: '轮次失败',
  stopped: '轮次已停止',
  incomplete: '记录不完整',
  issues: '记录到失败步骤',
  finishedWithIssues: '运行已完成，部分步骤失败',
  finished: '运行已完成',
  observed: '已记录部分步骤',
  snapshot: '已保存线程快照',
  snapshotRequests: '导出时有待处理请求',
  snapshotWaiting: '导出时线程在等待',
  snapshotError: '导出时记录到失败或错误',
  snapshotStopped: '线程被中断、取消或回滚',
};

const stepChinese = new Map([
  ['Turn', '轮次'], ['Run command', '运行命令'], ['Change files', '修改文件'],
  ['Call tool', '调用工具'], ['Call agent', '调用 Agent'], ['Assistant message', '助手消息'],
  ['User message', '用户消息'], ['Update plan', '更新计划'], ['Recorded error', '错误记录'],
  ['Final message', '最终消息'], ['Reasoning', '推理'], ['Search web', '搜索网页'],
  ['Agent notice', 'Agent 通知'], ['Connection opened', '建立连接'], ['Connection closed', '关闭连接'],
  ['Chat', '对话'], ['Text completion', '文本补全'], ['Generate content', '生成内容'],
  ['Embeddings', '生成嵌入向量'], ['Realtime inference', '实时推理'], ['User speech', '用户语音'],
  ['Fetch response', '获取响应'], ['Create agent', '创建 Agent'], ['Invoke agent', '调用 Agent'],
  ['Invoke workflow', '调用工作流'], ['Execute tool', '执行工具'], ['Retrieval', '检索'],
  ['initialize', '初始化'], ['authenticate', '身份验证'], ['session/new', '新建会话'],
  ['session/prompt', '发送提示'], ['session/cancel', '取消会话'],
  ['session/request_permission', '请求权限'], ['tool_call', '调用工具'],
  ['tool_call_update', '更新工具状态'], ['other JSON-RPC method', '其他 JSON-RPC 方法'],
]);

const threadStateChinese = {
  idle: '空闲', preparing: '准备中', queued: '已排队', starting: '正在启动', running: '运行中',
  waiting: '等待中', completed: '已完成', interrupted: '已中断', failed: '失败', cancelled: '已取消',
  rolled_back: '已回滚', Unknown: '未知',
};

const factLabels = ['导出时线程状态', '运行数', '条目数', '待处理请求', '是否记录到错误'];

export function collectionTranslator(language) {
  const zh = language === 'zh-CN';
  function text(key, ...args) {
    const value = (zh ? chinese : english)[key];
    return typeof value === 'function' ? value(...args) : value;
  }
  function group(label) {
    if (!zh) return label;
    const match = /^(Session|Thread|Trace|Capture) (\d+)$/.exec(label);
    if (match) return ({ Session: '会话', Thread: '线程', Trace: '跟踪记录', Capture: '记录' })[match[1]] + ' ' + match[2];
    if (label === 'T3 thread') return 'T3 线程';
    const numberedThread = /^T3 thread (\d+)$/.exec(label);
    if (numberedThread) return 'T3 线程 ' + numberedThread[1];
    if (label === 'Protocol') return '协议';
    if (label === 'Capture could not be reviewed') return '无法审阅记录';
    if (label === 'Collection group limit reached; review this file separately.') return '已达分组上限，请单独审阅此文件。';
    return label;
  }
  const step = label => zh ? stepChinese.get(label) ?? label : label;
  const outcome = summary => zh ? outcomeChinese[summary.outcome] ?? summary.outcomeLabel : summary.outcomeLabel;
  function snapshotFacts(facts) {
    if (!zh) return facts;
    return facts.map(([, value], index) => [factLabels[index], index === 0
      ? threadStateChinese[value] ?? value
      : ({ Unknown: '未知', Yes: '是', No: '否' })[value] ?? value]);
  }
  function handoff(summary, englishHandoff, facts) {
    if (!zh) return englishHandoff();
    const { counts, firstFailure, lastSuccess, usage } = summary;
    if (summary.format === 't3-snapshot') {
      const lines = ['# T3 Code 线程快照', '', '- 审阅：' + outcome(summary)];
      for (const [label, value] of snapshotFacts(facts)) lines.push('- ' + label + '：' + value);
      lines.push('', '本快照保存了导出时的线程信息。请在原线程查看当前状态和步骤记录。');
      return lines.join('\n') + '\n';
    }
    const formats = { acp: 'ACP', codex: 'Codex CLI', 'codex-history': 'Codex 会话', otlp: 'OpenTelemetry' };
    const lines = ['# Agent 运行交接说明', '', '- 运行：' + formats[summary.format] + ' · ' + group(summary.group),
      '- 结果：' + outcome(summary), '- 步骤：记录 ' + counts.steps + ' 步，成功 ' + counts.successful +
      ' 步，失败 ' + counts.failed + ' 步，' + counts.pending + ' 步未见结果'];
    for (const [key, evidence] of [['firstObservedFailure', firstFailure], ['lastSuccess', lastSuccess]]) {
      if (!evidence) continue;
      const fields = [step(evidence.label)];
      if (evidence.line != null) fields.push(text('stepLine', evidence.line));
      if (evidence.exitCode != null) fields.push(text('stepExit', evidence.exitCode));
      lines.push('- ' + text(key) + '：' + fields.join('，'));
    }
    if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
      lines.push('- 最近一次完成轮次的用量：输入 ' + usage.inputTokens + '，输出 ' + usage.outputTokens + ' tokens');
    }
    return lines.join('\n') + '\n';
  }
  return { text, group, step, outcome, snapshotFacts, handoff };
}
