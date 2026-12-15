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
			repository.findByPositions.mockResolvedValue([createRegistrationRow('1:2', '3:4')]);

			const specs = await source.listDesired(['3:1:2:3:4', '2:wf:gone']);

			expect(repository.findByPositions).toHaveBeenCalledWith([
				{ workflowId: '1:2', nodeId: '3:4' },
				{ workflowId: 'wf', nodeId: 'gone' },
			]);
			expect(specs).toEqual([{ key: '3:1:2:3:4', data: { registrationId: 'reg-1:2-3:4' } }]);
		});

		it('leaves out keys that do not parse', async () => {
			repository.findByPositions.mockResolvedValue([createRegistrationRow('wf', 'a')]);

			const specs = await source.listDesired(['wf:a', '2:wf:a']);

			expect(repository.findByPositions).toHaveBeenCalledWith([{ workflowId: 'wf', nodeId: 'a' }]);
			expect(specs.map((spec) => spec.key)).toEqual(['2:wf:a']);
		});

		it('does not query when no key parses', async () => {
			expect(await source.listDesired(['wf:a', 'other'])).toEqual([]);
			expect(repository.findByPositions).not.toHaveBeenCalled();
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

			expect(repository.pageAfter).toHaveBeenCalledWith(undefined, 3);
			expect(page.specs.map((spec) => spec.key)).toEqual(
				rows.slice(0, 2).map((r) => `${r.workflowId.length}:${r.workflowId}:${r.nodeId}`),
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
