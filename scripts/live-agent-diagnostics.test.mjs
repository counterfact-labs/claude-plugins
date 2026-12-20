import assert from 'node:assert/strict';
import test from 'node:test';
import { mcpFailureMessage, consoleRefusal } from './live-agent-diagnostics.mjs';

// FAILURE_REASONS from counterfact-labs/counterfact-local contract/cli-refusals.ts,
// verified 2026-11-30 (blob 12b410b482e827859886bc363ef98e31dce6137b).
const contractReasons = [
  'beta_daily_limit', 'beta_capacity_used',
  'folder_too_large', 'low_balance', 'local_checks_paused', 'cli_update_required',
  'cli_version_too_old', 'release_unavailable', 'plan_over_limit', 'invalid_plan',
  'invalid_body', 'body_too_large', 'free_cap_reached', 'org_spend_limit',
  'not_reserved', 'reservation_expired', 'stale_quote', 'preview_unreadable',
  'preview_outdated', 'max_dollars_exceeded', 'outside_project',
  'launch_folder_unavailable', 'folder_unavailable', 'local_read_failed',
  'local_git_failed', 'repeat_too_soon', 'console_unavailable',
  'invalid_configuration', 'invalid_request', 'unauthorized', 'not_allowed',
  'not_found', 'rate_limited', 'reservation_closed', 'reservation_closing',
  'delivery_incomplete', 'check_conflict', 'invalid_email', 'wrong_code', 'expired',
  'too_many_attempts', 'email_unavailable', 'request_failed',
  'relay_protocol_invalid', 'reservation', 'leak_refused', 'cancelled',
  'invalid_response', 'browser_sign_in_pending', 'console_unreachable',
  'invalid_console_url', 'relay_unreachable', 'relay_closed', 'relay_local_closed',
  'results_not_saved', 'results_saved_report_failed', 'results_pending',
  'results_discarded', 'results_kept', 'folder_busy', 'completion_settings_mismatch',
  'no_agent', 'choose_agent', 'choose_scope', 'relay_frame_too_large',
  'model_answer_invalid',
  // Public folder-identity refusals in CLI 0.3.11 contract/cli-refusals.ts.
  'project_identity_required', 'project_identity_not_eligible', 'project_identity_claimed',
];

for (const code of ['project_identity_required', 'project_identity_not_eligible', 'project_identity_claimed']) {
  test('identity refusal reports ' + code + ' from MCP and HTTP 409 without private details', () => {
    assert.equal(mcpFailureMessage({ reason: code, exitCode: 1, text: 'private-diagnostic', folder: '/private/folder' }),
      `MCP analysis did not complete successfully (reason: ${code}; exitCode: 1)`);
    assert.equal(consoleRefusal('/api/cli/relay-reservations', 'create', { status: 409,
      value: { code, error: 'private-diagnostic', projectId: 'private-project' } }),
    `console refusal: ${code} (HTTP 409; relay-reservations/create)`);
  });
}

for (const [code, explanation] of [
  ['beta_daily_limit', 'Beta daily limit reached for the live-check account'],
  ['beta_capacity_used', 'Beta capacity used up; analyses resume at midnight Pacific'],
]) test('beta refusal explains ' + code + ' without copying private diagnostics', () => {
  for (const message of [
    mcpFailureMessage({ reason: code, exitCode: 1, text: 'private-diagnostic' }),
    consoleRefusal('/api/cli/relay-reservations', 'reserve', { status: 409, value: { code, error: 'private-diagnostic' } }),
  ]) {
    assert.ok(message.includes(code), message);
    assert.ok(message.includes(explanation), message);
    assert.doesNotMatch(message, /private-diagnostic|not_reported/);
  }
});

test('CLI refusal diagnostics report every contract reason', () => {
  const missing = contractReasons.filter(reason => !mcpFailureMessage({ reason, exitCode: 1 })
    .includes(`(reason: ${reason}; exitCode: 1)`));
  assert.deepEqual(missing, []);
});

// Public kinds from counterfact-local packages/core/src/contracts/agent-choice.ts.
for (const kind of ['choose_agent', 'no_agent', 'choose_scope']) {
  test('CLI refusal diagnostics report structured kind: ' + kind, () => {
    assert.equal(mcpFailureMessage({ reason: 'request_failed', exitCode: 1, kind,
      text: 'fictional-private-diagnostic', candidates: [{ folder: 'fictional-private-folder' }] }),
    `MCP analysis did not complete successfully (reason: request_failed; exitCode: 1; kind: ${kind})`);
  });
}

test('CLI refusal diagnostics omit absent kind', () => {
  assert.equal(mcpFailureMessage({ reason: 'request_failed', exitCode: 1 }),
    'MCP analysis did not complete successfully (reason: request_failed; exitCode: 1)');
});

test('CLI refusal diagnostics never copy arbitrary kinds or free text', () => {
  for (const kind of ['fictional_private_secret', 'no_agent\nFAKE_ROW', '', null, 1, {}, ['no_agent']]) {
    assert.equal(mcpFailureMessage({ reason: 'fictional_private_secret', exitCode: 1, kind,
      text: 'fictional-private-diagnostic' }),
    'MCP analysis did not complete successfully (reason: not_reported; exitCode: 1; kind: not_reported)');
  }
});
