# Policy enforcement

Applies to: `packages/cli/src/policy/`, `packages/cli/src/modules/type-availability-policies/`, `packages/cli/src/modules/policy-infrastructure/`, `packages/modules/execution-limits/backend/`, and any new path that publishes, starts, imports, transfers, admits or decrypts a workflow or credential.

- A new path matching the actions above that does not call `PolicyEnforcementService`'s matching `enforce*` gate (`enforceWorkflowSave`, `enforceWorkflowPublish`, `enforceExecutionAdmission`, `enforceWorkflowStart`, `enforceWorkflowTransfer`, `enforceCredentialSave`, `enforceCredentialTransfer`, `enforceCredentialDecrypt`, `enforceContentImport` in `policy-enforcement.service.ts`); the advisory `evaluate*` twin never clears it, so calling only that does not count — the seal lint rules (`no-unsealed-*-entity-write`) already cover the save path's write
- A new policy check that denies outside `PolicyDecisionService`, so it writes no audit line and fires no `n8n.audit.policy.decision.blocked` event
- A PR that touches any Applies-to path above, or `packages/cli/src/public-api/v1/controllers/execution-limit*.ts` or `packages/cli/src/metrics/prometheus/execution-limits-metrics.service.ts`: list these G&O docs as possibly needing an update (the agent does not edit them):
  - Policy Infrastructure - Engineering docs: https://app.notion.com/p/3d55b6e0c94f80a1acfedc8db01f5085
  - Node & credential type policies: https://app.notion.com/p/3ea5b6e0c94f81b08ae3c9a13f4aa239
