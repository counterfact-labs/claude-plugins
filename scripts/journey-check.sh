#!/usr/bin/env bash
# Nightly journey on production with real GitHub (internal operations; see .github/workflows/journey-check.yml).
# One person's path through the product, in the order Lane D of the Dec 24 audit ran it by hand:
# CLI analysis, finding by number, the plugin's MCP server reading the same finding, `ci setup` opening the
# setup pull request, merging it, `/counterfact` on a pull request, the daily check, and a second pull request
# compared against main. Every surface signs in as the live check account (COUNTERFACT_LIVE_TEST_KEY), so
# finding ids must resolve across all of them. Each step prints its seconds; a failure names its step.
# Needs GH_TOKEN (write access to JOURNEY_REPO only) and COUNTERFACT_LIVE_TEST_KEY. Never prints either.
set -Eeuo pipefail
shopt -s inherit_errexit
set +x

REPO=${JOURNEY_REPO:-counterfact-labs/journey-check}
AGENT=agents/add-and-fix
CONSOLE=https://app.counterfactlabs.com
PLUGIN_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}
CLONE=
RESET=0

# Subshells only pass the failure up; the main shell names the step once, then puts the test repository
# back to its seed so its own daily schedule spends nothing while the job is failing.
on_error() { (( BASH_SUBSHELL )) && exit 1
  trap - ERR
  echo "| $CURRENT | FAIL | $((SECONDS - STARTED)) |" >> "$SUMMARY"; echo "::error title=Journey check failed::$CURRENT failed (line $1)"
  if (( RESET )); then reset_repo >/dev/null 2>&1 || echo '::warning::Could not reset the test repository after the failure'; fi
  exit 1; }
step() { CURRENT=$1; STARTED=$SECONDS; echo "::group::$1"; "${@:2}"; echo "::endgroup::"; echo "$1: $((SECONDS - STARTED)) s"; echo "| $1 | PASS | $((SECONDS - STARTED)) |" >> "$SUMMARY"; }
fail() { echo "$*" >&2; return 1; }

versions() {
  PIN=$(jq -r '.mcpServers.counterfact.args[] | select(startswith("@counterfact-labs/cli@"))' "$PLUGIN_ROOT/.mcp.json")
  npm install --prefix "$WORK/cli" --no-audit --no-fund --logs-max=0 "$PIN" >/dev/null
  CLI=("$(command -v node)" "$WORK/cli/node_modules/@counterfact-labs/cli/dist/cli/main.js")
  local latest; latest=$(npm view @counterfact-labs/cli version)
  echo "Plugin pin $PIN; CLI $("${CLI[@]}" --version); npm latest $latest"
  echo "| versions | plugin pin $PIN, npm latest $latest | |" >> "$SUMMARY"
}

# Main back to the seed tag, every other branch and open pull request gone, no saved token.
reset_repo() {
  rm -rf "$CLONE"; git clone -q "https://github.com/$REPO.git" "$CLONE"
  local number branch
  for number in $(gh pr list -R "$REPO" --state open --json number -q '.[].number'); do gh pr close "$number" -R "$REPO" >/dev/null; done
  git -C "$CLONE" push -q --force origin "$(git -C "$CLONE" rev-parse 'seed^{commit}'):refs/heads/main"
  for branch in $(git -C "$CLONE" ls-remote --heads origin | sed 's|.*refs/heads/||' | grep -vx main || true); do
    git -C "$CLONE" push -q origin --delete "$branch"
  done
  gh secret delete COUNTERFACT_TOKEN -R "$REPO" 2>/dev/null || true
  git -C "$CLONE" fetch -q origin && git -C "$CLONE" reset -q --hard origin/main
  RESET=1
}

cli_analysis() {
  # Free during the Personal beta. The cap stops the journey before any CI check if analyses become priced.
  (cd "$CLONE" && timeout 900 "${CLI[@]}" analyze "$AGENT" --json --max-dollars 1 > "$WORK/cli.json")
  jq -e '.status == "done" and (.findings | length) > 0' "$WORK/cli.json" >/dev/null || fail "CLI analysis: $(jq -c '{status, error}' "$WORK/cli.json")"
  CLI_PROJECT=$(jq -r '.detailsUrl' "$WORK/cli.json" | sed -n 's|^.*/projects/\([0-9a-f-]\{36\}\)/findings$|\1|p')
  [[ -n "$CLI_PROJECT" ]] || fail 'CLI analysis has no project in its Full results link'
  CLI_ID=$(jq -r '.findings[0].id' "$WORK/cli.json"); CLI_TITLE=$(jq -r '.findings[0].title' "$WORK/cli.json")
  echo "CLI project $CLI_PROJECT, $(jq '.findings | length' "$WORK/cli.json") findings"
}

