import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { consoleRefusal } from './live-agent-diagnostics.mjs';

export const consoleOrigin = 'https://app.counterfactlabs.com';
export const analysisCeilingMicro = 5_000_000;
const statusReadLimit = 40;
const validBeta = beta => beta && Number.isSafeInteger(beta.dailyLimit) && beta.dailyLimit >= 0 &&
  Number.isSafeInteger(beta.remainingToday) && beta.remainingToday >= 0 && beta.remainingToday <= beta.dailyLimit;
const count = value => Number.isSafeInteger(value) && value >= 0;
function validRuns(runs) {
  if (!runs || !['free', 'paid', 'internal'].includes(runs.plan)) return false;
  const unlimited = runs.plan === 'internal';
  if (unlimited ? runs.runsPerPeriod !== null || runs.runsLeft !== null
    : !count(runs.runsPerPeriod) || !count(runs.runsLeft) || runs.runsLeft > runs.runsPerPeriod) return false;
  return (runs.dailyLimit === undefined && runs.runsLeftToday === undefined) ||
    (runs.dailyLimit === null && runs.runsLeftToday === null) ||
    (!unlimited && count(runs.dailyLimit) && count(runs.runsLeftToday) && runs.runsLeftToday <= runs.dailyLimit);
}
function runAllowance(runs) {
  return { plan: runs.plan, runsLeft: runs.runsLeft, runsPerPeriod: runs.runsPerPeriod,
    ...(runs.runsPerPeriod === null ? {} : { runsUsed: runs.runsPerPeriod - runs.runsLeft }) };
}

const fixedEndpoints = new Map([
  ['/api/cli/checks', '/api/cli/checks'], ['/api/cli/checks/mode', '/api/cli/checks/mode'],
  ['/api/cli/checks/local', '/api/cli/checks/local'], ['/api/cli/relay-reservations', '/api/cli/relay-reservations'],
  ['/api/cli/balance', '/api/cli/balance'], ['/api/cli/fix-requests', '/api/cli/fix-requests'],
  ['/api/cli/runs', '/api/cli/runs'],
]);
export function consoleUrl(path) {
  const [route, query = ''] = String(path).split('?', 2);
  let endpoint = fixedEndpoints.get(route);
  const finding = /^\/api\/cli\/findings\/([\w-]+)$/.exec(route);
  if (!endpoint && finding) endpoint = '/api/cli/findings/' + encodeURIComponent(finding[1]);
  if (!endpoint || (query && route !== '/api/cli/fix-requests')) throw new Error('Unexpected console endpoint');
  const search = new URLSearchParams();
  for (const [name, value] of new URLSearchParams(query)) search.append(name, value);
  const text = search.toString();
  return consoleOrigin + endpoint + (text ? '?' + text : '');
}

