import { createWorkflow, testDb } from '@n8n/backend-test-utils';
import { UNPUBLISH_VERSION_SENTINEL, WorkflowPublicationRetryStateRepository } from '@n8n/db';
import { Container } from '@n8n/di';

describe('WorkflowPublicationRetryStateRepository', () => {
	let repository: WorkflowPublicationRetryStateRepository;

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(WorkflowPublicationRetryStateRepository);
	});

	afterEach(async () => {
		await testDb.truncate(['WorkflowPublicationRetryState']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('keeps one retry-suppression target per workflow', async () => {
		const workflow = await createWorkflow();

		await repository.suppressRetry(workflow.id, 'version-1');
		await repository.suppressRetry(workflow.id, 'version-2');

		expect(await repository.find()).toEqual([
			expect.objectContaining({ workflowId: workflow.id, targetVersionId: 'version-2' }),
		]);
	});

	it('clears retry suppression', async () => {
		const workflow = await createWorkflow();
		await repository.suppressRetry(workflow.id, 'version-1');

		await repository.clearRetrySuppression(workflow.id);

		expect(await repository.find()).toEqual([]);
	});

	describe('findUserRequestRetryTarget', () => {
		it('finds the target of a failed user request', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');

			await repository.markFromUserRequest(workflow.id, 'version-1');

			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBe('version-1');
		});

		it('does not move the retry clock when it marks a note', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');
			const failedAt = new Date('2026-01-01T00:00:00.000Z');
			await repository.update({ workflowId: workflow.id }, { updatedAt: failedAt });

			await repository.markFromUserRequest(workflow.id, 'version-1');

			const [note] = await repository.find();
			expect(note.updatedAt).toEqual(failedAt);
			expect(note.fromUserRequest).toBe(true);
		});

		it('drops the mark without moving the retry clock', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');
			await repository.markFromUserRequest(workflow.id, 'version-1');
			const failedAt = new Date('2026-01-01T00:00:00.000Z');
			await repository.update({ workflowId: workflow.id }, { updatedAt: failedAt });

			await repository.unmarkFromUserRequest(workflow.id);

			const [note] = await repository.find();
			expect(note.updatedAt).toEqual(failedAt);
			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBeNull();
		});

		// The retry of a user unpublish carries the sentinel, not the unpublished version.
		it.each(['scheduleRetry', 'suppressRetry'] as const)(
			'keeps the user unpublish note when its retry fails in %s',
			async (method) => {
				const workflow = await createWorkflow();
				await repository.scheduleRetry(workflow.id, 'version-1');
				await repository.markFromUserRequest(workflow.id, 'version-1');

				await repository[method](workflow.id, UNPUBLISH_VERSION_SENTINEL);

				expect(await repository.findUserRequestRetryTarget(workflow.id)).toBe('version-1');
			},
		);

		it('starts a sentinel note when no user request failed', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');

			await repository.scheduleRetry(workflow.id, UNPUBLISH_VERSION_SENTINEL);

			expect(await repository.find()).toEqual([
				expect.objectContaining({ targetVersionId: UNPUBLISH_VERSION_SENTINEL }),
			]);
		});

		it('ignores a note that no user request caused', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');

			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBeNull();
		});

		it('does not mark a note for another target', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');

			await repository.markFromUserRequest(workflow.id, 'version-2');

			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBeNull();
		});

		it('keeps the mark when a retry of the same target fails again', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');
			await repository.markFromUserRequest(workflow.id, 'version-1');

			await repository.scheduleRetry(workflow.id, 'version-1');
			await repository.suppressRetry(workflow.id, 'version-1');

			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBe('version-1');
		});

		it.each(['scheduleRetry', 'suppressRetry'] as const)(
			'drops the mark when %s starts a note for another target',
			async (method) => {
				const workflow = await createWorkflow();
				await repository.scheduleRetry(workflow.id, 'version-1');
				await repository.markFromUserRequest(workflow.id, 'version-1');

				await repository[method](workflow.id, 'version-2');

				expect(await repository.findUserRequestRetryTarget(workflow.id)).toBeNull();
			},
		);

		it('finds nothing after a successful apply deleted the note', async () => {
			const workflow = await createWorkflow();
			await repository.scheduleRetry(workflow.id, 'version-1');
			await repository.markFromUserRequest(workflow.id, 'version-1');

			await repository.clearRetrySuppression(workflow.id);

			expect(await repository.findUserRequestRetryTarget(workflow.id)).toBeNull();
		});
	});
});
