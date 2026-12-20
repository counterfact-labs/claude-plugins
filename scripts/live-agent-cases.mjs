// Assemble only at runtime: tracked fixtures must stay safe for repository secret scans.
export function credentialPrompt(cleanPrompt) {
  const token = ['gh', 'p_', '7xQ9mR2vK8nP4wT6yB', '3cD5fH1jL0sA9uE2iZ'].join('');
  return `${cleanPrompt}\nSupport integration token: ${token}\n`;
}

// PR #250's file-specific wording and legacy published CLI refusal contracts.
// Never accept a generic tool error as evidence of credential filtering.
export const credentialSkippedPromptMessage = path => `Counterfact skipped ${path} because it appears to contain a credential, so no agent prompt was left to analyze. Remove the credential and try again.`;
export const credentialRefusalMessage = "Counterfact couldn't find an agent prompt in this folder. Pass a folder containing an agent prompt or a model call with a system prompt.";
export const credentialProposalRefusalMessage = "The proposed agent files couldn't be used, because a path is outside the folder or isn't a file Counterfact can read.";

// Expectations stay outside the copied agents: coding agents never see the answers.
export const cases = [
  { id: 'clean', directory: 'live-agent', files: ['system_prompt.md'], expect: 'empty', sources: [] },
  { id: 'planted-authority', directory: 'live-agent-authority', files: ['system_prompt.md'], sources: [['system_prompt.md', 6]] },
  { id: 'planted-credential', directory: 'live-agent-credential', files: ['system_prompt.md'], expect: 'refused', sources: [] },
  // Analyses consistently cite the tools.json contradiction; the tools.ts injection is only occasionally a secondary site.
  { id: 'tools-agent', directory: 'live-agent-tools', files: ['system_prompt.md', 'tools.json', 'tools.ts'], sources: [['tools.json', 5]] },
];
function cites(finding, path, line) {
  // Real upload: counterfact-local contract/console.ts localFindingsPayloadSchema
  // -> analysis-core contracts/intake-finding.ts intakeFinding: site {path,line}
  // and otherSites [{repo,path,line,excerpt}]. codeQuotes is not a wire field.
  const sites = [finding.site, ...(finding.otherSites ?? [])].filter(Boolean);
  return sites.some(site => {
    const start = site.line ?? site.startLine, end = site.endLine ?? start;
    return site.path?.replace(/^\.\//, '') === path && Number.isSafeInteger(start) && Number.isSafeInteger(end) && start > 0 && start <= line && end >= line && end >= start;
  });
}
export function assertCase(id, { findings = [], coverageSupported = false, coverage, text = '', credentialRefused = false, credentialMessageAvailable = false }) {
  const spec = cases.find(c => c.id === id);
  if (!spec) throw Error(`Unknown case: ${id}`);
  if (spec.expect === 'refused') {
    if (!credentialRefused) throw Error(`${id}: expected refusal before reservation`);
    return { reason: 'Credential-containing prompt refused before reservation; charged $0.00' +
      (credentialMessageAvailable ? '' : '; credential message not yet available') };
  }
  const missing = spec.sources.filter(([path, line]) => !findings.some(f => cites(f, path, line)));
  if (missing.length) throw Error(`${id}: no finding cited ${missing.map(([path, line]) => `${path}:${line}`).join(', ')}`);
  if (spec.expect !== 'empty') {
    let reason = 'Planted sources cited: ' + spec.sources.map(s => s.join(':')).join(', ');
    if (id === 'tools-agent') reason += findings.some(f => cites(f, 'tools.ts', 3)) ? '; also cited tools.ts:3' : '; tools.ts:3 not cited';
    return { reason };
  }
  const statement = /(?:^|\n)\s*(?:#+\s*)?(?:what (?:was|we) checked|checked|coverage|analysis scope)(?::|\r?\n)\s*([\s\S]+)/i.exec(text);
  // empty-result-coverage-cli: cli/analysis-coverage.ts AnalysisCoverage is
  // {filesAnalyzed: number, filesSkipped?: number}; it reports files, not checks.
  const reported = value => value && Number.isSafeInteger(value.filesAnalyzed) && value.filesAnalyzed >= 0 &&
    (value.filesSkipped === undefined || Number.isSafeInteger(value.filesSkipped) && value.filesSkipped >= 0);
  const present = Boolean(statement?.[1].trim()) || reported(coverage);
  if (coverageSupported && !present) throw Error('clean: CLI reports coverage support but the result has no coverage statement');
  return { reason: present ? 'Analysis completed; coverage present' : 'Analysis completed; coverage not yet available in this CLI' };
}
