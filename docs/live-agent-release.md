# Live check release procedure

Before promoting a CLI from npm `next` to `latest` and before merging its plugin pin PR, run the live check from the pin branch:

```sh
gh workflow run live-agent-check.yml --ref <pin-branch> -f plugin_ref=<pin-branch> -f cli_version=next
```

`plugin_ref` selects Claude Code's marketplace ref. `cli_version` selects Codex's CLI and free probe; it accepts `latest`, `next`, or an exact `X.Y.Z` version. The defaults are `main` and `latest`.

A candidate run uses either non-default input. Its report names both selections and the resolved Codex version. The MCP startup rows must match the installed Claude plugin's CLI pin and Codex's resolved version. Require a passing run before promotion or merge.

Candidate runs preserve the hourly poll's remembered identities and cache, and leave the live-check alert issue alone. The post-promotion run on main remains eligible. Scheduled, release, and default manual runs retain the existing poll and recheck behavior.
