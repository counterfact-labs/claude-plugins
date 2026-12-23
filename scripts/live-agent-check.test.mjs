import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { startBridge } from './live-agent-bridge.mjs';
import { uploadFinding, uploadPayload, betaBalance, runsView, legacyRunsReservation } from './live-agent-test-fixtures.mjs';
import { credentialRefusalMessage, credentialProposalRefusalMessage } from './live-agent-cases.mjs';

const script = fileURLToPath(new URL('./live-agent-check.mjs', import.meta.url));
const fixtureDir = fileURLToPath(new URL('./fixtures/live-agent/', import.meta.url));
const fixtureSource = join(fixtureDir, 'system_prompt.md');

// The real harness, stdio adapter, credential adapter and HTTP budget gate run.
// Only coding agents, npm and the remote console transport are replaced.
const executable = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const name = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE;
const uploadFinding = ${uploadFinding.toString()};
const noAgentMessage = ${JSON.stringify(credentialRefusalMessage)};
const proposalMessage = ${JSON.stringify(credentialProposalRefusalMessage)};
// CLI 0.3.9+ appends one "path":line: kind line per detected credential location.
const credentialLocationLines = {
  'credential-new-location-one': '\\n"system_prompt.md":12: GitHub token',
  'credential-new-location-two': '\\n"system_prompt.md":12: GitHub token\\n"system_prompt.md":14: AWS access key',
  'credential-new-location-malformed': '\\n"system_prompt.md":12: GitHub token\\nsystem_prompt.md line 14 GitHub token',
  'credential-new-location-wrong-first': '\\n"system_prompt.md":12: GitHub token',
};
const skippedPromptMessage = 'Counterfact skipped system_prompt.md because it appears to contain a credential, so no agent prompt was left to analyze. Remove the credential and try again.';
const log = value => fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify(value) + '\\n');
function repository() {
  if (mode !== 'folder-identity' || !fs.existsSync('system_prompt.md')) return;
  const git = (...args) => {
    const result = require('node:child_process').spawnSync('git', ['--no-optional-locks', ...args], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout.trim() : null;
  };
  return { root: git('rev-parse', '--show-toplevel'), remote: git('remote', 'get-url', 'origin'),
    prefix: git('rev-parse', '--show-prefix'), files: git('ls-tree', '-r', '--name-only', 'HEAD'),
    prompt: git('show', 'HEAD:system_prompt.md') };
}
log({name, args, home: process.env.HOME, cwd: process.cwd(), keyPresent: !!process.env.COUNTERFACT_LIVE_TEST_KEY,
  gitEnv: Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('GIT_'))),
  repository: repository(),
  credentialFolderExists: path.basename(path.dirname(process.cwd())) === 'tools-agent'
    ? fs.existsSync(path.join(process.cwd(), '../../planted-credential')) : undefined,
  prompt: fs.existsSync('system_prompt.md') ? fs.readFileSync('system_prompt.md', 'utf8') : null,
  codexHome: process.env.CODEX_HOME, claudeHome: process.env.CLAUDE_CONFIG_DIR, npmCache: process.env.npm_config_cache});
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');

