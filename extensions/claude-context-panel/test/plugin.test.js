// Plugin tooling regressions: the direct `claude plugin` runner and the
// installed-plugin listing that must keep stale registry records visible so
// they can be uninstalled. Everything runs against temporary directories; no
// test reads or writes ~/.claude.
//
//   bash test/run.sh plugin
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  commandSourceAcceptance,
  pluginCliEnv,
  runClaudePlugin,
} = require('./.artifacts/plugin-cli.js');
const { listInstalledPlugins, listMarketplacePlugins, listPlugins } =
  require('./.artifacts/plugin-config.js');

let fails = 0;
const check = (name, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
  if (!ok) fails++;
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-panel-plugin-'));

// ---------- commandSourceAcceptance ----------
const sha = 'a'.repeat(64);
check(
  'a command-source refusal exposes the shown command',
  JSON.stringify(
    commandSourceAcceptance({
      failureCode: 'command_source_refused',
      shownCommand: { command: '/bin/tool --run', sha256: sha },
    }),
  ) === JSON.stringify({ command: '/bin/tool --run', sha256: sha }),
);
check(
  'other failures have no shown command',
  commandSourceAcceptance({ failureCode: 'invalid_source' }) === null,
);
check(
  'a malformed sha is not accepted',
  commandSourceAcceptance({
    failureCode: 'command_source_refused',
    shownCommand: { command: '/bin/tool', sha256: 'nope' },
  }) === null,
);

// ---------- pluginCliEnv ----------
{
  const env = pluginCliEnv({
    PATH: '/given/bin',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_SESSION_ID: 's',
    KEEP_ME: 'yes',
  });
  check(
    'session markers are stripped for the child CLI',
    !('CLAUDECODE' in env) &&
      !('CLAUDE_CODE_CHILD_SESSION' in env) &&
      !('CLAUDE_CODE_SESSION_ID' in env) &&
      env.KEEP_ME === 'yes',
  );
  const parts = env.PATH.split(path.delimiter);
  check(
    'the resolved Node and ~/.local/bin lead PATH',
    parts[0] === path.dirname(require('child_process').execFileSync('node', ['-e', 'process.stdout.write(process.execPath)'], { encoding: 'utf8' })) &&
      parts.includes(path.join(os.homedir(), '.local', 'bin')),
    parts.slice(0, 3).join(':'),
  );
}

// ---------- runClaudePlugin ----------
const fake = path.join(root, 'fake-claude.js');
fs.writeFileSync(
  fake,
  `#!/usr/bin/env node
const args = process.argv.slice(2);
const mode = args[0] || 'ok';
if (mode === 'ok') {
  process.stdout.write('noise\\n' + JSON.stringify({ outcome: 'ok', message: 'Did it', args }) + '\\n');
} else if (mode === 'failed') {
  process.stdout.write(JSON.stringify({ outcome: 'failed', failureCode: 'invalid_source', message: 'Path does not exist' }) + '\\n');
  process.stderr.write('human error\\n');
  process.exit(1);
} else if (mode === 'stderr-json') {
  process.stdout.write('plain failure\\n');
  process.stderr.write(JSON.stringify({ outcome: 'failed', message: 'From stderr' }) + '\\n');
  process.exit(1);
} else if (mode === 'slow') {
  setTimeout(() => {}, 5000);
} else if (mode === 'plain') {
  process.stderr.write('only a human error\\n');
  process.exit(2);
}
`,
  { mode: 0o755 },
);

(async () => {
  let r = await runClaudePlugin(['ok', 'plugin', 'install', 'a@b'], {
    cwd: root,
    bin: fake,
  });
  check(
    'a successful run returns ok and its message',
    r.ok && r.message === 'Did it' && r.result.args[0] === 'ok',
  );

  r = await runClaudePlugin(['failed'], { cwd: root, bin: fake });
  check(
    'a failed outcome returns ok false, the CLI message and the failure code',
    !r.ok &&
      r.message === 'Path does not exist' &&
      r.result.failureCode === 'invalid_source',
  );

  r = await runClaudePlugin(['stderr-json'], { cwd: root, bin: fake });
  check(
    'a JSON result printed on stderr is parsed',
    !r.ok && r.message === 'From stderr' && r.result.outcome === 'failed',
  );

  r = await runClaudePlugin(['plain'], { cwd: root, bin: fake });
  check(
    'a failure without JSON falls back to stderr text',
    !r.ok && r.message === 'only a human error',
  );

  r = await runClaudePlugin(['slow'], {
    cwd: root,
    bin: fake,
    timeoutMs: 200,
  });
  check(
    'a timed-out CLI says so instead of quoting raw stderr',
    !r.ok && /did not finish in time/.test(r.message),
    r.message,
  );

  r = await runClaudePlugin(['ok'], {
    cwd: root,
    bin: path.join(root, 'missing-claude'),
  });
  check('a missing binary fails without throwing', !r.ok && !!r.message);

  // ---------- stale installed-plugin records ----------
  const config = path.join(root, 'claude');
  const pluginsDir = path.join(config, 'plugins');
  const cacheDir = path.join(pluginsDir, 'cache', 'demo-market', 'demo', '1.0.0');
  fs.mkdirSync(path.join(cacheDir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(cacheDir, 'commands'), { recursive: true });
  fs.writeFileSync(
    path.join(cacheDir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'demo', version: '1.0.0', description: 'Demo' }),
  );
  fs.writeFileSync(path.join(cacheDir, 'commands', 'hello.md'), '# hello\n');

  const marketplaceDir = path.join(root, 'market');
  fs.mkdirSync(path.join(marketplaceDir, '.claude-plugin'), { recursive: true });
  fs.mkdirSync(path.join(marketplaceDir, 'demo', '.claude-plugin'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(marketplaceDir, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({
      name: 'demo-market',
      plugins: [
        {
          name: 'demo',
          source: './demo',
          version: '1.1.0',
          description: 'Demo',
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(marketplaceDir, 'demo', '.claude-plugin', 'plugin.json'),
    JSON.stringify({ name: 'demo', version: '1.1.0', description: 'Demo' }),
  );

  fs.writeFileSync(
    path.join(pluginsDir, 'known_marketplaces.json'),
    JSON.stringify({
      'demo-market': {
        source: { source: 'directory', path: marketplaceDir },
        installLocation: marketplaceDir,
      },
    }),
  );
  fs.writeFileSync(
    path.join(pluginsDir, 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'demo@demo-market': [
          {
            scope: 'user',
            installPath: cacheDir,
            version: '1.0.0',
          },
        ],
        'stale@demo-market': [
          {
            scope: 'user',
            installPath: path.join(pluginsDir, 'cache', 'gone', '1.0.0'),
            version: '1.0.0',
          },
        ],
      },
    }),
  );
  fs.writeFileSync(
    path.join(config, 'settings.json'),
    JSON.stringify({
      enabledPlugins: { 'demo@demo-market': true, 'stale@demo-market': true },
    }),
  );

  const oldConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = config;
  try {
    const installed = listInstalledPlugins(root, 'user');
    const demo = installed.find((p) => p.spec === 'demo@demo-market');
    const stale = installed.find((p) => p.spec === 'stale@demo-market');
    check(
      'a normal installed plugin is listed with its components',
      !!demo && !demo.missing && demo.components.commands === 1,
      demo ? JSON.stringify({ missing: demo.missing, c: demo.components }) : 'missing',
    );
    check(
      'a stale registry record is kept in the list and marked missing',
      !!stale && stale.missing === true && stale.components.commands === 0,
      stale ? JSON.stringify(stale) : 'missing',
    );

    const market = listMarketplacePlugins();
    const marketDemo = market.plugins.find(
      (p) => p.spec === 'demo@demo-market',
    );
    check(
      'marketplace Install is hidden only for a real install',
      !!marketDemo && marketDemo.installed === true,
    );
    // The stale record does not hide the marketplace Install button: the
    // marketplace listing only considers installs whose files exist.
    fs.rmSync(path.join(pluginsDir, 'cache', 'demo-market'), {
      recursive: true,
      force: true,
    });
    const marketAfter = listMarketplacePlugins();
    const demoAfter = marketAfter.plugins.find(
      (p) => p.spec === 'demo@demo-market',
    );
    check(
      'a broken install directory no longer marks the marketplace entry installed',
      !!demoAfter && demoAfter.installed === false,
    );

    const listed = listPlugins(root, 'user');
    const staleAfter = listed.installed.find(
      (p) => p.spec === 'stale@demo-market',
    );
    const demoAfterList = listed.installed.find(
      (p) => p.spec === 'demo@demo-market',
    );
    check(
      'a stale record has no Update button and stays listed',
      !!staleAfter && staleAfter.updateTo === undefined,
    );
    check(
      'a record whose files disappeared is still listed as missing',
      !!demoAfterList && demoAfterList.missing === true,
    );
  } finally {
    if (oldConfig === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR;
    } else {
      process.env.CLAUDE_CONFIG_DIR = oldConfig;
    }
  }

  fs.rmSync(root, { recursive: true, force: true });
  console.log(
    fails === 0
      ? '\nall plugin checks passed'
      : '\n' + fails + ' plugin check(s) failed',
  );
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