# The first line of `finding` is "F-n <title>"; it reads the console's record of the finding.
# $1 is the folder to run in; the CLI's own message goes into the failure when the command fails.
finding_line() {
  local dir=$1; shift
  (cd "$dir" && timeout 60 "${CLI[@]}" finding "$@" > "$WORK/finding.txt" 2>&1) || { fail "finding $* in ${dir#"$CLONE"/}: $(head -c 400 "$WORK/finding.txt")"; return 1; }
  head -1 "$WORK/finding.txt"
}

cli_finding() {
  local by_id by_number
  by_id=$(finding_line "$CLONE" "$CLI_ID")
  CLI_NUMBER=$(grep -oE '^F-[0-9]+' <<<"$by_id") || fail "finding $CLI_ID shows no F-number: $by_id"
  [[ "${by_id#"$CLI_NUMBER "}" == "$CLI_TITLE" ]] || fail "finding by id shows another title: $by_id"
  # E2E-1: the number the CLI just printed opens in the folder it analyzed.
  by_number=$(finding_line "$CLONE/$AGENT" "$CLI_NUMBER")
  [[ "$by_number" == "$by_id" ]] || fail "finding $CLI_NUMBER in the analyzed folder shows: $by_number"
}

# The plugin's MCP command from .mcp.json as a JSON array, with the plugin root replaced by $1.
mcp_command() { jq -c --arg root "$1" '.mcpServers.counterfact | [.command] + [.args[] | split("${CLAUDE_PLUGIN_ROOT}") | join($root)]' "$PLUGIN_ROOT/.mcp.json"; }

