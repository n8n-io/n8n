import { LicenseState } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { PolicyViolation } from '@n8n/decorators';
import { Service } from '@n8n/di';

import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';

import { TypeAvailabilityPolicyService } from './type-availability-policy.service';
import { toTypeViolation, type TypeViolationSubject } from './type-violation';

/**
 * The types that the workflow save refuses, so that discovery hides exactly those. Node and
 * credential discovery share it, so the two cannot disagree on when the save enforces a policy.
 */
@Service()
export class SaveTypeRestrictions {
	constructor(
		private readonly service: TypeAvailabilityPolicyService,
		private readonly licenseState: LicenseState,
		private readonly policyEnforcementService: PolicyEnforcementService,
	) {}

	/** The denied types of `kind` in the project, each with the violation that `checkId` reports on save. */
	async read(
		kind: string,
		checkId: string,
		subject: TypeViolationSubject,
		projectId: string | null,
		names: readonly string[],
	): Promise<ReadonlyMap<string, PolicyViolation>> {
		if (
			!this.licenseState.isLicensed(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES) ||
			!this.policyEnforcementService.hasChecksFor('workflowSave')
		)
			return new Map();

		const { verdicts } = await this.service.evaluateComposedTypesFor(kind, projectId, names);
		return new Map(
			verdicts
				.filter((verdict) => verdict.action === 'deny')
				.map((verdict) => [verdict.name, toTypeViolation(checkId, subject, verdict, projectId)]),
		);
	}
}
