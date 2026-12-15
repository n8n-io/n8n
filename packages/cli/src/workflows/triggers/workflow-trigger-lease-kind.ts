import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import type { WorkflowTriggerRegistrationRow } from '@n8n/db';
import type { LeaseKind, LeaseSpec } from '@n8n/leases';

export const WORKFLOW_TRIGGER_LEASE_KIND = 'workflow-trigger';

export const workflowTriggerLeaseKindDefinition = {
	name: WORKFLOW_TRIGGER_LEASE_KIND,
	options: { leaseSeconds: 20, maxFailedStarts: null },
} as const satisfies Pick<LeaseKind<LeaseTransaction>, 'name' | 'options'>;

export function workflowTriggerLeaseKey(
	row: Pick<WorkflowTriggerRegistrationRow, 'workflowId' | 'nodeId'>,
): string {
	return `${row.workflowId}:${row.nodeId}`;
}

export function workflowTriggerLeaseSpec(
	row: Pick<WorkflowTriggerRegistrationRow, 'workflowId' | 'nodeId' | 'registrationId'>,
): LeaseSpec {
	return { key: workflowTriggerLeaseKey(row), data: { registrationId: row.registrationId } };
}
