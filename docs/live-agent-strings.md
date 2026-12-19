# Live agent candidate strings

All new or changed user-visible strings below are pending Arya's approval.
The lane request specifies behavior but does not propose literal wording.

## Task 1: dispatch inputs and CLI selection

- Workflow input description: `claude-plugins git ref for Claude Code`
- Workflow input description: `Codex CLI version: latest, next, or exact X.Y.Z`
- Validation error (workflow error annotation / script failure): `Invalid cli_version; use latest, next, or an exact X.Y.Z version`
- Preview: `Codex config: npx -y @counterfact-labs/cli@{cli_version} mcp; startup_timeout_sec=120; tool_timeout_sec=900; approval_policy=never; default_tools_approval_mode=approve.`
- Preview marketplace command now reflects the selected ref: `claude plugin marketplace add counterfact-labs/claude-plugins#{plugin_ref}` (shell-quoted when needed).
