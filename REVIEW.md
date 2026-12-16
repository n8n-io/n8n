# Review rules

DevHub's review agent reads the `REVIEW.md` files of this repository. For a changed file, every `REVIEW.md` from the root down to the directory of the file applies. The nearest one wins.

A `REVIEW.md` holds only what a reviewer needs: what to flag, and what to leave alone.

## UI review

Applies to: changed `.vue`, `.scss` and `.css` files. Skip this rule when the pull request changes none.

Use the skill in `.agents/skills/ui-review/SKILL.md`. Read it and every file in `.agents/skills/ui-review/references/` before you start.

- Report each finding that breaks a rule of a reference, and quote that rule.
- A finding with a score of 80 or more is Important.
- A finding with a score from 50 to 79 is a Nit. The skill tells you to leave those out. For a review, this file wins.
- Leave out a finding with a score below 50.
- Do not use the report format of the skill, and do not put the score into the finding.

## Policy enforcement

Applies to: `packages/cli/src/policy/`, `packages/cli/src/modules/type-availability-policies/`, `packages/cli/src/modules/policy-infrastructure/`, `packages/modules/execution-limits/backend/`, and any new path that publishes, starts, imports, transfers, admits or decrypts a workflow or credential. This is a root-level rule because a new path matching that description can appear anywhere in the codebase, not only in the directories listed.

- A new path matching the actions above that does not call `PolicyEnforcementService`'s matching `enforce*` gate (`enforceWorkflowSave`, `enforceWorkflowPublish`, `enforceExecutionAdmission`, `enforceWorkflowStart`, `enforceWorkflowTransfer`, `enforceCredentialSave`, `enforceCredentialTransfer`, `enforceCredentialDecrypt`, `enforceContentImport` in `policy-enforcement.service.ts`); the advisory `evaluate*` twin never clears it, so calling only that does not count — the seal lint rules (`no-unsealed-*-entity-write`) already cover the save path's write
- A new policy check that denies outside `PolicyDecisionService`, so it writes no audit line and fires no `n8n.audit.policy.decision.blocked` event
- A PR that touches any Applies-to path above, or `packages/cli/src/public-api/v1/controllers/execution-limit*.ts` or `packages/cli/src/metrics/prometheus/execution-limits-metrics.service.ts`: list these G&O docs as possibly needing an update (the agent does not edit them):
  - Policy Infrastructure - Engineering docs: https://app.notion.com/p/3d55b6e0c94f80a1acfedc8db01f5085
  - Node & credential type policies: https://app.notion.com/p/3ea5b6e0c94f81b08ae3c9a13f4aa239
