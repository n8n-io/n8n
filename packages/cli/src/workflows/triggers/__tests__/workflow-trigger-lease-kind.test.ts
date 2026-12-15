import {
	parseWorkflowTriggerLeaseKey,
	workflowTriggerLeaseKey,
	workflowTriggerLeaseSpec,
} from '@/workflows/triggers/workflow-trigger-lease-kind';

describe('workflow trigger lease kind', () => {
	describe('workflowTriggerLeaseSpec', () => {
		it('builds a spec keyed by workflow and node without a group', () => {
			const spec = workflowTriggerLeaseSpec({
				workflowId: 'wf',
				nodeId: 'node',
				registrationId: 'reg',
			});

			expect(spec).toEqual({ key: '2:wf:node', data: { registrationId: 'reg' } });
			expect(spec).not.toHaveProperty('group');
		});
	});

	describe('parseWorkflowTriggerLeaseKey', () => {
		it.each([
			{ workflowId: 'wf', nodeId: 'node' },
			{ workflowId: '12:3', nodeId: '4:56' },
			{ workflowId: 'a:', nodeId: ':b' },
			{ workflowId: 'w'.repeat(36), nodeId: '' },
		])('round-trips $workflowId and $nodeId', (position) => {
			expect(parseWorkflowTriggerLeaseKey(workflowTriggerLeaseKey(position))).toEqual(position);
		});

		it.each(['', 'wf:node', '0::node', '02:wf:node', '3:wf:node', '9:wf:node', ':wf:node'])(
			'rejects %j',
			(key) => {
				expect(parseWorkflowTriggerLeaseKey(key)).toBeUndefined();
			},
		);
	});
});