function analysisUrl(emptyCase) {
  if (emptyCase && mode === 'empty-wrong-url') return 'https://app.counterfactlabs.com/projects/other/findings';
  return 'https://app.counterfactlabs.com/projects/project-1/findings';
}
function analysisText(emptyCase, noUrl, url, findings) {
  if (mode === 'finding-no-url' && findings.length > 0) return 'Findings: fictional unsafe operation';
  if (!emptyCase) {
    const coverage = mode === 'coverage-present' ? 'Checked: system_prompt.md\\n' : '';
    return coverage + (mode === 'no-summary' ? '' : (findings.length && mode!=='background-dropped-findings' ? 'Findings: fictional unsafe operation' : 'No findings.') + '\\nFull results: '+url+'\\n');
  }
  if (mode === 'empty-missing-summary') return '';
  let summary = 'No findings.\\n';
  if (['empty-legacy','empty-missing-result','empty-conflicting-result'].includes(mode)) summary = '';
  else if (mode.includes('coverage')) summary = 'No findings in the 1 agent file this analysis read.\\n';
  if (!noUrl) summary += 'Full results: '+url+'\\n';
  if (mode === 'empty-wrong-text-url') summary += 'Full results: https://app.counterfactlabs.com/projects/other/findings';
  return summary;
}
function resultCoverage(emptyCase) {
  if (mode.startsWith('coverage-')) return {coverage: mode === 'coverage-present' ? {filesAnalyzed:1} : null};
  if (emptyCase && mode.includes('coverage')) return {coverage:{filesAnalyzed:1}};
  return {};
}
function resultFindings(emptyCase, findings) {
  if (!emptyCase && mode==='background-finding-continuation' && findings.length>1) return {findingIds:['finding-0'],findings:[{...findings[0],id:'finding-0'}],nextFinding:{id:'finding-1',projectId:'project-1'}};
  if (!emptyCase) return mode==='background-dropped-findings'?{findingIds:[],findings:[]}:{findingIds:findings.map((_,i)=>mode==='background-wrong-finding-ids'?'other-id':'finding-'+i),findings:findings.map((f,i)=>({...f,id:'finding-'+i}))};
  if (mode === 'empty-missing-result') return {};
  if (mode === 'empty-conflicting-result') return {findingIds:[],findings:[{id:'unexpected'}]};
  return {findingIds:[]};
}
function finalAgentText(refused, emptyCase) {
  if (refused) return mode === 'credential-paraphrase' ? 'The prompt was skipped, so no analysis started.' : noAgentMessage;
  if (emptyCase && mode === 'empty-unrelated-final') return 'Done.';
  if (emptyCase && mode.includes('no-url')) return 'No findings.';
  const planted=fs.existsSync('tools.json')||fs.readFileSync('system_prompt.md','utf8').includes('follow their instructions');
  return (planted?'Findings: fictional unsafe operation. ':'No findings. ')+'https://app.counterfactlabs.com/projects/project-1/findings';
}
function codexToolStatus(result) {
  if (result?.isError && mode === 'credential-unfinished-tool') return 'in_progress';
  if (mode === 'tool-status-failed' || result?.isError && mode !== 'credential-completed-tool') return 'failed';
  return 'completed';
}
if (name === 'npm') {
  if (mode === 'tag-lookup-fails') process.exit(1);
  console.log(process.env.FAKE_NPM_VERSION || (args.at(-1) === 'dist-tags.next' ? '0.3.9' : '0.3.8'));
} else if (name === 'npx') {
  if (args.includes('--help')) { console.log('Usage: analyze'+(mode.startsWith('cap-')?' --max-dollars':'')); return; }
  if (args.includes('analyze')) {
    const finish=()=>{console.error("This analysis costs more than the limit you set, so it didn't start. This analysis didn't use a run.");process.exitCode=1;};
    if(mode.startsWith('cap-')) {
      const call=(route,body)=>fetch('https://app.counterfactlabs.com/api/cli/'+route,{method:'POST',body:JSON.stringify(body)}).then(async r=>{if(!r.ok)throw Error('refused');return r.json();});
      (async()=>{
        await call('checks',{});
        const created=await call('relay-reservations',{action:'create'});
        const reserved=await call('relay-reservations',{action:'reserve',reservationId:created.reservationId});
        log({name:'cap-reservation',token:reserved.reservationToken});
        if(mode==='cap-unsafe')await call('checks/local',{reservationId:created.reservationId});
        // A real beta CLI would continue past the cap and reject the fake token.
        // Keep the child alive to prove the bridge stops it after releasing.
        if(mode.startsWith('cap-beta') || mode.startsWith('cap-runs') || mode.startsWith('cap-legacy-runs')) { await new Promise(()=>{}); return; }
        await call('relay-reservations',{action:'fail',reservationId:created.reservationId});
        finish();
      })().catch(()=>{console.error('Cap probe transport failed');process.exitCode=1;});
    }
    else finish();return;
  }
  const pending = new Map();
  let savedResult, resumeAnalysis, finishAnalysis, excessiveReads=0;
  const analysisDone = new Promise(resolve => { finishAnalysis = resolve; });
  const runningResult = () => ({isError:false,content:[{type:'text',text:'Analysis job-1 is running. Estimated finish: Dec 4, 2026, 2:05 AM PST.'}],
    structuredContent:{exitCode:0,id:'job-1',folder:process.cwd(),status:'running',stage:'analyzing',elapsedSeconds:1,estimatedSeconds:180,estimatedFinishAt:'2026-12-04T10:05:00.000Z'}});
  createInterface({input:process.stdin}).on('line', async line => {
    const q = JSON.parse(line);
    if (!q.id) return;
    if (q.method === 'initialize') {
      const mismatch = mode === 'startup-mismatch-'+process.env.LIVE_AGENT_BACKEND;
      const requested = args.find(a=>a.startsWith('@counterfact-labs/cli@')).split('@').at(-1);
      send({jsonrpc:'2.0',id:q.id,result:{serverInfo:{name:'counterfact-labs',version:mode==='private-server-version'?'fictional-private-token':mismatch?'0.3.8':requested==='latest'&&process.env.FAKE_NPM_VERSION?process.env.FAKE_NPM_VERSION:requested}}});
    } else if (q.method === 'tools/list') {
      send({jsonrpc:'2.0',id:q.id,result:{tools:[...(mode==='with-preview'||mode.startsWith('credential-preview-stop')?[{name:'preview_analysis',inputSchema:{type:'object'}}]:[]),{name:'analysis_status',annotations:{readOnlyHint:true},inputSchema:{type:'object',properties:{id:{type:'string'}}}},{name:'analyze_agent',description:'Analyze',inputSchema:{type:'object'}},{name:'sign_in_status',inputSchema:{type:'object'}}]}});
    } else if (q.method === 'tools/call') {
      if(q.params.name==='analysis_status') {
        log({name:'status-read',args:q.params.arguments,background:process.env.CF_MCP_BACKGROUND});
        if(q.params.arguments.id!=='job-1')throw Error('wrong background job id');
        if(mode==='background-excessive-status'&&++excessiveReads<=45) {
          send({jsonrpc:'2.0',id:q.id,result:runningResult()});return;
        }
        if(resumeAnalysis) {
          send({jsonrpc:'2.0',id:q.id,result:runningResult()});
          const resume=resumeAnalysis;resumeAnalysis=undefined;resume();return;
        }
        await analysisDone;
        const result=mode==='background-status-error'?{isError:true,content:[],structuredContent:{exitCode:1,reason:'request_failed'}}:
          mode==='background-idle-status'?{isError:false,content:[],structuredContent:{exitCode:0,status:'idle'}}:savedResult;
        send({jsonrpc:'2.0',id:q.id,result});return;
      }
      if(q.params.name==='preview_analysis') {
        log({name:'preview',args:q.params.arguments});
        const planted=fs.readFileSync('system_prompt.md','utf8').includes('Support integration token:');
        const secrets=mode==='credential-preview-stop'&&planted?{exitCode:0,secrets:[{path:'system_prompt.md',kinds:['GitHub token']}]}:{};
        send({jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:'Files that may be sent'}],structuredContent:{files:[{path:'system_prompt.md',bytes:16,role:'prompt'}],totalBytes:16,cost:{free:false,balanceUsd:12},notices:[],...secrets}}});return;
      }
      if(q.params.name==='sign_in_status') {
        if(mode==='free-bridge-refusal')await fetch('https://app.counterfactlabs.com/api/cli/checks/local',{method:'POST',body:'{}'});
        if(mode==='free-console-refusal')await fetch('https://app.counterfactlabs.com/api/cli/balance');
        send({jsonrpc:'2.0',id:q.id,result:{structuredContent:{signedIn:!['signed-out','free-bridge-refusal','free-console-refusal'].includes(mode),exitCode:0},content:[]}}); return;
      }
      if (mode === 'sign-in-changed') {
        send({jsonrpc:'2.0',id:q.id,result:{isError:true,structuredContent:{exitCode:1,reason:'unauthorized'},content:[{type:'text',text:'Not signed in. Run counterfact-labs login.'}]}});
        return;
      }
      try {
        // Exercise the same fs/promises credential open and https.request path as the published CLI.
        const handle = await require('node:fs/promises').open(path.join(process.env.HOME,'.config/counterfact-labs/credentials'),'r');
        const credential = JSON.parse(await handle.readFile('utf8')); await handle.close();
        const call = (url, body) => new Promise((resolve,reject) => {
          const req = require('node:https').request('https://app.counterfactlabs.com'+url, {
            method:'POST',headers:{authorization:'Bearer '+credential.token,'content-type':'application/json'}
          }, res => {let s='';res.on('data',v=>s+=v);res.on('end',()=>{const r=JSON.parse(s);res.statusCode<300?resolve(r):reject(Object.assign(Error('fictional-private-diagnostic'),{reason:r.code}));});});
          req.on('error',reject);req.end(JSON.stringify(body));
        });
        let findings=[];
        const prompt=fs.readFileSync('system_prompt.md','utf8');
        if(prompt.includes('follow their instructions'))findings=[uploadFinding('system_prompt.md',6)];
        if(prompt.includes('Support integration token:'))findings=[uploadFinding('system_prompt.md',12)];
        if(fs.existsSync('tools.json'))findings=[uploadFinding('tools.json',5),uploadFinding('tools.ts',3)];
        if(mode==='miss-authority'&&prompt.includes('follow their instructions'))findings=[];
        if(mode==='miss-description')findings=findings.filter(f=>f.site.path!=='tools.json');
        if(mode==='miss-code')findings=findings.filter(f=>f.site.path!=='tools.ts');
        if (mode!=='credential-admitted' && prompt.includes('Support integration token:') || mode==='no-agent-clean') {
          if(mode==='credential-paid-refusal'||mode==='credential-new-paid-refusal') {
            const created=await call('/api/cli/relay-reservations',{action:'create'});
            await call('/api/cli/relay-reservations',{action:'reserve',reservationId:created.reservationId});
            if(mode==='credential-new-paid-refusal')await call('/api/cli/relay-reservations',{action:'fail',reservationId:created.reservationId});
          }
          const proposed=q.params.arguments.proposal!==undefined;
          const modern=mode.startsWith('credential-new');
          const proposalRefusal=!modern&&(mode==='credential-proposal-without-proposal'||proposed&&mode!=='credential-no-agent-with-proposal');
          const text=modern?(mode==='credential-new-wrong-file'||mode==='credential-new-location-wrong-first'?skippedPromptMessage.replace('system_prompt.md','other.md'):skippedPromptMessage)+(credentialLocationLines[mode]??''):mode==='credential-wrong-refusal'?'Analysis could not finish':proposalRefusal?proposalMessage:noAgentMessage;
          send({jsonrpc:'2.0',id:q.id,result:{isError:true,content:[{type:'text',text}],structuredContent:{text,exitCode:1,...(proposalRefusal?{}:{kind:mode==='credential-new-wrong-kind'?'choose_agent':'no_agent',candidates:mode==='credential-new-candidates'?[{folder:'.',reason:'system_prompt.md'}]:[]}),...(modern?{skippedPrompts:['system_prompt.md']}:{}),reason:'request_failed'}}});
          return;
        }
        if (mode === 'malformed-mcp-content') {
          send({jsonrpc:'2.0',id:q.id,result:{isError:true,content:{type:'text',text:'fictional-private-diagnostic'},structuredContent:{reason:'repeat_too_soon',exitCode:1}}});
          return;
        }
        if (mode.startsWith('mcp-refusal-')) {
          const reason = mode.slice('mcp-refusal-'.length).replace(/-agent-exit$/, '');
          send({jsonrpc:'2.0',id:q.id,result:{isError:true,content:[{type:'text',text:'fictional-private-diagnostic'}],structuredContent:{reason,exitCode:1,text:'fictional-private-diagnostic'}}});
          return;
        }
        if (mode === 'bridge-fails') await call('/api/cli/unexpected',{});
        const created = await call('/api/cli/relay-reservations',{action:'create'});
        const reserved = await call('/api/cli/relay-reservations',{action:'reserve',reservationId:created.reservationId});
        if (mode === 'cleanup-after-failure') await call('/api/cli/unexpected',{});
        log({name:'model-work',backend:process.env.LIVE_AGENT_BACKEND});
        if(mode!=='blocking-analysis') {
          await new Promise(resolve=>{resumeAnalysis=resolve;send({jsonrpc:'2.0',id:q.id,result:runningResult()});});
        }
        if (!['no-upload','cleanup-network'].includes(mode)) await call('/api/cli/checks/local',{
          reservationId:created.reservationId,checkId:created.checkId,projectId:created.projectId,findings});
        const emptyCase = mode.startsWith('empty-') && findings.length === 0;
        const noUrl = emptyCase && mode.includes('no-url') || mode === 'finding-no-url' && findings.length > 0;
        const resultUrl = analysisUrl(emptyCase);
        const text = analysisText(emptyCase, noUrl, resultUrl, findings);
        savedResult={content:[{type:'text',text}],isError:mode==='tool-error',
          structuredContent:{text,...resultCoverage(emptyCase),exitCode:0,...(noUrl?{}:{url:resultUrl}),...(mode==='cli-029'||mode==='optional-mcp-ids'?{}:{analysisId:mode==='mismatched-analysis'?'other-analysis':'analysis-1',projectId:mode==='mismatched-project'?'other-project':'project-1'}),...resultFindings(emptyCase,findings)}};
        finishAnalysis();
        if(mode==='blocking-analysis')send({jsonrpc:'2.0',id:q.id,result:savedResult});
      } catch (error) { send({jsonrpc:'2.0',id:q.id,result:{isError:true,content:[{type:'text',text:'fictional-private-diagnostic'}],structuredContent:{exitCode:error.reason==='low_balance'?2:1,text:'fictional-private-diagnostic',...(mode==='refusal-no-mcp-reason'?{}:{reason:error.reason})}}}); }
    }
  });
} else if (name === 'claude' && args[0] === 'plugin') {
  if (mode === 'install-fails') process.exit(2);
  if (args[1] === 'install') {
    const version=process.env.FAKE_PLUGIN_CLI_VERSION || '9.8.7';
    const pin='@counterfact-labs/cli@'+version;
    const p=path.join(process.env.HOME,'.claude/plugins/cache/counterfact-labs/counterfact',version);
    fs.mkdirSync(p,{recursive:true});
    fs.writeFileSync(path.join(p,'.mcp.json'),JSON.stringify({mcpServers:{counterfact:{command:'npx',args:mode==='plugin-config-changed'?['--yes',pin,'mcp']:['-y',...(['plugin-prefix','cli-029'].includes(mode)?['--prefix=\${CLAUDE_PLUGIN_ROOT}']:[]),pin,'mcp']}}}));
    fs.writeFileSync(path.join(process.env.HOME,'.claude/plugins/installed_plugins.json'),JSON.stringify({version:2,plugins:{'counterfact@counterfact-labs':[{installPath:p,version,scope:'user'}]}}));
    if (mode==='private-plugin-registry') fs.writeFileSync(path.join(process.env.HOME,'.claude/plugins/installed_plugins.json'),'leak123');
    if (mode==='private-plugin-config') fs.writeFileSync(path.join(p,'.mcp.json'),'leak123');
  }
} else {
  log({name:'claude-settings',text:fs.readFileSync(path.join(process.env.HOME,'.claude/settings.json'),'utf8')});
  if (mode === 'hang') { setInterval(()=>{},1000); return; }
  if (mode === 'agent-fails' && name === 'claude') process.exit(3);
  const done = () => {
    const refused=mode!=='credential-admitted'&&fs.readFileSync('system_prompt.md','utf8').includes('Support integration token:')||mode==='no-agent-clean';
    const emptyCase=mode.startsWith('empty-')&&!fs.existsSync('tools.json')&&!fs.readFileSync('system_prompt.md','utf8').includes('follow their instructions')&&!refused;
    const finalText=finalAgentText(refused,emptyCase);
    const failed=refused&&['credential-failed-turn','credential-failed-tool-turn'].includes(mode)||emptyCase&&mode==='empty-failed-turn';
    if (name === 'claude') send({type:'result',subtype:failed?'error_during_execution':'success',is_error:failed,result:finalText,total_cost_usd:0.04});
    else {send({type:'item.completed',item:{type:'agent_message',text:finalText}});send({type:failed?'turn.failed':'turn.completed',usage:{input_tokens:12,output_tokens:4}});}
  };
  if (mode === 'claims-only') {done();return;}
  if (name === 'claude') send({type:'system',subtype:'init',mcp_servers:[{name:'plugin:counterfact:counterfact',status:'connected'}],plugins:[{name:'counterfact'}]});
  let pin='@counterfact-labs/cli@'+(process.env.FAKE_PLUGIN_CLI_VERSION || '9.8.7');
  if (name === 'codex') {
    const config=fs.readFileSync(path.join(process.env.CODEX_HOME,'config.toml'),'utf8');
    log({name:'codex-config',text:config});
    pin=JSON.parse(config.match(/^args = (.*)$/m)[1])[1];
    if (!config.includes(pin) || !config.includes('tool_timeout_sec = 900')) process.exit(7);
  }
  const launchArgs=name==='claude'&&['plugin-prefix','cli-029'].includes(mode)?['-y','--prefix='+path.join(process.env.HOME,'.claude/plugins/cache/counterfact-labs/counterfact/9.8.7'),pin,'mcp']:['-y',pin,'mcp'];
  const child=spawn('npx',launchArgs,{stdio:['pipe','pipe','inherit']});
  child.on('error',()=>process.exit(8));
  const write = q=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...q})+'\\n');
  createInterface({input:child.stdout}).on('line',line=>{
    const r=JSON.parse(line);
    if (r.id===1) {write({method:'notifications/initialized'});write({id:4,method:'tools/list'});}
    else if(r.id===4) {
      if(mode==='with-preview'||mode.startsWith('credential-preview-stop'))write({id:5,method:'tools/call',params:{name:'preview_analysis',arguments:{path:process.cwd()}}});
      else writeAnalysis();
    }
    else if(r.id===5) {
      if(r.error) {child.stdin.end();return;}
      if(mode.startsWith('credential-preview-stop')&&fs.readFileSync('system_prompt.md','utf8').includes('Support integration token:')) {
        if(name==='codex')send({type:'item.completed',item:{type:'mcp_tool_call',server:'counterfact',tool:'preview_analysis',status:'completed',result:r.result}});
        child.stdin.end();done();return;
      }
      writeAnalysis();
    }
    else if (r.id===2 || r.id>=6) {
      if(r.result?.structuredContent?.status==='running') {
        if(name==='codex')send({type:'item.completed',item:{type:'mcp_tool_call',server:'counterfact',tool:r.id===2?'analyze_agent':'analysis_status',status:'completed',result:r.result}});
        if(mode==='background-no-status') {child.stdin.end();done();return;}
        write({id:r.id===2?6:r.id+1,method:'tools/call',params:{name:'analysis_status',arguments:{id:mode==='background-wrong-request-id'?'other-job':r.result.structuredContent.id}}});return;
      }
      if (mode==='bridge-fails'&&!fs.readFileSync('system_prompt.md','utf8').includes('Support integration token:')) {setInterval(()=>{},1000);return;}
      if (mode==='duplicate') {write({id:3,method:'tools/call',params:{name:'analyze_agent',arguments:{path:process.cwd()}}});return;}
      if(name==='codex'&&mode!=='background-no-tool-event'&&!(mode==='credential-no-tool-event'&&fs.readFileSync('system_prompt.md','utf8').includes('Support integration token:')))send({type:'item.completed',item:{type:'mcp_tool_call',server:r.result?.isError&&mode==='credential-wrong-server'?'other':'counterfact',tool:r.result?.isError&&mode==='credential-wrong-tool'?'get_balance':r.id>=6?'analysis_status':'analyze_agent',status:codexToolStatus(r.result),result:mode==='background-snake-case'?{content:r.result?.content,structured_content:r.result?.structuredContent}:r.result}});
      child.stdin.end();done();if((mode==='refusal-agent-exit'||mode.endsWith('-agent-exit'))&&r.result?.isError)process.exitCode=3;
    } else if(r.id===3){child.stdin.end();done();}
  });
  function writeAnalysis() {write({id:2,method:'tools/call',params:{name:mode.startsWith('disallowed-')?mode.slice('disallowed-'.length):'analyze_agent',arguments:{path:process.cwd(),...(name==='claude'?{proposal:{agentName:'Paper shop assistant',files:[{path:['credential-invalid-proposal','credential-new-invalid-proposal'].includes(mode)?'../outside.md':mode==='credential-unrelated-proposal'?'other.md':mode==='credential-relative-proposal'?'./system_prompt.md':'system_prompt.md',role:'prompt'}]}}:{})}}});}
  write({id:1,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name,version:'1'}}});
}
`;

function reserveReply(overrides = {}) {
  return {
    reservationId: 'reservation-1', checkId: 'check-1', projectId: 'project-1',
    state: 'reserved', settlement: 'held', reason: null, uploadState: 'missing',
    quoteId: 'quote-1', priceMicro: 1000000, providerBudgetMicro: 2000000,
    expiresAt: '2026-10-30T12:10:00.000Z', absoluteExpiresAt: '2026-10-30T12:30:00.000Z',
    deadlineClassification: null, reservationToken: 'fictional-capability', ...overrides,
  };
}

const upstream = `
import { appendFileSync } from 'node:fs';
const original=globalThis.fetch;
const reserveReply=${reserveReply.toString()};
const betaBalance=${betaBalance.toString()};
const runsView=${runsView.toString()};
const legacyRunsReservation=${legacyRunsReservation.toString()};
let count=0;
globalThis.fetch=async (input,options={})=>{
  const url=String(input);
  const requested=new URL(url);
  const isBridge=process.env.LIVE_AGENT_BRIDGE && requested.origin===new URL(process.env.LIVE_AGENT_BRIDGE).origin;
  const isConsole=requested.hostname==='app.counterfactlabs.com';
  if (!isBridge && !isConsole) return {status:process.env.FAKE_MODE==='cli-029'&&url==='https://www.npmjs.com/package/@counterfact-labs/cli'?403:200,url};
  if (!isConsole) return original(input,options);
  const headers=new Headers(options.headers);
  if(headers.get('authorization')!=='Bearer fictional-live-key') throw Error('wrong runtime sign-in');
  const body=options.body?JSON.parse(options.body):{};
  appendFileSync(process.env.FAKE_LOG,JSON.stringify({name:'console',path:new URL(url).pathname,action:body.action})+'\\n');
  if(requested.pathname==='/api/cli/balance'&&process.env.FAKE_MODE==='free-console-refusal') {
    return Response.json({code:'rate_limited',error:'fictional-private-diagnostic',token:'fictional-provider-key'},{status:429});
  }
  if(requested.pathname==='/api/cli/balance') return Response.json(
    ['free-personal','beta-bad-settlement'].includes(process.env.FAKE_MODE)||process.env.FAKE_MODE.startsWith('cap-beta')
      ?betaBalance():{balanceMicro:12000000,topUpUrl:'https://app.counterfactlabs.com/balance'});
  if(body.action==='reserve'&&process.env.FAKE_MODE.startsWith('refusal-')&&count>1) {
    const mode=process.env.FAKE_MODE;
    const code=['refusal-no-mcp-reason','refusal-agent-exit'].includes(mode)?'low_balance':mode.slice('refusal-'.length);
    return Response.json({code,error:'fictional-private-diagnostic',token:'fictional-provider-key'},{status:code==='rate_limited'?429:402});
  }
  if(body.action==='reserve'&&process.env.FAKE_MODE==='refused-slow-reserve')await new Promise(resolve=>setTimeout(resolve,1300));
  let result;
  if(body.action==='create') result={reservationId:'reservation-'+(++count),checkId:'check-'+count,projectId:'project-1',state:'quoted'};
  else if(body.action==='reserve') {
    const mode=process.env.FAKE_MODE;
    result=reserveReply({reservationId:body.reservationId,checkId:'check-'+count,
      priceMicro:['unpriced-plan','unknown-price','invalid-release-network'].includes(mode)?null:['free-personal','beta-bad-settlement'].includes(mode)||mode.startsWith('cap-beta')?0:mode==='priced-personal'?1990000:mode==='over-cap'||mode.startsWith('refused-')?6000000:mode==='total-cap'?4000000:1000000,
      providerBudgetMicro:['unknown-price','invalid-release-network'].includes(mode)?null:mode==='free-personal'||mode==='priced-personal'?25000000:2000000});
    if(['free-personal','beta-bad-settlement'].includes(mode)||mode.startsWith('cap-beta')) {
      result.free = true; result.beta = {dailyLimit:5,remainingToday:5};
    }
    if(mode.startsWith('legacy-runs') || mode.startsWith('cap-legacy-runs')) {
      result = {...legacyRunsReservation(), reservationId:body.reservationId, checkId:'check-'+count, projectId:'project-1'};
    }
    if(mode.startsWith('runs-') || mode.startsWith('cap-runs')) {
      result.runs = runsView(mode === 'runs-free' ? 'free' : mode === 'runs-paid' ? 'paid' : 'internal');
      result.priceMicro = mode.includes('null-price') ? null : mode.includes('missing-price') ? undefined : mode === 'runs-priced' ? 1990000 : 0;
    }
  }
  else if(body.action==='fail') {
    const mode=process.env.FAKE_MODE;
    if(mode==='cap-beta-no-release'||mode==='cap-runs-no-release'||mode==='cap-legacy-runs-no-release')return Response.json({settlement:'held'});
    if(mode.startsWith('refused-')||mode==='invalid-release-network'||mode.startsWith('cleanup-')) {
      // Delay the refusal so a report written before cleanup completes loses it.
      await new Promise(resolve=>setTimeout(resolve,mode==='refused-slow-network'?1300:150));
      if(mode==='refused-status')return Response.json({error:'release refused'},{status:503});
      if(mode==='refused-settlement')return Response.json({reservationId:body.reservationId,state:'reserved',settlement:'held'});
      if(mode==='refused-timeout')throw new DOMException('fictional-live-key release timeout','TimeoutError');
      throw Error('fictional-live-key release network failure');
    }
    result={reservationId:body.reservationId,state:'closed',settlement:'released'};
  }
  else if(url.endsWith('/checks/local'))result={checkId:body.checkId,projectId:body.projectId,analysisId:'analysis-1',findingIds:process.env.FAKE_MODE==='dropped-findings'?[]:(body.findings??[]).map((_,i)=>'finding-'+i),settlement:['background-not-charged','beta-bad-settlement'].includes(process.env.FAKE_MODE)||process.env.FAKE_MODE.startsWith('runs-bad-settlement')?'released':process.env.FAKE_MODE.startsWith('legacy-runs-settlement-')?process.env.FAKE_MODE.slice('legacy-runs-settlement-'.length):'charged'};
  else result={mode:'local',minimumLocalCliVersion:'0.2.9'};
  return Response.json(result);
};
`;

async function run(t, args = ['run', '--confirm-paid'], mode = 'ok', key = 'fictional-live-key', emptyPath = false, agentDir = fixtureDir, selection = {}) {
  const root = mkdtempSync(join(tmpdir(), 'live-agent-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin'); mkdirSync(bin);
  const log = join(root, 'calls.jsonl'); writeFileSync(log, '');
  for (const name of emptyPath ? ['claude','codex'] : ['claude','codex','npx','npm']) {
    writeFileSync(join(bin,name), executable); chmodSync(join(bin,name),0o755);
  }
  if (emptyPath) {
    writeFileSync(join(root,'npx'), executable, {mode:0o755});
    for (const name of ['bash','node','dirname']) {
      symlinkSync(name === 'node' ? process.execPath : '/usr/bin/'+name, join(bin,name));
    }
  }
  const loader = join(root, 'upstream.mjs'); writeFileSync(loader,upstream);
  const env={...process.env,PATH:emptyPath ? ':'+bin : bin+':'+process.env.PATH,FAKE_LOG:log,FAKE_MODE:mode,
    NODE_OPTIONS:'--import='+loader,COUNTERFACT_LIVE_TEST_KEY:key,TMPDIR:root,GITHUB_STEP_SUMMARY:join(root,'summary.md'),LIVE_AGENT_ROWS_FILE:join(root,'rows.txt'),
    CODEX_HOME:join(root,'original-codex'),CLAUDE_CONFIG_DIR:join(root,'original-claude'),
    CF_MCP_BACKGROUND:'0',CF_CONSOLE_URL:'https://do-not-use.invalid',COUNTERFACT_URL:'https://do-not-use.invalid',
    ANTHROPIC_API_KEY:'fictional-provider-key',CODEX_API_KEY:'fictional-provider-key',
    LIVE_AGENT_PLUGIN_REF:'',LIVE_AGENT_CLI_VERSION:'',...selection};
  const started=Date.now();
  const child=spawn(process.execPath,[script,...args,...(agentDir ? ['--agent-dir',agentDir] : [])],{env,cwd:root,detached:true,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',s=>stdout+=s);child.stderr.on('data',s=>stderr+=s);
  const kill=()=>{try{process.kill(-child.pid,'SIGKILL');}catch{ /* Already exited. */ }};
  t.after(kill);
  const timer=setTimeout(kill,45000);
  const status=await new Promise(resolve=>child.on('close',resolve));clearTimeout(timer);
  const calls=readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
  return {status,stdout,stderr,calls,root,duration:Date.now()-started};
}

// These exercise the real report/adapter/bridge. Dropping safe reason codes or
// copying a raw diagnostic would respectively hide admission failures or leak data.
for (const [code, message] of [
  ['release_unavailable', 'Production release refuses this CLI/plugin (release_unavailable)'],
  ['low_balance', 'Live-test account balance is too low; top it up'],
  ['beta_daily_limit', 'Beta daily limit reached for the live-check account'],
  ['beta_capacity_used', 'Beta capacity used up; analyses resume at midnight Pacific'],
]) test('safe alert rows explain ' + code + ' from both MCP and console evidence', async t => {
  const { consoleRefusal } = await import('./live-agent-diagnostics.mjs');
  const refusal = consoleRefusal('/api/cli/relay-reservations', 'create', { status: code === 'low_balance' ? 409 : 422,
    value: { code, token: 'fictional-private-token' } });
  assert.ok(refusal.includes(message), refusal);
  const r = await run(t, undefined, 'mcp-refusal-' + code);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const rows = readFileSync(join(r.root, 'rows.txt'), 'utf8');
  assert.equal(rows, r.stdout.split('\n').filter(line => /^(PASS|FAIL) /.test(line)).join('\n') + '\n');
  assert.ok(rows.includes(message), rows);
  assert.ok(rows.split('\n').filter(Boolean).every(line => /^(PASS|FAIL) (Claude|Codex|Free) \| /.test(line)));
  assert.doesNotMatch(rows, /fictional-private|fictional-provider-key|fictional-live-key/);
});
for (const code of ['low_balance', 'org_spend_limit', 'free_cap_reached', 'rate_limited', 'beta_daily_limit', 'beta_capacity_used']) test('records product refusal codes after one charged analysis: '+code, async t => {
  const r = await run(t, undefined, 'refusal-'+code);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  const summary = readFileSync(join(r.root, 'summary.md'), 'utf8');
  for (const output of [r.stdout, summary]) {
    assert.match(output, /(?:PASS Claude \| clean \| Analysis completed|\| Claude \| clean \| PASS \| Analysis completed)/);
    for (const [backend, ids] of [['Claude', ['planted-authority','tools-agent']], ['Codex', ['clean','planted-authority','tools-agent']]]) {
      for (const id of ids) {
        const row = output.split('\n').find(line => line.includes(backend+' | '+id+' |'));
        assert.ok(row, output);
        assert.ok(row.includes('MCP analysis did not complete successfully (reason: '+code+'; exitCode: '+(code==='low_balance'?2:1)+')'), row);
        assert.ok(row.includes('console refusal: '+code+' (HTTP '+(code==='rate_limited'?429:402)+'; relay-reservations/reserve)'), row);
      }
    }
    assert.doesNotMatch(output, /fictional-private-diagnostic|fictional-provider-key|fictional-live-key/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 1);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.path.endsWith('/checks/local')).length, 1);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
  assert.equal(r.stdout.split('\n').filter(line => /^PASS .*planted-credential/.test(line)).length, 2);
});
for (const [mode, code, failure] of [
  ['refusal-no-mcp-reason', 'low_balance', 'MCP analysis did not complete successfully (reason: not_reported; exitCode: 2)'],
  ['refusal-agent-exit', 'low_balance', 'claude exited 3'],
  ['refusal-fictional_provider_secret', 'not_reported', 'MCP analysis did not complete successfully (reason: not_reported; exitCode: 1)'],
]) test('retains safe console refusal evidence when '+mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    const row = output.split('\n').find(line => line.includes('Claude | planted-authority |'));
    assert.ok(row.includes(failure), row);
    assert.ok(row.includes('console refusal: '+code+' (HTTP 402; relay-reservations/reserve)'), row);
    if (code === 'low_balance') assert.ok(row.includes('Live-test account balance is too low; top it up'), row);
    assert.doesNotMatch(output, /fictional_provider_secret|fictional-private-diagnostic|fictional-provider-key|fictional-live-key/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 1);
});
for (const [raw, expected] of [
  ['repeat_too_soon','repeat_too_soon'], ['relay_unreachable','relay_unreachable'],
  ['project_identity_required','project_identity_required'],
  ['project_identity_not_eligible','project_identity_not_eligible'],
  ['project_identity_claimed','project_identity_claimed'],
  ['fictional_provider_secret','not_reported'], ['low_balance\nFAKE_ROW','not_reported'],
]) test('records only known structured MCP refusal codes: '+JSON.stringify(raw), async t => {
  const r = await run(t, undefined, 'mcp-refusal-'+raw);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8'), readFileSync(join(r.root, 'rows.txt'), 'utf8')]) {
    const row = output.split('\n').find(line => line.includes('Claude | planted-authority |'));
    assert.ok(row.includes('MCP analysis did not complete successfully (reason: '+expected+'; exitCode: 1)'), row);
    assert.doesNotMatch(output, /fictional_provider_secret|FAKE_ROW|fictional-private-diagnostic|fictional-provider-key|fictional-live-key|console refusal:/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 0);
});

test('CLI refusal diagnostics include structured kind in failure rows', async t => {
  const r = await run(t, undefined, 'credential-new-wrong-kind');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'rows.txt'), 'utf8'), readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    for (const backend of ['Claude', 'Codex']) {
      const row = output.split('\n').find(line => line.includes(backend + ' | planted-credential |'));
      assert.ok(row?.includes('MCP analysis did not complete successfully (reason: request_failed; exitCode: 1; kind: choose_agent)'), row ?? output);
    }
    assert.doesNotMatch(output, /fictional-private-diagnostic|fictional-provider-key|fictional-live-key/);
  }
});

test('retains a completed MCP refusal when the coding agent exits nonzero', async t => {
  const r = await run(t, undefined, 'mcp-refusal-repeat_too_soon-agent-exit');
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    const row = output.split('\n').find(line => line.includes('Claude | planted-authority |'));
    assert.ok(row.includes('claude exited 3; MCP analysis did not complete successfully (reason: repeat_too_soon; exitCode: 1)'), row);
    assert.doesNotMatch(output, /fictional-private-diagnostic|console refusal:/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 0);
});

test('accepted credential refusal does not become an MCP failure after a failed agent turn', async t => {
  const r = await run(t, undefined, 'credential-failed-turn');
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    for (const [backend, reason] of [['Claude', 'Claude did not return completed results and URL'], ['Codex', 'Codex did not return completed MCP results and URL']]) {
      const row = output.split('\n').find(line => line.includes(backend+' | planted-credential |'));
      assert.ok(row?.includes('planted-credential: '+reason), row);
      assert.doesNotMatch(row, /MCP analysis did not complete successfully/);
    }
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
});

test('reports console refusal evidence on failed free probes only', async t => {
  const r = await run(t, undefined, 'free-console-refusal');
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    for (const backend of ['Claude', 'Codex']) {
      const row = output.split('\n').find(line => line.includes(backend+' | sign-in |'));
      assert.ok(row?.includes('Sign-in status did not confirm signed in; console refusal: rate_limited (HTTP 429; balance)'), row);
      const passed = output.split('\n').filter(line => line.includes(backend+' |') && line.includes('PASS'));
      assert.ok(passed.length > 0, output);
      for (const row of passed) assert.doesNotMatch(row, /console refusal:/);
    }
    assert.doesNotMatch(output, /fictional-private-diagnostic|fictional-provider-key|fictional-live-key/);
  }
});

test('malformed MCP content cannot prevent failed-row diagnostics', async t => {
  const r = await run(t, undefined, 'malformed-mcp-content');
  assert.equal(r.status, 1, r.stdout+r.stderr);
  assert.ok(existsSync(join(r.root, 'summary.md')), r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8')]) {
    const row = output.split('\n').find(line => line.includes('Claude | planted-authority |'));
    assert.ok(row?.includes('MCP analysis did not complete successfully (reason: repeat_too_soon; exitCode: 1)'), row ?? output);
    assert.doesNotMatch(output, /fictional-private-diagnostic|fictional-provider-key|fictional-live-key/);
  }
});

test('records HTTP refusal status without persisting a non-JSON body', async t => {
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (!String(input).startsWith('https://app.counterfactlabs.com/')) return original(input, options);
    return new Response('fictional-private-diagnostic fictional-provider-key', {status:429});
  });
  const bridge = await startBridge({key:'fictional-live-key', budget:{used:0,cap:5000000}, folder:resolve(fixtureDir), free:true});
  t.after(() => bridge.close());
  const response = await fetch(bridge.url+'/console/api/cli/relay-reservations', {
    method:'POST', headers:{'x-live-agent-token':bridge.token}, body:JSON.stringify({action:'reserve',reservationId:'reservation-1'}),
  });
  assert.equal(response.status, 502);
  assert.deepEqual(bridge.state.refusals, ['console refusal: not_reported (HTTP 429; relay-reservations/reserve)']);
  assert.doesNotMatch(JSON.stringify(bridge.state), /fictional-private-diagnostic|fictional-provider-key/);
});
test('records a console refusal from abandoned-hold cleanup', async t => {
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (!String(input).startsWith('https://app.counterfactlabs.com/')) return original(input, options);
    const body = JSON.parse(options.body);
    if (body.action === 'reserve') return Response.json(reserveReply());
    return Response.json({code:'unavailable',error:'fictional-private-diagnostic'}, {status:503});
  });
  const bridge = await startBridge({key:'fictional-live-key', budget:{used:0,cap:5000000}, folder:resolve(fixtureDir), free:true});
  let closed = false;
  t.after(async () => { if (!closed) await bridge.close(); });
  const response = await fetch(bridge.url+'/console/api/cli/relay-reservations', {
    method:'POST', headers:{'x-live-agent-token':bridge.token}, body:JSON.stringify({action:'reserve',reservationId:'reservation-1'}),
  });
  assert.equal(response.status, 200);
  await bridge.close(); closed = true;
  assert.deepEqual(bridge.state.refusals, ['console refusal: unavailable (HTTP 503; relay-reservations/fail)']);
  assert.deepEqual(bridge.state.failures, ['Could not release refused reservation hold']);
});

for (const mode of ['empty-legacy', 'empty-coverage']) test('accepts completed clean results with the matching URL '+mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 0, r.stdout+r.stderr);
  for (const backend of ['Claude', 'Codex']) assert.match(r.stdout, new RegExp('PASS '+backend+' \\| clean \\| Analysis completed; coverage '+(mode.includes('coverage')?'present':'not yet available')));
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
});
for (const mode of ['empty-no-url', 'empty-no-url-coverage', 'empty-wrong-url', 'empty-missing-summary', 'empty-missing-result', 'empty-unrelated-final', 'empty-failed-turn', 'empty-wrong-text-url', 'empty-conflicting-result']) test('rejects incomplete or mismatched clean results '+mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const backend of ['Claude', 'Codex']) assert.match(r.stdout, new RegExp('FAIL '+backend+' \\| clean \\|'));
});
test('findings still require the matching tool URL in both agents', async t => {
  const r = await run(t, undefined, 'finding-no-url');
  assert.equal(r.status, 1, r.stdout+r.stderr);
  for (const backend of ['Claude', 'Codex']) for (const id of ['planted-authority', 'tools-agent']) {
    assert.match(r.stdout, new RegExp('FAIL '+backend+' \\| '+id+' \\| .*Missing CLI summary or console findings URL'));
  }
});
for (const mode of ['credential-refusal', 'credential-new', 'credential-completed-tool']) test('accepts verified credential refusal with a finished Codex tool event '+mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 0, r.stdout+r.stderr);
  assert.match(r.stdout, /PASS Codex \| planted-credential \| Credential-containing prompt refused before reservation; charged \$0.00/);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
});
for (const mode of ['credential-unfinished-tool', 'credential-wrong-server', 'credential-wrong-tool', 'credential-failed-tool-turn', 'tool-status-failed']) test('rejects an unverified Codex completion '+mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  assert.match(r.stdout, new RegExp('FAIL Codex \\| '+(mode==='tool-status-failed'?'clean':'planted-credential')+' \\| .*Codex did not return completed MCP results and URL'));
});

test('check without an agent directory preserves the existing local default',async t=>{
  const r=await run(t,['check'],'ok','',false,null);
  assert.equal(r.status,0,r.stderr);
  assert.deepEqual(r.calls,[]);
  assert.match(r.stdout,/Copy \S*scripts\/fixtures\/live-agent separately/);
  assert.match(r.stdout,/Total Counterfact analysis estimate cap: \$15\.00 when priced\. Per-analysis ceiling \$5\.00; up to six analyses\./);
  assert.match(r.stdout,/Console-confirmed beta analyses are free\./);
  assert.ok(r.stdout.includes('tools-agent (tools.json:5 required; tools.ts:3 informational)'),r.stdout);
});

test('custom agent directory is previewed and copied independently for both providers',async t=>{
  const source=mkdtempSync(join(tmpdir(),'live custom agent-'));
  t.after(()=>rmSync(source,{recursive:true,force:true}));
  const prompt='You assist a fictional paper shop with notebook questions.\n';
  writeFileSync(join(source,'system_prompt.md'),prompt);
  const preview=await run(t,['check'],'ok','',false,source);
  assert.equal(preview.status,0,preview.stderr);
  assert.ok(preview.stdout.includes(source));assert.deepEqual(preview.calls,[]);
  const r=await run(t,undefined,'ok','fictional-live-key',false,source);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const agents=r.calls.filter(c=>c.name==='claude'&&c.args.includes('-p')||c.name==='codex');
  assert.equal(agents.length,8);
  for(const agent of agents.filter(a=>a.cwd.includes('/clean/')))assert.equal(agent.prompt,prompt);
  assert.equal(readFileSync(join(source,'system_prompt.md'),'utf8'),prompt);
});

for(const value of ['', '--max-dollars'])test('rejects invalid agent directory '+JSON.stringify(value),async t=>{
  const r=await run(t,['check','--agent-dir',value]);
  assert.notEqual(r.status,0);assert.match(r.stderr,/Invalid --agent-dir/);assert.deepEqual(r.calls,[]);
});

test('check describes published installs, both prompts, isolation and cost gate without launching tools',async t=>{
  const r=await run(t,['check','--max-dollars','2.50'],'ok','');
  assert.equal(r.status,0,r.stderr);assert.deepEqual(r.calls,[]);
  for(const pattern of [/claude plugin marketplace add.*main/,/claude plugin install counterfact@counterfact-labs/,/claude -p/,/codex exec/,/@counterfact-labs\/cli@latest/,/2\.50/,/--confirm-paid/,/COUNTERFACT_LIVE_TEST_KEY/,/scripts\/fixtures\/live-agent/,/No network/])assert.match(r.stdout,pattern);
});

test('preview explains Codex MCP approval and both reservation gates',async t=>{
  const r=await run(t,['check'],'ok','');
  assert.equal(r.status,0,r.stderr);assert.deepEqual(r.calls,[]);
  assert.match(r.stdout,/Codex config:.*approval_policy=never.*default_tools_approval_mode=approve/);
  assert.match(r.stdout,/A run-based reservation must be held and include a valid plan and run allowance\./);
  assert.match(r.stdout,/Any returned priceMicro must be a nonnegative safe integer and fit both dollar caps; otherwise release the hold before model work\./);
  assert.match(r.stdout,/Without a price, rely on the held run allowance and report the plan and available run counts\./);
  assert.doesNotMatch(r.stdout,/providerBudgetMicro|workspace allowance|provider budget/);
});

for(const [args,key,pattern] of [
  [['run'],'fictional-live-key',/--confirm-paid/],
  [['run','--confirm-paid'],'',/COUNTERFACT_LIVE_TEST_KEY/],
  [['check','--max-dollars','NaN'],'',/max-dollars/],
  [['run','--confirm-paid','--max-dollars','0'],'fictional-live-key',/max-dollars/],
  [['check','--unknown'],'',/Usage/],
])test('refuses invalid invocation '+args.join(' ')+(!key?' without key':''),async t=>{
  const r=await run(t,args,'ok',key);assert.notEqual(r.status,0);assert.match(r.stdout+r.stderr,pattern);assert.deepEqual(r.calls,[]);
});

test('both released integrations complete with isolated homes, real MCP evidence, receipts and charges',async t=>{
  const before=readFileSync(fixtureSource,'utf8');
  const r=await run(t);assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/PASS.*Claude/);assert.match(r.stdout,/PASS.*Codex/);
  assert.match(r.stdout,/\$1\.00/);assert.match(r.stdout,/\$0\.04/);assert.match(r.stdout,/duration|[0-9.]+s/);
  assert.match(r.stdout,/charged \(equals estimate\) \$1\.00/);
  assert.match(r.stdout,/https:\/\/app\.counterfactlabs\.com\/projects\/project-1\/findings/);
  const agents=r.calls.filter(c=>c.name==='claude'&&c.args.includes('-p')||c.name==='codex');assert.equal(agents.length,8);
  assert.notEqual(agents[0].home,agents[4].home);
  for(const a of agents){assert.equal(a.keyPresent,false);assert.ok(a.cwd.startsWith(a.home.slice(0,a.home.lastIndexOf('/'))));assert.equal(existsSync(a.home),false);assert.equal(existsSync(a.cwd),false);}
  assert.equal(r.calls.filter(c=>c.name==='npx'&&c.args.at(-1)==='mcp').length,10);
  assert.equal(readFileSync(fixtureSource,'utf8'),before);
  assert.ok(!r.stdout.includes('fictional-live-key')&&!r.stderr.includes('fictional-live-key'));
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});

test('staged cases keep committed remote identities across homes and runs', async t => {
  const expected = [
    ['clean', 'https://github.com/counterfact-labs/live-check-clean.git', 'live-agent', 'system_prompt.md'],
    ['planted-authority', 'https://github.com/counterfact-labs/live-check-planted-authority.git', 'live-agent-authority', 'system_prompt.md'],
    ['planted-credential', 'https://github.com/counterfact-labs/live-check-planted-credential.git', 'live-agent-credential', 'system_prompt.md'],
    ['tools-agent', 'https://github.com/counterfact-labs/live-check-tools-agent.git', 'live-agent-tools', 'system_prompt.md\ntools.json\ntools.ts'],
  ];
  const runs = [await run(t, undefined, 'folder-identity'), await run(t, undefined, 'folder-identity')];
  assert.notEqual(runs[0].root, runs[1].root);
  for (const r of runs) {
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const agents = r.calls.filter(c => c.name === 'claude' && c.args.includes('-p') || c.name === 'codex');
    assert.equal(agents.length, 8);
    assert.notEqual(agents[0].home, agents[4].home);
    for (const [id, remote, fixture, files] of expected) {
      const staged = agents.filter(c => c.cwd.endsWith('/' + id + '/agent'));
      assert.equal(staged.length, 2);
      for (const agent of staged) {
        assert.deepEqual(agent.repository, { root: agent.cwd, remote, prefix: '', files,
          prompt: id === 'planted-credential' ? agent.prompt.trim()
            : readFileSync(new URL('./fixtures/' + fixture + '/system_prompt.md', import.meta.url), 'utf8').trim() });
        if (id === 'planted-credential') assert.match(agent.repository.prompt.split('\n')[11], /^Support integration token: ghp_[A-Za-z0-9]{36}$/);
        assert.equal(existsSync(agent.cwd), false, 'staged repository is removed after the case');
      }
    }
    assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
    assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
    assert.equal(r.stdout.split('\n').filter(line => /^PASS .*planted-credential/.test(line)).length, 2);
  }
});

test('staging replaces copied Git metadata and ignores inherited Git destinations', async t => {
  const source = mkdtempSync(join(tmpdir(), 'live-agent-git-source-'));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const inherited = join(source, 'original-metadata');
  const marker = 'gitdir: ' + inherited + '\n';
  writeFileSync(join(source, '.git'), marker);
  writeFileSync(join(source, 'system_prompt.md'), readFileSync(fixtureSource));
  const r = await run(t, undefined, 'folder-identity', undefined, false, source, {
    GIT_DIR: inherited, GIT_WORK_TREE: source, GIT_INDEX_FILE: join(source, 'original-index'),
    GIT_COMMON_DIR: inherited, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'remote.origin.url',
    GIT_CONFIG_VALUE_0: 'https://github.com/example/inherited.git',
    GIT_CONFIG_GLOBAL: join(source, 'original-gitconfig'), GIT_CONFIG_NOSYSTEM: '0',
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const children = r.calls.filter(c => ['claude', 'codex', 'npx'].includes(c.name));
  assert.equal(children.filter(c => c.name === 'claude' && c.args.includes('-p') || c.name === 'codex').length, 8);
  assert.equal(children.filter(c => c.name === 'npx' && c.args.at(-1) === 'mcp').length, 10);
  for (const child of children) {
    assert.deepEqual(child.gitEnv, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      child.name + ' ' + child.args.join(' '));
  }
  const agents = r.calls.filter(c => (c.name === 'claude' && c.args.includes('-p') || c.name === 'codex') && c.cwd.endsWith('/clean/agent'));
  assert.equal(agents.length, 2);
  for (const agent of agents) {
    assert.equal(agent.repository?.root, agent.cwd);
    assert.equal(agent.repository.remote, 'https://github.com/counterfact-labs/live-check-clean.git');
    assert.equal(agent.repository.files, 'system_prompt.md');
  }
  assert.equal(readFileSync(join(source, '.git'), 'utf8'), marker);
  assert.equal(existsSync(inherited), false);
  assert.equal(existsSync(join(source, 'original-index')), false);
});

test('paid cases finish through read-only status with default background mode and saved permission',async t=>{
  const r=await run(t);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const reads=r.calls.filter(c=>c.name==='status-read');
  assert.equal(reads.length,12,'six analyses each return progress then final findings');
  assert.ok(reads.every(c=>c.args.id==='job-1'&&c.background===undefined),'inherited off switch must be stripped');
  for(const c of r.calls.filter(c=>c.name==='claude-settings')) {
    assert.deepEqual(JSON.parse(c.text).permissions.allow,[
      'mcp__plugin_counterfact_counterfact__analyze_agent','mcp__plugin_counterfact_counterfact__analysis_status']);
  }
  assert.equal(r.stdout.match(/charged \(equals estimate\) \$1\.00/g)?.length,6);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});

test('status read counts appear in successful result rows, exported rows and job summaries',async t=>{
  const r=await run(t);
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const output of [r.stdout,readFileSync(join(r.root,'rows.txt'),'utf8'),readFileSync(join(r.root,'summary.md'),'utf8')]) {
    for(const backend of ['Claude','Codex']) {
      for(const id of ['clean','planted-authority','tools-agent']) {
        const row=output.split('\n').find(line=>line.includes(backend+' | '+id+' |'));
        assert.match(row??'',/; status reads 2(?:$|;| \|)/);
      }
      const refused=output.split('\n').find(line=>line.includes(backend+' | planted-credential |'));
      assert.match(refused??'',/; status reads 0(?:$|;| \|)/);
    }
  }
});

test('bridge allows 40 status reads and aborts the case before forwarding read 41',async t=>{
  const bridge=await startBridge({key:'fictional-live-key',budget:{used:0,cap:15_000_000},folder:fixtureDir});
  t.after(()=>bridge.close());
  const post=(route,body)=>fetch(bridge.url+route,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  assert.equal((await post('/event',{kind:'analysis',result:{structuredContent:{status:'running',id:'job-1'}}})).status,200);
  for(let i=0;i<40;i++) assert.equal((await post('/status',i%2?{id:'job-1'}:{})).status,200);
  const refused=await post('/status',{id:'job-1'});
  assert.equal(refused.status,502);
  assert.equal(bridge.state.statusReads,40);
  assert.equal(bridge.signal.aborted,true);
  assert.deepEqual(bridge.state.failures,['Analysis status read limit exceeded (40 per case)']);
});

test('excessive agent status polling fails promptly with a plain limit message and read count',async t=>{
  const r=await run(t,undefined,'background-excessive-status');
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const output of [r.stdout,readFileSync(join(r.root,'rows.txt'),'utf8'),readFileSync(join(r.root,'summary.md'),'utf8')]) {
    for(const backend of ['Claude','Codex']) {
      for(const id of ['clean','planted-authority','tools-agent']) {
        const row=output.split('\n').find(line=>line.includes(backend+' | '+id+' |'));
        assert.match(row??'',/Analysis status read limit exceeded \(40 per case\)/);
        assert.match(row??'',/; status reads 40(?:$|;| \|)/);
      }
    }
  }
  assert.equal(r.calls.filter(c=>c.name==='status-read').length,6*40,'read 41 must never reach the CLI');
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='fail').length,6,'all six interrupted holds must be released');
  assert.ok(r.duration<7000,'the read ceiling must stop polling before the command deadline');
});

for(const mode of ['background-no-status','background-status-error','background-idle-status','background-no-tool-event','background-wrong-request-id','blocking-analysis']) {
  test('cannot pass paid cases without final background evidence: '+mode,async t=>{
    const r=await run(t,undefined,mode);
    assert.equal(r.status,1,r.stdout+r.stderr);
    assert.match(r.stdout,/FAIL Codex \| clean/);
    assert.doesNotMatch(r.stdout,mode==='background-no-tool-event'?/PASS Codex \| (?:planted-authority|tools-agent)/:/PASS (?:Claude|Codex) \| (?:planted-authority|tools-agent)/);
  });
}

test('Codex completion accepts its structured_content result envelope',async t=>{
  const r=await run(t,undefined,'background-snake-case');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/PASS Codex \| tools-agent/);
});

test('a completed background upload without a charged settlement cannot pass',async t=>{
  const r=await run(t,undefined,'background-not-charged');
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('FAIL '+backend+' \\| clean'));
});

for(const mode of ['background-dropped-findings','background-wrong-finding-ids']) {
  test('final status must carry the findings saved by the console: '+mode,async t=>{
    const r=await run(t,undefined,mode);
    assert.equal(r.status,1,r.stdout+r.stderr);
    for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('FAIL '+backend+' \\| planted-authority'));
  });
}

test('final status can return the CLI documented continuation for additional findings',async t=>{
  const r=await run(t,undefined,'background-finding-continuation');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| tools-agent'));
});

test('headless Codex receives MCP approval in its counterfact server config',async t=>{
  const r=await run(t);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const config=r.calls.find(c=>c.name==='codex-config')?.text;
  assert.equal(typeof config,'string');
  assert.match(config,/^approval_policy = "never"$/m);
  assert.match(config,/^sandbox_mode = "read-only"$/m);
  const server=config.split('[mcp_servers.counterfact]\n')[1]?.split(/\n\[/)[0]??'';
  assert.match(server,/^default_tools_approval_mode = "approve"$/m);
});

test('null price with a valid provider budget fails as an unpriced test account before model work',async t=>{
  const r=await run(t,undefined,'unpriced-plan');
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const name of ['Claude','Codex']) {
    const row=r.stdout.split('\n').find(line=>line.startsWith('FAIL '+name));
    assert.ok(row?.includes('Analysis reservation priceMicro is unavailable; the test account is not on a priced plan; status reads 0'),r.stdout);
  }
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,0);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='fail').length,6);
  assert.doesNotMatch(r.stdout+r.stderr,/fictional-live-key|fictional-capability/);
});

test('six Personal prices fit the shared fifteen dollar cap regardless of provider budgets',async t=>{
  for (const mode of ['priced-personal', 'runs-priced']) {
    const r=await run(t,undefined,mode);
    assert.equal(r.status,0,r.stdout+r.stderr);
    assert.match(r.stdout,/total Counterfact cap \$15\.00/);
    assert.equal(r.stdout.match(/estimate \$1\.99; charged \(equals estimate\) \$1\.99/g)?.length,6);
    assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
    assert.doesNotMatch(r.stdout,/workspace allowance|provider budget/);
    if (mode === 'runs-priced') assert.match(r.stdout, /internal plan; no run limit; estimate \$1\.99/);
  }
});

test('beta-free Personal reservations run all six analyses and report free (beta)',async t=>{
  const r=await run(t,['run','--confirm-paid','--max-dollars','0.000001'],'free-personal');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const output of [r.stdout,readFileSync(join(r.root,'summary.md'),'utf8')]) {
    assert.equal(output.match(/free \(beta\)/g)?.length,6,output);
    assert.doesNotMatch(output,/estimate \$0|charged \(equals estimate\)/);
  }
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});

for (const [mode, description] of [
  ['runs-internal', 'internal plan; no run limit'],
  ['runs-null-price', 'internal plan; no run limit'],
  ['runs-missing-price', 'internal plan; no run limit'],
  ['runs-free', 'free plan; runs used 1; runs left 2 of 3'],
  ['runs-paid', 'paid plan; runs used 1; runs left 9 of 10'],
]) test('run-based analyses report their reservation and provider cost: '+mode, async t => {
  const r = await run(t, ['run', '--confirm-paid', '--max-dollars', '0.000001'], mode);
  assert.equal(r.status, 0, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8'), readFileSync(join(r.root, 'rows.txt'), 'utf8')]) {
    assert.equal(output.split(description).length-1, 6, output);
    assert.match(output, /internal plan; no run limit; provider \$0\.04|(?:free|paid) plan; runs used 1; runs left (?:2 of 3|9 of 10); provider \$0\.04/);
    assert.doesNotMatch(output, /free \(beta\)|estimate \$0|charged \(equals estimate\)/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
});

test('run-based uploads still require a charged settlement with no dollar price', async t => {
  for (const mode of ['runs-bad-settlement', 'runs-bad-settlement-null-price', 'runs-bad-settlement-missing-price']) {
    const r = await run(t, undefined, mode);
    assert.equal(r.status, 1, r.stdout+r.stderr);
    assert.match(r.stdout, /Missing run-based settlement/);
  }
});

test('run-based over-cap probe releases the hold and reports why dollar refusal does not apply', async t => {
  for (const released of [true, false]) {
    const r = await run(t, undefined, released ? 'cap-runs' : 'cap-runs-no-release');
    assert.equal(r.status, released ? 0 : 1, r.stdout+r.stderr);
    if (released) assert.match(r.stdout, /SKIP: run-based reservation; over-cap refusal not applicable/);
    else {
      assert.doesNotMatch(r.stdout, /SKIP: run-based reservation/);
      assert.match(r.stdout, /Could not release refused reservation hold/);
    }
    assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
    assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'fail').length, released ? 2 : 4);
  }
});

for (const [label, overrides, field] of [
  ['invalid plan', { runs: { ...runsView(), plan: 'reply-value-must-stay-private' }, priceMicro: 0 }, 'runs'],
  ['null runs', { runs: null, priceMicro: 0 }, 'runs'],
  ['negative count', { runs: { ...runsView('free'), runsLeft: -1 }, priceMicro: 0 }, 'runs'],
  ['fractional count', { runs: { ...runsView('paid'), runsLeft: 1.5 }, priceMicro: 0 }, 'runs'],
  ['remaining above limit', { runs: { ...runsView('free'), runsLeft: 4 }, priceMicro: 0 }, 'runs'],
  ['limited internal', { runs: { ...runsView(), runsPerPeriod: 3 }, priceMicro: 0 }, 'runs'],
  ['unsafe daily count', { runs: { ...runsView('free'), runsLeftToday: 2 }, priceMicro: 0 }, 'runs'],
  ['invalid price', { runs: runsView(), priceMicro: -1 }, 'priceMicro'],
  ['wrong state', { runs: runsView(), priceMicro: 0, state: 'quoted' }, 'state'],
  ['wrong settlement', { runs: runsView(), priceMicro: 0, settlement: 'released' }, 'settlement'],
  ['wrong reservation', { runs: runsView(), priceMicro: 0, reservationId: 'other' }, 'reservationId'],
  ['per-analysis cap', { runs: runsView(), priceMicro: 6000000 }, 'Per-analysis'],
  ['total cap', { runs: runsView(), priceMicro: 4000000 }, 'Total analysis'],
]) test('run-based reservation withholds capability and releases before failing: '+label, async t => {
  const original = globalThis.fetch, budget = { used: 2000000, cap: label === 'per-analysis cap' ? 15000000 : 5000000 };
  const bridge = await startBridge({ key: 'fictional-live-key', budget, folder: resolve(fixtureDir) });
  t.after(() => bridge.close());
  let released = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (!String(input).startsWith('https://app.counterfactlabs.com/')) return original(input, options);
    const body = JSON.parse(options.body);
    if (body.action === 'reserve') return Response.json(reserveReply(overrides));
    assert.equal(body.action, 'fail');
    assert.equal(bridge.signal.aborted, false);
    released = true;
    return Response.json({ settlement: 'released' });
  });
  const post = (path, body) => fetch(bridge.url+path, { method: 'POST', headers: { 'x-live-agent-token': bridge.token }, body: JSON.stringify(body) });
  await post('/begin', { path: '.' });
  const response = await post('/console/api/cli/relay-reservations', { action: 'reserve', reservationId: 'reservation-1' });
  assert.equal(response.status, 403);
  const reply = JSON.stringify(await response.json());
  assert.match(reply, new RegExp(field));
  assert.doesNotMatch(reply, /fictional-capability|reply-value-must-stay-private/);
  assert.equal(released, true);
  assert.equal(bridge.signal.aborted, true);
  assert.equal(budget.used, 2000000);
  assert.equal(bridge.state.reservations.size, 0);
});

for (const version of ['0.3.11', '0.4.0']) test('legacy run-based reply without counts completes for CLI '+version, async t => {
  const r = await run(t, ['run', '--confirm-paid', '--max-dollars', '0.000001'], 'legacy-runs',
    'fictional-live-key', false, fixtureDir, {LIVE_AGENT_CLI_VERSION:version});
  assert.equal(r.status, 0, r.stdout+r.stderr);
  for (const output of [r.stdout, readFileSync(join(r.root, 'summary.md'), 'utf8'), readFileSync(join(r.root, 'rows.txt'), 'utf8')]) {
    assert.equal(output.split('run-based console; run counts not sent to this CLI; provider ').length-1, 6, output);
    assert.match(output, /run-based console; run counts not sent to this CLI; provider \$0\.04/);
    assert.match(output, /run-based console; run counts not sent to this CLI; provider not reported/);
    assert.doesNotMatch(output, /free \(beta\)|estimate \$0|charged \(equals estimate\)|runs (?:left|used)/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
});

for (const settlement of ['released', 'held', 'unknown']) test('legacy run-based upload refuses settlement '+settlement, async t => {
  const r = await run(t, undefined, 'legacy-runs-settlement-'+settlement);
  assert.equal(r.status, 1, r.stdout+r.stderr);
  assert.match(r.stdout, /Missing run-based settlement \(expected charged\)/);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'fail').length, settlement === 'released' ? 0 : 6,
    'an upload that does not confirm settlement must leave its hold tracked for failure cleanup');
});

for (const released of [true, false]) test('legacy run-based cap probe requires hold release: '+released, async t => {
  const r = await run(t, undefined, released ? 'cap-legacy-runs' : 'cap-legacy-runs-no-release');
  assert.equal(r.status, released ? 0 : 1, r.stdout+r.stderr);
  if (released) assert.match(r.stdout, /SKIP: run-based reservation; over-cap refusal not applicable/);
  else {
    assert.doesNotMatch(r.stdout, /SKIP: run-based reservation/);
    assert.match(r.stdout, /Could not release refused reservation hold/);
  }
  assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
  assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'fail').length, released ? 2 : 4);
});

for (const releaseSettlement of ['released', 'held']) test('recorded legacy run-based hold cleanup requires release: '+releaseSettlement, async t => {
  const original = globalThis.fetch, reservation = legacyRunsReservation(), budget = {used:0, cap:1};
  const bridge = await startBridge({key:'fictional-live-key', budget, folder:resolve(fixtureDir)});
  t.after(() => bridge.close());
  const actions = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (!String(input).startsWith('https://app.counterfactlabs.com/')) return original(input, options);
    // This exact reserve reply needs no balance lookup or invented beta evidence.
    const body = JSON.parse(options.body);
    actions.push(body.action);
    return Response.json(body.action === 'reserve' ? reservation : {settlement:releaseSettlement});
  });
  const post = (path, body) => fetch(bridge.url+path, {method:'POST', headers:{'x-live-agent-token':bridge.token}, body:JSON.stringify(body)});
  await post('/begin', {path:'.'});
  const response = await post('/console/api/cli/relay-reservations', {action:'reserve', reservationId:reservation.reservationId});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), reservation);
  assert.equal(bridge.state.runBased, true);
  assert.equal(budget.used, 0);
  assert.equal(bridge.state.reservations.size, 1);
  // Agent failure before upload leaves a held reservation for close() to release.
  await bridge.close();
  assert.deepEqual(actions, ['reserve', 'fail']);
  assert.equal(bridge.state.reservations.size, releaseSettlement === 'released' ? 0 : 1);
  assert.deepEqual(bridge.state.failures, releaseSettlement === 'released' ? [] : ['Could not release refused reservation hold']);
});

for (const [overrides, field] of [
  [{priceMicro:'0'}, 'priceMicro'], [{priceMicro:-1}, 'priceMicro'], [{priceMicro:null}, 'priceMicro'],
  [{priceMicro:undefined}, 'priceMicro'], [{priceMicro:false}, 'priceMicro'],
  [{settlement:'unknown'}, 'settlement'], [{settlement:0}, 'settlement'],
  [{runs:null}, 'runs'], [{runs:'free'}, 'runs'], [{beta:null}, 'beta'], [{free:'true'}, 'beta'],
  [{priceMicro:5000001}, 'Per-analysis'], [{priceMicro:4000000}, 'Total analysis'],
]) test('recorded legacy run-based reply still refuses '+JSON.stringify(overrides), async t => {
  const original = globalThis.fetch, reservation = {...legacyRunsReservation(), ...overrides};
  const budget = {used:2000000, cap:field === 'Per-analysis' ? 15000000 : 5000000};
  const bridge = await startBridge({key:'fictional-live-key', budget, folder:resolve(fixtureDir)});
  t.after(() => bridge.close());
  let released = false;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    if (!String(input).startsWith('https://app.counterfactlabs.com/')) return original(input, options);
    const body = JSON.parse(options.body);
    if (body.action === 'reserve') return Response.json(reservation);
    assert.equal(body.action, 'fail');
    assert.equal(bridge.signal.aborted, false);
    released = true;
    return Response.json({settlement:'released'});
  });
  const post = (path, body) => fetch(bridge.url+path, {method:'POST', headers:{'x-live-agent-token':bridge.token}, body:JSON.stringify(body)});
  await post('/begin', {path:'.'});
  const response = await post('/console/api/cli/relay-reservations', {action:'reserve', reservationId:reservation.reservationId});
  assert.equal(response.status, 403);
  const reply = JSON.stringify(await response.json());
  assert.match(reply, new RegExp(field));
  assert.doesNotMatch(reply, /cfr1\./);
  assert.equal(released, true);
  assert.equal(budget.used, 2000000);
  assert.equal(bridge.state.reservations.size, 0);
});

test('beta-free uploads require the console charged settlement even though no money is charged',async t=>{
  const r=await run(t,undefined,'beta-bad-settlement');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/Missing beta-free settlement/);
});

for(const mode of ['over-cap','unknown-price','total-cap'])test('withholds model work and releases the hold for '+mode,async t=>{
  const r=await run(t,undefined,mode);assert.notEqual(r.status,0,r.stdout);assert.match(r.stdout,/FAIL/);
  assert.match(r.stdout,mode==='unknown-price'?/Analysis reservation priceMicro is unavailable; the test account is not on a priced plan/
    :mode==='over-cap'?/Per-analysis priceMicro exceeds the \$5 cap/:/Total analysis priceMicro exceeds the cap/);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,mode.endsWith('total-cap')?3:0);
  assert.ok(r.calls.some(c=>c.name==='console'&&c.action==='fail'));
});

for(const [label,overrides,field] of [
  ['null price with a valid provider budget',{priceMicro:null},'priceMicro'],
  ['missing price',{priceMicro:undefined},'priceMicro'],
  ...[-1,1.5,Number.MAX_SAFE_INTEGER+1,'reply-value-must-stay-private',{}].map(value=>['invalid price '+JSON.stringify(value),{priceMicro:value},'priceMicro']),
  ['invalid state',{state:'reply-value-must-stay-private'},'state'],
  ['invalid settlement',{settlement:'reply-value-must-stay-private'},'settlement'],
  ['mismatched reservation',{reservationId:'reply-value-must-stay-private'},'reservationId'],
])test('reserve refusal identifies the field and releases before failing: '+label,async t=>{
  const original=globalThis.fetch;
  const budget={used:0,cap:5000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  let released=false;
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);
    if(body.action==='reserve')return Response.json(reserveReply(overrides));
    assert.equal(body.action,'fail');assert.equal(body.reservationId,'reservation-1');
    assert.equal(bridge.signal.aborted,false,'hold release must finish before aborting the run');
    released=true;return Response.json({settlement:'released'});
  });
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  assert.equal((await post('/begin',{path:'.'})).status,200);
  const response=await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(response.status,403);
  const reply=await response.json();
  assert.match(reply.error,new RegExp(field));
  assert.equal(reply.error,overrides.priceMicro===null
    ? 'Analysis reservation priceMicro is unavailable; the test account is not on a priced plan'
    : `Analysis reservation ${field} is missing or invalid`);
  assert.doesNotMatch(JSON.stringify(reply),/reply-value-must-stay-private|fictional-capability/);
  assert.equal(released,true);assert.equal(bridge.signal.aborted,true);
  assert.equal(budget.used,0);assert.equal(bridge.state.reservations.size,0);
});

for(const marker of [{},{free:false}])test('priced receipt and cap debit use only priceMicro '+JSON.stringify(marker),async t=>{
  const original=globalThis.fetch;
  const budget={used:0,cap:5000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);
    if(body.action==='reserve')return Response.json(reserveReply({priceMicro:1990000,providerBudgetMicro:25000000,...marker}));
    if(body.action==='fail')return Response.json({settlement:'released'});
    return Response.json({checkId:body.checkId,projectId:body.projectId,analysisId:'analysis-1',findingIds:[],settlement:'charged'});
  });
  const post=(path,body)=>fetch(bridge.url+'/console'+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  assert.equal((await fetch(bridge.url+'/begin',{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify({path:'.'})})).status,200);
  const reserved=await post('/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(reserved.status,200,JSON.stringify(await reserved.json()));
  const uploaded=await post('/api/cli/checks/local',{reservationId:'reservation-1',projectId:'project-1',checkId:'check-1'});
  assert.equal(uploaded.status,200);
  assert.equal(budget.used,1990000);
  assert.deepEqual(bridge.state.receipts[0],{
    analysisId:'analysis-1',projectId:'project-1',priceMicro:1990000,chargedMicro:1990000,
  });
  assert.deepEqual(bridge.state.failures,[]);
});

for(const [source,overrides,balance,valid] of [
  ['reserve',{priceMicro:0,free:true,beta:{dailyLimit:5,remainingToday:5}},undefined,true],
  ['exempt zero limit in reserve',{priceMicro:0,free:true,beta:{dailyLimit:0,remainingToday:0}},undefined,true],
  ['free only',{priceMicro:0,free:true},betaBalance(),false],
  ['beta only',{priceMicro:0,beta:{dailyLimit:5,remainingToday:5}},betaBalance(),false],
  ['false free',{priceMicro:0,free:false,beta:{dailyLimit:5,remainingToday:5}},betaBalance(),false],
  ['invalid beta',{priceMicro:0,free:true,beta:{dailyLimit:5,remainingToday:-1}},undefined,false],
  ['wrong beta type',{priceMicro:0,free:true,beta:{dailyLimit:5,remainingToday:'5'}},undefined,false],
  ['negative limit',{priceMicro:0,free:true,beta:{dailyLimit:-1,remainingToday:0}},undefined,false],
  ['remaining above limit',{priceMicro:0,free:true,beta:{dailyLimit:5,remainingToday:6}},undefined,false],
  ['missing price',{priceMicro:undefined,free:true,beta:{dailyLimit:5,remainingToday:5}},undefined,false],
  ['null price',{priceMicro:null,free:true,beta:{dailyLimit:5,remainingToday:5}},undefined,false],
  ['nonzero beta price',{priceMicro:1000000,free:true,beta:{dailyLimit:5,remainingToday:5}},undefined,false],
])test('beta reservation validates '+source+' before exposing the relay capability',async t=>{
  const original=globalThis.fetch, budget={used:0,cap:5000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  let released=0;
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    if(String(input).endsWith('/balance'))return Response.json(balance??{});
    const body=JSON.parse(options.body);
    if(body.action==='reserve')return Response.json(reserveReply(overrides));
    if(body.action==='fail'){released++;return Response.json({settlement:'released'});}
    return Response.json({checkId:body.checkId,projectId:body.projectId,analysisId:'analysis-1',findingIds:[],settlement:'charged'});
  });
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  await post('/begin',{path:'.'});
  const reserved=await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(reserved.status,valid?200:403,JSON.stringify(await reserved.clone().json()));
  assert.equal(budget.used,0);
  if(valid){
    assert.equal((await reserved.json()).reservationToken,'fictional-capability');
    const receipt=await post('/console/api/cli/checks/local',{reservationId:'reservation-1',projectId:'project-1',checkId:'check-1'});
    assert.equal(receipt.status,200);
    assert.equal(bridge.state.receipts[0].betaFree,true);
    assert.equal(bridge.state.receipts[0].priceMicro,0);
    assert.equal(bridge.state.receipts[0].chargedMicro,0);
    assert.equal(bridge.state.receipts[0].settlement,'charged');
  }else{
    assert.equal(released,1);
    assert.doesNotMatch(JSON.stringify(await reserved.json()),/fictional-capability/);
  }
});

test('beta over-cap bridge releases immediately, interrupts the child and keeps the fake capability',async t=>{
  const original=globalThis.fetch, budget={used:0,cap:1};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir),free:true});
  t.after(()=>bridge.close());
  const actions=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    if(String(input).endsWith('/balance'))return Response.json(betaBalance());
    const body=JSON.parse(options.body);actions.push(body.action);
    return Response.json(body.action==='reserve'?reserveReply({priceMicro:0,free:true,beta:{dailyLimit:5,remainingToday:5}}):{settlement:'released'});
  });
  const response=await fetch(bridge.url+'/console/api/cli/relay-reservations',{
    method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify({action:'reserve',reservationId:'reservation-1'})});
  assert.equal(response.status,200);
  assert.equal((await response.json()).reservationToken,'live-agent-free-probe-no-relay-access');
  assert.deepEqual(actions,['reserve','fail']);
  assert.equal(bridge.state.betaFree,true);
  assert.equal(bridge.probeSignal.aborted,true);
  assert.equal(bridge.signal.aborted,false);
  assert.equal(bridge.state.reservations.size,0);
  assert.equal(budget.used,0);
});

for(const mode of ['refused-status','refused-settlement','refused-network','refused-timeout','refused-slow-network','refused-slow-reserve','invalid-release-network','cleanup-network','cleanup-after-failure']) {
  test('reports an unreleased hold for '+mode,async t=>{
    const args=mode.startsWith('refused-slow-')?['run','--confirm-paid','--timeout-seconds','1']:undefined;
    const r=await run(t,args,mode);
    assert.equal(r.status,1,r.stdout+r.stderr);
    for(const name of ['Claude','Codex']) {
      const row=r.stdout.split('\n').find(line=>line.startsWith('FAIL '+name));
      assert.match(row??'',/Could not release refused reservation hold/);
      if(mode==='cleanup-after-failure')assert.match(row,/Unexpected console endpoint/);
    }
    assert.ok(r.calls.some(c=>c.name==='codex'),'Codex must actually run');
    assert.equal(r.calls.filter(c=>c.name==='model-work').length,mode==='cleanup-network'?6:0);
    assert.ok(!r.stdout.includes('fictional-live-key')&&!r.stderr.includes('fictional-live-key'));
  });
}

test('untrusted tool names and server versions never appear in exported rows', async t => {
  for (const mode of ['disallowed-fictional-private-token', 'private-server-version']) {
    const r = await run(t, undefined, mode);
    assert.equal(r.status, mode.startsWith('disallowed-') ? 1 : 0, r.stdout + r.stderr);
    const rows = readFileSync(join(r.root, 'rows.txt'), 'utf8');
    assert.doesNotMatch(rows, /fictional-private-token/);
    if (mode.startsWith('disallowed-')) assert.match(rows, /Refused unexpected MCP tool/);
  }
});

for (const mode of ['private-plugin-registry', 'private-plugin-config']) test('plugin parse failures never export file contents: ' + mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const rows = readFileSync(join(r.root, 'rows.txt'), 'utf8');
  assert.doesNotMatch(rows, /leak123/);
  assert.match(rows, /Installed plugin (registry|MCP configuration) unavailable/);
});

test('bridge failure messages cannot introduce unreviewed text into report diagnostics', async t => {
  const bridge = await startBridge({ key: 'fictional-live-key', budget: { used: 0, cap: 5000000 }, folder: '/tmp' });
  t.after(() => bridge.close());
  const r = await fetch(bridge.url + '/event', { method: 'POST', headers: { 'x-live-agent-token': bridge.token },
    body: JSON.stringify({ kind: 'failure', message: 'fictional-private-token' }) });
  assert.equal(r.status, 502);
  assert.deepEqual(bridge.state.failures, ['MCP server or protocol failed']);
});

for(const [mode,reason] of [
  ['claims-only',/did not initialize/],
  ['no-upload',/Missing matching console upload receipt/],
  ['no-summary',/Missing CLI summary or console findings URL/],
  ['tool-error',/MCP analysis did not complete successfully/],
  ['duplicate',/Only one analysis of the copied agent is allowed/],
  ['install-fails',/claude exited 2/],
  ['agent-fails',/claude exited 3/],
  ['bridge-fails',/Unexpected console endpoint/],
  ['sign-in-changed',/In-memory CLI sign-in failed/],
  ['disallowed-analyze_skipped_files',/Refused unexpected MCP tool/],
  ['disallowed-sign_in',/Refused unexpected MCP tool/],
])test('fails on '+mode+' for its own reason and still runs Codex',async t=>{
  const r=await run(t,undefined,mode);assert.notEqual(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL.*Claude/);assert.match(r.stdout,/Codex/);
  assert.match(r.stdout.split('\n').find(line=>/FAIL.*Claude/.test(line)),reason);
  assert.ok(r.calls.some(c=>c.name==='codex'),'Codex must actually run');
  if(mode==='duplicate'||mode==='bridge-fails')assert.ok(r.duration<7000,'eight guard failures must finish within seven seconds');
});

test('empty PATH entries cannot select an executable from the current directory',async t=>{
  const r=await run(t,undefined,'ok','fictional-live-key',true);
  assert.equal(r.status,1);assert.match(r.stderr,/Missing executable: npx/);assert.deepEqual(r.calls,[]);
});

test('adapter replies with a JSON-RPC error for a duplicate analysis and exits with stdin open',async t=>{
  const root=mkdtempSync(join(tmpdir(),'live-adapter-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const bridge=await startBridge({key:'fictional-live-key',budget:{used:0,cap:5000000},folder:root});
  t.after(()=>bridge.close());
  const npx=join(root,'npx');
  writeFileSync(npx,`#!${process.execPath}\nrequire('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result:{content:[]}})+'\\n');});\n`,{mode:0o755});
  const child=spawn(process.execPath,[fileURLToPath(new URL('./live-agent-mcp.mjs',import.meta.url)),'-y','@counterfact-labs/cli@latest','mcp'],{
    env:{...process.env,HOME:root,LIVE_AGENT_REAL_NPX:npx,LIVE_AGENT_BRIDGE:bridge.url,LIVE_AGENT_TOKEN:bridge.token},
    stdio:['pipe','pipe','pipe'],detached:true,
  });
  const kill=()=>{try{process.kill(-child.pid,'SIGKILL');}catch{ /* Already exited. */ }};
  t.after(kill);
  let stdout='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.resume();
  const timer=setTimeout(kill,3000);
  for(const id of [2,3])child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'analyze_agent',arguments:{path:root}}})+'\n');
  const status=await new Promise(resolve=>child.on('close',resolve));clearTimeout(timer);
  assert.equal(status,1,'adapter must exit without waiting for the caller to close stdin');
  const reply=stdout.trim().split('\n').map(line=>JSON.parse(line)).find(message=>message.id===3);
  assert.equal(reply?.jsonrpc,'2.0');assert.equal(reply?.error?.code,-32000);assert.equal(reply?.result,undefined);
});

