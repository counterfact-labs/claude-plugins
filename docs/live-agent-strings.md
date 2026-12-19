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

## Task 3: release procedure documentation

New maintainer-facing text in `docs/live-agent-release.md`, pending approval:

- Title: `Live check release procedure`
- `Before promoting a CLI from npm next to latest and before merging its plugin pin PR, run the live check from the pin branch:`
- Dispatch command (provided in the lane request): `gh workflow run live-agent-check.yml --ref <pin-branch> -f plugin_ref=<pin-branch> -f cli_version=next`
- `plugin_ref selects Claude Code's marketplace ref. cli_version selects Codex's CLI and free probe; it accepts latest, next, or an exact X.Y.Z version. The defaults are main and latest.`
- `A candidate run uses either non-default input. Its report names both selections and the resolved Codex version. The MCP startup rows must match the installed Claude plugin's CLI pin and Codex's resolved version. Require a passing run before promotion or merge.`
- `Candidate runs preserve the hourly poll's remembered identities and cache, and leave the live-check alert issue alone. The post-promotion run on main remains eligible. Scheduled, release, and default manual runs retain the existing poll and recheck behavior.`
