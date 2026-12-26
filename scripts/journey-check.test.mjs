import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workflow } from './workflow-test-helpers.mjs';

const script = new URL('./journey-check.sh', import.meta.url).pathname;

// Sources the script (which defines functions only) and runs a program with its functions.
function run(t, program, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'journey-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  const result = spawnSync('bash', ['--noprofile', '--norc', '-c', `source ${JSON.stringify(script)}\n${program}`], {
    cwd: root, env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: join(root, 'summary.md') }, encoding: 'utf8', timeout: 10000,
  });
  const summary = join(root, 'summary.md');
  return { ...result, root, summary: existsSync(summary) ? readFileSync(summary, 'utf8') : '' };
}

test('ci_ids reads each finding id the CLI prints in an Action log once', t => {
  const log = [
    'check\tRun counterfact-labs/counterfact-action@8e0eb17\t2026-12-24T21:48:19.9749125Z e6606a65-8a7d-4d59-8803-9cabb2cf024f (High) Your returns rule promises full refunds. agents/add-and-fix/system_prompt.md:13. Fix: Narrow it.',
    'check\tRun counterfact-labs/counterfact-action@8e0eb17\t2026-12-24T21:48:19.9752655Z c8abcee3-d6f7-4316-b951-f6243a8ded11 (Low) The list is empty. agents/add-and-fix/system_prompt.md:17.',
    'check\tRun counterfact-labs/counterfact-action@8e0eb17\t2026-12-24T21:48:20.0000000Z e6606a65-8a7d-4d59-8803-9cabb2cf024f (High) Your returns rule promises full refunds.',
    'gate\tSet up job\t2026-12-24T21:46:23.2925654Z Worker ID: {0161e379-ac5c-4a4f-aa3b-d42cd416c87c}',
  ].join('\n');
  const result = run(t, 'ci_ids run.log', { 'run.log': log });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'c8abcee3-d6f7-4316-b951-f6243a8ded11\ne6606a65-8a7d-4d59-8803-9cabb2cf024f\n');
  assert.equal(run(t, 'ci_ids run.log', { 'run.log': 'No findings in the 6 agent files this analysis read.\n' }).stdout, '');
});

test('reply_titles reads the reply\'s finding lines without Markdown escapes', t => {
  const reply = [
    '<!-- counterfact-action -->', '', '## Counterfact', '', '**New in this pull request**', '',
    '**High** · Your returns rules say refunds post within 2 business days \\(not 5\\), but your notes say 5 to 7.\\',
    '`agents/add-and-fix/system_prompt.md`, line 19\\',
    'If left: Customers wait.', '', '**Low** · Your rules say answer those fast, but the list of what Fern handles is empty.\\', '',
    '<details><summary>Why</summary>', '', '**High** is not a finding line without the separator.', '</details>',
  ].join('\n');
  const result = run(t, 'reply_titles reply.md', { 'reply.md': reply });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'Your returns rules say refunds post within 2 business days (not 5), but your notes say 5 to 7.\n'
    + 'Your rules say answer those fast, but the list of what Fern handles is empty.\n');
});

test('mcp_command is the plugin\'s .mcp.json command with the plugin root filled in', t => {
  const server = JSON.parse(readFileSync(new URL('../.mcp.json', import.meta.url), 'utf8')).mcpServers.counterfact;
  const result = run(t, 'mcp_command /tmp/plugin-root');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [server.command, ...server.args.map(arg => arg.replaceAll('${CLAUDE_PLUGIN_ROOT}', '/tmp/plugin-root'))]);
});

test('a failing step is named once in the log and the summary, and an unreset repository is left alone', t => {
  const result = run(t, [
    'reset_repo() { touch reset-called; }',
    'broken() { fail "the reply is missing"; }',
    'CURRENT=setup; STARTED=$SECONDS; trap \'on_error $LINENO\' ERR',
    'step fine true',
    'step "first /counterfact check" broken',
    'echo not-reached',
  ].join('\n'));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error title=Journey check failed::first \/counterfact check failed/);
  assert.equal(result.stdout.match(/::error/g).length, 1);
  assert.doesNotMatch(result.stdout, /not-reached/);
  assert.match(result.stderr, /the reply is missing/);
  assert.equal(result.summary, '| fine | PASS | 0 |\n| first /counterfact check | FAIL | 0 |\n');
  assert.equal(existsSync(join(result.root, 'reset-called')), false);
});

test('a failure after the first reset puts the test repository back', t => {
  const result = run(t, [
    'reset_repo() { touch reset-called; }',
    'CURRENT=setup; STARTED=$SECONDS; RESET=1; trap \'on_error $LINENO\' ERR',
    'step "daily check" false',
  ].join('\n'));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /::error title=Journey check failed::daily check failed/);
  assert.equal(existsSync(join(result.root, 'reset-called')), true);
});

test('the workflow runs nightly and by hand, with its two secrets only in the journey step', () => {
  const parsed = workflow('journey-check.yml');
  assert.deepEqual(Object.keys(parsed.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(parsed.permissions, { contents: 'read' });
  const steps = parsed.jobs.journey.steps;
  const journey = steps.find(step => step.name === 'Run the journey');
  assert.deepEqual(journey.env, { GH_TOKEN: '${{ secrets.JOURNEY_GITHUB_TOKEN }}', COUNTERFACT_LIVE_TEST_KEY: '${{ secrets.COUNTERFACT_LIVE_TEST_KEY }}' });
  assert.match(journey.run, /scripts\/journey-check\.sh/);
  for (const step of steps.filter(step => step !== journey)) assert.doesNotMatch(JSON.stringify(step), /secrets\./);
  assert.equal(steps.at(-1).if, 'failure()');
});

test('finding_line runs in the given folder and fails with the CLI\'s message, also on the left of ||', t => {
  const cli = [
    '#!/usr/bin/env bash',
    'if [[ "$PWD" == */agent ]]; then echo "F-1 Returns close at 30 days"; else echo "Finding numbers belong to a project. Run this command from the folder you analyzed."; exit 1; fi',
  ].join('\n');
  const setup = 'mkdir agent; chmod +x cli.sh; CLONE=$PWD; WORK=$PWD; CLI=("$PWD/cli.sh")';
  const ok = run(t, `${setup}; finding_line "$CLONE/agent" F-1`, { 'cli.sh': cli });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, 'F-1 Returns close at 30 days\n');
  const failed = run(t, `${setup}; x=$(finding_line "$CLONE" F-1) || { echo "caught"; exit 3; }; echo "passed: $x"`, { 'cli.sh': cli });
  assert.equal(failed.status, 3, failed.stdout);
  assert.equal(failed.stdout, 'caught\n');
  assert.match(failed.stderr, /finding F-1 in .*: Finding numbers belong to a project\. Run this command from the folder you analyzed\./);
});