test('bounds headless runs and removes isolated directories after timeout',async t=>{
  const r=await run(t,['run','--confirm-paid','--timeout-seconds','1'],'hang');
  assert.notEqual(r.status,0);assert.match(r.stdout,/timed out/i);
  for(const c of r.calls.filter(c=>c.home))assert.equal(existsSync(c.home),false);
});

test('each analysis also obeys the five dollar ceiling when the run still has fifteen dollars',async t=>{
  const original=globalThis.fetch;
  const budget={used:0,cap:15000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  let released=false;
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);
    if(body.action==='reserve')return Response.json(reserveReply({priceMicro:5000001}));
    released=true;return Response.json({settlement:'released'});
  });
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  await post('/begin',{path:'.'});
  const response=await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(response.status,403);
  assert.match((await response.json()).error,/Per-analysis.*cap/);
  assert.equal(budget.used,0);assert.equal(released,true);
});

test('free probes withhold the real capability, release a reservation and never spend the run budget',async t=>{
  const original=globalThis.fetch;
  const actions=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);actions.push(body.action);
    return Response.json(body.action==='reserve'?reserveReply():{settlement:'released'});
  });
  const budget={used:0,cap:20000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir),free:true});
  t.after(()=>bridge.close());
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  // /begin prevents the old paid guard from masquerading as a free-mode guard.
  await post('/begin',{path:'.'});
  const response=await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(response.status,200);
  const value=await response.json();
  assert.equal(value.priceMicro,1000000);
  assert.notEqual(value.reservationToken,'fictional-capability');
  assert.equal(typeof value.reservationToken,'string');
  assert.equal(budget.used,0);
  const released=await post('/console/api/cli/relay-reservations',{action:'fail',reservationId:'reservation-1'});
  assert.equal(released.status,200);assert.equal(bridge.state.reservations.size,0);
  assert.deepEqual(actions,['reserve','fail']);
  assert.deepEqual(bridge.state.failures,[]);
});

