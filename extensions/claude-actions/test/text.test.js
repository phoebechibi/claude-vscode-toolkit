// String helpers shared by the actions. The terminal cases matter because
// shell integration hands over raw output with cursor and colour sequences.
const { stripAnsi, stripCodeFence, truncate, truncateTail } = require('./.artifacts/text.js');

let fails = 0;
const check = (name, condition, extra) => {
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!condition) fails++;
};

check('colour codes are removed', stripAnsi('\u001b[31merror\u001b[0m: bad') === 'error: bad');
check('cursor movement is removed', stripAnsi('a\u001b[2Kb') === 'ab');
check('OSC titles are removed', stripAnsi('\u001b]0;my title\u0007text') === 'text');
check('hyperlinks are removed', stripAnsi('\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\') === 'link');
check('plain text is untouched', stripAnsi('plain text') === 'plain text');

check('a code fence is removed', stripCodeFence('```sh\nnpm test\n```') === 'npm test');
check('an unlabelled fence is removed', stripCodeFence('```\nfoo\n```') === 'foo');
check('unfenced text is kept', stripCodeFence('  npm test \n') === 'npm test');

const long = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n');
const head = truncate(long, 100, 'output');
check('truncate marks the cut', head.truncated && head.text.includes('output truncated at 100 characters'));
check('truncate keeps the beginning', head.text.startsWith('line 0'));
check('truncate drops the end', !head.text.includes('line 99'));

const tail = truncateTail(long, 100, 'output');
check('truncateTail marks the cut', tail.truncated && tail.text.includes('showing the end'));
check('truncateTail keeps the end', tail.text.includes('line 99'));
check('truncateTail drops the beginning', !tail.text.includes('line 0\n'));

check('short text is not truncated', truncate('abc', 10, 'x').text === 'abc' && !truncate('abc', 10, 'x').truncated);
check('short text is not tail-truncated', truncateTail('abc', 10, 'x').text === 'abc' && !truncateTail('abc', 10, 'x').truncated);

process.exit(fails ? 1 : 0);
