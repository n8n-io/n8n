import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { WorkflowIdsQuery } from '@n8n/db';
import { Service } from '@n8n/di';
import { singleFlight } from '@n8n/utils/promise/single-flight';

import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type {
	ExecutionBlockedWorkflowIds,
	ExecutionBlockedWorkflowsProvider,
} from '@n8n/backend-services';

import { CREDENTIAL_TYPES_KIND, NODE_TYPES_KIND } from './constants';
import type {
	RestrictedTypes,
	TypesInProjects,
} from './database/repositories/restricted-type-match';
import { RestrictedWorkflowRepository } from './database/repositories/restricted-workflow.repository';
import { unionWorkflowIdsQueries } from './database/repositories/union-workflow-ids-queries';
import {
	TypeAvailabilityPolicyService,
	type ComposedTypeVerdict,
} from './type-availability-policy.service';

const deniedNames = (verdicts: ComposedTypeVerdict[]) =>
	verdicts.filter((verdict) => verdict.action === 'deny').map((verdict) => verdict.name);

/** Finds the workflows that the "Won't execute" filter of the workflows list shows. */
@Service()
export class WontExecuteWorkflowsProvider implements ExecutionBlockedWorkflowsProvider {
	private readonly restrictedNodeWorkflowIds = this.policyCauseQuery(
		NODE_TYPES_KIND,
		async () => await this.restrictedWorkflowRepository.findRunningNodeTypes({}),
		(restricted) =>
			this.restrictedWorkflowRepository.restrictedNodeWorkflowIdsQuery(restricted, {}),
	);

	private readonly restrictedCredentialWorkflowIds = this.policyCauseQuery(
		CREDENTIAL_TYPES_KIND,
		async () => await this.restrictedWorkflowRepository.findRunningCredentialTypes({}),
		(restricted) =>
			this.restrictedWorkflowRepository.restrictedCredentialWorkflowIdsQuery(restricted, {}),
	);

	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly licenseState: LicenseState,
		private readonly restrictedWorkflowRepository: RestrictedWorkflowRepository,
		private readonly policyEnforcementService: PolicyEnforcementService,
	) {}

	async findExecutionBlockedWorkflowIds(
		causes: readonly WorkflowExecutionBlockCause[],
	): Promise<ExecutionBlockedWorkflowIds> {
		const queries = await Promise.all(causes.map(async (cause) => await this.queryFor(cause)));

		return {
			anyCause: unionWorkflowIdsQueries(queries.filter((query) => query !== null)),
			byCause: Object.fromEntries(causes.map((cause, i) => [cause, queries[i]])),
		};
	}

	private async queryFor(cause: WorkflowExecutionBlockCause): Promise<WorkflowIdsQuery | null> {
		switch (cause) {
			case 'restrictedNode':
				return await this.restrictedNodeWorkflowIds();
			case 'restrictedCredential':
				return await this.restrictedCredentialWorkflowIds();
			case 'missingCredential':
				// A deleted credential stops a run whether a policy is enforced or not, so this cause
				// skips the policy gate. The module itself still loads only with its license.
				return this.restrictedWorkflowRepository.missingCredentialWorkflowIdsQuery({});
		}
	}

	/**
	 * Builds the query of a policy cause: the types of `kind` that running workflows use, judged
	 * by each project's policy. Concurrent calls share one run.
	 */
	private policyCauseQuery(
		kind: string,
		findTypesInUse: () => Promise<string[]>,
		toQuery: (restricted: RestrictedTypes) => WorkflowIdsQuery,
	) {
		return singleFlight(async (): Promise<WorkflowIdsQuery | null> => {
			if (!this.isPolicyEnforced()) return null;

			const restricted = await this.findRestrictedTypes(kind, await findTypesInUse());

			return restricted && toQuery(restricted);
		});
	}

	/** The policy causes match only what enforcement blocks, so they follow its gate. */
	private isPolicyEnforced(): boolean {
		return (
			this.licenseState.isLicensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES) &&
			this.policyEnforcementService.hasChecksFor('workflowStart')
		);
	}

	private async findRestrictedTypes(
		kind: string,
		inUse: string[],
	): Promise<RestrictedTypes | null> {
		if (inUse.length === 0) return null;

		const { withoutProjectPolicy, byProject } =
			await this.service.evaluateComposedTypesForAllProjects(kind, inUse);

		const shared = deniedNames(withoutProjectPolicy);
		const sharedKey = shared.join('\n');
		const groups = new Map<string, TypesInProjects>();
		for (const { projectId, verdicts } of byProject) {
			const denied = deniedNames(verdicts);
			const key = denied.join('\n');
			if (key === sharedKey) continue;

			const group = groups.get(key) ?? { projectIds: [], types: denied };
			group.projectIds.push(projectId);
			groups.set(key, group);
		}
		if (shared.length === 0 && groups.size === 0) return null;

		return { shared, byProjects: [...groups.values()], typesInUse: inUse };
	}
}
