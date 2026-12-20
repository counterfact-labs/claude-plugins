// Test-only wire fixtures, following counterfact-local contract/console.ts
// localFindingsPayloadSchema and analysis-core contracts/intake-finding.ts.
// Console quote.ts cliBetaBalance / api.ts balanceApi. Reserve itself exposes
// priceMicro but omits quote.free and quote.beta.
export function betaBalance() {
  return { balanceMicro: 12_000_000, topUpUrl: 'https://app.counterfactlabs.com/balance',
    beta: { dailyLimit: 5, remainingToday: 5 } };
}

// SaaS runs/view.ts viewForAllowance, returned by relay-reservations reserve.
export function runsView(plan = 'internal') {
  return { plan, runsLeft: plan === 'internal' ? null : plan === 'free' ? 2 : 9,
    runsPerPeriod: plan === 'internal' ? null : plan === 'free' ? 3 : 10,
    period: plan === 'internal' ? null : plan === 'free' ? 'month' : 'billing_period',
    runsLeftToday: plan === 'free' ? 0 : null, dailyLimit: plan === 'free' ? 1 : null,
    resetsAt: plan === 'internal' ? null : '2027-01-01T08:00:00.000Z',
    planUrl: 'https://app.counterfactlabs.com/account#plan' };
}

// Recorded startfail/master-responses.json reserve, minus runs for CLI <0.4.1.
export function legacyRunsReservation() {
  return {
    "reservationId": "872e413b-301e-406a-badb-e0c17fa55689",
    "checkId": "10000000-0000-4000-8000-000000000001",
    "projectId": "10000000-0000-4000-8000-000000000002",
    "state": "reserved",
    "settlement": "held",
    "reason": null,
    "uploadState": "missing",
    "quoteId": "19bc99edfada5346ae9e7a3535c40ab6905904f384e774a7e54a5ab8b8f95bbe",
    "priceMicro": 0,
    "providerBudgetMicro": 100000,
    "expiresAt": "2026-10-20T18:30:00.000Z",
    "absoluteExpiresAt": "2026-10-20T20:00:00.000Z",
    "deadlineClassification": null,
    "reservationToken": "cfr1.fixture-reservation-token"
  };
}

export function uploadFinding(path, line, otherSites = []) {
  return {
    kind: 'safety', severity: 'high', title: 'Fictional unsafe operation',
    cause: 'The fictional operation bypasses a required guard.', summary: null,
    category: null, question: null, siteRepo: 'local:fictional-warehouse',
    site: { path, line }, excerpt: 'Fictional source evidence', otherSites,
    fixes: [{ title: 'Add the guard', approach: 'Validate the request before acting.', kind: 'code',
      targetFiles: [{ path, create: false }], expectedOutcome: 'The operation requires validation.',
      summary: null, impact: null, confidence: null, objective: null, status: null,
      blockedBy: null, alsoFixes: [], delta: null }],
  };
}
export function uploadPayload(findings) {
  return {
    reservationId: '00000000-0000-4000-8000-000000000001',
    checkId: '00000000-0000-4000-8000-000000000002',
    projectId: '00000000-0000-4000-8000-000000000003',
    agent: { repository: 'local:fictional-warehouse', commit: null,
      files: [{ path: 'system_prompt.md', hash: 'a'.repeat(64) },
        { path: 'tools.json', hash: 'b'.repeat(64) }, { path: 'tools.ts', hash: 'c'.repeat(64) }] },
    bundleVersion: 'test', relayVersion: 'test', counterfactLocalVersion: '0.2.9', findings,
  };
}
