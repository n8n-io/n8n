import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import type { WorkflowTriggerRegistrationPosition, WorkflowTriggerRegistrationRow } from '@n8n/db';
import type { LeaseKind, LeaseSpec } from '@n8n/leases';

export const WORKFLOW_TRIGGER_LEASE_KIND = 'workflow-trigger';

export const workflowTriggerLeaseKindDefinition = {
	name: WORKFLOW_TRIGGER_LEASE_KIND,
	options: { maxFailedStarts: null },
} as const satisfies Pick<LeaseKind<LeaseTransaction>, 'name' | 'options'>;

export function workflowTriggerLeaseKey(row: WorkflowTriggerRegistrationPosition): string {
	return `${row.workflowId.length}:${row.workflowId}:${row.nodeId}`;
}

/** Splits a key built by `workflowTriggerLeaseKey`; returns `undefined` for any other key. */
export function parseWorkflowTriggerLeaseKey(
	key: string,
): WorkflowTriggerRegistrationPosition | undefined {
	const match = /^([1-9]\d*):/.exec(key);
	if (!match) return undefined;
	const start = match[0].length;
	const end = start + Number(match[1]);
	if (key[end] !== ':') return undefined;
	return { workflowId: key.slice(start, end), nodeId: key.slice(end + 1) };
}

export function workflowTriggerLeaseSpec(
	row: Pick<WorkflowTriggerRegistrationRow, 'workflowId' | 'nodeId' | 'registrationId'>,
): LeaseSpec {
	return { key: workflowTriggerLeaseKey(row), data: { registrationId: row.registrationId } };
}
