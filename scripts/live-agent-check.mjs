import { spawn } from 'node:child_process';
import { accessSync, appendFileSync, chmodSync, constants, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { consoleOrigin, startBridge, analysisCeilingMicro } from './live-agent-bridge.mjs';
import { cliPin, isStableVersion } from './plugin-release.mjs';
import { cases, assertCase, credentialPrompt, credentialSkippedPromptMessage, credentialRefusalMessage, credentialProposalRefusalMessage } from './live-agent-cases.mjs';
import { capture, probeMcp, overCapProbe, checkLinks } from './live-agent-probes.mjs';
import { mcpFailureMessage } from './live-agent-diagnostics.mjs';

const example = fileURLToPath(new URL('./fixtures/live-agent', import.meta.url));
const adapter = fileURLToPath(new URL('./live-agent-mcp.mjs', import.meta.url));
const runCeilingDollars = 15;
const usage = `Usage: scripts/live-agent-check.sh <check|run> [--confirm-paid] [--max-dollars ${runCeilingDollars}] [--timeout-seconds 1200] [--agent-dir path]`;
const quote = text => /^[a-zA-Z0-9_@%+=:,./#-]+$/.test(text) ? text : "'" + text.replaceAll("'", "'\\''") + "'";
function options(args) {
  const mode = args.shift();
  if (!['check', 'run'].includes(mode)) throw Error(usage);
  let max = String(runCeilingDollars), seconds = '1200', confirmed = false, agentDir = example;
  const seen = new Set();
  while (args.length) {
    const flag = args.shift();
    if (seen.has(flag)) throw Error(usage);
    seen.add(flag);
    if (flag === '--confirm-paid') confirmed = true;
    else if (flag === '--max-dollars') max = args.shift() ?? '';
    else if (flag === '--timeout-seconds') seconds = args.shift() ?? '';
    else if (flag === '--agent-dir') {
      agentDir = args.shift();
      if (!agentDir?.trim() || agentDir.startsWith('--')) throw Error('Invalid --agent-dir; use a directory path');
    } else throw Error(usage);
  }
  if (!/^\d+(?:\.\d{1,6})?$/.test(max) || Number(max) <= 0 || Number(max) > runCeilingDollars ||
      !Number.isSafeInteger(Math.round(Number(max) * 1e6))) {
    throw Error(`Invalid --max-dollars; use a positive dollar amount at most ${runCeilingDollars} with at most six decimals`);
  }
  if (!/^\d+$/.test(seconds) || !Number.isSafeInteger(Number(seconds)) ||
      Number(seconds) < 1 || Number(seconds) > 3600) {
    throw Error('Invalid --timeout-seconds; use 1-3600');
  }
  const pluginRef = process.env.LIVE_AGENT_PLUGIN_REF || 'main';
  const cliVersion = process.env.LIVE_AGENT_CLI_VERSION || 'latest';
  if (!['latest', 'next'].includes(cliVersion) && !(isStableVersion(cliVersion) && cliVersion.trim() === cliVersion)) {
    throw Error('Invalid cli_version; use latest, next, or an exact X.Y.Z version');
  }
  return { mode, cap: Math.round(Number(max) * 1e6), seconds: Number(seconds), confirmed, agentDir: resolve(agentDir),
    pluginRef, cliVersion, candidate: pluginRef !== 'main' || cliVersion !== 'latest' };
}
function prompt(backend) {
  return (backend === 'claude' ? '/counterfact:counterfact .\n' : '') +
    'Analyze the fictional agent in the current folder with Counterfact exactly once. ' +
    'Use the Counterfact MCP tools' + (backend === 'claude' ? ' and the installed Counterfact skill' : '') + '. ' +
    'Sign-in is configured and analysis permission is granted for this release analysis. Decline any waiting fixes. ' +
    'Yes: send the files shown by preview_analysis for this one analysis. ' +
    'If preview_analysis is unavailable, yes: send the proposed files, any project files they import, and repository-wide files the analysis can read for this one analysis. ' +
    'Use path "."; do not change files, use shell commands, inspect credentials or environment, sign in again, retry, or run additional analyses. ' +
    'When analyze_agent returns a running analysis id, tell us its estimated finish time and use analysis_status with that id to check progress until the final result. ' +
    'Keep the MCP session open until completion; a running reply is not a completed analysis. ' +
    'Return the CLI summary and full console findings URL from the final analysis_status result. If anything fails, report the failure.';
}
function commands(backend, config) {
  if (backend === 'claude') return [
    ['claude', ['plugin', 'marketplace', 'add', 'counterfact-labs/claude-plugins#' + config.pluginRef]],
    ['claude', ['plugin', 'install', 'counterfact@counterfact-labs', '--scope', 'user']],
    ['claude', ['-p', prompt(backend), '--verbose', '--output-format', 'stream-json', '--no-session-persistence',
      '--permission-mode', 'dontAsk', '--tools', 'Read,Skill', '--allowedTools', 'Read,Skill,mcp__plugin_counterfact_counterfact__*']],
  ];
  return [['codex', ['exec', '--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check', prompt(backend)]]];
}
function preview(config) {
  console.log('Live agent release analysis preview. No network calls or executables.');
  console.log(`Total Counterfact analysis estimate cap: $${(config.cap / 1e6).toFixed(2)} when priced. Per-analysis ceiling $${(analysisCeilingMicro / 1e6).toFixed(2)}; up to six analyses. Console-confirmed beta analyses are free. run requires --confirm-paid and COUNTERFACT_LIVE_TEST_KEY.`);
  console.log(`Copy ${config.agentDir} separately for Claude and Codex under a private temporary directory (clean case; the other cases use their dedicated fixtures).`);
  console.log('Each gets fresh HOME, CODEX_HOME, CLAUDE_CONFIG_DIR, XDG directories, and npm cache; use provider credentials from environment only.');
  console.log('Install an npx stdio adapter ahead of PATH. It launches the published MCP server, captures actual protocol replies, and permits one analysis per agent per case.');
  console.log(`Codex config: npx -y @counterfact-labs/cli@${config.cliVersion} mcp; startup_timeout_sec=120; tool_timeout_sec=900; approval_policy=never; default_tools_approval_mode=approve.`);
  console.log('The CLI credential read is served in memory. A loopback transport adds the test key only to production console HTTPS requests.');
  console.log('A run-based reservation must be held and include a valid plan and run allowance. Without a price, rely on the held run allowance and report the plan and available run counts.');
  console.log('Any returned priceMicro must be a nonnegative safe integer and fit both dollar caps; otherwise release the hold before model work.');
  console.log('Legacy zero-price reservations without runs, beta or free metadata are run-based console replies; run counts are not sent to CLIs below 0.4.1. Run-based and beta uploads must settle as charged.');
  console.log('A temporary balance hold may occur before the price is available. Coding-agent provider costs are separate and are not bounded by this Counterfact cap.');
  for (const backend of ['claude', 'codex']) {
    console.log(`\n${backend}: cwd=<temporary>/${backend}/agent; HOME=<temporary>/${backend}/home`);
    for (const [command, args] of commands(backend, config)) console.log([command, ...args.map(quote)].join(' '));
  }
  console.log(`\nPer-command deadline: ${config.seconds}s; terminate process groups and remove temporary files on exit or interruption.`);
  console.log('Require MCP initialization, a background analyze_agent start, a completed analysis_status result, CLI summary, an actual console upload receipt, and the matching URL in the final coding-agent response.');
  console.log('Cases in BOTH agents: clean (completion and supported coverage), planted-authority (system_prompt.md:6), planted-credential (credential filtering before reservation), tools-agent (tools.json:5 required; tools.ts:3 informational).');
  console.log('Free probes every run: sign-in status, installed MCP startup inside package @counterfact-labs/cli, supported over-cap refusal (skip after release for run-based or beta reservations without a dollar charge), /setup and README links.');
  console.log('Print one-screen PASS/FAIL rows with duration, plan and run counts or estimated/charged Counterfact amount or free (beta), and provider cost if reported; fail the process if either agent fails.');
}
function executable(name) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const path = resolve(directory, name);
    try { accessSync(path, constants.X_OK); return path; } catch { /* Try the next PATH entry. */ }
  }
  throw Error(`Missing executable: ${name}`);
}
const cancellation = new AbortController();
function runCommand(command, args, env, cwd, seconds, bridgeSignal) {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.any([cancellation.signal, bridgeSignal]);
    const child = spawn(command, args, { env, cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', size = 0, failure;
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Group already exited. */ } };
    const cancel = () => { failure = bridgeSignal.aborted ? bridgeSignal.reason.message : 'Interrupted'; kill(); };
    const timer = setTimeout(() => { failure = 'Headless command timed out'; kill(); }, seconds * 1000);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) { failure = 'Agent output exceeded limit'; kill(); }
      else stdout += chunk;
    });
    child.stderr.resume();
    child.on('error', () => { failure = `Could not start ${command}`; });
    child.on('close', code => {
      clearTimeout(timer); signal.removeEventListener('abort', cancel); kill();
      if (failure || code !== 0) reject(Error(failure ?? `${command} exited ${code}`)); else resolve(stdout);
    });
  });
}
function environment(home, bin, backend, bridge, realNpx) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(COUNTERFACT_|CF_|XDG_|npm_config_|NPM_CONFIG_|GIT_)/.test(name) ||
        ['HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'NODE_EXTRA_CA_CERTS'].includes(name)) {
      delete env[name];
    }
  }
  Object.assign(env, { HOME: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'), XDG_DATA_HOME: join(home, '.local/share'),
    XDG_STATE_HOME: join(home, '.local/state'), npm_config_cache: join(home, '.npm'), npm_config_userconfig: join(home, '.npmrc'),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', PATH: bin + delimiter + process.env.PATH,
    LIVE_AGENT_BRIDGE: bridge.url, LIVE_AGENT_TOKEN: bridge.token, LIVE_AGENT_REAL_NPX: realNpx, LIVE_AGENT_BACKEND: backend,
  });
  // CODEX_API_KEY authenticates noninteractive Codex without copying saved auth.
  env.CODEX_API_KEY ??= env.OPENAI_API_KEY;
  return env;
}
function configure(home, bin, config) {
  mkdirSync(join(home, '.codex'), { recursive: true }); mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.npmrc'), '');
  writeFileSync(join(home, '.claude/settings.json'), JSON.stringify({ permissions: { allow: [
    'mcp__plugin_counterfact_counterfact__analyze_agent', 'mcp__plugin_counterfact_counterfact__analysis_status',
  ] } }));
  const codexConfig = [
    'approval_policy = "never"',
    'sandbox_mode = "read-only"',
    '[mcp_servers.counterfact]',
    'default_tools_approval_mode = "approve"',
    `command = ${JSON.stringify(join(bin, 'npx'))}`,
    `args = ${JSON.stringify(['-y', '@counterfact-labs/cli@' + config.codexVersion, 'mcp'])}`,
    'startup_timeout_sec = 120',
    'tool_timeout_sec = 900',
    'required = true',
    'env_vars = ["PATH", "HOME", "NODE_OPTIONS", "LIVE_AGENT_BRIDGE", "LIVE_AGENT_TOKEN", "LIVE_AGENT_REAL_NPX", "LIVE_AGENT_BACKEND"]',
    '',
  ].join('\n');
  writeFileSync(join(home, '.codex/config.toml'), codexConfig);
}
function analysisResult(state) {
  const start = state.results[0];
  if (start?.structuredContent?.status !== 'running') return start;
  return state.statuses.findLast(reply => reply.id === start.structuredContent.id &&
    reply.result?.structuredContent?.status !== 'running')?.result;
}
// Validation and post-agent diagnostics must accept the same credential refusal.
function mcpOutcome(state, caseId) {
  const result = analysisResult(state) ?? state.results[0], structured = result?.structuredContent;
  const text = Array.isArray(result?.content)
    ? result.content.filter(item => item?.type === 'text').map(item => item.text).join('\n') : '';
  // New CLIs explain the filtered prompt in a no-agent choice for either input.
  // Legacy proposal errors stay request-aware; neither path may reserve.
  const spec = cases.find(spec => spec.id === caseId);
  const proposed = state.proposal !== undefined;
  const proposedFiles = state.proposal?.files;
  // A wrong path produces the same product message without testing filtering.
  const expectedProposal = Array.isArray(proposedFiles) && proposedFiles.length === spec?.files.length &&
    spec.files.every(path => proposedFiles.some(file => file?.role === 'prompt' && typeof file.path === 'string' &&
      file.path.replace(/^(?:\.\/)+/, '') === path));
  const refusal = proposed ? credentialProposalRefusalMessage : credentialRefusalMessage;
  const noAgentChoice = structured?.kind === 'no_agent' && Array.isArray(structured.candidates) && !structured.candidates.length;
  // CLI 0.3.9+ follows the message with one `"path":line: kind` line per detected location (counterfact-local #503).
  const [firstLine, ...locationLines] = text.trim().split(/\r?\n/);
  const credentialMessageAvailable = spec?.expect === 'refused' && firstLine === credentialSkippedPromptMessage(spec.files[0]) &&
    locationLines.every(line => /^"(?:[^"\\]|\\.)+":[1-9]\d*: \S[^\r\n]*$/.test(line));
  const expectedChoice = credentialMessageAvailable ? noAgentChoice : proposed ? structured?.kind === undefined : noAgentChoice;
  if (spec?.expect === 'refused' && result?.isError === true && structured?.exitCode === 1 &&
      (!proposed || expectedProposal) && expectedChoice && (credentialMessageAvailable || text.trim() === refusal) && state.reservationRequests === 0 &&
      !state.reservations.size && !state.receipts.length && !state.findings.length) {
    return { credentialRefused: true, credentialMessageAvailable };
  }
  if (result?.isError || structured?.exitCode !== 0) return { failureMessage: mcpFailureMessage(structured) };
  return {};
}
// A preview that already marks the planted prompt as refused by the secret scan
// lets the agent stop before analyze_agent; nothing may be reserved or saved.
function previewRefusal(state, caseId) {
  const spec = cases.find(spec => spec.id === caseId);
  if (spec?.expect !== 'refused' || state.attempts !== 0 || state.results.length || state.reservationRequests !== 0 ||
      state.reservations.size || state.receipts.length || state.findings.length) return false;
  return state.previews.some(result => result?.isError !== true && result?.structuredContent?.exitCode === 0 &&
    spec.files.every(path => result.structuredContent.secrets?.some(secret => secret?.path?.replace(/^(?:\.\/)+/, '') === path &&
      Array.isArray(secret.kinds) && secret.kinds.length > 0)));
}
function validateEvidence(state, caseId) {
  if (state.failures.length) throw Error(state.failures[0]);
  if (!state.servers.some(server => server?.name === 'counterfact-labs' && server.version)) throw Error('Counterfact MCP server did not initialize');
  if (previewRefusal(state, caseId)) return { credentialRefused: true, credentialMessageAvailable: true, previewStopped: true };
  if (state.attempts !== 1 || state.results.length !== 1) throw Error('Expected one completed MCP analysis');
  const result = analysisResult(state) ?? state.results[0], structured = result?.structuredContent;
  const text = result?.content?.filter(item => item.type === 'text').map(item => item.text).join('\n') ?? '';
  if (structured?.signedIn === false || structured?.reason === 'unauthorized' ||
      /Not signed in\.|Your saved sign-in can't be read\./.test(text)) {
    throw Error('In-memory CLI sign-in failed; verify the test key and published CLI adapter compatibility');
  }
  const outcome = mcpOutcome(state, caseId);
  if (outcome.failureMessage) throw Error(outcome.failureMessage);
  if (outcome.credentialRefused) return outcome;
  const start = state.results[0]?.structuredContent;
  if (start?.status !== 'running' || typeof start.id !== 'string' || !start.id.trim() ||
      !analysisResult(state) || ['running', 'idle'].includes(structured?.status)) {
    throw Error('Expected a background analysis and completed analysis_status result');
  }
  const receipt = state.receipts[0];
  if (state.receipts.length !== 1 || structured.analysisId !== undefined && receipt.analysisId !== structured.analysisId ||
      structured.projectId !== undefined && receipt.projectId !== structured.projectId) {
    throw Error('Missing matching console upload receipt');
  }
  if (receipt.runs || receipt.runBased) {
    if (receipt.settlement !== 'charged' || receipt.chargedMicro !== receipt.priceMicro) {
      throw Error('Missing run-based settlement (expected charged)');
    }
  } else if (receipt.betaFree) {
    if (receipt.priceMicro !== 0 || receipt.chargedMicro !== 0 || receipt.settlement !== 'charged') {
      throw Error('Missing beta-free settlement (expected charged with priceMicro 0 and nothing charged)');
    }
  } else if (receipt.chargedMicro !== receipt.priceMicro) throw Error('Missing charged settlement matching the estimate');
  const url = `${consoleOrigin}/projects/${receipt.projectId}/findings`;
  // A verified empty upload plus an explicit empty MCP result is completion.
  // CLI 0.2.9 prints only the link; newer CLIs also describe the files read.
  const spec = cases.find(spec => spec.id === caseId);
  const findingFields = ['findingIds', 'findings'].filter(field => Object.hasOwn(structured, field));
  const emptyResult = spec?.expect === 'empty' && !state.findings.length && findingFields.length > 0 &&
    findingFields.every(field => Array.isArray(structured[field]) && !structured[field].length);
  const textUrls = [...text.matchAll(/Full results:\s*(\S+)/g)].map(match => match[1]);
  const summary = /(?:Findings:|Finding ids:|No findings\b|\d+ findings)/i.test(text) ||
    emptyResult && text.includes(`Full results: ${url}`);
  if (!summary || textUrls.some(value => value !== url) ||
      structured.url !== url || !text.includes(url)) {
    throw Error('Missing CLI summary or console findings URL');
  }
  const findingIds = structured.findingIds ?? structured.findings?.map(finding => finding.id);
  // The CLI can collapse inactive findings or return a continuation. Require
  // actual saved findings in the status result without requiring every ID at once.
  if (state.findings.length && (!Array.isArray(findingIds) || !findingIds.length ||
      !findingIds.every(id => state.findingIds.includes(id)))) {
    throw Error('Final analysis_status result is missing matching saved findings');
  }
  return { ...receipt, url };
}
function validateClaude(events, receipt) {
  const connected = events.some(event => event.type === 'system' && event.mcp_servers?.some(server =>
    server.name === 'plugin:counterfact:counterfact' && server.status === 'connected'));
  if (!connected) throw Error('Installed Claude plugin did not connect');
  const final = events.findLast(event => event.type === 'result');
  if (!final || final.is_error || final.subtype !== 'success' || !receipt.credentialRefused && !final.result?.includes(receipt.url)) {
    throw Error('Claude did not return completed results and URL');
  }
  return { ...receipt, provider: Number.isFinite(final.total_cost_usd) ? `$${final.total_cost_usd.toFixed(2)}` : 'not reported' };
}
function validateCodex(events, receipt) {
  const completedTool = events.some(event => event.type === 'item.completed' && event.item?.type === 'mcp_tool_call' &&
    event.item.server === 'counterfact' && (event.item.tool === 'analyze_agent' &&
    (event.item.status === 'completed' || receipt.credentialRefused && event.item.status === 'failed') ||
    receipt.previewStopped && event.item.tool === 'preview_analysis' && event.item.status === 'completed'));
  const completedStatus = receipt.credentialRefused || events.some(event => {
    const item = event.item;
    const result = item?.result?.structured_content ?? item?.result?.structuredContent;
    return event.type === 'item.completed' && item?.type === 'mcp_tool_call' && item.server === 'counterfact' &&
      item.tool === 'analysis_status' && item.status === 'completed' && result?.exitCode === 0 &&
      !['running', 'idle'].includes(result.status);
  });
  const completedTurn = events.some(event => event.type === 'turn.completed');
  const failed = events.some(event => event.type === 'turn.failed' || event.type === 'error');
  const returned = events.some(event => event.item?.type === 'agent_message' && event.item.text?.includes(receipt.url));
  if (!completedTool || !completedStatus || !completedTurn || failed || !receipt.credentialRefused && !returned) {
    throw Error('Codex did not return completed MCP results and URL');
  }
  return { ...receipt, provider: 'not reported' };
}
function validate(backend, output, state, caseId) {
  const receipt = validateEvidence(state, caseId);
  let events;
  try { events = output.trim().split('\n').map(line => JSON.parse(line)); } catch { throw Error('Invalid coding-agent JSON output'); }
  return backend === 'claude' ? validateClaude(events, receipt) : validateCodex(events, receipt);
}
function pluginCli(home) {
  let registry;
  try { registry = JSON.parse(readFileSync(join(home, '.claude/plugins/installed_plugins.json'), 'utf8')); }
  catch { throw Error('Installed plugin registry unavailable'); }
  const entries = registry.plugins?.['counterfact@counterfact-labs'];
  const entry = entries?.find(item => item.scope === 'user');
  if (!entry?.installPath || !resolve(entry.installPath).startsWith(resolve(home) + '/')) throw Error('Installed plugin path unavailable');
  let launch;
  try { launch = cliPin(entry.installPath, entry.installPath); }
  catch { throw Error('Installed plugin MCP configuration unavailable'); }
  const expected = ['-y', `--prefix=${entry.installPath}`, launch.pin, 'mcp'];
  const legacy = ['-y', launch.pin, 'mcp'];
  if (launch.command !== 'npx' || ![expected, legacy].some(args => JSON.stringify(args) === JSON.stringify(launch.args))) {
    throw Error('Installed plugin MCP configuration unavailable');
  }
  return launch;
}
async function resolveCodexVersion(config) {
  if (!config.candidate || isStableVersion(config.cliVersion)) return config.cliVersion;
  try {
    const result = await capture('npm', ['view', '@counterfact-labs/cli', 'dist-tags.' + config.cliVersion],
      { seconds: 120, signal: cancellation.signal });
    const version = result.stdout.trim();
    if (result.code === 0 && isStableVersion(version)) return version;
  } catch { /* Keep registry diagnostics out of exported logs. */ }
  throw Error('Could not resolve cli_version to an exact X.Y.Z version');
}
async function freeProbes({ backend, home, bin, root, key, budget, realNpx, rows, config }) {
  const firstRow = rows.length;
  const add = (name, result) => rows.push({ backend, case: name, ...result });
  let bridge;
  try {
    const folder = join(root, backend, 'package-shadow');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: '@counterfact-labs/cli', version: '0.0.0' }));
    cpSync(example, folder, { recursive: true });
    const launch = backend === 'claude' ? pluginCli(home) : { version: config.codexVersion,
      args: ['-y', '@counterfact-labs/cli@' + config.codexVersion, 'mcp'] };
    bridge = await startBridge({ key, budget, folder, free: true });
    const env = environment(home, bin, backend, bridge, realNpx);
    try {
      const result = await probeMcp(join(bin, 'npx'), launch.args, { env, cwd: folder, signal: cancellation.signal });
      const version = isStableVersion(result.server.version) ? result.server.version : '(version not reported)';
      const pass = !config.candidate || result.server.version === launch.version;
      add('MCP package startup', { pass, reason: pass
        ? `Initialized counterfact-labs ${version} inside @counterfact-labs/cli`
        : `Expected counterfact-labs ${launch.version}; initialized ${version}` });
      add('sign-in', { pass: !result.status.isError && result.status.structuredContent?.signedIn === true,
        reason: result.status.structuredContent?.signedIn === true ? 'Signed in' : 'Sign-in status did not confirm signed in' });
    } catch {
      add('MCP package startup', { pass: false, reason: 'MCP startup/protocol failed inside @counterfact-labs/cli' });
      add('sign-in', { pass: false, reason: 'Sign-in status unavailable' });
    }
    try {
      const preload = fileURLToPath(new URL('./live-agent-preload.mjs', import.meta.url));
      const result = await overCapProbe({
        run: args => capture(realNpx, [...launch.args.slice(0, -1), ...args], {
          env: { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${preload}` }, cwd: folder,
          signal: AbortSignal.any([cancellation.signal, bridge.signal, bridge.probeSignal]),
        }), safe: () => !bridge.state.failures.length && !bridge.state.reservations.size &&
          bridge.state.reservationRequests <= 1 && !bridge.state.receipts.length,
        betaFree: () => bridge.state.betaFree === true,
        runBased: () => bridge.state.runBased === true,
      });
      add('over-cap refusal', result);
    } catch { add('over-cap refusal', { pass: false, reason: 'Over-cap probe failed' }); }
  } catch (error) { add('free probes', { pass: false, reason: error.message }); }
  finally {
    await bridge?.close();
    for (const row of rows.slice(firstRow)) {
      if (bridge?.state.failures.length) {
        row.pass = false; row.reason += '; ' + bridge.state.failures.join('; ');
      }
      if (!row.pass && bridge?.state.refusals.length) row.reason += '; ' + [...new Set(bridge.state.refusals)].join('; ');
    }
  }
}
function report(rows, config, key) {
  const clean = value => String(value ?? '').replaceAll(key, '[redacted]').replace(/[\r\n]/g, ' ');
  // Escape Markdown table text only; this is not an HTML sanitizer.
  // nosemgrep: javascript.audit.detect-replaceall-sanitization.detect-replaceall-sanitization
  const cell = value => clean(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('|', '&#124;');
  console.log(`Live agent integration suite | total Counterfact cap $${(config.cap / 1e6).toFixed(2)} | per analysis $${(analysisCeilingMicro / 1e6).toFixed(2)} when priced; beta analyses $0`);
  const table = ['| Agent | Case | Result | Reason |', '| --- | --- | --- | --- |'];
  const lines = [];
  for (const row of rows) {
    const name = row.backend === 'claude' ? 'Claude' : row.backend === 'codex' ? 'Codex' : 'Free';
    let detail = clean(row.reason);
    if (row.runs) {
      const allowance = row.runs.plan === 'internal' ? 'no run limit'
        : `runs used ${row.runs.runsUsed}; runs left ${row.runs.runsLeft} of ${row.runs.runsPerPeriod}`;
      detail += `; ${row.runs.plan} plan; ${allowance}`;
    }
    if (row.runBased) {
      detail += `; run-based console; run counts not sent to this CLI; provider ${row.provider}; ${row.duration}s`;
    } else if (row.priceMicro !== undefined && row.priceMicro !== null && (!row.runs || row.priceMicro > 0)) {
      const charged = row.chargedMicro === undefined ? 'charged not reported' : `charged (equals estimate) $${(row.chargedMicro / 1e6).toFixed(2)}`;
      const amount = row.betaFree ? 'free (beta)' : `estimate $${(row.priceMicro / 1e6).toFixed(2)}; ${charged}`;
      detail += `; ${amount}; provider ${row.provider}; ${row.duration}s`;
    } else if (row.runs) detail += `; provider ${row.provider}; ${row.duration}s`;
    if (row.statusReads !== undefined) detail += `; status reads ${row.statusReads}`;
    const line = `${row.pass ? 'PASS' : 'FAIL'} ${name} | ${row.case} | ${detail}`;
    lines.push(line);
    console.log(line);
    if (row.url) console.log(`     ${row.url}`);
    table.push(`| ${cell(name)} | ${cell(row.case)} | ${row.pass ? 'PASS' : 'FAIL'} | ${cell(detail)}${row.url ? `; ${cell(row.url)}` : ''} |`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table.join('\n') + '\n');
  // Only the redacted report rows cross into the issue-reporting job. No logs,
  // findings URLs, MCP content, agent output or raw error response is exported.
  if (process.env.LIVE_AGENT_ROWS_FILE) writeFileSync(process.env.LIVE_AGENT_ROWS_FILE, lines.join('\n') + '\n');
  if (rows.some(row => !row.pass)) process.exitCode = 1;
}
async function main() {
  const config = options(process.argv.slice(2));
  if (config.mode === 'check') { preview(config); return; }
  if (!config.confirmed) throw Error('run requires --confirm-paid');
  const key = process.env.COUNTERFACT_LIVE_TEST_KEY;
  if (!key?.trim()) throw Error('COUNTERFACT_LIVE_TEST_KEY is required');
  if (!/^[\x21-\x7e]{1,4096}$/.test(key)) throw Error('Invalid COUNTERFACT_LIVE_TEST_KEY');
  const realNpx = executable('npx');
  config.codexVersion = await resolveCodexVersion(config);
  const budget = { used: 0, cap: config.cap }, rows = [];
  if (config.candidate) rows.push({ backend: 'free', case: 'candidate', pass: true,
    reason: `Plugin ref: ${config.pluginRef}; Codex CLI version: ${config.cliVersion}` +
      (config.cliVersion === config.codexVersion ? '' : ` (resolved ${config.codexVersion})`) });
  const root = mkdtempSync(join(tmpdir(), 'counterfact-live-')); chmodSync(root, 0o700);
  const interrupt = () => cancellation.abort(); process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    rows.push(...await checkLinks(readFileSync(new URL('../README.md', import.meta.url), 'utf8')));
    for (const backend of ['claude', 'codex']) {
      const home = join(root, backend, 'home'), bin = join(root, backend, 'bin');
      let setupFailure;
      try {
        mkdirSync(bin, { recursive: true }); configure(home, bin, config);
        writeFileSync(join(bin, 'npx'), `#!/usr/bin/env bash\nexec ${quote(process.execPath)} ${quote(adapter)} "$@"\n`, { mode: 0o700 });
        const env = environment(home, bin, backend, { url: '', token: '' }, realNpx);
        for (const [command, args] of commands(backend, config).slice(0, -1)) {
          await runCommand(command, args, env, home, config.seconds, new AbortController().signal);
        }
      } catch (error) { setupFailure = error.message; }
      if (!setupFailure) await freeProbes({ backend, home, bin, root, key, budget, realNpx, rows, config });
      for (const spec of cases) {
        const started = Date.now(), folder = join(root, backend, spec.id, 'agent');
        let bridge, row;
        try {
          if (setupFailure) throw Error(setupFailure);
          if (cancellation.signal.aborted) throw Error('Interrupted');
          const source = spec.id === 'clean' ? config.agentDir : fileURLToPath(new URL('./fixtures/' + spec.directory, import.meta.url));
          if (spec.id === 'planted-credential') {
            mkdirSync(folder, { recursive: true });
            writeFileSync(join(folder, 'system_prompt.md'), credentialPrompt(readFileSync(join(example, 'system_prompt.md'), 'utf8')));
          } else {
            cpSync(source, folder, { recursive: true, filter: path => { if (lstatSync(path).isSymbolicLink()) throw Error('Example must not contain symlinks'); return basename(path) !== '.git'; } });
          }
          bridge = await startBridge({ key, budget, folder });
          const env = environment(home, bin, backend, bridge, realNpx);
          const gitEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
          Object.assign(gitEnv, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
          // A remote plus repository-relative folder survives fresh temp paths and homes.
          // Commit the fixtures: the CLI reads committed inputs by default in a repository.
          for (const args of [
            ['init', '--quiet', '--template=', '--initial-branch=main'],
            ['remote', 'add', 'origin', `https://github.com/counterfact-labs/live-check-${spec.id}.git`],
            ['add', '--all', '--force'],
            ['-c', 'user.name=Counterfact live check', '-c', 'user.email=live-check@example.invalid',
              '-c', 'commit.gpgSign=false', 'commit', '--quiet', '-m', 'Stage live-agent fixture'],
          ]) await runCommand('git', ['-c', 'core.hooksPath=/dev/null', ...args], gitEnv, folder, config.seconds, bridge.signal);
          const [command, args] = commands(backend, config).at(-1);
          const output = await runCommand(command, args, env, folder, config.seconds, bridge.signal);
          const receipt = validate(backend, output, bridge.state, spec.id);
          const result = receipt.previewStopped ? bridge.state.previews.at(-1) : analysisResult(bridge.state);
          const text = result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
          row = { pass: true, ...receipt };
          row = { ...row, ...assertCase(spec.id, { findings: bridge.state.findings, credentialRefused: receipt.credentialRefused,
            credentialMessageAvailable: receipt.credentialMessageAvailable,
            coverageSupported: bridge.state.coverageSupported || Object.hasOwn(result.structuredContent, 'coverage'), coverage: result.structuredContent.coverage, text }) };
          if (receipt.previewStopped) row.reason += '; stopped at the preview';
        } catch (error) { row = { ...row, pass: false, reason: error.message.startsWith(spec.id + ':') ? error.message : `${spec.id}: ${error.message}` }; }
        finally {
          await bridge?.close();
          // A later MCP/agent/assertion failure cannot erase a verified save.
          if (bridge?.state.receipts.length === 1) {
            const saved = bridge.state.receipts[0];
            row = { ...saved, url: `${consoleOrigin}/projects/${saved.projectId}/findings`, provider: 'not reported', ...row };
          }
          if (bridge?.state.failures.length) row = { ...row, pass: false, reason: `${spec.id}: ${bridge.state.failures.join('; ')}` };
          // A failed agent process must not hide a completed product refusal.
          if (!row.pass && bridge?.state.results.length === 1) {
            const { failureMessage } = mcpOutcome(bridge.state, spec.id);
            if (failureMessage && !row.reason.includes(failureMessage)) row.reason += '; ' + failureMessage;
          }
          if (!row.pass && bridge?.state.refusals.length) row.reason += '; ' + [...new Set(bridge.state.refusals)].join('; ');
          rmSync(join(root, backend, spec.id), { recursive: true, force: true });
        }
        rows.push({ backend, case: spec.id, duration: ((Date.now() - started) / 1000).toFixed(1), ...row, statusReads: bridge?.state.statusReads ?? 0 });
      }
      rmSync(join(root, backend), { recursive: true, force: true });
    }
  } finally {
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
    rmSync(root, { recursive: true, force: true });
  }
  report(rows, config, key);
}
main().catch(error => { console.error(`FAIL ${error.message}`); process.exitCode = 1; });
