import type { PolicyViolation } from '@n8n/api-types';
import { LicenseState } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import { Service } from '@n8n/di';

import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import type { RestrictedNodeTypesProvider } from '@n8n/backend-services';

import { NODE_TYPES_KIND } from './constants';
import { TypeAvailabilityPolicyService } from './type-availability-policy.service';
import { NODE_TYPE_CHECK_ID, NODE_TYPE_SUBJECT, toTypeViolation } from './type-violation';

@Service()
export class NodeTypePolicyRestrictedTypesProvider implements RestrictedNodeTypesProvider {
	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly licenseState: LicenseState,
		private readonly policyEnforcementService: PolicyEnforcementService,
	) {}

	async getNodeTypeRestrictions(
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, PolicyViolation>> {
		const restrictions = new Map<string, PolicyViolation>();
		if (
			!this.licenseState.isLicensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES) ||
			!this.policyEnforcementService.hasChecksFor('workflowSave')
		)
			return restrictions;

		const { verdicts } = await this.service.evaluateComposedTypesFor(
			NODE_TYPES_KIND,
			projectId,
			names,
		);
		for (const verdict of verdicts) {
			if (verdict.action === 'deny')
				restrictions.set(
					verdict.name,
					toTypeViolation(NODE_TYPE_CHECK_ID, NODE_TYPE_SUBJECT, verdict, projectId),
				);
		}
		return restrictions;
	}
}
