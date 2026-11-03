// The empty-conversation policy behind "reuse the open blank tab instead of
// opening another": which labels count as blank, and which open tab to bring
// forward. Plain data — a tab is its label plus its group — so no VS Code.
const {
  BLANK_TITLE,
  isBlankSessionLabel,
  pickReusableBlank,
} = require('./.artifacts/blank.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// Only `titles` is read, so a transcript is just its title list here.
const files = (...titlesList) => titlesList.map((titles) => ({ titles }));

// ---- what counts as blank --------------------------------------------------
check('the placeholder title with no transcript is blank',
  isBlankSessionLabel(BLANK_TITLE, []) === true);
check('the placeholder title with unrelated transcripts is still blank',
  isBlankSessionLabel(BLANK_TITLE, files(['Other session'])) === true);
check('a session actually titled "Claude Code" is not blank',
  isBlankSessionLabel(BLANK_TITLE, files(['Claude Code'])) === false);
check('a session whose title starts with the placeholder is not blank',
  isBlankSessionLabel(BLANK_TITLE, files(['Claude Code session notes'])) === false);
check('any other title is not blank, even without a transcript',
  isBlankSessionLabel('Rewrite the parser', []) === false,
  'an unidentified session is not an empty one');
check('the placeholder is the host\'s own title',
  BLANK_TITLE === 'Claude Code');

// ---- choosing the tab to bring forward -------------------------------------
// The group is the tab's editor group; any identity-comparable value works.
const g1 = {};
const g2 = {};
const groupOf = (tab) => tab.group;

function tab(label, group) {
  return { label, group };
}

{
  const opened = tab(BLANK_TITLE, g1);
  const open = [tab('Session A', g1), tab(BLANK_TITLE, g1), opened];
  const picked = pickReusableBlank(opened, open, files(['Session A']), groupOf);
  check('the tab that just opened is never the one to reuse',
    picked === open[1], picked && `picked "${picked.label}"`);
}

{
  // The rule prefers the opened tab's group, so a same-group blank wins even
  // when another group's blank comes first in tab order.
  const opened = tab(BLANK_TITLE, g1);
  const other = tab(BLANK_TITLE, g2);
  const same = tab(BLANK_TITLE, g1);
  const open = [other, same, opened];
  const picked = pickReusableBlank(opened, open, files(), groupOf);
  check('same-group preference is not just tab order',
    picked === same, picked === other ? 'picked the other group' : '');
}

{
  const opened = tab(BLANK_TITLE, g1);
  const open = [tab('Session A', g1), opened];
  const picked = pickReusableBlank(opened, open, files(['Session A']), groupOf);
  check('no blank open means nothing to reuse', picked === undefined);
}

{
  // The only other "blank-looking" tab is really a session of this workspace.
  const opened = tab(BLANK_TITLE, g1);
  const open = [tab(BLANK_TITLE, g1), opened];
  const picked = pickReusableBlank(opened, open, files(['Claude Code']), groupOf);
  check('a tab claimed by a transcript is not reusable', picked === undefined);
}

{
  const opened = tab(BLANK_TITLE, g1);
  const open = [tab('Session A', g1), tab(BLANK_TITLE, g2), opened];
  const picked = pickReusableBlank(opened, open, files(['Session A']), groupOf);
  check('a blank in another group is still better than a second empty tab',
    picked === open[1]);
}

{
  // The opened tab already closed or was renamed before we looked: it must
  // not be handed back as its own target.
  const opened = tab(BLANK_TITLE, g1);
  const picked = pickReusableBlank(opened, [opened], files(), groupOf);
  check('the opened tab alone yields no target', picked === undefined);
}

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
