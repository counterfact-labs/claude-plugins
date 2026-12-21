import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { consoleUrl, startBridge } from './live-agent-bridge.mjs';

test('the run allowance endpoint is rebuilt on the production console origin', () => {
  assert.equal(consoleUrl('/api/cli/runs'), 'https://app.counterfactlabs.com/api/cli/runs');
  for (const path of ['/api/cli/runs?other=1', '/api/cli/runs/other', '//example.com/api/cli/runs']) {
    assert.throws(() => consoleUrl(path), /Unexpected console endpoint/);
  }
});

for (const free of [false, true]) test(`bridge forwards only a GET of run allowances (${free ? 'free probe' : 'analysis'})`, async t => {
  const localFetch = globalThis.fetch;
  const bridge = await startBridge({ key: 'fictional-key', budget: { used: 0, cap: 1 }, folder: resolve('.'), free });
  t.after(() => bridge.close());
  const requests = [];
  const runs = { plan: 'free', runsLeft: 2, runsPerPeriod: 3 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).startsWith('https://app.counterfactlabs.com/')) return localFetch(url, options);
    requests.push({ url, options });
    return Response.json(runs);
  });
  const url = bridge.url + '/console/api/cli/runs';
  const headers = { 'x-live-agent-token': bridge.token };
  assert.equal((await fetch(url)).status, 403);
  const reply = await fetch(url, { headers });
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), runs);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://app.counterfactlabs.com/api/cli/runs');
  assert.equal(requests[0].options.method, 'GET');
  assert.equal(requests[0].options.headers.authorization, 'Bearer fictional-key');
  assert.equal((await fetch(url, { method: 'POST', headers, body: '{}' })).status, 502);
  assert.equal(requests.length, 1);
});
