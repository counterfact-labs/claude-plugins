# Counterfact for Claude Code

Requires Node.js 22 or later.

1. Sign in (free, no card): `npx -y @counterfact-labs/cli login`. You can skip this; `/counterfact` asks the first time.

2. Install:

   ```sh
   claude plugin marketplace add counterfact-labs/claude-plugins
   claude plugin install counterfact@counterfact-labs
   ```

   If `/counterfact` doesn't show up yet, run `/reload-plugins` (or restart Claude Code).

3. Allow once, so auto mode doesn't stop analyses: in Claude Code run `/permissions`, choose Allow, and add `mcp__plugin_counterfact_counterfact__analyze_agent` and `mcp__plugin_counterfact_counterfact__analysis_status`. The status tool is read-only. An analysis may send the agent files you choose, the project files they import, and repository-wide files the analysis can read. Ignored files, credential files, and test files that contain credentials are skipped, and if any other file contains a credential, the analysis stops before sending anything and uses no run. `/counterfact` offers to do this for you the first time.

   If you use Claude Code's sandbox, allow relay.counterfactlabs.com and app.counterfactlabs.com when Claude Code asks, or add both to the sandbox's allowed domains.

4. Run: `/counterfact:counterfact ./support-agent`, or ask Claude to analyze your agent.

The plugin uses `https://app.counterfactlabs.com` by default. Run the login command again after moving from the old address; saved sign-in belongs to the server address.

When you ask for an analysis, Claude runs it. The Free plan includes 3 runs a month, at most 1 a day. You can upgrade to 10 runs a month for $10 or 30 runs a month for $20. Claude tells you the estimated finish time and keeps working on your other requests while the analysis runs. It checks progress when you ask and after the estimated time. After results, Claude shows the full-results link and every finding, then offers to fix the most serious finding, preferring ones that affect the agent's users. It uses the finding's explanation, quoted lines, and suggested fixes. After edits, it suggests an analysis and waits for you to ask for it.

The plugin starts `npx -y --prefix="${CLAUDE_PLUGIN_ROOT}" @counterfact-labs/cli@0.4.15 mcp` on your computer (an exact version, updated when the plugin adopts a new CLI release). Analyses run in the background in your current Claude Code session. Closing the session stops an unfinished analysis, which may still use a run. If it stops, ask Claude to run it again when you're ready. Results appear on the project's findings page at the link Claude shows. The plugin version also advances for skill changes without changing the CLI pin, so `claude plugin update counterfact@counterfact-labs` picks up those releases.

## Add the check to CI

Ask Claude to "add Counterfact to CI", or run the command below to open a pull request adding the Counterfact GitHub check. No Counterfact account, token, or sign-in is needed. To find the agents, setup sends the repository's files, encrypted so that Counterfact cannot read them, to Counterfact's analysis server; it starts no analysis and uses no run.

```text
/counterfact:setup-ci
```

## Codex

Sign in to Counterfact with `npx -y @counterfact-labs/cli login` before first use.
Add these lines to `~/.codex/config.toml` to connect the Counterfact MCP server.

```toml
[mcp_servers.counterfact]
command = "npx"
args = ["-y", "@counterfact-labs/cli@0.4.15", "mcp"]
startup_timeout_sec = 120
tool_timeout_sec = 900
default_tools_approval_mode = "approve"
```

`default_tools_approval_mode = "approve"` lets Codex call Counterfact's tools, including `analyze_agent`, without asking each time.
Then ask Codex to analyze your agent.

The analysis runs on your computer. Model requests are encrypted so that Counterfact cannot read them, and sent through Counterfact's analysis server to Anthropic's Claude, which runs the analysis. Your sign-in token; your repository's remote address, branch and commit; the agent folder's name and path within the repository, and whether it has uncommitted changes; file names and sizes; and findings with code quotes are sent to the Counterfact web console.

Counterfact keeps the findings from each analysis until it or the workspace is deleted. See the [command-line package](https://www.npmjs.com/package/@counterfact-labs/cli) for commands and privacy details, and the [Counterfact setup page](https://counterfactlabs.com/setup) for Codex setup.

The file layout follows the [Claude Code plugin reference](https://code.claude.com/docs/en/plugins-reference) and [marketplace guide](https://code.claude.com/docs/en/plugin-marketplaces). Claude Code namespaces the command as `/counterfact:counterfact`.
