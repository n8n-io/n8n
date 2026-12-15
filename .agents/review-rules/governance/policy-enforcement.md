# Policy enforcement

Applies to: `packages/cli/src/policy/`, `packages/cli/src/modules/type-availability-policies/`, `packages/cli/src/modules/policy-infrastructure/`, `packages/modules/execution-limits/backend/`, and any new path that publishes, starts, imports, transfers, admits or decrypts a workflow or credential.

- A publish, start, import, transfer, admission or decrypt path for a workflow or credential that does not call `PolicyEnforcementService`'s matching `enforce*`/`evaluate*` (9 points in `policy-enforcement.service.ts`, including `executionAdmission` before a run starts) — the seal lint rules already cover the save path's write
- A new policy check that denies outside `PolicyDecisionService`, so it writes no audit line and fires no `n8n.audit.policy.decision.blocked` event
- A PR that touches any Applies-to path above, or `packages/cli/src/public-api/v1/controllers/execution-limit*.ts` or `packages/cli/src/metrics/prometheus/execution-limits-metrics.service.ts`, without noting that these G&O docs may need an update (the agent does not edit them):
  - Policy Infrastructure - Engineering docs: https://app.notion.com/p/3d55b6e0c94f80a1acfedc8db01f5085
  - Node & credential type policies: https://app.notion.com/p/3ea5b6e0c94f81b08ae3c9a13f4aa239
