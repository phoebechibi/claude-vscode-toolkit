// Title attribution: escaping project dirs, extracting candidate titles from
// a transcript, and prefix-matching a tab label against them.
const {
  escapeProjectDir,
  extractTitles,
  matchesTitle,
} = require('./.artifacts/titles.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

check('escape: slashes and dots become dashes', escapeProjectDir('/a/b.c') === '-a-b-c');
check('escape: existing dashes survive', escapeProjectDir('/Users/me/claude-vscode-toolkit') === '-Users-me-claude-vscode-toolkit');

// A transcript shaped like the real thing: metadata, the first prompt, and
// title entries appended at arbitrary points (the reason a whole-file scan
// replaced the head/tail windows).
const T = extractTitles(
  [
    '{"type":"queue-operation","operation":"enqueue"}',
    '{"type":"user","isSidechain":true,"message":{"content":[{"type":"text","text":"subagent prompt"}]}}',
    '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"分析下恒科量能分层"}]}}',
    'not json',
    '{"type":"summary","summary":"a summary title"}',
    'garbage after summary line',
    '{"type":"custom-title","sessionId":"s1","customTitle":"重命名后的标题"}',
    '{"type":"ai-title","sessionId":"s1","aiTitle":"ai 起的标题"}',
    '{"lastPrompt":"上一次的提问"}',
  ].join('\n'),
);
check('extract: first real user prompt found', T.includes('分析下恒科量能分层'));
check('extract: sidechain prompt ignored', !T.includes('subagent prompt'));
check('extract: summary found', T.includes('a summary title'));
check('extract: custom title found', T.includes('重命名后的标题'));
check('extract: ai title found', T.includes('ai 起的标题'));
check('extract: lastPrompt found', T.includes('上一次的提问'));

const S = extractTitles('{"type":"user","message":{"role":"user","content":"字符串内容"}}');
check('extract: string content prompt found', S.includes('字符串内容'));

check('match: exact', matchesTitle('今日盘中分析计划', ['今日盘中分析计划']));
check('match: label is a truncated title', matchesTitle('分析下要不要把恒科量能分层的结构讲清楚一点', ['分析下要不要把恒科量能分层的结构讲清楚一点，包括 15 分钟和日线两个级别']));
check('match: title is a truncated label (32-char window)', matchesTitle('abcdefghijabcdefghijabcdefghij123', ['abcdefghijabcdefghijabcdefghij']));
check('match: no match', !matchesTitle('别的项目', ['今日盘中分析计划']));
check('match: empty label never matches', !matchesTitle('  ', ['今日盘中分析计划']));
check('match: empty titles never match', !matchesTitle('今日盘中分析计划', ['', '  ']));
check('match: whitespace tolerated', matchesTitle('  标题  ', [' 标题 ']));

// The host truncates tab titles to ~20 chars and appends an ellipsis; that
// ellipsis used to break every prefix test for long titles.
check('match: host-truncated label with … matches full title',
  matchesTitle('C-7 变更卡片残留 through think…', ['C-7 变更卡片残留 through thinking blocks 展开收起']));
check('match: ascii ... truncation too',
  matchesTitle('Plugins 的 local 与 projec...', ['Plugins 的 local 与 project 级别的插件如何协同']));
check('match: ellipsis stripped from the title side as well',
  matchesTitle('今日盘中分析计划', ['今日盘中分析计划…']));
check('match: truncated label still rejects unrelated title',
  !matchesTitle('C-7 变更卡片残留 through think…', ['完全无关的会话标题']));

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
