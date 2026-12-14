import {
	WORKFLOW_TRIGGER_LEASE_KIND,
	workflowTriggerLeaseKindDefinition,
	workflowTriggerLeaseSpec,
} from '@/workflows/triggers/workflow-trigger-lease-kind';

describe('workflow trigger lease kind', () => {
	it('names the kind', () => {
		expect(WORKFLOW_TRIGGER_LEASE_KIND).toBe('workflow-trigger');
		expect(workflowTriggerLeaseKindDefinition.name).toBe('workflow-trigger');
	});

	it('sets the lease options', () => {
		expect(workflowTriggerLeaseKindDefinition.options).toEqual({
			leaseSeconds: 20,
			maxFailedStarts: null,
		});
	});

	describe('workflowTriggerLeaseSpec', () => {
		it('builds a spec keyed by workflow and node without a group', () => {
			const spec = workflowTriggerLeaseSpec({
				workflowId: 'wf',
				nodeId: 'node',
				registrationId: 'reg',
			});

			expect(spec).toEqual({ key: 'wf:node', data: { registrationId: 'reg' } });
			expect(spec).not.toHaveProperty('group');
		});
	});
});
