import type { WorkflowExecutionBlockCause } from '@n8n/api-types';
import type { BaseTextKey } from '@n8n/i18n';

export const EXECUTION_BLOCK_CAUSE_COPY: Record<
	WorkflowExecutionBlockCause,
	{ label: BaseTextKey; reason: BaseTextKey; fix: BaseTextKey }
> = {
	restrictedNode: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.restrictedNode',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.restrictedNode',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.restrictedNode',
	},
	restrictedCredential: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.restrictedCredential',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.restrictedCredential',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.restrictedCredential',
	},
	missingCredential: {
		label: 'typeAvailabilityPolicies.wontExecute.cause.missingCredential',
		reason: 'typeAvailabilityPolicies.wontExecute.reason.missingCredential',
		fix: 'typeAvailabilityPolicies.wontExecute.fix.missingCredential',
	},
};
