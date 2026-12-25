import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { npxLaunch } from './npx-launch.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('/counterfact:setup-ci resolves to an automatically discoverable skill', () => {
  const manifest = JSON.parse(readFileSync(join(root, '.claude-plugin/plugin.json'), 'utf8'));
  const [namespace, command] = '/counterfact:setup-ci'.slice(1).split(':');
  assert.equal(manifest.name, namespace);
  const path = join(root, 'skills', command, 'SKILL.md');
  assert.ok(existsSync(path), 'the namespaced skill must exist');
  const text = readFileSync(path, 'utf8');
  const frontmatter = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  assert.match(frontmatter, /^name: setup-ci$/m);
  assert.match(frontmatter, /^description: .*Counterfact.*CI.*GitHub Actions/m);
  assert.match(frontmatter, /^argument-hint: .+/m);
  assert.doesNotMatch(frontmatter, /^disable-model-invocation: true$/m);
  if (manifest.skills) assert.ok(manifest.skills.includes('./skills/setup-ci'));
  assert.equal(existsSync(join(root, 'commands', command + '.md')), false);
});

function fixture(t, { pin = '@counterfact-labs/cli@9.8.7' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'setup-ci-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const plugin = join(directory, 'plugin with spaces');
  const project = join(directory, 'project with spaces');
  const bin = join(directory, 'bin');
  for (const path of [join(plugin, 'scripts'), project, bin]) mkdirSync(path, { recursive: true });
  for (const name of ['setup-ci.mjs', 'plugin-release.mjs', 'npx-launch.mjs']) {
    copyFileSync(join(root, 'scripts', name), join(plugin, 'scripts', name));
  }
  writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ mcpServers: { counterfact: {
    command: 'npx', args: ['-y', '--prefix=${CLAUDE_PLUGIN_ROOT}', pin, 'mcp'],
  } } }));
  const capture = join(directory, 'invocation.json');
  const npx = join(bin, 'npx');
  // Only the external CLI is replaced. It must never create files or open a PR in these tests.
  writeFileSync(npx, `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.SETUP_CI_CAPTURE, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));
process.stdout.write(process.env.SETUP_CI_STDOUT ?? '');
process.stderr.write(process.env.SETUP_CI_STDERR ?? '');
process.exitCode = Number(process.env.SETUP_CI_STATUS ?? 0);
`);
  chmodSync(npx, 0o755);
  return {
    plugin, project, capture,
    run: (args = [], env = {}) => spawnSync(process.execPath, [join(plugin, 'scripts/setup-ci.mjs'), ...args], {
      cwd: project, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, PATH: bin, SETUP_CI_CAPTURE: capture, ...env },
    }),
  };
}

for (const flags of [[], ['--commit'], ['--no-pr']]) {
  test(`setup launches the shared CLI pin in the user's repository with ${flags.join(' ') || 'default PR mode'}`, t => {
    const { plugin, project, capture, run } = fixture(t);
    const output = flags.length ? '{"paths":["counterfact.yml",".github/workflows/counterfact.yml"]}\n'
      : '{"url":"https://github.com/example/repo/pull/1"}\n';
    const result = run(flags, { SETUP_CI_STDOUT: output });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, output, 'JSON must pass through without extra output');
    assert.equal(result.stderr, '');
    const invocation = JSON.parse(readFileSync(capture, 'utf8'));
    const [yes, prefix, ...args] = invocation.args;
    assert.match(prefix, /^--prefix=/);
    assert.equal(resolve(prefix.slice('--prefix='.length)), plugin);
    assert.deepEqual([yes, ...args], ['-y', '@counterfact-labs/cli@9.8.7', 'ci', 'setup', '--json', ...flags]);
    assert.equal(invocation.cwd, project);
  });
}

test('setup preserves CLI refusal output and exit status', t => {
  const { run } = fixture(t);
  const message = 'counterfact.yml has uncommitted changes. Commit or stash them before setup.\n';
  const result = run([], { SETUP_CI_STDERR: message, SETUP_CI_STATUS: '7' });
  assert.equal(result.status, 7);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, message);
});

test('setup refuses an unstable pin before launching the CLI', t => {
  const { capture, run } = fixture(t, { pin: '@counterfact-labs/cli@latest' });
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CLI pin latest must be an exact X\.Y\.Z version/);
  assert.equal(existsSync(capture), false);
});

test('setup rejects unsupported flags before launching the CLI', t => {
  const { capture, run } = fixture(t);
  const result = run(['--force']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unsupported setup option: --force/);
  assert.equal(existsSync(capture), false);
});

test('npx launch uses npx on macOS and Linux', () => {
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(npxLaunch(['-y', 'x'], { platform }), { command: 'npx', args: ['-y', 'x'], options: {} });
  }
});

test('npx launch on Windows runs npm npx-cli.js with the current Node', () => {
  const execPath = 'C:\\Program Files\\nodejs\\node.exe';
  const cli = 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js';
  const launch = npxLaunch(['-y', '--prefix=C:\\My Plugins\\counterfact\\', 'pkg@1.2.3'], { platform: 'win32', execPath, exists: path => path === cli });
  assert.deepEqual(launch, { command: execPath, args: [cli, '-y', '--prefix=C:\\My Plugins\\counterfact\\', 'pkg@1.2.3'], options: {} });
});

test('npx launch on Windows falls back to npx.cmd with a shell and quoted arguments', () => {
  const launch = npxLaunch(['-y', '--prefix=C:\\My Plugins\\counterfact\\'], { platform: 'win32', execPath: 'D:\\node\\node.exe', exists: () => false });
  assert.deepEqual(launch, { command: 'npx.cmd', args: ['"-y"', '"--prefix=C:\\My Plugins\\counterfact\\\\"'], options: { shell: true } });
  assert.throws(() => npxLaunch(['a"b'], { platform: 'win32', execPath: 'D:\\node\\node.exe', exists: () => false }), /Cannot pass/);
});

test('setup-ci tells the user what setup sends and when the first check runs', () => {
  const skill = readFileSync(join(root, 'skills/setup-ci/SKILL.md'), 'utf8');
  // The CLI's agent discovery reads repository files through the analysis server.
  assert.doesNotMatch(skill, /No agent contents leave the machine/);
  assert.doesNotMatch(readFileSync(join(root, "README.md"), "utf8"), /no agent contents leave the machine/);
  assert.match(skill, /To find the agents, setup sends the repository's files, encrypted so that Counterfact cannot read them, to Counterfact's analysis server\. It starts no analysis and uses no run\./);
  // The workflow has no push trigger, so merging starts no check.
  assert.doesNotMatch(skill, /Merge it, and the first check runs/);
  assert.match(skill, /After you merge it, the first check runs with the next daily check, or start it sooner from the repository's Actions tab\./);
});
