---
name: setup-ci
description: Use when asked to add Counterfact to CI or GitHub Actions, or to set up the Counterfact GitHub check.
argument-hint: [--commit | --no-pr]
---

When the user runs `/counterfact:setup-ci`, or asks to add Counterfact to CI or GitHub Actions, set up the check in the current repository. Use `$ARGUMENTS` and the user's request to choose the mode below.

If the user replies to a question with a question, answer it in plain words first, then ask again if still needed. If the reply isn't one of the options, respond to what they said. Never answer a question with only another question.

Use plain sentences, Oxford commas, and "account" for a Counterfact account. Do not use em dashes or intensifiers.

This flow needs no Counterfact account, token, or sign-in. Never ask for any of them or call the plugin's MCP sign-in tools. Use the shell for this setup command, even if the analysis skill is also loaded or the MCP server is unavailable. Do not start an analysis.

1. Check `git rev-parse --is-inside-work-tree` and `git remote -v` in the current folder. Confirm it is a Git repository with a GitHub remote. If it is not, say: "This folder is not a Git repository with a GitHub remote." Stop without running setup.
2. Before running setup, say once: "This command finds the agents in this repository and opens a pull request with counterfact.yml and .github/workflows/counterfact.yml. To find the agents, setup sends the repository's files, encrypted so that Counterfact cannot read them, to Counterfact's analysis server. It starts no analysis and uses no run." If the user asked to commit to the current branch, replace "opens a pull request with" with "commits two files to the current branch:". If they asked for files only, replace it with "writes two files:".
3. Run the plugin's launcher from the current folder:

   ```sh
   node "${CLAUDE_PLUGIN_ROOT}/scripts/setup-ci.mjs"
   ```

   It runs `npx -y --prefix=<plugin-root> @counterfact-labs/cli@<version> ci setup --json`, using the existing `cliPin` helper to read the exact CLI version from the plugin's `.mcp.json`. Keep that file as the single source of the CLI pin. Pass `--commit` to the launcher only if the user asked to commit to the current branch, including an explicit `--commit` argument. Pass `--no-pr` only if the user asked for files only, including an explicit `--no-pr` argument. Otherwise, pass no flags and let the CLI open the pull request. Let the CLI discover agents, write both files, and handle Git and GitHub operations.
4. Read the one JSON object on success. For a pull request, reply in one or two plain sentences with the returned PR link and: "After you merge it, the first check runs with the next daily check, or start it sooner from the repository's Actions tab." For `--commit`, report the committed paths and that the commit is on the current branch with no push. For `--no-pr`, report the written paths and show the git commands the CLI returns. Do not claim a pull request was opened when only paths were returned.
5. If setup refuses, relay the CLI's message as is and give one next step: commit or stash changes to the two files, install or authenticate `gh`, or resolve the existing branch, as the returned message directs. Stop without retrying, overwriting files, deleting a branch, or changing modes. If the pinned CLI does not support `ci setup`, relay its message and tell the user to update the plugin when it adopts the CLI release with setup support. Do not try an unpinned CLI.
