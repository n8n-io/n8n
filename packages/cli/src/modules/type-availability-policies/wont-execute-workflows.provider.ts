import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { CredentialsEntity, WorkflowIdsQuery } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { createEventLoopYielder } from '@n8n/utils/promise/create-event-loop-yielder';
import { singleFlight } from '@n8n/utils/promise/single-flight';
import { CredentialDataError } from 'n8n-core';
import { isCredentialDataEmpty } from 'n8n-workflow';

import { CredentialsService } from '@/credentials/credentials.service';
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

	/**
	 * Not cached: a credential that gets data must leave the list on the next request. A request
	 * that arrives while a check runs shares that check, so it can still see the old result. Only
	 * the credentials that running versions use are decrypted, not every credential of the instance.
	 * Decrypting runs on the main thread, so a large instance yields to other requests.
	 */
	private readonly credentialNeedsSetupWorkflowIds = singleFlight(
		async (): Promise<WorkflowIdsQuery | null> => {
			const credentials = await this.restrictedWorkflowRepository.findRunningCredentials({});
			const yieldToOtherWork = createEventLoopYielder();
			const empty: string[] = [];
			for (const credential of credentials) {
				await yieldToOtherWork();
				if (await this.hasNoData(credential)) empty.push(credential.id);
			}

			return empty.length > 0
				? this.restrictedWorkflowRepository.credentialNeedsSetupWorkflowIdsQuery(empty, {})
				: null;
		},
	);

	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly licenseState: LicenseState,
		private readonly restrictedWorkflowRepository: RestrictedWorkflowRepository,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly credentialsService: CredentialsService,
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
			// A deleted or empty credential stops a run whether a policy is enforced or not, so these
			// causes skip the policy gate. The module itself still loads only with its license.
			case 'missingCredential':
				return this.restrictedWorkflowRepository.missingCredentialWorkflowIdsQuery({});
			case 'credentialNeedsSetup':
				return await this.credentialNeedsSetupWorkflowIds();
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

	/**
	 * Unreadable or malformed data counts as empty, as the credentials list shows it. The error is
	 * not reported here, because the list would report it again on every request.
	 */
	private async hasNoData(credential: CredentialsEntity): Promise<boolean> {
		try {
			const data = await this.credentialsService.decryptOrFail(credential);
			return !isRecord(data) || isCredentialDataEmpty(data);
		} catch (error) {
			if (error instanceof CredentialDataError) return true;
			throw error;
		}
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
