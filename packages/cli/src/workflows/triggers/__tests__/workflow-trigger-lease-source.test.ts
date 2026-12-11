import type { WorkflowTriggerRegistrationRow } from '@n8n/db';
import { WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { WorkflowTriggerLeaseSource } from '@/workflows/triggers/workflow-trigger-lease-source';

const row = (workflowId: string, nodeId: string): WorkflowTriggerRegistrationRow => ({
	workflowId,
	nodeId,
	registrationId: `reg-${workflowId}-${nodeId}`,
	versionId: 'v1',
	replicaCount: 1,
});

const encode = (position: [string, string]) =>
	Buffer.from(JSON.stringify(position)).toString('base64url');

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

			const specs = await source.listDesired(['wf:a']);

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

		it('leaves out keys without a registration', async () => {
			repository.findByWorkflowIds.mockResolvedValue([]);

			expect(await source.listDesired(['wf:gone'])).toEqual([]);
		});
	});

	describe('pageDesired', () => {
		it('starts from the beginning without a cursor and reports more pages', async () => {
			repository.pageAfter.mockResolvedValue([row('a', '1'), row('a', '2'), row('b', '1')]);

			const page = await source.pageDesired(undefined, 2);

			expect(repository.pageAfter).toHaveBeenCalledWith(undefined, 3);
			expect(page.specs.map((spec) => spec.key)).toEqual(['a:1', 'a:2']);
			expect(page.nextCursor).toBe(encode(['a', '2']));
		});

		it('decodes the cursor into the position to continue after', async () => {
			repository.pageAfter.mockResolvedValue([row('b', '1')]);

			const page = await source.pageDesired(encode(['a', '2']), 2);

			expect(repository.pageAfter).toHaveBeenCalledWith({ workflowId: 'a', nodeId: '2' }, 3);
			expect(page.specs.map((spec) => spec.key)).toEqual(['b:1']);
			expect(page.nextCursor).toBeUndefined();
		});

		it.each([
			['a non-array', Buffer.from('{}').toString('base64url')],
			['a short array', Buffer.from('["a"]').toString('base64url')],
			['non-string items', Buffer.from('["a",1]').toString('base64url')],
		])('rejects a malformed cursor: %s', async (_, cursor) => {
			await expect(source.pageDesired(cursor, 2)).rejects.toThrow(UnexpectedError);
			expect(repository.pageAfter).not.toHaveBeenCalled();
		});

		it('has no next cursor when the rows fit the limit exactly', async () => {
			repository.pageAfter.mockResolvedValue([row('a', '1'), row('a', '2')]);

			expect((await source.pageDesired(undefined, 2)).nextCursor).toBeUndefined();
		});
	});
});
