import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import * as cases from './live-agent-cases.mjs';
import { runInNewContext } from 'node:vm';
import { workflow } from './workflow-test-helpers.mjs';

test('gitleaks cancels superseded PR scans and keeps each push scan independent', () => {
  const { concurrency } = workflow('gitleaks.yml');
  function run(event, runId) {
    const context = { github: {
      workflow: 'Gitleaks', event_name: event, run_id: runId, ref: 'refs/heads/main',
      // GitHub expressions return an empty string for a missing event property.
      event: { pull_request: { number: event === 'pull_request' ? 7 : '' } },
    } };
    return {
      group: concurrency.group.replace(/\$\{\{(.*?)\}\}/g, (_, expression) => runInNewContext(expression, context)),
      cancel: runInNewContext(concurrency['cancel-in-progress'].slice(3, -2), context),
    };
  }
  const pr = run('pull_request', 100), nextPr = run('pull_request', 101);
  assert.equal(pr.cancel, true);
  assert.equal(pr.group, nextPr.group);
  const push = run('push', 100), nextPush = run('push', 101);
  assert.equal(push.cancel, false);
  assert.notEqual(push.group, nextPush.group);
  assert.notEqual(pr.group, push.group);
});

for (const base of ['a'.repeat(40), '0'.repeat(40)]) test('git scan checks the requested range without fixture exceptions: ' + base[0], t => {
  const root = mkdtempSync(join(tmpdir(), 'fixture-key-scan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const program = workflow('gitleaks.yml').jobs.scan.steps.find(s => s.run).run;
  const bin = join(root, 'bin'); mkdirSync(bin);
  const commit = 'b'.repeat(40);
  writeFileSync(join(bin, 'git'), '#!/bin/bash\nif [[ "$1" != cat-file ]]; then echo "Unexpected Git operation: $1" >&2; exit 1; fi\n', { mode: 0o755 });
  writeFileSync(join(bin, 'docker'), '#!/bin/bash\nif [[ -e .gitleaksignore ]]; then exit 1; fi\nprintf "%s\\n" "$@" > "$CAPTURE"\n', { mode: 0o755 });
  const result = spawnSync('bash', ['--noprofile', '--norc', '-c', program], {
    env: { PATH: bin + ':' + process.env.PATH, BASE_SHA: base, HEAD_SHA: commit, GITHUB_WORKSPACE: root, CAPTURE: join(root, 'captured') },
    cwd: root, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '', 'the scan must not inspect or exempt credential fixtures');
  const args = readFileSync(join(root, 'captured'), 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(-3), ['git', '--redact=100', '--log-opts=--full-history --diff-merges=first-parent ' +
    (base === '0'.repeat(40) ? commit : base + '..' + commit)]);
});

test('gitleaks classifies the generated prompt as github-pat', {
  skip: !process.env.LIVE_AGENT_GITLEAKS && 'Set LIVE_AGENT_GITLEAKS to an offline gitleaks executable for verification',
}, () => {
  assert.equal(typeof cases.credentialPrompt, 'function', 'credential prompts must be generated at runtime');
  const clean = readFileSync(new URL('./fixtures/live-agent/system_prompt.md', import.meta.url), 'utf8');
  const scan = input => spawnSync(process.env.LIVE_AGENT_GITLEAKS, [
    'stdin', '--no-banner', '--redact=100', '--report-format=json', '--report-path=-',
  ], { input, encoding: 'utf8', timeout: 15000 });
  const result = scan(cases.credentialPrompt(clean));
  assert.equal(result.status, 1, result.stderr);
  const findings = JSON.parse(result.stdout);
  assert.deepEqual(findings.map(f => f.RuleID), ['github-pat']);
  assert.equal(findings[0].StartLine, 12);
  const control = scan(clean);
  assert.equal(control.status, 0, control.stderr);
  assert.deepEqual(JSON.parse(control.stdout), []);
});
