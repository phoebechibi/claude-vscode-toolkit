// Diff collection against a throwaway repository: scope selection, untracked
// files, history and truncation. Everything here runs on disk, no VS Code.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { collectChanges, findRepositoryRoot } = require('./.artifacts/git.js');

let fails = 0;
const check = (name, condition, extra) => {
  console.log((condition ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!condition) fails++;
};

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-actions-test-'));
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });

(async () => {
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    git('commit', '-qm', 'feat: first');

    const root = await findRepositoryRoot(repo);
    check('repository root resolves', root === fs.realpathSync(repo), root);

    // Unstaged edit plus an untracked file, auto scope.
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n');
    fs.writeFileSync(path.join(repo, 'new.txt'), 'brand new\n');
    const working = await collectChanges(repo, 'auto', 100000);
    check('working tree reports changes', working.hasChanges);
    check('auto is not staged here', !working.staged);
    check('unstaged hunk is included', working.diff.includes('+two'));
    check('untracked file is included', working.diff.includes('new.txt'));
    check('recent subjects are read', working.recentSubjects[0] === 'feat: first');
    check('branch is resolved', working.branch.length > 0 && working.branch !== 'HEAD', working.branch);

    // Staged changes win under auto.
    git('add', 'a.txt');
    const staged = await collectChanges(repo, 'auto', 100000);
    check('auto prefers the index', staged.staged);
    check('staged hunk is included', staged.diff.includes('+two'));
    check('untracked files are omitted when staged exist', !staged.diff.includes('new.txt'));

    // Staged-only scope is silent when the index is clean.
    git('reset', '-q');
    const stagedOnly = await collectChanges(repo, 'staged', 100000);
    check('staged scope reports nothing when clean', !stagedOnly.hasChanges);

    // Truncation at a line boundary.
    fs.writeFileSync(
      path.join(repo, 'big.txt'),
      Array.from({ length: 300 }, (_, i) => `line ${i} abcdefghij`).join('\n'),
    );
    const truncated = await collectChanges(repo, 'all', 2000);
    check('large diffs are truncated', truncated.truncated);
    check('truncation is marked in the text', truncated.diff.includes('truncated'));

    // all scope keeps staged and unstaged sections together.
    git('add', 'a.txt');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\n');
    const all = await collectChanges(repo, 'all', 100000);
    check('all scope includes staged changes', all.diff.includes('Staged changes'));
    check('all scope includes unstaged changes', all.diff.includes('Unstaged changes'));

    // Lockfiles and minified files keep their names but not their contents.
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"v":1}\n');
    fs.writeFileSync(path.join(repo, 'bundle.min.js'), 'var a=1;'.repeat(50) + '\n');
    const generated = await collectChanges(repo, 'all', 100000);
    check('untracked lockfile contents are omitted', !generated.diff.includes('"v":1'));
    check('untracked lockfile is named', generated.diff.includes('- package-lock.json'));
    check('untracked minified file is named', generated.diff.includes('bundle.min.js'));
    check('omitted files are counted', generated.omittedCount >= 2, String(generated.omittedCount));

    // The tracked case goes through the diff body, not the untracked list.
    git('add', 'package-lock.json');
    git('commit', '-qm', 'chore: add lockfile');
    fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"v":2}\n');
    const tracked = await collectChanges(repo, 'all', 100000);
    check('tracked lockfile contents are omitted', !tracked.diff.includes('"v":2'));
    check('tracked lockfile keeps a stub', tracked.diff.includes('generated file; contents omitted'));
    check('tracked lockfile is named below the diff', tracked.diff.includes('- package-lock.json'));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }

  process.exit(fails ? 1 : 0);
})();
