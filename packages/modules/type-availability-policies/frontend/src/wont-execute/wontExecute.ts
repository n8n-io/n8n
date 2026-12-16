import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';

import type { RestrictedTypeKind } from '../type-availability-policies.constants';

export const EXECUTION_BLOCK_CAUSE_COPY: Record<
	WorkflowExecutionBlockCause,
	{
		label: BaseTextKey;
		reason: BaseTextKey;
		fix: BaseTextKey;
		/** The policy kind that restricts the workflow. Null when no admin can lift the cause. */
		policyKind: RestrictedTypeKind | null;
	}
> = {
	restrictedNode: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.restrictedNode',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.restrictedNode',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.restrictedNode',
		policyKind: 'node',
	},
	restrictedCredential: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.restrictedCredential',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.restrictedCredential',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.restrictedCredential',
		policyKind: 'credential',
	},
	missingCredential: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.missingCredential',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.missingCredential',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.missingCredential',
		policyKind: null,
	},
	credentialNeedsSetup: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.credentialNeedsSetup',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.credentialNeedsSetup',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.credentialNeedsSetup',
		policyKind: null,
	},
};