# The plugin's own MCP command, in a fresh session started in the analyzed repository.
plugin_mcp() {
  local command; mkdir -p "$WORK/plugin"; command=$(mcp_command "$WORK/plugin")
  (cd "$CLONE" && MCP_COMMAND=$command NUMBER=$CLI_NUMBER PROJECT=$CLI_PROJECT TITLE=$CLI_TITLE timeout 300 node --input-type=module -e '
    import { spawn } from "node:child_process";
    import { createInterface } from "node:readline";
    const [command, ...args] = JSON.parse(process.env.MCP_COMMAND);
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
    const waiting = new Map(); let next = 1;
    child.on("exit", code => { console.error("The MCP server exited with " + code); process.exit(1); });
    createInterface({ input: child.stdout }).on("line", line => { const m = JSON.parse(line); waiting.get(m.id)?.(m); });
    const call = (method, params) => new Promise(resolve => { const id = next++; waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
    const text = m => (m.result?.content ?? []).filter(c => c.type === "text").map(c => c.text).join("\n");
    const failures = [];
    await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "journey-check", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const tools = (await call("tools/list", {})).result.tools.map(t => t.name);
    if (!tools.includes("get_finding")) failures.push("tools/list has no get_finding: " + tools.join(", "));
    // E2E-2: in a fresh session, a number resolves to the project saved for this folder or asks for one, never to another project.
    const bare = text(await call("tools/call", { name: "get_finding", arguments: { id: process.env.NUMBER } }));
    if (!bare.includes(process.env.TITLE) && !/projectId/.test(bare)) failures.push("get_finding " + process.env.NUMBER + " returned another finding: " + bare.split("\n")[0]);
    const scoped = text(await call("tools/call", { name: "get_finding", arguments: { id: process.env.NUMBER, projectId: process.env.PROJECT } }));
    if (!scoped.includes(process.env.TITLE)) failures.push("get_finding with projectId: " + scoped.split("\n")[0]);
    child.kill();
    if (failures.length) { console.error(failures.join("\n")); process.exit(1); }
    console.log("MCP get_finding matches the CLI: " + process.env.NUMBER);
    process.exit(0);')
}

setup_pr() {
  # The setup a person runs: identity-token workflow, pull request opened by the CLI through gh.
  (cd "$CLONE" && timeout 300 "${CLI[@]}" ci setup --json > "$WORK/setup.json")
  jq -e '.status == "done"' "$WORK/setup.json" >/dev/null || fail "ci setup: $(jq -c '.error' "$WORK/setup.json")"
  SETUP_PR=$(gh pr list -R "$REPO" --state open --json number,files -q '[.[] | select([.files[].path] | index("counterfact.yml") and index(".github/workflows/counterfact.yml"))][0].number')
  [[ "$SETUP_PR" =~ ^[0-9]+$ ]] || fail 'No open setup pull request with counterfact.yml and the workflow on GitHub'
  echo "Setup pull request #$SETUP_PR"
  # The identity-token flow bills the account that holds counterfact-labs (E2E-6, open). The older token
  # flow on the same pull request bills the live check account, so every surface below is one account.
  local branch; branch=$(gh pr view "$SETUP_PR" -R "$REPO" --json headRefName -q .headRefName)
  git -C "$CLONE" fetch -q origin "$branch" && git -C "$CLONE" checkout -q -B "$branch" FETCH_HEAD
  (cd "$CLONE" && timeout 300 "${CLI[@]}" ci setup --secret --force --json > "$WORK/secret.json")
  jq -e '.status == "done" and .secret == "COUNTERFACT_TOKEN"' "$WORK/secret.json" >/dev/null || fail "ci setup --secret: $(jq -c '.error' "$WORK/secret.json")"
  git -C "$CLONE" commit -qam 'Use the CI token flow for the journey check' && git -C "$CLONE" push -q origin "HEAD:$branch"
}

merge() { # GitHub can still be computing mergeability right after a push.
  local n; for n in 1 2 3 4 5 6; do gh pr merge "$1" -R "$REPO" --squash >/dev/null 2>&1 && break; sleep 10; done
  [[ $(gh pr view "$1" -R "$REPO" --json state -q .state) == MERGED ]] || fail "#$1 did not merge"; }

open_pr() { # branch, title, edit command; sets PR
  git -C "$CLONE" fetch -q origin main && git -C "$CLONE" checkout -q -B "$1" origin/main
  (cd "$CLONE" && eval "$3") && git -C "$CLONE" commit -qam "$2" && git -C "$CLONE" push -q -f origin "$1"
  PR=$(gh pr create -R "$REPO" --head "$1" --base main --title "$2" --body 'Journey check pull request.')
  PR=${PR##*/}; [[ "$PR" =~ ^[0-9]+$ ]] || fail "No pull request for $1"
}

# Waits for the Counterfact workflow run an event started after $2 (ISO time), prints its id.
wait_run() { # event, since
  local id='' n
  for n in $(seq 1 30); do
    id=$(gh run list -R "$REPO" --workflow counterfact.yml --event "$1" --limit 10 --json databaseId,createdAt \
      -q "[.[] | select(.createdAt >= \"$2\")] | sort_by(.createdAt) | .[0].databaseId // empty")
    [[ -n "$id" ]] && break; sleep 10
  done
  [[ -n "$id" ]] || fail "No $1 run of counterfact.yml started"
  timeout 1500 gh run watch "$id" -R "$REPO" --exit-status --interval 15 >/dev/null || fail "Run $id did not succeed: https://github.com/$REPO/actions/runs/$id"
  echo "$id"
}

# `/counterfact` on a pull request; leaves the run log in $WORK/<pr>.log and the reply in $WORK/<pr>.reply.
pr_check() {
  local pr=$1 since started=$SECONDS run
  since=$(gh api "repos/$REPO/issues/$pr/comments" -f body=/counterfact -q .created_at)
  run=$(wait_run issue_comment "$since")
  gh api "repos/$REPO/issues/$pr/comments" --paginate -q '.[] | select(.user.type == "Bot" and (.body | startswith("<!-- counterfact-action -->"))) | .body' > "$WORK/$pr.reply"
  [[ -s "$WORK/$pr.reply" ]] || fail "No Counterfact reply on #$pr after run $run"
  gh run view "$run" -R "$REPO" --log > "$WORK/$pr.log"
  echo "#$pr: run $run, reply after $((SECONDS - started)) s"
}

# Finding ids the CLI prints in a CI log, as "<id> (High) <title> <file>:<line>. Fix: ...".
ci_ids() { { grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12} \((Critical|High|Medium|Low)\) ' "$1" || true; } | cut -d' ' -f1 | sort -u; }
# Finding titles in the Action's reply, one per "**High** · <title>\" line, without Markdown escapes.
reply_titles() { sed -n 's/^\*\*\(Critical\|High\|Medium\|Low\)\*\* · \(.*\)\\$/\2/p' "$1" | sed 's/\\\(.\)/\1/g'; }

# Names, counts, and ids agree: every id the CI log prints opens with the CLI's account (E2E-6), under the
# title the reply shows; and for a first check, the reply lists every finding the log does.
agree() { # pr, compare-counts
  local pr=$1 id title ids reply_titles
  ids=$(ci_ids "$WORK/$pr.log"); reply_titles=$(reply_titles "$WORK/$pr.reply")
  : > "$WORK/$pr.titles"
  for id in $ids; do
    title=$(finding_line "$CLONE" "$id") || fail "CI finding $id does not open with the live check account"
    sed -E 's/^F-[0-9]+ //' <<<"$title" >> "$WORK/$pr.titles"
  done
  while IFS= read -r title; do
    [[ -z "$title" ]] || grep -qxF -- "$title" "$WORK/$pr.titles" || fail "#$pr reply shows a finding the CI log and console do not: $title"
  done <<<"$reply_titles"
  if [[ "$2" == counts ]]; then
    [[ $(grep -c . <<<"$reply_titles" || true) == $(grep -c . <<<"$ids" || true) ]] || fail "#$pr reply lists $(grep -c . <<<"$reply_titles") findings; the CI log lists $(grep -c . <<<"$ids")"
  fi
  echo "#$pr: $(grep -c . <<<"$ids" || true) findings agree across the CI log, reply, and console"
}

first_check() { pr_check "$FIX_PR"; agree "$FIX_PR" counts; }

daily_check() {
  local since run; since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  gh workflow run counterfact.yml -R "$REPO" --ref main
  run=$(wait_run workflow_dispatch "$since")
  gh run view "$run" -R "$REPO" --log > "$WORK/daily.log"
  grep -qF 'Counterfact recorded a check of add-and-fix on main.' "$WORK/daily.log" || fail "Daily run $run did not record main"
}

second_check() {
  pr_check "$REFUND_PR"
  ! grep -qF 'has no recorded Counterfact check' "$WORK/$REFUND_PR.reply" || fail "#$REFUND_PR was not compared with the recorded main"
  agree "$REFUND_PR" no-counts
}

main() {
  : "${GH_TOKEN:?GH_TOKEN is required}" "${COUNTERFACT_LIVE_TEST_KEY:?COUNTERFACT_LIVE_TEST_KEY is required}"
  WORK=$(mktemp -d); chmod 700 "$WORK"; CLONE=$WORK/repo
  CURRENT=setup; STARTED=$SECONDS
  printf '| step | result | seconds |\n|---|---|---|\n' >> "$SUMMARY"
  trap 'on_error $LINENO' ERR
  trap 'rm -rf "$WORK"' EXIT
  # A home of its own: the CLI, the MCP server, gh, and git read nothing from the runner's user.
  export HOME=$WORK/home; unset XDG_CONFIG_HOME COUNTERFACT_TOKEN
  mkdir -p "$HOME/.config/counterfact-labs"
  (umask 077; jq -n --arg baseUrl "$CONSOLE" '{baseUrl: $baseUrl, token: env.COUNTERFACT_LIVE_TEST_KEY}' > "$HOME/.config/counterfact-labs/credentials")
  unset COUNTERFACT_LIVE_TEST_KEY
  git config --global user.name 'Counterfact journey check'; git config --global user.email journey-check@example.invalid
  gh auth setup-git >/dev/null

  step versions versions
  step reset reset_repo
  step 'CLI analysis' cli_analysis
  step 'CLI finding by number' cli_finding
  step 'plugin MCP get_finding' plugin_mcp
  step 'setup pull request' setup_pr
  step 'merge setup pull request' merge "$SETUP_PR"
  step 'open the fix pull request' open_pr journey-fix 'Extend the return window to 45 days' "sed -i 's/within 30 days/within 45 days/' $AGENT/system_prompt.md"
  FIX_PR=$PR
  step 'first /counterfact check' first_check
  step 'merge the fix' merge "$FIX_PR"
  step 'daily check' daily_check
  step 'open the second pull request' open_pr journey-refunds 'Promise refunds in 2 business days' "printf '\nTell customers refunds post within 2 business days of the return being scanned.\n' >> $AGENT/system_prompt.md"
  REFUND_PR=$PR
  step 'second /counterfact check' second_check
  # Leave main without the workflow, so the test repository's own daily schedule spends nothing.
  step cleanup reset_repo
  echo "Journey passed: 4 analyses (1 CLI, 3 CI), projects CLI $CLI_PROJECT; https://github.com/$REPO/pulls?q=is%3Apr"
}

# Tests source this file for its parsing functions; only a direct run starts the journey.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
