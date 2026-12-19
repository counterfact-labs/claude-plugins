# Live agent candidate strings

All new or changed user-visible strings below are pending Arya's approval.
The lane request specifies behavior but does not propose literal wording.

## Task 1: dispatch inputs and CLI selection

- Workflow input description: `claude-plugins git ref for Claude Code`
- Workflow input description: `Codex CLI version: latest, next, or exact X.Y.Z`
- Validation error (workflow error annotation / script failure): `Invalid cli_version; use latest, next, or an exact X.Y.Z version`
- Preview: `Codex config: npx -y @counterfact-labs/cli@{cli_version} mcp; startup_timeout_sec=120; tool_timeout_sec=900; approval_policy=never; default_tools_approval_mode=approve.`
- Preview marketplace command now reflects the selected ref: `claude plugin marketplace add counterfact-labs/claude-plugins#{plugin_ref}` (shell-quoted when needed).

## Task 2: candidate version evidence

- Tag lookup failure: `Could not resolve cli_version to an exact X.Y.Z version`
- Candidate report case: `candidate`
- Candidate report reason: `Plugin ref: {plugin_ref}; Codex CLI version: {cli_version}` with ` (resolved {version})` appended for tags.
- Candidate startup mismatch: `Expected counterfact-labs {expected}; initialized {actual}`. An unrecognized actual version uses the existing `(version not reported)` placeholder.
