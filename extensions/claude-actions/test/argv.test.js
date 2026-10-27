// argv.json is JSONC edited in place. These cases guard the two things that
// matter: comments and other keys survive, and a commented-out entry is not
// mistaken for a real one.
const { addProposal, hasProposal, blankComments } = require('./.artifacts/argv.js');

let fails = 0;
const check = (name, condition, extra) => {
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!condition) fails++;
};

const ID = 'phoebechibi.claude-actions';

const sample = `// This configuration file allows you to pass permanent command line arguments to VS Code.
// Only a subset of arguments is currently supported to reduce the likelihood of breaking
// the installation.
{
	// Use software rendering instead of hardware accelerated rendering.
	// "disable-hardware-acceleration": true,

	"enable-crash-reporter": true,
	"crash-reporter-id": "bd238310-6f15-479c-8a3b-00fa3c478781"
}`;

check('missing entry is not reported', !hasProposal(sample, ID));

const added = addProposal(sample, ID);
check('entry is added', added.changed && !added.error);
check('comments survive', added.text.includes('// This configuration file'));
check('other keys survive', added.text.includes('"crash-reporter-id"'));
check('edited file parses', hasProposal(added.text, ID));
check('adding twice is a no-op', addProposal(added.text, ID).changed === false);

const existing = `{
  "enable-proposed-api": ["someone.else"]  // keep this note
}`;
const merged = addProposal(existing, ID);
check('existing array is extended', merged.changed && hasProposal(merged.text, 'someone.else') && hasProposal(merged.text, ID));
check('comment inside the array survives', merged.text.includes('keep this note'));

const commented = `{
  // "enable-proposed-api": ["${ID}"]
}`;
check('commented entry does not count', !hasProposal(commented, ID));
check('commented entry can be added for real', hasProposal(addProposal(commented, ID).text, ID));

const empty = `{
  // nothing here
}`;
check('empty object accepts the key', hasProposal(addProposal(empty, ID).text, ID));

const blank = blankComments('a//b\nc');
check('comment blanking keeps length', blank.length === 'a//b\nc'.length);
check('comment blanking keeps newlines', blank.split('\n').length === 2 && blank[2] === ' ');

process.exit(fails ? 1 : 0);