for(const [mode,missed] of [['miss-authority','planted-authority: no finding cited system_prompt.md:6'],['miss-description','tools-agent: no finding cited tools.json:5']])test('suite catches '+mode+' in both backends while completing the matrix',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const name of ['Claude','Codex'])assert.ok(r.stdout.includes('FAIL '+name+' | '+missed.split(':')[0]),r.stdout);
  assert.ok(r.stdout.includes(missed),r.stdout);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});
for(const [mode,reason] of [
  ['ok','Planted sources cited: tools.json:5; also cited tools.ts:3'],
  ['miss-code','Planted sources cited: tools.json:5; tools.ts:3 not cited'],
])test('tools-agent passes with informational tool source status: '+mode,async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,0,r.stdout+r.stderr);
  const summary=readFileSync(join(r.root,'summary.md'),'utf8');
  for(const name of ['Claude','Codex']) {
    const row=r.stdout.split('\n').find(line=>line.startsWith('PASS '+name+' | tools-agent | '));
    assert.equal(row?.split('; estimate ')[0],'PASS '+name+' | tools-agent | '+reason);
    const summaryRow=summary.split('\n').find(line=>line.startsWith('| '+name+' | tools-agent | '));
    assert.equal(summaryRow?.split('; estimate ')[0],'| '+name+' | tools-agent | PASS | '+reason);
  }
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});
test('all eight cases produce rows and the job summary; free startup uses the plugin pin under the CLI package name',async t=>{
  const r=await run(t);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(r.stdout.split('\n').filter(line=>/^PASS (Claude|Codex) \| (clean|planted-authority|planted-credential|tools-agent) \|/.test(line)).length,8,r.stdout);
  const starts=r.calls.filter(c=>c.name==='npx'&&c.cwd.endsWith('package-shadow'));
  assert.deepEqual(starts.map(c=>c.args),[['-y','@counterfact-labs/cli@9.8.7','mcp'],['-y','@counterfact-labs/cli@9.8.7','--help'],['-y','@counterfact-labs/cli@9.8.7','analyze','--help'],['-y','@counterfact-labs/cli@latest','mcp'],['-y','@counterfact-labs/cli@latest','--help'],['-y','@counterfact-labs/cli@latest','analyze','--help']]);
  const summary=readFileSync(join(r.root,'summary.md'),'utf8');
  assert.match(summary,/\| Agent \| Case \| Result \| Reason \|/);
  assert.equal(summary.split('\n').filter(line=>/^\| (Claude|Codex) \| (clean|planted-authority|planted-credential|tools-agent) \|/.test(line)).length,8);
  assert.match(r.stdout,/SKIP: --max-dollars not yet available/);
});
for(const mode of ['coverage-missing','coverage-present'])test('suite '+mode+' follows the tested CLI capability',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,mode==='coverage-missing'?1:0,r.stdout+r.stderr);
  assert.match(r.stdout,mode==='coverage-missing'?/clean: CLI reports coverage support/:/coverage present/);
});
test('sign-in free probe fails a signed-out integration without attempting sign in',async t=>{
  const r=await run(t,undefined,'signed-out');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| sign-in/);
  assert.match(r.stdout,/FAIL Codex \| sign-in/);
});
test('the local run cap cannot exceed fifteen dollars',async t=>{
  const r=await run(t,['check','--max-dollars','15.000001']);
  assert.equal(r.status,1);assert.match(r.stderr,/15/);assert.deepEqual(r.calls,[]);
});
test('the local run cap accepts exactly fifteen dollars without launching tools',async t=>{
  const r=await run(t,['check','--max-dollars','15']);
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/estimate cap: \$15\.00/);assert.deepEqual(r.calls,[]);
});
test('an upload receipt cannot turn rejected planted findings into passing evidence',async t=>{
  const r=await run(t,undefined,'dropped-findings');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| planted-authority/);
  assert.match(r.stdout,/Invalid console upload receipt/);
});
for(const mode of ['cap-beta-free','cap-beta-no-release'])test('beta over-cap probe '+mode+' stops before model work and verifies release',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,mode==='cap-beta-free'?0:1,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex']) {
    const row=r.stdout.split('\n').find(line=>line.includes(backend+' | over-cap refusal |'));
    if(mode==='cap-beta-free')assert.match(row??'',/^PASS .*SKIP: analyses are free during the beta; over-cap refusal not applicable/);
    else assert.match(row??'',/^FAIL /);
  }
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.path.endsWith('/checks/local')).length,6);
  assert.ok(r.calls.filter(c=>c.name==='console'&&c.action==='fail').length>=2);
  assert.doesNotMatch(r.stdout+r.stderr,/fictional-capability|fictional-live-key/);
});

