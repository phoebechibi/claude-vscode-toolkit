// Prompt assembly and the cleanup applied to the model's answer. The cleanup
// exists because every model occasionally ignores "no fences, no labels".
const {
  resolveLanguage,
  buildCommitSystemPrompt,
  buildCommitUserPrompt,
  cleanCommitMessage,
} = require('./.artifacts/commit-prompt.js');

let fails = 0;
const check = (name, condition, extra) => {
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!condition) fails++;
};

check('auto follows the UI language', resolveLanguage('auto', 'zh-cn') === 'Simplified Chinese');
check('auto defaults to English', resolveLanguage('auto', 'en') === 'English');
check('unknown UI language falls back to English', resolveLanguage('auto', 'xx') === 'English');
check('an explicit language wins', resolveLanguage('French', 'en') === 'French');
check('empty setting follows the UI', resolveLanguage('', 'de') === 'German');

check('fenced answers are unwrapped', cleanCommitMessage('```\nfeat: add x\n```') === 'feat: add x');
check('a language fence is unwrapped', cleanCommitMessage('```text\nfix: y\n```') === 'fix: y');
check('labels are removed', cleanCommitMessage('Commit message: "fix: y"\n') === 'fix: y');
check('extra blank lines collapse', cleanCommitMessage('feat: a\n\n\n\nbody') === 'feat: a\n\nbody');
check('quoted answers are unwrapped', cleanCommitMessage('"quoted: z"') === 'quoted: z');
check('CRLF is normalized', cleanCommitMessage('feat: a\r\n\r\nbody') === 'feat: a\n\nbody');
check('plain text is left alone', cleanCommitMessage('subject\n') === 'subject');

const prompt = buildCommitUserPrompt(
  {
    rootName: 'demo',
    branch: 'main',
    diff: '### Staged changes\n+hello',
    recentSubjects: ['fix: previous'],
    truncated: true,
  },
  {
    style: 'conventional',
    language: 'auto',
    instructions: 'Mention the ticket.',
    uiLanguage: 'zh-cn',
  },
);

check('prompt names the requested language', prompt.includes('Simplified Chinese'));
check('prompt carries extra instructions', prompt.includes('Mention the ticket.'));
check('prompt marks truncation', prompt.includes('truncated'));
check('prompt includes the diff', prompt.includes('+hello'));
check('prompt includes the branch', prompt.includes('Branch: main'));
check('prompt includes history for tone', prompt.includes('fix: previous'));

const plain = buildCommitUserPrompt(
  { rootName: 'r', branch: 'b', diff: 'd', recentSubjects: [], truncated: false },
  { style: 'plain', language: 'English', instructions: '', uiLanguage: 'en' },
);
check('plain style drops the type prefix', /plain subject line/.test(plain));
check('empty history adds no section', !plain.includes('Recent commit subjects'));

check('the system prompt forbids fences', /no code fences/i.test(buildCommitSystemPrompt()));

process.exit(fails ? 1 : 0);
