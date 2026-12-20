// Public reason contracts from counterfact-local contract/cli-refusals.ts,
// CLI 0.3.2+, including the folder-identity codes in CLI 0.3.11.
// Syntax alone is unsafe: a token can be an identifier.
// Unknown future codes stay unavailable until reviewed; never fall back to text.
const reasons = new Set([
  'beta_daily_limit', 'beta_capacity_used',
  'folder_too_large', 'low_balance', 'local_checks_paused', 'cli_update_required',
  'release_unavailable', 'plan_over_limit', 'invalid_plan', 'invalid_body',
  'body_too_large', 'free_cap_reached', 'org_spend_limit', 'not_reserved',
  'reservation_expired', 'stale_quote', 'max_dollars_exceeded', 'outside_project',
  'launch_folder_unavailable', 'folder_unavailable', 'local_read_failed',
  'local_git_failed', 'repeat_too_soon', 'console_unavailable', 'unavailable',
  'invalid_configuration', 'invalid_request', 'unauthorized', 'not_allowed',
  'not_found', 'rate_limited', 'reservation_closed', 'reservation_closing',
  'delivery_incomplete', 'check_conflict', 'invalid_email', 'wrong_code', 'expired',
  'too_many_attempts', 'email_unavailable', 'request_failed', 'invalid_response',
  'browser_sign_in_pending', 'cancelled', 'console_unreachable',
  'invalid_console_url', 'relay_unreachable', 'results_not_saved',
  'results_saved_report_failed', 'results_pending', 'results_discarded',
  'folder_busy', 'completion_settings_mismatch',
  'choose_agent', 'no_agent', 'choose_scope', 'relay_closed', 'relay_local_closed',
  'relay_frame_too_large', 'model_answer_invalid', 'relay_protocol_invalid',
  'reservation', 'leak_refused', 'results_kept', 'preview_unreadable',
  'preview_outdated', 'cli_version_too_old',
  'project_identity_required', 'project_identity_not_eligible', 'project_identity_claimed',
]);
const reasonCode = value => reasons.has(value) ? value : 'not_reported';
// Public result kinds from counterfact-local contracts/agent-choice.ts.
const kinds = new Set(['choose_agent', 'no_agent', 'choose_scope']);
const explanation = code => code === 'release_unavailable'
  ? '; Production release refuses this CLI/plugin (release_unavailable)'
  : code === 'low_balance' ? '; Live-test account balance is too low; top it up'
  : code === 'beta_daily_limit' ? '; Beta daily limit reached for the live-check account'
  : code === 'beta_capacity_used' ? '; Beta capacity used up; analyses resume at midnight Pacific' : '';

export function mcpFailureMessage(structured) {
  const exitCode = Number.isSafeInteger(structured?.exitCode) ? structured.exitCode : 'not_reported';
  const code = reasonCode(structured?.reason);
  const kind = structured?.kind === undefined ? '' : `; kind: ${kinds.has(structured.kind) ? structured.kind : 'not_reported'}`;
  return `MCP analysis did not complete successfully (reason: ${code}; exitCode: ${exitCode}${kind})${explanation(code)}`;
}

const stages = new Map([
  ['/api/cli/checks', 'checks'], ['/api/cli/checks/mode', 'checks/mode'],
  ['/api/cli/checks/local', 'checks/local'], ['/api/cli/relay-reservations', 'relay-reservations'],
  ['/api/cli/balance', 'balance'], ['/api/cli/fix-requests', 'fix-requests'],
]);
const actions = new Set(['create', 'reserve', 'status', 'heartbeat', 'fail', 'complete']);
export function consoleRefusal(path, action, { status, value }) {
  if (status < 300) return undefined;
  // Stage labels are constants; arbitrary paths, query strings and IDs stay private.
  const stage = stages.get(path) ?? 'console';
  const operation = path === '/api/cli/relay-reservations' && actions.has(action) ? '/' + action : '';
  const code = reasonCode(value?.code);
  return `console refusal: ${code} (HTTP ${status}; ${stage}${operation})${explanation(code)}`;
}
