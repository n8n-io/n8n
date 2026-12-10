import {
	WORKFLOW_TRIGGER_LEASE_KIND,
	workflowTriggerLeaseKindDefinition,
	workflowTriggerLeaseSpecs,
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

	describe('workflowTriggerLeaseSpecs', () => {
		it('builds one spec keyed by workflow and node without a group', () => {
			const specs = workflowTriggerLeaseSpecs({
				workflowId: 'wf',
				nodeId: 'node',
				registrationId: 'reg',
			});

			expect(specs).toEqual([{ key: 'wf:node', data: { registrationId: 'reg' } }]);
			expect(specs[0]).not.toHaveProperty('group');
		});
	});
});
