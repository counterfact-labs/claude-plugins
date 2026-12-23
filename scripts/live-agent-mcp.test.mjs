import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startBridge } from './live-agent-bridge.mjs';

const adapter = fileURLToPath(new URL('./live-agent-mcp.mjs', import.meta.url));

for (const tool of ['waiting_fixes', 'claim_fix', 'get_balance']) {
  test(`live MCP adapter ${tool === 'get_balance' ? 'refuses removed' : 'forwards restored'} ${tool}`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'live-mcp-tools-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'home'));
    const bridge = await startBridge({ key: 'fictional-key', budget: { used: 0, cap: 1 }, folder: root });
    t.after(() => bridge.close());
    const npx = join(root, 'npx');
    // Replace only npm: the real adapter and HTTP event guard handle each request.
    writeFileSync(npx, `#!${process.execPath}
const { createInterface } = require('node:readline');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
    content: [], structuredContent: { tool: request.params.name, args: request.params.arguments },
  } }) + '\\n');
});
`, { mode: 0o755 });
    const child = spawn(process.execPath, [adapter, '-y', '@counterfact-labs/cli@0.4.12', 'mcp'], {
      env: { ...process.env, HOME: join(root, 'home'), LIVE_AGENT_REAL_NPX: npx,
        LIVE_AGENT_BRIDGE: bridge.url, LIVE_AGENT_TOKEN: bridge.token },
      stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    });
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already exited. */ } };
    t.after(kill);
    const timer = setTimeout(kill, 5000);
    t.after(() => clearTimeout(timer));
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const args = tool === 'claim_fix' ? { id: 'finding-1' } : {};
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }) + '\n');
    const status = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve); });
    assert.equal(status, tool === 'get_balance' ? 1 : 0, stderr);
    const reply = JSON.parse(stdout);
    assert.equal(reply.id, 1);
    if (tool === 'get_balance') {
      assert.equal(reply.error?.code, -32000);
      assert.deepEqual(bridge.state.failures, ['Refused unexpected MCP tool']);
    } else {
      assert.equal(reply.error, undefined);
      assert.deepEqual(reply.result.structuredContent, { tool, args });
      assert.deepEqual(bridge.state.failures, []);
    }
  });
}