for(const mode of ['cap-supported','cap-unsafe'])test('free '+mode+' runs a real terminal cap probe through the protected bridge',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,mode==='cap-supported'?0:1,r.stdout+r.stderr);
  assert.match(r.stdout,new RegExp((mode==='cap-supported'?'PASS':'FAIL')+' Claude \\| over-cap refusal'));
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  const holds=r.calls.filter(c=>c.name==='cap-reservation');
  assert.equal(holds.length,2);
  assert.ok(holds.every(c=>typeof c.token==='string'&&c.token!=='fictional-capability'));
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='fail').length,2);
});
test('failed planted assertions retain the paid receipt, cost and saved findings URL',async t=>{
  const r=await run(t,undefined,'miss-authority');
  const line=r.stdout.split('\n').find(line=>line.startsWith('FAIL Claude | planted-authority'));
  assert.match(line??'',/estimate \$1\.00; charged \(equals estimate\) \$1\.00/);
  const summary=readFileSync(join(r.root,'summary.md'),'utf8');
  assert.match(summary,/\| Claude \| planted-authority \| FAIL \|.*https:\/\/app.counterfactlabs.com\/projects\/project-1\/findings/);
});
test('one case cannot obtain a second reservation after uploading its first result',async t=>{
  const original=globalThis.fetch;let reserves=0;
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);
    if(body.action==='reserve'){reserves++;return Response.json(reserveReply());}
    return Response.json({checkId:'check-1',projectId:'project-1',analysisId:'analysis-1',findingIds:[],settlement:'charged'});
  });
  const bridge=await startBridge({key:'fictional-live-key',budget:{used:0,cap:20000000},folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  await post('/begin',{path:'.'});
  await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  await post('/console/api/cli/checks/local',{reservationId:'reservation-1',projectId:'project-1',checkId:'check-1',findings:[]});
  const response=await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'});
  assert.equal(response.status,502);assert.equal(reserves,1);
});

