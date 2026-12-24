import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

import { createRegistrationRow } from './trigger-test-utils';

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
			expect(repository.findByPositions).not.toHaveBeenCalled();
		});

		it('looks up exactly the positions in the keys', async () => {
			repository.findByPositions.mockResolvedValue([createRegistrationRow('wf', 'a')]);
			const keys = [
				{ workflowId: 'wf', nodeId: 'a' },
				{ workflowId: 'wf', nodeId: 'gone' },
			];

			const specs = await source.listDesired(keys);

			expect(repository.findByPositions).toHaveBeenCalledWith(keys);
			expect(specs).toEqual([
				{ key: { workflowId: 'wf', nodeId: 'a' }, data: { registrationId: 'reg-wf-a' } },
			]);
		});
	});

	describe('pageDesired', () => {
		it.each([
			[
				'more rows than the limit',
				[
					createRegistrationRow('a', '1'),
					createRegistrationRow('a', '2'),
					createRegistrationRow('b', '1'),
				],
				encode(['a', '2']),
			],
			[
				'exactly the limit',
				[createRegistrationRow('a', '1'), createRegistrationRow('a', '2')],
				undefined,
			],
			['fewer rows than the limit', [createRegistrationRow('a', '1')], undefined],
		])('reports the next cursor for %s', async (_, rows, nextCursor) => {
			repository.pageAfter.mockResolvedValue(rows);

			const page = await source.pageDesired(undefined, 2);

			expect(page.specs.map((spec) => spec.key)).toEqual(
				rows.slice(0, 2).map(({ workflowId, nodeId }) => ({ workflowId, nodeId })),
			);
			expect(page.nextCursor).toBe(nextCursor);
		});

		it('continues after the position in the cursor', async () => {
			repository.pageAfter.mockResolvedValue([createRegistrationRow('b', '1')]);

			await source.pageDesired(encode(['a', '2']), 2);

			expect(repository.pageAfter).toHaveBeenCalledWith({ workflowId: 'a', nodeId: '2' }, 3);
		});
	});
});