// The account key lives only here. MCP gets a sentinel credential; this transport
// attaches the real bearer token only to the production console's HTTPS requests.
export async function startBridge({ key, budget, folder, free = false }) {
  const token = randomBytes(32).toString('hex');
  const failure = new AbortController();
  const probeStop = new AbortController();
  const pendingRequests = new Set();
  const state = { attempts: 0, servers: [], results: [], previews: [], statuses: [], statusReads: 0, receipts: [], reservations: new Map(), failures: [], refusals: [], findings: [], findingIds: [], coverageSupported: false, reservationRequests: 0 };
  const fail = message => {
    state.failures.push(message);
    failure.abort(new Error(message));
    return new Error(message);
  };
  const upstream = async (path, method, body, headers = {}, action) => {
    // Only known console API endpoints may carry the account key. The URL is rebuilt
    // from constants plus encoded segments, so no caller value reaches it verbatim.
    const response = await fetch(consoleUrl(path), {
      method, headers: { ...headers, authorization: `Bearer ${key}` },
      ...(method === 'GET' ? {} : { body }), redirect: 'error', signal: AbortSignal.timeout(20_000),
    });
    const text = (await response.text()).replaceAll(key, '[redacted]');
    if (text.length > 3 * 1024 * 1024) throw fail('Console response too large');
    let value;
    try { value = JSON.parse(text); }
    finally {
      // Refusal status survives malformed bodies and cleanup's direct requests.
      const refusal = consoleRefusal(path, action, { status: response.status, value });
      if (refusal) state.refusals.push(refusal);
    }
    return { status: response.status, text, value };
  };
  async function release(id) {
    try {
      const result = await upstream('/api/cli/relay-reservations', 'POST',
        JSON.stringify({ action: 'fail', reservationId: id }), { 'content-type': 'application/json' }, 'fail');
      if (result.status >= 300 || !['released', 'unheld'].includes(result.value.settlement)) {
        throw Error('Release refused');
      }
      state.reservations.delete(id);
    } catch {
      // Network errors and timeouts must be recorded without provider details.
      throw fail('Could not release refused reservation hold');
    }
  }
  const handleRequest = async (request, response) => {
    const reply = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    try {
      if (request.headers['x-live-agent-token'] !== token) { reply(403, { error: 'Forbidden' }); return; }
      let text = '';
      for await (const chunk of request) { text += chunk; if (text.length > 3 * 1024 * 1024) throw fail('Request too large'); }
      const body = text ? JSON.parse(text) : {};
      if (request.url === '/begin') {
        state.attempts++;
        if (state.attempts !== 1 || typeof body.path !== 'string' || resolve(folder, body.path) !== folder || body.paths) {
          throw fail('Only one analysis of the copied agent is allowed');
        }
        state.proposal = body.proposal;
        reply(200, {}); return;
      }
      if (request.url === '/status') {
        const start = state.results[0]?.structuredContent;
        if (start?.status !== 'running' || typeof start.id !== 'string' || !start.id.trim() ||
            body.id !== undefined && body.id !== start.id || Object.keys(body).some(key => key !== 'id')) {
          throw fail('Unexpected analysis status request');
        }
        if (state.statusReads >= statusReadLimit) throw fail(`Analysis status read limit exceeded (${statusReadLimit} per case)`);
        state.statusReads++;
        reply(200, {}); return;
      }
      if (request.url === '/event') {
        if (body.kind === 'initialize') state.servers.push(body.result?.serverInfo);
        else if (body.kind === 'analysis') state.results.push(body.result);
        else if (body.kind === 'preview') state.previews.push(body.result);
        else if (body.kind === 'analysis_status') state.statuses.push({ id: body.id ?? state.results[0]?.structuredContent?.id, result: body.result });
        else if (body.kind === 'tools') state.coverageSupported = body.tools?.some(tool => ['analyze_agent', 'analysis_status'].includes(tool.name) &&
          tool.outputSchema?.properties?.coverage) ?? false;
        else throw fail(body.message === 'Refused unexpected MCP tool' ? body.message : 'MCP server or protocol failed');
        reply(200, {}); return;
      }
      const path = request.url?.slice('/console'.length);
      if (!request.url?.startsWith('/console/api/cli/') || !/^\/api\/cli\/(checks(?:\/mode|\/local)?|relay-reservations|balance|runs|findings\/[\w-]+|fix-requests(?:\?.*)?)$/.test(path) ||
          path === '/api/cli/runs' && request.method !== 'GET') {
        throw fail('Unexpected console endpoint');
      }
      if (path === '/api/cli/relay-reservations' && body.action === 'reserve') state.reservationRequests++;
      if (free && request.method !== 'GET') {
        // A release is safe even if reserve failed or the bridge already released it.
        const allowed = path === '/api/cli/checks' || path === '/api/cli/relay-reservations' &&
          ['create', 'reserve', 'fail'].includes(body.action);
        if (!allowed) throw fail('Free probe attempted a paid operation');
      }
      if (path === '/api/cli/relay-reservations' && body.action === 'reserve' &&
          (!free && state.attempts !== 1 || state.reservations.size || state.reservationRequests !== 1)) throw fail('Unexpected additional reservation');
      const headers = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (!['host', 'connection', 'content-length', 'authorization', 'x-live-agent-token'].includes(name)) headers[name] = value;
      }
      const result = await upstream(path, request.method, text, headers, body.action);
      if (path === '/api/cli/relay-reservations' && body.action === 'reserve' && result.status < 300) {
        const { priceMicro, reservationId, runs } = result.value;
        // CLI <0.4.1 gets the held zero-price lifecycle reply without runs or
        // beta markers; the console still accounts for its run server-side.
        const legacyRunBased = runs === undefined && priceMicro === 0 &&
          result.value.free === undefined && result.value.beta === undefined;
        const runBased = legacyRunBased || runs !== undefined && validRuns(runs);
        const unpriced = priceMicro === undefined || priceMicro === null;
        // Withhold the capability until the held run allowance or legacy price
        // is verified. Provider budgets never stand in for customer prices.
        let invalidField = result.value.state !== 'reserved' ? 'state'
          : result.value.settlement !== 'held' ? 'settlement'
          : typeof reservationId !== 'string' || reservationId !== body.reservationId ? 'reservationId'
          : runs !== undefined && !runBased ? 'runs'
          : !(runBased && unpriced) && (!Number.isSafeInteger(priceMicro) || priceMicro < 0) ? 'priceMicro'
          : undefined;
        let betaFree = false;
        if (!invalidField && !runBased && (priceMicro === 0 || result.value.free !== undefined && result.value.free !== false || result.value.beta !== undefined)) {
          betaFree = priceMicro === 0 && result.value.free === true && Boolean(validBeta(result.value.beta));
          if (!betaFree) invalidField = 'beta';
        }
        const price = unpriced && runBased ? 0 : priceMicro;
        if (invalidField || !free && (budget.used + price > budget.cap || price > analysisCeilingMicro)) {
          // Recording a failure stops the agent and starts bridge cleanup.
          // Finish releasing its hold before that cleanup can write the report.
          await release(body.reservationId);
          fail(invalidField === 'priceMicro' && priceMicro === null
            ? 'Analysis reservation priceMicro is unavailable; the test account is not on a priced plan'
            : invalidField ? `Analysis reservation ${invalidField} is missing or invalid` : budget.used + price > budget.cap ? 'Total analysis priceMicro exceeds the cap' : `Per-analysis priceMicro exceeds the $${analysisCeilingMicro / 1e6} cap`);
          reply(403, { code: 'not_allowed', error: state.failures[0] }); return;
        }
        if (!free) budget.used += price;
        state.reservations.set(reservationId, { priceMicro, projectId: result.value.projectId, betaFree,
          ...(legacyRunBased ? { runBased: true } : runBased ? { runs: runAllowance(runs) } : {}) });
        state.betaFree = betaFree;
        state.runBased = runBased && price === 0;
        if (free) {
          // The CLI needs the reserved price to enforce --max-dollars. Expose
          // that price, never the real relay capability: even a broken CLI
          // cannot start paid model work. It must release, or close() does.
          // A run allowance without a dollar charge or a zero beta price cannot
          // exceed --max-dollars. Release and stop before relay work can start.
          if (betaFree || state.runBased) await release(reservationId);
          reply(result.status, { ...result.value, reservationToken: 'live-agent-free-probe-no-relay-access' });
          if (betaFree || state.runBased) probeStop.abort();
          return;
        }
      }
      if (free && path === '/api/cli/relay-reservations' && body.action === 'fail') {
        // For an unpriced run or beta the bridge already released this hold; a late CLI
        // release of the same reservation proves nothing more.
        const releasedByBridge = (state.betaFree || state.runBased) && !state.reservations.has(body.reservationId);
        if (!releasedByBridge && (result.status >= 300 || !['released', 'unheld'].includes(result.value.settlement))) throw fail('Could not release free probe reservation hold');
        state.reservations.delete(body.reservationId);
      }
      if (path === '/api/cli/checks/local' && result.status < 300) {
        const reservation = state.reservations.get(body.reservationId);
        const receipt = result.value;
        // contract/console.ts consoleIntakeResultSchema returns one ID per
        // payload finding, in order; IDs may repeat.
        if (!reservation || receipt.projectId !== body.projectId || receipt.projectId !== reservation.projectId || receipt.checkId !== body.checkId ||
            typeof receipt.analysisId !== 'string' || !Array.isArray(receipt.findingIds) || receipt.findingIds.length !== (body.findings?.length ?? 0)) throw fail('Invalid console upload receipt');
        state.findings.push(...(Array.isArray(body.findings) ? body.findings : []));
        state.findingIds.push(...receipt.findingIds);
        state.receipts.push({ analysisId: receipt.analysisId, projectId: receipt.projectId,
          priceMicro: reservation.priceMicro, chargedMicro: receipt.settlement === 'charged' ? reservation.priceMicro : undefined,
          // Console uses "charged" for a consumed free run too; store.ts
          // settleCheckBilling skips monetary charges when billing.free.
          ...(reservation.betaFree ? { betaFree: true, settlement: receipt.settlement } : {}),
          ...(reservation.runBased ? { runBased: true, settlement: receipt.settlement } : {}),
          ...(reservation.runs ? { runs: reservation.runs, settlement: receipt.settlement } : {}) });
        // Keep unconfirmed or still-held uploads tracked for failure cleanup.
        if (['charged', 'released', 'unheld'].includes(receipt.settlement)) state.reservations.delete(body.reservationId);
      }
      response.writeHead(result.status, { 'content-type': 'application/json' }); response.end(result.text);
    } catch (error) {
      // Do not echo network/provider errors, which can contain credentials.
      if (!state.failures.length) fail('Live transport or protocol failed');
      if (!response.headersSent) reply(502, { error: 'Live transport or protocol failed' });
      else response.destroy();
    }
  };
  const server = createServer((request, response) => {
    const pending = handleRequest(request, response);
    pendingRequests.add(pending);
    const complete = () => pendingRequests.delete(pending);
    pending.then(complete, complete);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return {
    state, signal: failure.signal, probeSignal: probeStop.signal, url: `http://127.0.0.1:${server.address().port}`, token,
    async close() {
      // Stop new requests, then drain existing ones: a late reserve response
      // may still need to release a hold before the report reads failures.
      const closed = new Promise(resolve => server.close(resolve));
      await Promise.allSettled(pendingRequests);
      for (const id of state.reservations.keys()) { try { await release(id); } catch { /* Failure is retained in state. */ } }
      server.closeAllConnections();
      await closed;
    },
  };
}