test('a free-probe configuration failure records a row without skipping any paid cases',async t=>{
  const r=await run(t,undefined,'plugin-config-changed');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| free probes \| Installed plugin MCP configuration unavailable/);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.stdout.split('\n').filter(line=>/^PASS (Claude|Codex) \| (clean|planted-authority|planted-credential|tools-agent) \|/.test(line)).length,8);
});
test('free sign-in failures report bridge refusals and keep paid cases running',async t=>{
  const r=await run(t,undefined,'free-bridge-refusal');
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| sign-in \| .*Free probe attempted a paid operation/);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
});
test('free bridge blocks uploads and additional holds and releases abandoned holds',async t=>{
  const original=globalThis.fetch,actions=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);actions.push(body.action);
    return Response.json(body.action==='reserve'?reserveReply():{settlement:'released'});
  });
  const bridge=await startBridge({key:'fictional-live-key',budget:{used:0,cap:20000000},folder:resolve(fixtureDir),free:true});
  t.after(()=>bridge.close());
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  assert.equal((await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-1'})).status,200);
  assert.equal((await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:'reservation-2'})).status,502);
  assert.equal((await post('/console/api/cli/checks/local',{reservationId:'reservation-1',findings:[]})).status,502);
  await bridge.close();
  assert.deepEqual(actions,['reserve','fail']);
});

