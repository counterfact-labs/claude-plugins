import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { workflow } from './workflow-test-helpers.mjs';

test('release creation requires successful checks, a push to main and an enabled switch; only that job can write contents', () => {
  const config = workflow('version.yml');
  const job = config.jobs.release;
  assert.ok(job, 'a release job must exist');
  assert.equal(job.needs, 'version');
  assert.deepEqual(config.permissions, { contents: 'read' });
  assert.deepEqual(job.permissions, { contents: 'write' });
  assert.ok(Object.entries(config.jobs).every(([name, value]) => name === 'release' || value.permissions?.contents !== 'write'));
  for (const [event, ref, autoRelease, want] of [
    ['push', 'refs/heads/main', '', true],
    ['push', 'refs/heads/main', 'true', true],
    ['push', 'refs/heads/main', 'false', false],
    ['pull_request', 'refs/heads/main', '', false],
    ['pull_request', 'refs/pull/1/merge', '', false],
    ['push', 'refs/heads/feature', '', false],
    ['workflow_dispatch', 'refs/heads/main', '', false],
  ]) {
    assert.equal(runInNewContext(job.if, {
      github: { event_name: event, ref }, vars: { PLUGIN_AUTO_RELEASE: autoRelease },
    }), want, `${event} ${ref} PLUGIN_AUTO_RELEASE=${autoRelease}`);
  }
  const checkout = job.steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with['fetch-depth'], '0');
  assert.equal(checkout.with.ref, '${{ github.sha }}');
  assert.equal(checkout.with['persist-credentials'], 'false');
  const publish = job.steps.find(step => step.run);
  assert.equal(publish.env.GH_TOKEN, '${{ github.token }}', 'automatic releases must not trigger paid live checks');
  assert.equal(publish.env.BASE_SHA, '${{ github.event.before }}');
});

test('release workflow reports missing Python or PyYAML plainly', t => {
  const root = mkdtempSync(join(tmpdir(), 'release-workflow-python-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'yaml.py'), 'raise ModuleNotFoundError("fictional missing yaml")\n');
  assert.throws(() => workflow('version.yml', { PATH: process.env.PATH, PYTHONPATH: root }),
    /Workflow tests require Python 3 with PyYAML/);
  assert.throws(() => workflow('version.yml', { PATH: root }), /Workflow tests require Python 3 with PyYAML/);
});

// Execute the actual workflow shell; replace only GitHub's external CLI boundary.
for (const fixture of [
  { name: 'an unchanged version does not backfill an already published plugin', previous: '0.3.2', calls: [] },
  { name: 'a new plugin version gets a tag at the pushed SHA and generated PR notes', previous: '0.3.1', create: true },
  { name: 'rerunning a published tag succeeds without a second release', previous: '0.3.1', tags: ['0.3.2'], calls: ['list'] },
  { name: 'the paginated release list is searched for the exact tag', previous: '0.3.1', tags: ['0.1.0', '0.3.2'], calls: ['list'] },
  { name: 'a GitHub lookup failure never triggers release creation', previous: '0.3.1', lookupStatus: 1, status: 1, calls: ['list'] },
  { name: 'a release creation failure fails the job', previous: '0.3.1', createStatus: 1, status: 1, create: true },
]) {
  test(fixture.name, t => {
    const job = workflow('version.yml').jobs.release;
    assert.ok(job, 'a release job must exist');
    const root = mkdtempSync(join(tmpdir(), 'plugin-release-workflow-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.claude-plugin'));
    mkdirSync(join(root, 'bin'));
    writeFileSync(join(root, '.claude-plugin/plugin.json'), '{"version":"0.3.2"}\n');
    // No git writes are needed: git show is the single history read used by the step.
    writeFileSync(join(root, 'bin/git'), `#!/usr/bin/env node
const args = process.argv.slice(2);
if (JSON.stringify(args) !== JSON.stringify(['show', process.env.BASE_SHA + ':.claude-plugin/plugin.json'])) process.exit(9);
console.log(JSON.stringify({version: process.env.PREVIOUS_VERSION}));
`, { mode: 0o755 });
    writeFileSync(join(root, 'bin/gh'), String.raw`#!/usr/bin/env node
const args = process.argv.slice(2);
const fs = require('node:fs');
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + '\n');
if (args[0] === 'api') {
  console.log(process.env.PUBLISHED_TAGS);
  process.exit(Number(process.env.LOOKUP_STATUS));
}
if (args[0] === 'release' && args[1] === 'create') process.exit(Number(process.env.CREATE_STATUS));
process.exit(9);
`, { mode: 0o755 });
    const step = job.steps.find(value => value.run);
    const result = spawnSync('bash', ['--noprofile', '--norc', '-euo', 'pipefail', '-c', step.run], {
      cwd: root, encoding: 'utf8', timeout: 5000,
      env: {
        PATH: join(root, 'bin') + ':' + process.env.PATH,
        BASE_SHA: 'a'.repeat(40), GITHUB_SHA: 'b'.repeat(40), GITHUB_REPOSITORY: 'owner/plugins',
        GH_TOKEN: 'fictional-default-token', PREVIOUS_VERSION: fixture.previous,
        PUBLISHED_TAGS: (fixture.tags ?? []).join('\n'), LOOKUP_STATUS: String(fixture.lookupStatus ?? 0),
        CREATE_STATUS: String(fixture.createStatus ?? 0), CALLS: join(root, 'calls'),
      },
    });
    assert.equal(result.status, fixture.status ?? 0, result.stderr);
    let calls = [];
    try { calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const list = ['api', '--paginate', 'repos/owner/plugins/releases', '--jq', '.[].tag_name'];
    const create = ['release', 'create', '0.3.2', '--repo', 'owner/plugins', '--target', 'b'.repeat(40), '--title', '0.3.2', '--generate-notes'];
    assert.deepEqual(calls, fixture.create ? [list, create] : fixture.calls.map(() => list));
  });
}
