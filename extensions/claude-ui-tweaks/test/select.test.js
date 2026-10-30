// The victim-selection policy for the open-session-tab cap, exercised as
// plain data: `victimsOf(facts, cap)` returns indices, oldest first.
const { victimsOf } = require('./.artifacts/select.js');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// `lastUsed` 0 = never seen (restored before the watcher existed); higher =
// more recently opened or activated.
function facts(list) {
  return list.map(([lastUsed, flags]) => ({
    index: 0,
    lastUsed,
    isActive: false,
    isPinned: false,
    isPreview: false,
    isDirty: false,
    soleInGroup: false,
    isBusy: false,
    isUnknown: false,
    ...flags,
  }));
}
function indices(list, cap) {
  return victimsOf(facts(list).map((t, index) => ({ ...t, index })), cap);
}

check('cap 0 is off', victimsOf(facts([[1]]), 0).length === 0);
check('under the cap closes nothing', indices([[1], [2], [3]], 5).length === 0);
check('at the cap closes nothing', indices([[1], [2], [3]], 3).length === 0);
check('one over closes exactly the oldest', indices([[5], [1], [9], [3]], 3).join(',') === '1',
  'closed ' + indices([[5], [1], [9], [3]], 3).join(','));
check('never-seen tabs rank oldest', indices([[9], [0], [8]], 2).join(',') === '1');
check('ties break by tab order, not by luck',
  indices([[0], [0], [0], [0], [0]], 2).join(',') === '0,1,2',
  'closed ' + indices([[0], [0], [0], [0], [0]], 2).join(','));

// 4 open, cap 2, index 0 active: two must go, and they are the two oldest
// closable — the active one is untouchable even though it is the "oldest".
const prot = [[9], [1], [2], [3]];
prot[0] = [9, { isActive: true }];
check('active tab is never closed', indices(prot, 2).join(',') === '1,2',
  'closed ' + indices(prot, 2).join(','));

check('pinned tab is never closed',
  indices([[9, { isPinned: true }], [1], [2], [3]], 2).join(',') === '1,2');
check('dirty tab is never closed',
  indices([[9, { isDirty: true }], [1], [2], [3]], 2).join(',') === '1,2');
check('preview tab is never closed',
  indices([[9, { isPreview: true }], [1], [2], [3]], 2).join(',') === '1,2');

// cap 1, 3 open, the newest alone in its group: both closable go, the
// protected one stays.
check('a tab alone in its group is never closed',
  indices([[1], [9, { soleInGroup: true }], [2]], 1).join(',') === '0,2',
  'closed ' + indices([[1], [9, { soleInGroup: true }], [2]], 1).join(','));

const allProt = facts([[9, { isActive: true }], [8, { isActive: true }]]);
check('everything protected closes nothing even far over the cap',
  victimsOf(allProt.map((t, index) => ({ ...t, index })), 0).length === 0);

check('a running session is never closed even when oldest',
  indices([[0, { isBusy: true }], [1], [2], [3]], 2).join(',') === '1,2',
  'closed ' + indices([[0, { isBusy: true }], [1], [2], [3]], 2).join(','));

const allBusy = facts([[9, { isBusy: true }], [8, { isBusy: true }]]);
check('everything running closes nothing even far over the cap',
  victimsOf(allBusy.map((t, index) => ({ ...t, index })), 0).length === 0);

check('a tab that cannot be identified is never closed',
  indices([[0, { isUnknown: true }], [1], [2], [3]], 2).join(',') === '1,2',
  'closed ' + indices([[0, { isUnknown: true }], [1], [2], [3]], 2).join(','));

// 5 open, cap 3, index 1 active and index 3 pinned: closable are 0 (7),
// 2 (5), 4 (6) — the two oldest by recency are 2 and 4, and closing them
// leaves exactly the cap even though a protected tab is older than one of them.
const many = [[7], [1, { isActive: true }], [5], [2, { isPinned: true }], [6]];
check('closes by recency among closable only, down to the cap',
  indices(many, 3).join(',') === '2,4',
  'closed ' + indices(many, 3).join(','));

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
