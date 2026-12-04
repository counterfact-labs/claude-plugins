import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workflow as parseWorkflow } from './workflow-test-helpers.mjs';

function workflow() {
  return parseWorkflow('claude-code-review.yml');
}
const marker = '<!-- counterfact-review-summary -->';
const sha = 'abcdef1234567890abcdef1234567890abcdef12';
const bot = { type: 'Bot', login: 'github-actions[bot]' };
const claude = { type: 'Bot', login: 'claude[bot]' };

async function execute(step, options = {}) {
  assert.ok(step?.with?.script, 'the workflow must own a trusted inline script');
  const root = mkdtempSync(join(tmpdir(), 'review-summary-'));
  const verdict = join(root, 'counterfact-review-123-1.json');
  if (options.verdict !== undefined) writeFileSync(verdict, typeof options.verdict === 'string' ? options.verdict : JSON.stringify(options.verdict));
  const calls = [], outputs = {};
  const context = { repo: { owner: 'fictional', repo: 'project' }, issue: { number: 42 }, payload: { pull_request: { head: { sha } } } };
  const github = {
    rest: {
      issues: { listComments: { name: 'listComments' }, ...Object.fromEntries(['createComment', 'updateComment', 'deleteComment'].map(name => [name, async args => { calls.push({ name, ...args }); return { data: {} }; }])) },
      pulls: { get: async () => ({ data: { head: { sha: options.currentSha ?? sha } } }), ...Object.fromEntries(['listFiles', 'listReviewComments'].map(name => [name, { name }])) },
    },
    async paginate(method, args) {
      calls.push({ name: 'paginate', method: method.name, ...args });
      if (options.failLookup || (options.failInlineLookup && method.name === 'listReviewComments')) throw new Error('fictional lookup failure');
      if (method.name === 'listFiles') return options.files ?? [];
      if (method.name === 'listReviewComments') return options.inline ?? [];
      return options.comments ?? [];
    },
  };
  const env = { ...process.env };
  Object.assign(process.env, { RUNNER_TEMP: root, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', REVIEW_VERDICT_FILE: verdict, REVIEW_OUTCOME: options.outcome ?? 'success', WORKFLOW_CHANGED: options.workflowChanged ?? 'false', LAST_COMMENT_ID: String(options.baseline ?? 10), SKIP_REASON: step.env?.SKIP_REASON ?? '' });
  try {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    await new AsyncFunction('github', 'context', 'core', 'require', step.with.script)(github, context,
      { exportVariable(name, value) { process.env[name] = value; }, setOutput(name, value) { outputs[name] = String(value); }, warning() {} }, await import('node:module').then(module => module.createRequire(import.meta.url)));
    return { calls, outputs, verdict: (() => { try { return JSON.parse(readFileSync(verdict, 'utf8')); } catch { return undefined; } })() };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
    rmSync(root, { recursive: true, force: true });
  }
}
function steps() { return workflow().jobs.review.steps; }
function summary() { return steps().find(step => step.id === 'summary'); }
function posted(result) {
  const posts = result.calls.filter(call => ['createComment', 'updateComment'].includes(call.name));
  assert.equal(posts.length, 1, 'one top-level summary is posted');
  assert.ok(posts[0].body.includes(marker));
  return posts[0];
}

test('the existing review gate and pinned action remain, with a trusted always-run summary and explicit verdict writer', () => {
  const config = workflow();
  for (const value of Object.values(config.jobs.review.env ?? {})) assert.doesNotMatch(value, /runner\./, 'runner context is unavailable in job env');
  assert.equal(config.jobs.review.if, "github.event.pull_request.user.login != 'dependabot[bot]'");
  const review = steps().find(step => step.id === 'claude-review');
  assert.ok(review, 'the review step needs an outcome');
  assert.equal(review.uses, 'anthropics/claude-code-action@4411a9e9b0283becf4b924f7bce360fd7756c78c');
  assert.equal(review.if, "steps.prepare.outputs.ready == 'true'");
  assert.match(review.with.claude_args, /--allowedTools/);
  assert.match(review.with.claude_args, /mcp__github_inline_comment__create_inline_comment/);
  assert.match(review.with.claude_args, /Bash\(printf:\*\)/);
  assert.doesNotMatch(review.with.claude_args, /mcp__github_comment|Bash\(gh:\*\)/);
  assert.match(review.with.prompt, /--comment/);
  assert.match(review.with.prompt, /Earlier Claude comments must not stop this review/);
  assert.match(review.with.prompt, /github.event.pull_request.head.sha/);
  assert.match(review.with.prompt, /REVIEW_VERDICT_FILE/);
  assert.match(review.with.prompt, /early stop/i);
  assert.match(review.with.prompt, /re-review/);
  assert.match(review.with.prompt, /never post a top-level/i);
  assert.equal(summary()?.if, 'always()');
  assert.equal(summary()?.with?.['github-token'], '${{ github.token }}');
  assert.match(summary().uses ?? '', /^actions\/github-script@[0-9a-f]{40}$/);
  for (const job of Object.values(config.jobs)) for (const step of job.steps) {
    if (step.run) assert.doesNotMatch(step.run, /\$\{\{[^}]*(?:title|body|head\.ref)/);
    if (step.id === 'summary') assert.doesNotMatch(step.with.script, /require\(['"]\.\//);
  }
});

test('preflight initializes skipped and paginates workflow files and existing inline findings', async () => {
  const result = await execute(steps().find(step => step.id === 'prepare'), { inline: [{ id: 10 }, { id: 80 }] });
  assert.equal(result.verdict.status, 'skipped');
  assert.equal(result.outputs.ready, 'true');
  assert.equal(result.outputs.last_comment_id, '80');
  assert.ok(result.calls.some(call => call.name === 'paginate' && call.method === 'listFiles'));
});

for (const filename of ['.github/workflows/claude-code-review.yml']) {
  test(`preflight skips a workflow change: ${filename}`, async () => {
    const result = await execute(steps().find(step => step.id === 'prepare'), { files: [{ filename }] });
    assert.equal(result.outputs.ready, 'false');
    assert.equal(result.outputs.workflow_changed, 'true');
  });
}
test('another workflow can still be reviewed', async () => {
  const result = await execute(steps().find(step => step.id === 'prepare'), { files: [{ filename: '.github/workflows/ci.yml' }] });
  assert.equal(result.outputs.ready, 'true');
});

test('renaming the review workflow also skips the review', async () => {
  const result = await execute(steps().find(step => step.id === 'prepare'), { files: [{ filename: 'old-review.yml', previous_filename: '.github/workflows/claude-code-review.yml' }] });
  assert.equal(result.outputs.workflow_changed, 'true');
});

test('a completed explicit clean verdict posts no issues with the reviewed SHA', async () => {
  const result = await execute(summary(), { verdict: { status: 'no_issues' } });
  assert.equal(posted(result).body, `${marker}\nClaude review: no issues found in abcdef1.`);
});
for (const count of [0, 1, 3]) test(`an issues verdict reports ${count} newly posted inline findings`, async () => {
  const inline = [{ id: 2, user: claude }, { id: 11, user: { type: 'User', login: 'reviewer' } }, { id: 12, user: { type: 'Bot', login: 'other[bot]' } }, ...Array.from({ length: count }, (_, i) => ({ id: 20 + i, user: claude, commit_id: sha }))];
  const result = await execute(summary(), { verdict: { status: 'issues' }, inline });
  assert.equal(posted(result).body, `${marker}\nClaude review: issues found in abcdef1. ${count} inline ${count === 1 ? 'finding' : 'findings'} posted. See the inline comments.`);
});

for (const options of [
  {}, { verdict: '{bad json' }, { verdict: { status: 'unexpected' } }, { verdict: { status: 'skipped' } },
  { verdict: { status: 'no_issues' }, outcome: 'failure' }, { verdict: { status: 'issues' }, outcome: 'cancelled' },
  { verdict: { status: 'no_issues' }, inline: [{ id: 30, user: claude, commit_id: sha }] },
]) test(`missing, failed or conflicting review evidence stays skipped: ${JSON.stringify(options)}`, async () => {
  const result = await execute(summary(), options);
  assert.equal(posted(result).body, `${marker}\nClaude review: skipped for abcdef1 because the review did not complete.`);
});

test('a workflow-change skip explains the exact reason', async () => {
  const result = await execute(summary(), { workflowChanged: 'true', outcome: 'skipped' });
  assert.equal(posted(result).body, `${marker}\nClaude review: skipped for abcdef1 because this pull request changes the review workflow, which the review cannot check.`);
});

test('the paginated lookup updates only workflow bot marker comments and removes duplicate bot summaries', async () => {
  const result = await execute(summary(), { verdict: { status: 'no_issues' }, comments: [
    { id: 1, user: { type: 'User', login: 'github-actions[bot]' }, body: marker },
    { id: 2, user: claude, body: marker },
    { id: 3, user: bot, body: 'ordinary comment' },
    { id: 4, user: bot, body: marker }, { id: 5, user: bot, body: marker },
  ] });
  assert.equal(posted(result).name, 'updateComment');
  assert.equal(posted(result).comment_id, 4);
  assert.deepEqual(result.calls.filter(call => call.name === 'deleteComment').map(call => call.comment_id), [5]);
  assert.ok(result.calls.some(call => call.name === 'paginate' && call.method === 'listComments'));
});

test('Dependabot has a separate tiny token-only summary job', async () => {
  const job = workflow().jobs['dependabot-summary'];
  assert.ok(job, 'Dependabot needs a separate job');
  assert.equal(job.if, "github.event.pull_request.user.login == 'dependabot[bot]'");
  assert.deepEqual(job.permissions, { 'pull-requests': 'write' });
  assert.equal(job.steps.length, 1);
  const step = job.steps[0];
  assert.equal(step.with['github-token'], '${{ github.token }}');
  assert.doesNotMatch(JSON.stringify(job), /secrets\.|anthropic_api_key|checkout@|claude-code-action/);
  assert.equal(step.env?.SKIP_REASON, 'dependabot');
  assert.equal(step.with.script, summary().with.script, 'one owner publishes both summaries');
  const result = await execute(step);
  assert.equal(posted(result).body, `${marker}\nClaude review: skipped for abcdef1 because Dependabot pull requests are not reviewed.`);
});

test('an older run cannot replace the summary for a newer PR head', async () => {
  for (const step of [summary(), workflow().jobs['dependabot-summary'].steps[0]]) {
    const result = await execute(step, { verdict: { status: 'no_issues' }, currentSha: 'f'.repeat(40) });
    assert.ok(result.calls.every(call => !['createComment', 'updateComment', 'deleteComment'].includes(call.name)));
  }
});

test('an inline lookup failure never becomes a clean review', async () => {
  const result = await execute(summary(), { verdict: { status: 'no_issues' }, failInlineLookup: true });
  assert.equal(posted(result).body, `${marker}\nClaude review: skipped for abcdef1 because the review did not complete.`);
});

test('a failed preflight stops before Claude can review', async () => {
  await assert.rejects(execute(steps().find(step => step.id === 'prepare'), { failLookup: true }), /fictional lookup failure/);
});

test('new inline finding counts exclude replies and findings on older heads', async () => {
  const result = await execute(summary(), { verdict: { status: 'issues' }, inline: [
    { id: 20, user: claude, commit_id: sha },
    { id: 21, user: claude, commit_id: sha, in_reply_to_id: 2 },
    { id: 22, user: claude, commit_id: 'f'.repeat(40) },
  ] });
  assert.equal(posted(result).body, `${marker}\nClaude review: issues found in abcdef1. 1 inline finding posted. See the inline comments.`);
});
