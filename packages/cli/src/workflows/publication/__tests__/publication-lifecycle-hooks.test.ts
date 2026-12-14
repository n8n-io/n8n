import type { Logger } from '@n8n/backend-common';
import { Person } from '@n8n/db';
import type {
	Role,
	UserRepository,
	WorkflowEntity,
	WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationOutboxRepository,
	WorkflowPublishHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';
import { PublicationLifecycleHooks } from '@/workflows/publication/publication-lifecycle-hooks';

describe('PublicationLifecycleHooks', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const externalHooks = mock<ExternalHooks>();
	const workflowContext = mock<WorkflowHookContextService>();
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const publishHistoryRepository = mock<WorkflowPublishHistoryRepository>();
	const userRepository = mock<UserRepository>();
	const outboxRepository = mock<WorkflowPublicationOutboxRepository>();

	const hooks = new PublicationLifecycleHooks(
		logger,
		externalHooks,
		workflowContext,
		workflowRepository,
		workflowHistoryRepository,
		publishHistoryRepository,
		userRepository,
		outboxRepository,
	);

	const user = Object.assign(new Person(), {
		id: 'user-1',
		email: 'ada@n8n.io',
		firstName: 'Ada',
		lastName: 'Lovelace',
		role: { slug: 'global:owner' } as Role,
	});

	const versionNodes = [{ id: 'n-1', name: 'Schedule' }] as WorkflowHistory['nodes'];
	const draftNodes = [{ id: 'n-2', name: 'Draft' }] as WorkflowEntity['nodes'];

	function makeRecord(
		overrides: Partial<WorkflowPublicationOutbox> = {},
	): WorkflowPublicationOutbox {
		return {
			id: 1,
			workflowId: 'wf-1',
			publishedVersionId: 'v-2',
			status: 'in_progress',
			reason: 'publish',
			errorMessage: null,
			createdAt: new Date(),
			updatedAt: new Date(),
			...overrides,
		} as WorkflowPublicationOutbox;
	}

	function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
		return {
			id: 'wf-1',
			name: 'My workflow',
			versionId: 'v-3',
			nodes: draftNodes,
			connections: {},
			isArchived: false,
			active: true,
			activeVersionId: 'v-2',
			activeVersion: { versionId: 'v-2', nodes: versionNodes, connections: {} },
			...overrides,
		} as WorkflowEntity;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		workflowRepository.create.mockImplementation((entity) => entity as WorkflowEntity);
		userRepository.findOne.mockResolvedValue(user);
		externalHooks.run.mockResolvedValue(undefined);
		outboxRepository.isRetryOfFailedUserPublish.mockResolvedValue(false);
	});

	describe('afterPublished', () => {
		beforeEach(() => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 10, userId: 'user-1' });
			workflowRepository.findOne.mockResolvedValue(makeWorkflow());
		});

		test('runs workflow.afterActivate with the running version and the publisher', async () => {
			await hooks.afterPublished(makeRecord());

			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'activated',
			);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', [
				expect.objectContaining({
					id: 'wf-1',
					active: true,
					activeVersionId: 'v-2',
					nodes: versionNodes,
				}),
				workflowContext,
				{
					id: 'user-1',
					email: 'ada@n8n.io',
					firstName: 'Ada',
					lastName: 'Lovelace',
					role: 'global:owner',
				},
			]);
		});

		test('treats a record from before the reason column as a user publish', async () => {
			await hooks.afterPublished(makeRecord({ reason: undefined }));

			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', expect.anything());
		});

		test.each(['startup', 'leadership-takeover', 'reconcile', 'transfer'] as const)(
			'skips a %s record, which workflow.activate never sees',
			async (reason) => {
				await hooks.afterPublished(makeRecord({ reason }));

				expect(externalHooks.run).not.toHaveBeenCalled();
			},
		);

		test('runs workflow.afterActivate when a retry applies a failed user publish', async () => {
			outboxRepository.isRetryOfFailedUserPublish.mockResolvedValue(true);
			const retry = makeRecord({ reason: 'reconcile' });

			await hooks.afterPublished(retry);

			expect(outboxRepository.isRetryOfFailedUserPublish).toHaveBeenCalledWith(retry);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterActivate', [
				expect.objectContaining({ id: 'wf-1', activeVersionId: 'v-2' }),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('skips a system-authored version', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 10, userId: null });

			await hooks.afterPublished(makeRecord());

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		test('skips a version that a later publish already replaced', async () => {
			workflowRepository.findOne.mockResolvedValue(makeWorkflow({ activeVersionId: 'v-4' }));

			await hooks.afterPublished(makeRecord());

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		test('logs a hook failure instead of throwing', async () => {
			externalHooks.run.mockRejectedValue(new Error('downstream unreachable'));

			await expect(hooks.afterPublished(makeRecord())).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'workflow.afterActivate hook failed, the publication status stays as it is',
				{ workflowId: 'wf-1', outboxId: 1, error: 'downstream unreachable' },
			);
		});
	});

	describe('afterUnpublished', () => {
		const unpublishedWorkflow = makeWorkflow({
			active: false,
			activeVersionId: null,
			activeVersion: null,
		});

		beforeEach(() => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: 'user-1' });
			workflowRepository.findOne.mockResolvedValue(unpublishedWorkflow);
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				mock<WorkflowHistory>({ versionId: 'v-2', nodes: versionNodes, connections: {} }),
			);
		});

		test('runs workflow.afterDeactivate with the deactivated version and the user', async () => {
			await hooks.afterUnpublished(makeRecord());

			expect(publishHistoryRepository.findLatestEvent).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
				'deactivated',
			);
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({
					id: 'wf-1',
					active: false,
					activeVersionId: null,
					versionId: 'v-2',
					nodes: versionNodes,
				}),
				workflowContext,
				expect.objectContaining({ id: 'user-1' }),
			]);
		});

		test('runs without an actor for a system unpublish', async () => {
			publishHistoryRepository.findLatestEvent.mockResolvedValue({ id: 11, userId: null });

			await hooks.afterUnpublished(makeRecord());

			expect(userRepository.findOne).not.toHaveBeenCalled();
			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ id: 'wf-1' }),
				workflowContext,
				undefined,
			]);
		});

		test('falls back to the draft nodes when the deactivated version was pruned', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(null);

			await hooks.afterUnpublished(makeRecord());

			expect(externalHooks.run).toHaveBeenCalledWith('workflow.afterDeactivate', [
				expect.objectContaining({ nodes: draftNodes }),
				workflowContext,
				expect.anything(),
			]);
		});

		test('skips an unpublish caused by archiving', async () => {
			workflowRepository.findOne.mockResolvedValue({ ...unpublishedWorkflow, isArchived: true });

			await hooks.afterUnpublished(makeRecord());

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		test('skips a workflow that was published again', async () => {
			workflowRepository.findOne.mockResolvedValue(makeWorkflow());

			await hooks.afterUnpublished(makeRecord());

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		test('skips a reconcile record', async () => {
			await hooks.afterUnpublished(makeRecord({ reason: 'reconcile' }));

			expect(externalHooks.run).not.toHaveBeenCalled();
		});
	});
});
