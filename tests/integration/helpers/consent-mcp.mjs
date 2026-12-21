import assert from 'node:assert/strict';
import { Transform } from 'node:stream';

// JSON-RPC stays on an in-memory stream so a missing fake can never reach a network.
// Preview and sent-file payloads follow the shared lane interface.
export function fakeMcp({ previewAvailable = true, free = true, textOnly = false,
  previewError = false, expiredPreview = false, resultFiles = true, signedIn = false, resultKind = 'findings' } = {}) {
  const calls = [];
  const tools = ['sign_in_status', 'sign_in', 'sign_in_with_code',
    ...(previewAvailable ? ['preview_analysis'] : []), 'analyze_agent'];
  const runs = free
    ? { plan: 'free', runsLeft: 2, runsPerPeriod: 3, period: 'month', runsLeftToday: 1, dailyLimit: 1,
      resetsAt: '2027-01-01T08:00:00.000Z', planUrl: 'https://console.example.test/account#plan' }
    : { plan: 'paid', runsLeft: 26, runsPerPeriod: 30, period: 'billing_period', runsLeftToday: null, dailyLimit: null,
      resetsAt: '2027-01-01T08:00:00.000Z', planUrl: 'https://console.example.test/account#plan' };
  const allowance = free
    ? 'This account has 2 of 3 runs left this month, at most 1 a day. Runs reset on January 1.'
    : 'This account has 26 of 30 runs left in this billing period. Runs reset on January 1.';
  const server = new Transform({
    transform(chunk, _encoding, done) {
      try {
        const request = JSON.parse(chunk.toString());
        let result;
        if (request.method === 'tools/list') {
          result = { tools: tools.map(name => ({ name, inputSchema: {
            type: 'object', properties: name === 'sign_in'
              ? { email: { type: 'string' } }
              : name === 'sign_in_with_code' ? { email: { type: 'string' }, code: { type: 'string' } }
                : { path: { type: 'string' }, proposal: { type: 'object' } },
          } })) };
        } else {
          assert.equal(request.method, 'tools/call');
          const { name, arguments: args } = request.params;
          assert.ok(tools.includes(name), 'tool must be advertised');
          calls.push({ name, args });
          let text;
          let payload;
          if (name === 'sign_in_status') {
            text = signedIn ? 'Signed in.' : 'Not signed in.';
            payload = { signedIn, analyzeToolAllowed: true };
          } else if (name === 'sign_in') {
            assert.equal(args.email, 'agent@example.test');
            text = 'Enter the code from your email.';
          } else if (name === 'sign_in_with_code') {
            assert.deepEqual(args, { email: 'agent@example.test', code: 'fictional-code' });
            signedIn = true;
            text = 'Signed in.';
          } else {
            assert.ok(signedIn, 'account tools require sign-in');
            if (name === 'preview_analysis') {
              payload = {
                files: [{ path: 'prompt.md', bytes: 16, role: 'prompt' },
                  { path: 'lib/runtime.ts', bytes: 32, role: 'model-calling code' },
                  { path: 'AGENTS.md', bytes: 24, role: 'other' }],
                totalBytes: 72,
                runs,
                notices: ['Fictional preview notice.'],
              };
              if (expiredPreview) {
                expiredPreview = false;
                signedIn = false;
                payload.runs = null;
                payload.notices.push('Sign in to see how many runs are left.');
              }
              text = previewError ? 'Fictional preview unavailable.'
                : (payload.runs ? allowance + '\n' : '') + payload.notices.join('\n');
              if (previewError) payload = undefined;
            } else {
              payload = resultFiles ? { files: [{ path: 'prompt.md', bytes: 16, role: 'prompt' },
                { path: 'lib/runtime.ts', bytes: 24, role: 'model-calling code' }] } : {};
              payload = { ...payload, kind: resultKind };
              text = resultKind === 'findings' ? 'Full results: https://console.example.test/projects/fictional/findings\nNo findings.\n'
                + (free ? 'This analysis used 1 run, and 1 of 3 runs are left this month.'
                  : 'This analysis used 1 run, and 25 of 30 runs are left this billing period.')
                : resultKind === 'refused' ? 'Fictional analysis refused.' : 'Choose a fictional agent folder.';
            }
          }
          const structured = { ...payload, text };
          // Text-only consumers receive the same contract fields as JSON, not an invented prose preview.
          const contentText = textOnly && payload ? JSON.stringify(structured) : text;
          result = { content: [{ type: 'text', text: contentText }], isError: name === 'preview_analysis' && previewError || name === 'analyze_agent' && resultKind === 'refused',
            ...(!textOnly ? { structuredContent: structured } : {}) };
        }
        done(null, JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
      } catch (error) { done(error); }
    },
  });
  let id = 0;
  const rpc = async (method, params) => {
    const response = new Promise((resolve, reject) => {
      server.once('data', chunk => resolve(JSON.parse(chunk.toString())));
      server.once('error', reject);
    });
    server.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const envelope = await response;
    assert.equal(envelope.id, id);
    assert.equal(envelope.error, undefined);
    server.removeAllListeners('error');
    return envelope.result;
  };
  return { calls, rpc, close: () => server.destroy() };
}
