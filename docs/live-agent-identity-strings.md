# Live-check folder identity strings

Pending Arya's approval. The lane plan proposes these three refusal codes;
they use the existing diagnostic templates without new explanatory copy.

| Code | MCP failure template | Console refusal template |
| --- | --- | --- |
| `project_identity_required` | `MCP analysis did not complete successfully (reason: project_identity_required; exitCode: <exitCode>)` | `console refusal: project_identity_required (HTTP <status>; <stage>)` |
| `project_identity_not_eligible` | `MCP analysis did not complete successfully (reason: project_identity_not_eligible; exitCode: <exitCode>)` | `console refusal: project_identity_not_eligible (HTTP <status>; <stage>)` |
| `project_identity_claimed` | `MCP analysis did not complete successfully (reason: project_identity_claimed; exitCode: <exitCode>)` | `console refusal: project_identity_claimed (HTTP <status>; <stage>)` |

`<exitCode>` and `<status>` retain their existing validated numeric values.
`<stage>` retains the existing reviewed stage and optional reservation action,
such as `relay-reservations/create`. An MCP result with a structured kind retains
the existing optional `; kind: <kind>` field before the closing parenthesis.
Unknown reason codes and private response text remain redacted.

Fixture staging adds no user-facing prompt, preview, or success-message copy.
