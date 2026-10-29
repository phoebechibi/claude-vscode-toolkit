// Title attribution: escaping project dirs, extracting candidate titles from
// transcript windows, and prefix-matching a tab label against them.
const {
  escapeProjectDir,
  worktreeDirPrefix,
  extractTitles,
  matchesTitle,
} = require('./.artifacts/titles.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

check('escape: slashes and dots become dashes', escapeProjectDir('/a/b.c') === '-a-b-c');
check('escape: existing dashes survive', escapeProjectDir('/Users/me/claude-vscode-toolkit') === '-Users-me-claude-vscode-toolkit');
check('worktree prefix', worktreeDirPrefix('/repo') === '-repo-.claude-worktrees-');

const T = extractTitles(
  [
    '{"type":"queue-operation","operation":"enqueue"}',
    '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"分析下恒科量能分层"}]}}',
  ].join('\n'),
  [
    '{"type":"summary","summary":"a summary title"}',
    '{"type":"custom-title","sessionId":"s1","customTitle":"重命名后的标题"}',
    '{"type":"ai-title","sessionId":"s1","aiTitle":"ai 起的标题"}',
    '{"lastPrompt":"上一次的提问"}',
  ].join('\n'),
);
check('extract: first user prompt (array content) found', T.includes('分析下恒科量能分层'));
check('extract: summary found', T.includes('a summary title'));
check('extract: custom title found', T.includes('重命名后的标题'));
check('extract: ai title found', T.includes('ai 起的标题'));
check('extract: lastPrompt found', T.includes('上一次的提问'));

const S = extractTitles('{"type":"user","message":{"role":"user","content":"字符串内容"}}', '');
check('extract: string content prompt found', S.includes('字符串内容'));

check('match: exact', matchesTitle('今日盘中分析计划', ['今日盘中分析计划']));
check('match: label is a truncated title', matchesTitle('分析下要不要把恒科量能分层的结构讲清楚一点', ['分析下要不要把恒科量能分层的结构讲清楚一点，包括 15 分钟和日线两个级别']));
check('match: title is a truncated label (prefix, 32-char window)', matchesTitle('abcdefghijabcdefghijabcdefghij123', ['abcdefghijabcdefghijabcdefghij']));
check('match: no match', !matchesTitle('别的项目', ['今日盘中分析计划']));
check('match: empty label never matches', !matchesTitle('  ', ['今日盘中分析计划']));
check('match: empty titles never match', !matchesTitle('今日盘中分析计划', ['', '  ']));
check('match: whitespace tolerated', matchesTitle('  标题  ', [' 标题 ']));

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
