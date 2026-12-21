import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os, { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cliPin } from '../../scripts/plugin-release.mjs';

const root = new URL('../../', import.meta.url);
const { version } = cliPin(fileURLToPath(root));

// Use an already installed pinned package; never invoke npm or fetch a model.
function installedCli() {
  const candidates = [];
  if (process.env.COUNTERFACT_TEST_CLI_ROOT) candidates.push(process.env.COUNTERFACT_TEST_CLI_ROOT);
  try {
    candidates.push(dirname(dirname(dirname(createRequire(import.meta.url).resolve('@counterfact-labs/cli')))));
  } catch { /* An offline npm cache is also supported. */ }
  const cache = join(process.env.npm_config_cache ?? join(homedir(), '.npm'), '_npx');
  if (existsSync(cache)) {
    for (const entry of readdirSync(cache)) candidates.push(join(cache, entry, 'node_modules/@counterfact-labs/cli'));
  }
  for (const candidate of candidates) {
    const manifest = join(candidate, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).version === version) return candidate;
  }
  throw Error('Offline integration tests require the pinned CLI package already installed; set COUNTERFACT_TEST_CLI_ROOT to its directory.');
}

const { serveMcp } = await import(pathToFileURL(join(installedCli(), 'dist/cli/mcp.js')).href);
const skill = readFileSync(new URL('skills/counterfact/SKILL.md', root), 'utf8');
const baseUrl = 'https://console.example.test';
const planUrl = baseUrl + '/account#plan';

// Exercise the installed pin's real MCP handler with only its account API faked.
async function mcp(t, { method = 'tools/call', tool = 'preview_analysis', signedIn = true,
  response = undefined, status = 200 } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'fictional-pricing-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  t.mock.method(os, 'homedir', () => home);
  const project = join(home, 'agent');
  mkdirSync(project);
  writeFileSync(join(project, 'prompt.md'), 'Garden prompt');
  if (signedIn) {
    mkdirSync(join(home, '.config/counterfact-labs'), { recursive: true });
    writeFileSync(join(home, '.config/counterfact-labs/credentials'), JSON.stringify({ baseUrl, token: 'fictional-offline-token' }));
  }
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    // All transport is fake. Any other route or method fails before network I/O.
    assert.equal(String(url), baseUrl + '/api/cli/runs');
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer fictional-offline-token');
    requests.push({ url: String(url), method: options.method });
    return new Response(JSON.stringify(response), { status, headers: { 'content-type': 'application/json' } });
  });
  let output = '';
  const params = method === 'tools/list' ? {} : { name: tool,
    arguments: tool === 'preview_analysis' ? { path: project } : {} };
  await serveMcp(Readable.from([JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n']),
    new Writable({ write(chunk, _encoding, done) { output += chunk; done(); } }), {
      homeDir: home, cwd: project, baseUrl, env: {},
      readEmail: async () => undefined,
      relayRuntime: { connect: async () => assert.fail('Pricing must not start an analysis') },
    });
  const envelope = JSON.parse(output);
  assert.equal(envelope.id, 1);
  return { ...envelope, requests };
}

test('the pinned CLI exposes exactly the Free plan MCP tools without account requests', async t => {
  const { result, error, requests } = await mcp(t, { method: 'tools/list' });
  assert.equal(error, undefined);
  assert.deepEqual(result.tools.map(tool => tool.name).sort(), [
    'analysis_status', 'analyze_agent', 'analyze_skipped_files', 'claim_fix', 'get_finding',
    'preview_analysis', 'sign_in', 'sign_in_status', 'sign_in_with_code', 'waiting_fixes',
  ]);
  assert.deepEqual(requests, []);
});

test('the pinned CLI refuses the removed balance tool without an account request', async t => {
  const { error, requests } = await mcp(t, { tool: 'get_balance' });
  assert.deepEqual(error, { code: -32602, message: 'Unknown tool or argument.' });
  assert.deepEqual(requests, []);
});

for (const [plan, runsLeft, runsPerPeriod, period, dailyLimit, allowance] of [
  ['free', 2, 3, 'month', 1, 'This account has 2 of 3 runs left this month, at most 1 a day. Runs reset on January 1.'],
  ['paid', 6, 10, 'billing_period', null, 'This account has 6 of 10 runs left in this billing period. Runs reset on January 1.'],
  ['paid', 26, 30, 'billing_period', null, 'This account has 26 of 30 runs left in this billing period. Runs reset on January 1.'],
  ['internal', null, null, null, null, 'This account has no run limit.'],
]) {
  test(`pinned CLI preview preserves server runs for structured and text-only consumers: ${plan}/${runsPerPeriod}`, async t => {
    const runs = { plan, runsLeft, runsPerPeriod, period, dailyLimit,
      runsLeftToday: plan === 'free' ? 1 : null, resetsAt: '2027-01-01T08:00:00.000Z', planUrl };
    const { result, error, requests } = await mcp(t, { response: runs });
    assert.equal(error, undefined);
    assert.equal(result.isError, false);
    assert.deepEqual(result.structuredContent.runs, runs);
    assert.deepEqual(result.structuredContent.files, [{ path: 'prompt.md', bytes: 13, role: 'source' }]);
    assert.equal(result.structuredContent.totalBytes, 13);
    assert.equal(Object.hasOwn(result.structuredContent, 'cost'), false);
    const textOnly = result.content[0].text;
    assert.ok(textOnly.includes(allowance), textOnly);
    assert.equal(result.structuredContent.text, textOnly);
    assert.doesNotMatch(textOnly, /Balance:|Top up:|first analysis is free|This analysis used/);
    assert.deepEqual(requests, [{ url: baseUrl + '/api/cli/runs', method: 'GET' }]);
  });
}

test('an unknown sign-in pricing question resolves signed-out state without an account request', async t => {
  assert.match(skill, /For a pricing question with unknown sign-in state, call `sign_in_status` first without `path` or `wait`\./);
  assert.match(skill, /Do not call `get_balance`\./);
  const { result, error, requests } = await mcp(t, { tool: 'sign_in_status', signedIn: false });
  assert.equal(error, undefined);
  assert.equal(result.isError, false);
  assert.equal(result.structuredContent.signedIn, false);
  assert.equal(result.content[0].text, 'Not signed in.');
  assert.deepEqual(requests, []);
  const reply = skill.match(/Before sign-in, say: "([^"]+)"/)?.[1] ?? '';
  assert.equal(reply, 'The Free plan includes 3 runs a month, at most 1 a day. You can upgrade to 10 runs a month for $10 or 30 runs a month for $20.');
});

for (const [status, notice] of [
  [401, 'Sign in to see how many runs are left.'],
  [503, "Counterfact couldn't check how many runs are left."],
  [200, "Counterfact couldn't check how many runs are left."],
]) {
  test(`pinned CLI preserves the local preview without inventing an allowance on an unusable runs reply: ${status}`, async t => {
    const { result, error, requests } = await mcp(t, { response: { error: 'Fictional runs service unavailable.' }, status });
    assert.equal(error, undefined);
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.runs, undefined);
    assert.deepEqual(result.structuredContent.files, [{ path: 'prompt.md', bytes: 13, role: 'source' }]);
    assert.ok(result.structuredContent.notices.includes(notice));
    assert.ok(result.content[0].text.includes(notice));
    assert.equal(result.structuredContent.text, result.content[0].text);
    assert.doesNotMatch(result.content[0].text, /This account has|Balance:|Top up:/);
    assert.equal(requests.length, 1);
  });
}
