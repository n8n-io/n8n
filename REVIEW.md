# Review rules

DevHub's review agent reads the `REVIEW.md` files of this repository. For a changed file, every `REVIEW.md` from the root down to the directory of the file applies. The nearest one wins.

A `REVIEW.md` holds only what a reviewer needs: what to flag, and what to leave alone.

## Unit test reliability

Applies to changed unit tests and shared test helpers. Report the failing scenario,
not a style preference. Do not repeat lint findings.

- Flag an assertion that depends on elapsed real time, an unfinished action, or a
  repeated interaction inside `waitFor`. Explain which event can race the assertion.
- Flag random fixture values only if a collision, date or sort order can change the
  result. Prefer explicit values or a deterministic shared factory.
- Flag a real network request, database, server or full theme build in a unit test.
  Do not flag a mock, an integration test or a dedicated build test.
- Flag a longer timeout or an added retry that hides a failure without explaining
  its cause. If a helper causes the same failure in several tests, point to the helper.

## UI review

Applies to: changed `.vue`, `.scss` and `.css` files. Skip this rule when the pull request changes none.

Use the skill in `.agents/skills/ui-review/SKILL.md`. Read it and every file in `.agents/skills/ui-review/references/` before you start.

- Report each finding that breaks a rule of a reference, and quote that rule.
- A finding with a score of 80 or more is Important.
- A finding with a score from 50 to 79 is a Nit. The skill tells you to leave those out. For a review, this file wins.
- Leave out a finding with a score below 50.
- Do not use the report format of the skill, and do not put the score into the finding.

## Policy enforcement

Applies to: `packages/cli/src/policy/`, `packages/cli/src/modules/type-availability-policies/`, `packages/cli/src/modules/policy-infrastructure/`, `packages/modules/execution-limits/backend/`, and any new path that saves, publishes, starts, imports, transfers, admits or decrypts a workflow or credential. This is a root-level rule because a new path matching that description can appear anywhere in the codebase, not only in the directories listed.

- A new path that saves, publishes, transfers or imports a workflow or credential without calling `PolicyEnforcementService`'s own gate (`enforceWorkflowSave`, `enforceWorkflowPublish`, `enforceWorkflowTransfer`, `enforceCredentialSave`, `enforceCredentialTransfer`, `enforceContentImport` in `policy-enforcement.service.ts`) — none of these four actions has a shared choke point, so each call site must gate itself; the advisory `evaluate*` twin never clears it, so calling only that does not count. The seal lint rules (`no-unsealed-*-entity-write`) already cover the save path's write. Do not flag a path that goes through a helper or method that already calls the gate, such as `enforceWorkflowPublishPolicy`, `WorkflowService.update` or `WorkflowService.activateWorkflow` — but `WorkflowService.transferAll` and `OwnershipTransferService.transferAllResources` gate nothing themselves, so every caller of either must call `enforceTransferPolicy` itself.
- A new way to start or admit a workflow execution, or to decrypt a credential, that bypasses the shared gate every normal path already goes through: `PolicyLifecycleHandler` (`workflowExecuteBefore`, calls `enforceWorkflowStart`), `admitExecution` (`enforceExecutionAdmission`, called from `WorkflowPreExecute`), and `CredentialsHelper.getDecrypted` / `CredentialsService.decryptForUse` (both call `enforceCredentialDecrypt`). Do not flag a path that already runs or decrypts through one of these — only one that does so some other way, such as a standalone executor.
- A new policy check that denies outside `PolicyDecisionService`, so it writes no audit line and fires no `n8n.audit.policy.decision.blocked` event
- A PR that touches any Applies-to path above, `packages/modules/type-availability-policies/frontend/`, `packages/modules/execution-limits/frontend/`, `packages/cli/src/public-api/v1/controllers/execution-limit*.ts`, or `packages/cli/src/metrics/prometheus/execution-limits-metrics.service.ts`: list these G&O docs as possibly needing an update (the agent does not edit them):
  - Policy Infrastructure - Engineering docs: https://app.notion.com/p/3d55b6e0c94f80a1acfedc8db01f5085
  - Node & credential type policies: https://app.notion.com/p/3ea5b6e0c94f81b08ae3c9a13f4aa239

## Picker restricted state

Applies to: node and credential pickers in `packages/frontend/editor-ui`, and the shared restricted-state components in `packages/modules/type-availability-policies/frontend/` and `packages/modules/execution-limits/frontend/`.

- A new picker or type list that skips the restricted-state UX (sort restricted rows last via `sinkRestrictedNodesLast` in `nodeCreator.utils.ts`, show `RestrictedNodePopover`) that `NodeItem.vue`/`CredentialsSelect.vue` already use — table in `packages/modules/type-availability-policies/frontend/README.md`

Do NOT flag a type `useTypeAvailability` reports as unrestricted, or a surface that both sorts restricted rows last and shows `RestrictedNodePopover`/`RestrictedMenuItemMarker`.
