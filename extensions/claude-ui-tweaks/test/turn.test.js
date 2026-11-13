// Turn-state detection: is the conversation's last turn still open?
const { isTurnOpen } = require('./.artifacts/turn.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const A = (stop) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', stop_reason: stop, content: [] } });
const U = () => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } });
const R = () => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
const I = (why) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user' + (why || '') + ']' }] } });

check('end_turn is closed', isTurnOpen(A('end_turn')) === false);
check('stop_sequence is closed', isTurnOpen(A('stop_sequence')) === false);
check('max_tokens is closed', isTurnOpen(A('max_tokens')) === false);
check('tool_use is open (tool still running)', isTurnOpen(A('tool_use')) === true);
check('missing stop_reason is open (still streaming)', isTurnOpen(A(null)) === true);
check('no stop_reason key at all is open',
  isTurnOpen(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [] } })) === true);
check('trailing prompt is open (waiting for the first token)',
  isTurnOpen(A('tool_use') + '\n' + U()) === true);
check('trailing tool result is open (waiting for the reply)',
  isTurnOpen(A('tool_use') + '\n' + R()) === true);
check('a prompt after a finished turn opens the next one',
  isTurnOpen([A('end_turn'), U()].join('\n')) === true);
check('an interrupt closes the turn', isTurnOpen(A('tool_use') + '\n' + I()) === false);
check('an interrupt for tool use closes the turn',
  isTurnOpen(A('tool_use') + '\n' + I(' for tool use')) === false);
check('an interrupt as string content closes the turn',
  isTurnOpen(JSON.stringify({ type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } })) === false);
check('turn running after a result',
  isTurnOpen([U(), R(), A('tool_use')].join('\n')) === true);
check('finished turn after many', isTurnOpen([U(), A('tool_use'), R(), A('end_turn')].join('\n')) === false);
check('non-message lines are ignored', isTurnOpen(['{"type":"summary","summary":"x"}', 'garbage', A('end_turn')].join('\n')) === false);
check('partial first line is tolerated',
  isTurnOpen('0000,"type":"assistant","message":{"stop_reason":"end_turn"}}\n' + A('tool_use')) === true);
check('empty text is not busy', isTurnOpen('') === false);

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
