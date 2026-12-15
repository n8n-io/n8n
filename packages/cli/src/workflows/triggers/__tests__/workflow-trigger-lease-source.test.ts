import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

import { row } from './trigger-test-utils';

const encode = (position: [string, string]) => JSON.stringify(position);

describe('WorkflowTriggerLeaseSource', () => {
	const repository = mock<WorkflowTriggerRegistrationRepository>();
	let source: WorkflowTriggerLeaseSource;

	beforeEach(() => {
		vi.clearAllMocks();
		source = new WorkflowTriggerLeaseSource(repository);
	});

	describe('listDesired', () => {
		it('returns nothing for no keys without querying', async () => {
			expect(await source.listDesired([])).toEqual([]);
			expect(repository.findByWorkflowIds).not.toHaveBeenCalled();
		});

		it('returns only the requested keys with the registration id as data', async () => {
			repository.findByWorkflowIds.mockResolvedValue([row('wf', 'a'), row('wf', 'b')]);

			const specs = await source.listDesired(['wf:a', 'wf:gone']);

			expect(specs).toEqual([{ key: 'wf:a', data: { registrationId: 'reg-wf-a' } }]);
			expect(repository.findByWorkflowIds).toHaveBeenCalledWith(['wf']);
		});

		it('resolves a workflow id that contains a colon', async () => {
			repository.findByWorkflowIds.mockResolvedValue([row('w:f', 'a')]);

			const specs = await source.listDesired(['w:f:a']);

			expect(specs.map((spec) => spec.key)).toEqual(['w:f:a']);
			expect(repository.findByWorkflowIds).toHaveBeenCalledWith(
				expect.arrayContaining(['w', 'w:f']),
			);
		});
	});

	describe('pageDesired', () => {
		it.each([
			[
				'more rows than the limit',
				[row('a', '1'), row('a', '2'), row('b', '1')],
				encode(['a', '2']),
			],
			['exactly the limit', [row('a', '1'), row('a', '2')], undefined],
			['fewer rows than the limit', [row('a', '1')], undefined],
		])('reports the next cursor for %s', async (_, rows, nextCursor) => {
			repository.pageAfter.mockResolvedValue(rows);

			const page = await source.pageDesired(undefined, 2);

			expect(repository.pageAfter).toHaveBeenCalledWith(undefined, 3);
			expect(page.specs.map((spec) => spec.key)).toEqual(
				rows.slice(0, 2).map((r) => `${r.workflowId}:${r.nodeId}`),
			);
			expect(page.nextCursor).toBe(nextCursor);
		});

		it('continues after the position in the cursor', async () => {
			repository.pageAfter.mockResolvedValue([row('b', '1')]);

			await source.pageDesired(encode(['a', '2']), 2);

			expect(repository.pageAfter).toHaveBeenCalledWith({ workflowId: 'a', nodeId: '2' }, 3);
		});
	});
});
