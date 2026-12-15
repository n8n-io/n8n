import { workflowTriggerLeaseSpec } from '@/workflows/triggers/workflow-trigger-lease-kind';

describe('workflow trigger lease kind', () => {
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
