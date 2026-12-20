# Live-check run reservation strings

Pending Arya's approval. These are the new or changed harness strings for the
liveruns lane. Existing legacy price, beta, credential and protocol messages
remain in use.

| Use | Proposed text |
| --- | --- |
| Internal allowance in result rows | `internal plan; no run limit` |
| Limited allowance in result rows | `<plan> plan; runs used <used>; runs left <left> of <limit>` |
| Legacy run-based console result without counts | `run-based console; run counts not sent to this CLI; provider <cost>; <duration>s` |
| Provider cost after a run allowance without a dollar charge | `; provider <cost>; <duration>s` |
| Invalid run metadata | `Analysis reservation runs is missing or invalid` |
| Unsettled run upload | `Missing run-based settlement (expected charged)` |
| Safely released run-based cap probe | `SKIP: run-based reservation; over-cap refusal not applicable` |
| Unsafe run-based cap probe | `Run-based over-cap probe did not safely release its hold without model work` |
| Preview: run reservation gate | `A run-based reservation must be held and include a valid plan and run allowance. Without a price, rely on the held run allowance and report the plan and available run counts.` |
| Preview: dollar gate | `Any returned priceMicro must be a nonnegative safe integer and fit both dollar caps; otherwise release the hold before model work.` |
| Preview: legacy runs and settlement | `Legacy zero-price reservations without runs, beta or free metadata are run-based console replies; run counts are not sent to CLIs below 0.4.1. Run-based and beta uploads must settle as charged.` |
| Preview: free probes | `Free probes every run: sign-in status, installed MCP startup inside package @counterfact-labs/cli, supported over-cap refusal (skip after release for run-based or beta reservations without a dollar charge), /setup and README links.` |
| Preview: report | `Print one-screen PASS/FAIL rows with duration, plan and run counts or estimated/charged Counterfact amount or free (beta), and provider cost if reported; fail the process if either agent fails.` |

`<plan>` is validated as `free`, `paid` or `internal`. Internal uses the separate
no-limit text. Counts are nonnegative safe integers from the reservation;
`used` is `runsPerPeriod - runsLeft` and includes the current held run. Internal
has null counts and does not display an invented count. Provider costs use the
existing validated dollar amount or `not reported`. A positive customer price
still adds the existing estimate and charge text and is checked against both
dollar caps.

Example: `internal plan; no run limit; provider $0.15; 3.2s`.

For CLI versions below 0.4.1, the console withholds `runs` and the legacy
`beta`/`free` markers while accounting for runs server-side. A held reservation
with `priceMicro: 0` and none of those fields uses the legacy run-based row.
No plan or counts are invented, and no beta balance lookup is required.
Example: `run-based console; run counts not sent to this CLI; provider $0.04; 3.2s`.
Uploads still require `settlement: charged`, and failure cleanup must release
any remaining hold. Nonzero legacy prices retain their estimate, charge and
both dollar-cap checks. Explicit beta metadata retains its validation.

The allowance describes the reserve response, not a fresh account lookup after
completion. No dollar amount is inferred from a provider budget or run count.