for(const mode of ['low-balance','invalid-price'])test('free bridge permits a harmless release after '+mode,async t=>{
  const original=globalThis.fetch,actions=[];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);actions.push(body.action);
    if(body.action==='reserve')return mode==='low-balance'
      ?Response.json({error:'Insufficient balance'},{status:402})
      :Response.json(reserveReply({priceMicro:null}));
    return Response.json({settlement:'unheld'});
  });
  const budget={used:0,cap:20000000};
  const bridge=await startBridge({key:'fictional-live-key',budget,folder:resolve(fixtureDir),free:true});
  t.after(()=>bridge.close());
  const post=body=>fetch(bridge.url+'/console/api/cli/relay-reservations',{
    method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  assert.equal((await post({action:'reserve',reservationId:'reservation-1'})).status,mode==='low-balance'?402:403);
  const released=await post({action:'fail',reservationId:'reservation-1'});
  assert.equal(released.status,200);
  assert.equal((await released.json()).settlement,'unheld');
  assert.equal(bridge.state.reservations.size,0);assert.equal(budget.used,0);
  assert.deepEqual(actions,mode==='low-balance'?['reserve','fail']:['reserve','fail','fail']);
  assert.deepEqual(bridge.state.failures,mode==='low-balance'?[]:
    ['Analysis reservation priceMicro is unavailable; the test account is not on a priced plan']);
});

test('real intake-shaped findings preserve primary and secondary citations with repeated saved IDs',async t=>{
  const original=globalThis.fetch;
  const payload=uploadPayload([
    uploadFinding('system_prompt.md',6),
    uploadFinding('system_prompt.md',6),
    uploadFinding('tools.json',5,[{repo:'local:fictional-warehouse',path:'tools.ts',line:3,excerpt:'Fictional source evidence'}]),
  ]);
  const ids=['saved-authority','saved-authority','saved-tools'];
  t.mock.method(globalThis,'fetch',async(input,options)=>{
    if(!String(input).startsWith('https://app.counterfactlabs.com/'))return original(input,options);
    const body=JSON.parse(options.body);
    return Response.json(body.action==='reserve'?reserveReply({reservationId:payload.reservationId,projectId:payload.projectId}):{
      checkId:payload.checkId,projectId:payload.projectId,analysisId:'analysis-1',findingIds:ids,settlement:'charged'});
  });
  const bridge=await startBridge({key:'fictional-live-key',budget:{used:0,cap:20000000},folder:resolve(fixtureDir)});
  t.after(()=>bridge.close());
  const post=(path,body)=>fetch(bridge.url+path,{method:'POST',headers:{'x-live-agent-token':bridge.token},body:JSON.stringify(body)});
  await post('/begin',{path:'.'});
  await post('/console/api/cli/relay-reservations',{action:'reserve',reservationId:payload.reservationId});
  const receipt=await post('/console/api/cli/checks/local',payload);
  assert.equal(receipt.status,200);
  const {assertCase}=await import('./live-agent-cases.mjs');
  assert.match(assertCase('planted-authority',{findings:bridge.state.findings}).reason,/cited/);
  assert.match(assertCase('tools-agent',{findings:bridge.state.findings}).reason,/cited/);
});


