import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import type { WorkflowTriggerRegistrationRow } from '@n8n/db';
import type { LeaseKind, LeaseKey, LeaseSpec } from '@n8n/leases';

export const WORKFLOW_TRIGGER_LEASE_KIND = 'workflow-trigger';

export type WorkflowTriggerLeaseKey = LeaseKey<typeof WORKFLOW_TRIGGER_LEASE_KIND>;

export const workflowTriggerLeaseKindDefinition = {
	name: WORKFLOW_TRIGGER_LEASE_KIND,
	options: { maxFailedStarts: null },
} as const satisfies Pick<
	LeaseKind<LeaseTransaction, typeof WORKFLOW_TRIGGER_LEASE_KIND>,
	'name' | 'options'
>;

export function workflowTriggerLeaseSpec(
	row: Pick<WorkflowTriggerRegistrationRow, 'workflowId' | 'nodeId' | 'registrationId'>,
): LeaseSpec<typeof WORKFLOW_TRIGGER_LEASE_KIND> {
	return {
		key: { workflowId: row.workflowId, nodeId: row.nodeId },
		data: { registrationId: row.registrationId },
	};
}