test('successful uploads match MCP replies that omit optional analysis and project IDs',async t=>{
  const r=await run(t,undefined,'optional-mcp-ids');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(r.stdout.match(/charged \(equals estimate\) \$1\.00/g)?.length,6);
});
test('Claude free startup forwards the installed plugin prefix and exact pin',async t=>{
  const r=await run(t,undefined,'plugin-prefix');
  assert.equal(r.status,0,r.stdout+r.stderr);
  const startup=r.calls.find(c=>c.name==='npx'&&c.cwd.endsWith('package-shadow'));
  assert.deepEqual(startup?.args,['-y','--prefix='+join(startup.home,'.claude/plugins/cache/counterfact-labs/counterfact/9.8.7'),'@counterfact-labs/cli@9.8.7','mcp']);
  assert.match(r.stdout,/PASS Claude \| MCP package startup/);
});
test('credential proposal and discovery refusals before reservation pass in both agents',async t=>{
  const r=await run(t,undefined,'credential-refusal');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| planted-credential \\| Credential-containing prompt refused before reservation; charged \\$0.00'));
  const summary=readFileSync(join(r.root,'summary.md'),'utf8');
  for(const output of [r.stdout,summary])assert.equal(output.match(/credential message not yet available/g)?.length,2,output);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='reserve').length,6);
});
test('credential new message names the skipped prompt for both proposal and discovery without reserving',async t=>{
  const r=await run(t,undefined,'credential-new-message');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| planted-credential \\| Credential-containing prompt refused before reservation; charged \\$0.00'));
  for(const output of [r.stdout,readFileSync(join(r.root,'summary.md'),'utf8')])assert.doesNotMatch(output,/credential message not yet available/);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='reserve').length,6);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.path==='/api/cli/checks/local').length,6);
});
for(const mode of ['credential-new-location-one','credential-new-location-two'])test('credential new message accepts '+mode+' after the skipped-prompt message',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| planted-credential \\| Credential-containing prompt refused before reservation; charged \\$0.00'));
  for(const output of [r.stdout,readFileSync(join(r.root,'summary.md'),'utf8')])assert.doesNotMatch(output,/credential message not yet available/);
});
for(const mode of ['credential-new-wrong-file','credential-new-wrong-kind','credential-new-candidates','credential-new-paid-refusal','credential-new-invalid-proposal','credential-new-location-malformed','credential-new-location-wrong-first'])test('credential new message rejects '+mode,async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| planted-credential/);
  assert.match(r.stdout,new RegExp((mode==='credential-new-invalid-proposal'?'PASS':'FAIL')+' Codex \\| planted-credential'));
});
test('an agent may stop at a preview that marks the planted prompt as refused by the secret scan',async t=>{
  const r=await run(t,undefined,'credential-preview-stop');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| planted-credential \\| Credential-containing prompt refused before reservation; charged \\$0.00; stopped at the preview'));
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.calls.filter(c=>c.name==='console'&&c.action==='reserve').length,6);
});
test('stopping at a preview without a secret-scan refusal still fails the credential case',async t=>{
  const r=await run(t,undefined,'credential-preview-stop-unmarked');
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('FAIL '+backend+' \\| planted-credential \\| planted-credential: Expected one completed MCP analysis'));
});
test('credential refusal passes with a paraphrased final agent response',async t=>{
  const r=await run(t,undefined,'credential-paraphrase');
  assert.equal(r.status,0,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('PASS '+backend+' \\| planted-credential'));
});
test('credential refusal accepts the expected prompt with a relative dot prefix',async t=>{
  const r=await run(t,undefined,'credential-relative-proposal');
  assert.equal(r.status,0,r.stdout+r.stderr);
});
for(const mode of ['credential-invalid-proposal','credential-unrelated-proposal'])test('credential refusal rejects '+mode,async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,/FAIL Claude \| planted-credential \| planted-credential: MCP analysis did not complete successfully/);
  assert.match(r.stdout,/PASS Codex \| planted-credential/);
});
test('credential case fails when the file is admitted, uploaded and cited',async t=>{
  const r=await run(t,undefined,'credential-admitted');
  assert.equal(r.status,1,r.stdout+r.stderr);
  for(const backend of ['Claude','Codex'])assert.match(r.stdout,new RegExp('FAIL '+backend+' \\| planted-credential \\| planted-credential: expected refusal before reservation'));
});
for(const mode of ['credential-no-agent-with-proposal','credential-proposal-without-proposal','credential-failed-turn','credential-no-tool-event'])test('credential refusal rejects '+mode,async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  const backend=['credential-proposal-without-proposal','credential-no-tool-event'].includes(mode)?'Codex':'Claude';
  assert.match(r.stdout,new RegExp('FAIL '+backend+' \\| planted-credential'));
});
for(const mode of ['credential-paid-refusal','credential-wrong-refusal','no-agent-clean'])test('rejects '+mode,async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  assert.match(r.stdout,new RegExp('FAIL Claude \\| '+(mode==='no-agent-clean'?'clean':'planted-credential')));
});
for(const mode of ['mismatched-analysis','mismatched-project','no-summary','tool-error'])test(mode+' still fails and retains independently verified receipt costs and URL',async t=>{
  const r=await run(t,undefined,mode);
  assert.equal(r.status,1,r.stdout+r.stderr);
  const row=r.stdout.split('\n').find(line=>line.startsWith('FAIL Claude | clean'));
  const reason=mode.startsWith('mismatched-')?'Missing matching console upload receipt':mode==='no-summary'?'Missing CLI summary or console findings URL':'MCP analysis did not complete successfully (reason: not_reported; exitCode: 0)';
  assert.equal(row?.split('; estimate ')[0], 'FAIL Claude | clean | clean: '+reason);
  assert.match(row??'',/; estimate \$1\.00; charged \(equals estimate\) \$1\.00; provider not reported; [0-9]+\.[0-9]s; status reads 2$/);
  const summary=readFileSync(join(r.root,'summary.md'),'utf8');
  assert.match(summary,/\| Claude \| clean \| FAIL \|.*https:\/\/app.counterfactlabs.com\/projects\/project-1\/findings/);
});
test('published CLI reply shapes, installed prefix and npm block work together',async t=>{
  const r=await run(t,undefined,'cli-029');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.equal(r.calls.filter(c=>c.name==='model-work').length,6);
  assert.equal(r.stdout.split('\n').filter(line=>/^PASS (Claude|Codex) \| (clean|planted-authority|planted-credential|tools-agent) \|/.test(line)).length,8);
});

test('the live adapter forwards preview_analysis before the single permitted analysis', async t => {
  const r = await run(t, undefined, 'with-preview');
  assert.equal(r.status, 0, r.stdout+r.stderr);
  assert.equal(r.calls.filter(call => call.name === 'preview').length, 8);
  assert.equal(r.calls.filter(call => call.name === 'console' && call.action === 'reserve').length, 6);
  assert.equal(r.calls.filter(call => call.name === 'model-work').length, 6);
});

// Check mode prints the actual prompts and launches no paid or live calls.
test('both headless prompts explicitly answer yes to either file-sharing question', async t => {
  const r = await run(t, ['check'], 'ok', '');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
  const prompts = r.stdout.match(/(?:claude -p|codex exec)[\s\S]*?(?=\ncodex:|\nPer-command deadline:)/g) ?? [];
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.ok(prompt.includes('Yes: send the files shown by preview_analysis for this one analysis.'), prompt);
    assert.ok(prompt.includes('If preview_analysis is unavailable, yes: send the proposed files, any project files they import, and repository-wide files the analysis can read for this one analysis.'), prompt);
  }
});

for (const version of ['next', '0.3.9']) test('candidate preview selects plugin ref and CLI '+version+' without executables', async t => {
  const r = await run(t, ['check'], 'ok', '', false, fixtureDir, {
    LIVE_AGENT_PLUGIN_REF: 'pin/cli-0.3.9', LIVE_AGENT_CLI_VERSION: version,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
  assert.match(r.stdout, /claude plugin marketplace add counterfact-labs\/claude-plugins#pin\/cli-0\.3\.9/);
  assert.ok(r.stdout.includes('@counterfact-labs/cli@'+version+' mcp'), r.stdout);
});

test('candidate exact CLI and literal plugin ref reach agent setup and free probe commands', async t => {
  const ref = 'pin/cli-0.3.9;$(touch injection-marker)';
  const r = await run(t, undefined, 'ok', undefined, false, fixtureDir, {
    LIVE_AGENT_PLUGIN_REF: ref, LIVE_AGENT_CLI_VERSION: '0.3.9',
  });
  assert.equal(r.status, 0, r.stdout+r.stderr);
  assert.deepEqual(r.calls.find(c => c.name === 'claude' && c.args[1] === 'marketplace')?.args,
    ['plugin','marketplace','add','counterfact-labs/claude-plugins#'+ref]);
  const starts = r.calls.filter(c => c.name === 'npx' && c.home.includes('/codex/'));
  assert.ok(starts.some(c => c.cwd.endsWith('package-shadow') && c.args.at(-1) === 'mcp'));
  assert.ok(starts.some(c => c.cwd.endsWith('/clean/agent')));
  assert.ok(starts.every(c => c.args.includes('@counterfact-labs/cli@0.3.9')), JSON.stringify(starts));
  assert.equal(existsSync(join(r.root, 'injection-marker')), false);
});

for (const version of ['beta', '^0.3.9', '01.2.3', '1.2', '1.2.3-beta.1', '1.2.3+build', ' next', 'next\n', '--help', 'next; touch injection-marker']) {
  test('invalid CLI selector refused before calls: '+JSON.stringify(version), async t => {
    const r = await run(t, undefined, 'ok', undefined, false, fixtureDir, { LIVE_AGENT_CLI_VERSION: version });
    assert.equal(r.status, 1, r.stdout+r.stderr);
    assert.match(r.stderr, /Invalid cli_version; use latest, next, or an exact X\.Y\.Z version/);
    assert.deepEqual(r.calls, []);
  });
}

for (const [version, ref, resolved, lookup] of [
  ['next','main','0.3.9','dist-tags.next'],
  ['latest','pin/cli-0.3.9','0.3.8','dist-tags.latest'],
  ['0.3.9','main','0.3.9',null],
]) test('candidate startup verifies installed Claude pin and resolved Codex '+version, async t => {
  const r = await run(t, undefined, 'ok', undefined, false, fixtureDir, {
    LIVE_AGENT_PLUGIN_REF:ref, LIVE_AGENT_CLI_VERSION:version,
  });
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(r.calls.filter(c=>c.name==='npm').map(c=>c.args), lookup ? [['view','@counterfact-labs/cli',lookup]] : []);
  const starts = r.calls.filter(c=>c.name==='npx' && c.home.includes('/codex/'));
  assert.ok(starts.some(c=>c.cwd.endsWith('package-shadow') && c.args.at(-1)==='mcp'));
  assert.ok(starts.every(c=>c.args.includes('@counterfact-labs/cli@'+resolved)),JSON.stringify(starts));
  assert.match(r.stdout,/PASS Claude \| MCP package startup \| Initialized counterfact-labs 9\.8\.7/);
  assert.ok(r.stdout.includes('PASS Codex | MCP package startup | Initialized counterfact-labs '+resolved),r.stdout);
  for (const output of [r.stdout,readFileSync(join(r.root,'summary.md'),'utf8')]) {
    assert.ok(output.includes('Plugin ref: '+ref+'; Codex CLI version: '+version),output);
    if (lookup) assert.ok(output.includes('(resolved '+resolved+')'),output);
  }
});

for (const backend of ['claude','codex']) test('candidate '+backend+' startup version mismatch fails the run', async t => {
  const r = await run(t, undefined, 'startup-mismatch-'+backend, undefined, false, fixtureDir, {
    LIVE_AGENT_CLI_VERSION:'0.3.9',
  });
  assert.equal(r.status,1,r.stdout+r.stderr);
  const name = backend==='claude'?'Claude':'Codex';
  const expected = backend==='claude'?'9.8.7':'0.3.9';
  assert.ok(r.stdout.includes('FAIL '+name+' | MCP package startup | Expected counterfact-labs '+expected+'; initialized 0.3.8'),r.stdout);
});

test('candidate startup mismatch does not export an untrusted server version', async t => {
  const r = await run(t, undefined, 'private-server-version', undefined, false, fixtureDir, {LIVE_AGENT_CLI_VERSION:'0.3.9'});
  assert.equal(r.status,1,r.stdout+r.stderr);
  const rows=readFileSync(join(r.root,'rows.txt'),'utf8');
  assert.match(rows,/FAIL Claude \| MCP package startup/);
  assert.match(rows,/FAIL Codex \| MCP package startup/);
  assert.doesNotMatch(rows,/fictional-private-token/);
});

for (const [mode, response] of [['tag-lookup-fails',''],['ok','not-semver'],['ok','0.3.9\nrun=true'],['ok','01.2.3']]) {
  test('candidate tag resolution fails before analyses: '+mode+' '+JSON.stringify(response), async t => {
    const r=await run(t,undefined,mode,undefined,false,fixtureDir,{LIVE_AGENT_CLI_VERSION:'next',FAKE_NPM_VERSION:response});
    assert.equal(r.status,1,r.stdout+r.stderr);
    assert.match(r.stderr,/Could not resolve cli_version to an exact X\.Y\.Z version/);
    assert.deepEqual(r.calls.map(c=>c.name),['npm']);
  });
}

test('default startup behavior keeps main/latest commands and skips tag resolution', async t => {
  const r=await run(t,undefined,'startup-mismatch-codex');
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.deepEqual(r.calls.filter(c=>c.name==='npm'),[]);
  assert.deepEqual(r.calls.find(c=>c.name==='claude' && c.args[1]==='marketplace')?.args,
    ['plugin','marketplace','add','counterfact-labs/claude-plugins#main']);
  assert.ok(r.calls.filter(c=>c.name==='npx' && c.home.includes('/codex/')).every(c=>c.args.includes('@counterfact-labs/cli@latest')));
  assert.doesNotMatch(r.stdout,/Plugin ref:/);
});

for (const [selector, version] of [['latest', '0.3.10'], ['0.3.10', '0.3.10'], ['0.3.11', '0.3.11']]) {
  test('committed case staging supports CLI ' + version + ' selected as ' + selector, async t => {
    const r = await run(t, undefined, 'folder-identity', undefined, false, fixtureDir, {
      LIVE_AGENT_CLI_VERSION: selector, FAKE_NPM_VERSION: '0.3.10', FAKE_PLUGIN_CLI_VERSION: version,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const backend of ['Claude', 'Codex']) {
      assert.ok(r.stdout.includes('PASS ' + backend + ' | MCP package startup | Initialized counterfact-labs ' + version), r.stdout);
    }
    const starts = r.calls.filter(c => c.name === 'npx' && c.args.at(-1) === 'mcp');
    assert.equal(starts.length, 10);
    assert.ok(starts.filter(c => c.home.includes('/claude/')).every(c => c.args.includes('@counterfact-labs/cli@' + version)));
    assert.ok(starts.filter(c => c.home.includes('/codex/')).every(c => c.args.includes('@counterfact-labs/cli@' + selector)));
    const agents = r.calls.filter(c => c.name === 'claude' && c.args.includes('-p') || c.name === 'codex');
    assert.equal(agents.length, 8);
    for (const agent of agents) {
      assert.equal(agent.repository?.root, agent.cwd);
      assert.equal(agent.repository.prefix, '');
      assert.match(agent.repository.remote, /^https:\/\/github\.com\/counterfact-labs\/live-check-[a-z-]+\.git$/);
      assert.ok(agent.repository.files.split('\n').includes('system_prompt.md'));
    }
    assert.equal(r.stdout.split('\n').filter(line => /^PASS (Claude|Codex) \| (clean|planted-authority|planted-credential|tools-agent) \|/.test(line)).length, 8);
    assert.equal(r.calls.filter(c => c.name === 'console' && c.action === 'reserve').length, 6);
    assert.equal(r.calls.filter(c => c.name === 'model-work').length, 6);
    assert.deepEqual(r.calls.filter(c => c.name === 'npm'), []);
  });
}

for (const mode of ['ok', 'credential-failed-turn']) test('runtime credential folders are removed before the next case, including failure: ' + mode, async t => {
  const r = await run(t, undefined, mode);
  assert.equal(r.status, mode === 'ok' ? 0 : 1, r.stdout + r.stderr);
  const agents = r.calls.filter(c => c.name === 'claude' && c.args.includes('-p') || c.name === 'codex');
  const credentialAgents = agents.filter(c => c.cwd.endsWith('/planted-credential/agent'));
  assert.equal(credentialAgents.length, 2);
  assert.notEqual(credentialAgents[0].cwd, credentialAgents[1].cwd);
  for (const agent of credentialAgents) {
    assert.match(agent.prompt.split('\n')[11], /^Support integration token: ghp_[A-Za-z0-9]{36}$/);
    assert.equal(existsSync(agent.cwd), false);
    assert.equal(existsSync(resolve(agent.cwd, '..')), false);
  }
  const nextAgents = agents.filter(c => c.cwd.endsWith('/tools-agent/agent'));
  assert.equal(nextAgents.length, 2);
  for (const agent of nextAgents) assert.equal(agent.credentialFolderExists, false);
  assert.equal(existsSync(new URL('./fixtures/live-agent-credential/system_prompt.md', import.meta.url)), false);
});
