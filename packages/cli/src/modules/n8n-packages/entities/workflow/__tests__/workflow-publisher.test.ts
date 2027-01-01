import type { Mock } from 'vitest';
import type { Logger } from '@n8n/backend-common';
import type { OperationContext, Project, User, WorkflowEntity } from '@n8n/db';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { ForbiddenError, NotFoundError } from '@n8n/errors';
import type { ProjectService } from '@/services/project.service.ee';
import type { WebhookService } from '@/webhooks/webhook.service';
import type { WorkflowService } from '@/workflows/workflow.service';

import type { PersistedWorkflowOutcome, PersistedWorkflowPlanItem } from '../workflow-import.types';
import { WorkflowPublisher } from '../workflow-publisher';
import { WorkflowPublishingPolicy } from '../workflow-publishing-policy.types';

// The publish/unpublish matrix is covered end-to-end by
// `import-package.integration.test.ts`. These unit tests cover the permission
// gate and the publish-failure fallback the integration suite can't reach (it
// always runs as an authorized owner against publishable workflows).
describe('WorkflowPublisher', () => {
	const user = mock<User>({ id: 'user-1' });
	const logger = mock<Logger>();
	const projectRepository = mock<{ existsBy: Mock }>();
	const projectService = mock<ProjectService>();
	const workflowService = mock<WorkflowService>();
	const webhookService = mock<WebhookService>();
	let publisher: WorkflowPublisher;

	beforeEach(() => {
		vi.clearAllMocks();
		webhookService.getStaticWebhookKeys.mockReturnValue([]);
		publisher = new WorkflowPublisher(
			logger,
			projectRepository as never,
			projectService,
			workflowService,
			webhookService,
		);
	});

	describe('assertCanPublish', () => {
		it('does nothing for policies other than publish-all', async () => {
			await publisher.assertCanPublish(user, 'project-1', WorkflowPublishingPolicy.MatchSource);

			expect(projectService.getProjectWithScope).not.toHaveBeenCalled();
		});

		it('does nothing for a pending-create project even under publish-all', async () => {
			// The project does not exist yet; its creator will be admin, so there is nothing to check.
			await publisher.assertCanPublish(
				user,
				'new-project',
				WorkflowPublishingPolicy.PublishAll,
				true,
			);

			expect(projectService.getProjectWithScope).not.toHaveBeenCalled();
		});

		it('passes when the user can publish in the target project', async () => {
			projectService.getProjectWithScope.mockResolvedValue(mock<Project>({ id: 'project-1' }));

			await expect(
				publisher.assertCanPublish(user, 'project-1', WorkflowPublishingPolicy.PublishAll),
			).resolves.toBeUndefined();
		});

		it('throws ForbiddenError when the project exists but publish scope is missing', async () => {
			projectService.getProjectWithScope.mockResolvedValue(null);
			projectRepository.existsBy.mockResolvedValue(true);

			await expect(
				publisher.assertCanPublish(user, 'project-1', WorkflowPublishingPolicy.PublishAll),
			).rejects.toThrow(ForbiddenError);
		});

		it('throws NotFoundError when the project does not exist', async () => {
			projectService.getProjectWithScope.mockResolvedValue(null);
			projectRepository.existsBy.mockResolvedValue(false);

			await expect(
				publisher.assertCanPublish(user, 'missing-project', WorkflowPublishingPolicy.PublishAll),
			).rejects.toThrow(NotFoundError);
		});
	});

	describe('apply', () => {
		const createItem = (sourcePublished: boolean): PersistedWorkflowPlanItem => ({
			action: 'create',
			sourceWorkflowId: 'wf-1',
			decidedId: 'wf-1',
			sourcePublished,
			publishingAction: sourcePublished ? 'publish' : 'noop',
			sourceArchived: false,
			parentFolderId: null,
			entity: mock<WorkflowEntity>(),
		});

		it('does not touch the workflow when the policy resolves to noop', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				activeVersionId: null,
				isArchived: false,
			});

			const result = await publisher.apply(user, createItem(false), workflow);

			expect(result.workflow).toBe(workflow);
			expect(result.publishing).toEqual({ state: 'unchanged' });
			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.deactivateWorkflow).not.toHaveBeenCalled();
		});

		it('publishes when the policy requires it', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v1',
				activeVersionId: null,
				isArchived: false,
			});
			const published = mock<WorkflowEntity>({ id: 'wf-1', activeVersionId: 'v1' });
			workflowService.activateWorkflow.mockResolvedValue(published);

			const result = await publisher.apply(user, createItem(true), workflow);

			expect(workflowService.activateWorkflow).toHaveBeenCalledWith(
				user,
				'wf-1',
				{ versionId: 'v1', source: 'import', publicApi: false },
				{},
			);
			expect(result.workflow).toBe(published);
			expect(result.publishing).toEqual({ state: 'published' });
		});

		it('keeps the saved workflow and logs when publishing fails', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v1',
				activeVersionId: null,
				isArchived: false,
			});
			workflowService.activateWorkflow.mockRejectedValue(new Error('no trigger node'));

			const result = await publisher.apply(user, createItem(true), workflow);

			expect(result.workflow).toBe(workflow);
			expect(result.publishing).toEqual({
				state: 'failed',
				error: 'no trigger node',
			});
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to apply publishing policy to imported workflow',
				expect.objectContaining({ workflowId: 'wf-1', action: 'publish' }),
			);
		});

		it('skips publish but still unpublishes when stub credentials block activation', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v1',
				activeVersionId: 'v1',
				isArchived: false,
			});
			const unpublished = mock<WorkflowEntity>({ id: 'wf-1', activeVersionId: null });
			workflowService.deactivateWorkflow.mockResolvedValue(unpublished);

			const updateItem: PersistedWorkflowPlanItem = {
				action: 'update',
				archiveTransition: null,
				publishingAction: 'unpublish',
				sourceWorkflowId: 'wf-stubbed',
				sourcePublished: false,
				sourceArchived: false,
				parentFolderId: null,
				entity: mock<WorkflowEntity>(),
				existing: mock<WorkflowEntity>({ id: 'wf-1' }),
			};

			const result = await publisher.apply(user, updateItem, workflow, 'stub-credential');

			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(
				user,
				'wf-1',
				{ source: 'import', publicApi: false },
				{},
			);
			expect(result.workflow).toBe(unpublished);
			expect(result.publishing).toEqual({ state: 'unpublished' });
		});

		it('does not publish workflows blocked by stub credentials', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v1',
				activeVersionId: null,
				isArchived: false,
			});

			const result = await publisher.apply(user, createItem(true), workflow, 'stub-credential');

			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			expect(result.workflow).toBe(workflow);
			expect(result.publishing).toEqual({
				state: 'blocked',
				blockedReason: 'stub-credential',
			});
		});

		it('reports unchanged when stub credentials block publishing an already-published update', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v2',
				activeVersionId: 'v1',
				isArchived: false,
			});

			const updateItem: PersistedWorkflowPlanItem = {
				action: 'update',
				archiveTransition: null,
				publishingAction: 'publish',
				sourceWorkflowId: 'wf-stubbed',
				sourcePublished: true,
				sourceArchived: false,
				parentFolderId: null,
				entity: mock<WorkflowEntity>(),
				existing: mock<WorkflowEntity>({ id: 'wf-1' }),
			};

			const result = await publisher.apply(user, updateItem, workflow, 'stub-credential');

			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			expect(result.workflow).toBe(workflow);
			expect(result.publishing).toEqual({
				state: 'unchanged',
				skippedPublishReason: 'stub-credential',
			});
		});

		it('still unpublishes a blocked workflow under unpublish-all', async () => {
			const workflow = mock<WorkflowEntity>({
				id: 'wf-1',
				versionId: 'v2',
				activeVersionId: 'v1',
				isArchived: false,
			});
			const unpublished = mock<WorkflowEntity>({ id: 'wf-1', activeVersionId: null });
			workflowService.deactivateWorkflow.mockResolvedValue(unpublished);

			const updateItem: PersistedWorkflowPlanItem = {
				action: 'update',
				archiveTransition: null,
				publishingAction: 'unpublish',
				sourceWorkflowId: 'wf-broken',
				sourcePublished: true,
				sourceArchived: false,
				parentFolderId: null,
				entity: mock<WorkflowEntity>(),
				existing: mock<WorkflowEntity>({ id: 'wf-1' }),
			};

			const result = await publisher.apply(user, updateItem, workflow, 'missing-node-type');

			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			expect(workflowService.deactivateWorkflow).toHaveBeenCalledWith(
				user,
				'wf-1',
				{ source: 'import', publicApi: false },
				{},
			);
			expect(result.workflow).toBe(unpublished);
			expect(result.publishing).toEqual({ state: 'unpublished' });
		});
	});
	describe('applyToPackage', () => {
		const persisted = (sourceWorkflowId: string): PersistedWorkflowOutcome => ({
			status: 'created',
			projectId: 'project-1',
			sourceWorkflowId,
			workflow: mock<WorkflowEntity>({
				id: `local-${sourceWorkflowId}`,
				versionId: 'v1',
				activeVersionId: null,
				isArchived: false,
			}),
			item: {
				action: 'create',
				publishingAction: 'publish',
				sourceWorkflowId,
				decidedId: `local-${sourceWorkflowId}`,
				sourcePublished: false,
				sourceArchived: false,
				parentFolderId: null,
				entity: mock<WorkflowEntity>(),
			},
		});

		/** Source workflow ids in the order the publisher activated them. */
		const activationOrder = () =>
			workflowService.activateWorkflow.mock.calls.map(([, workflowId]) =>
				String(workflowId).replace('local-', ''),
			);

		beforeEach(() => {
			workflowService.activateWorkflow.mockImplementation(async (_user, workflowId) =>
				mock<WorkflowEntity>({ id: String(workflowId) }),
			);
		});

		it('publishes a sub-workflow before the workflow that calls it', async () => {
			// CHEDDAR is written first but calls BRIE, so BRIE must be published first — activation
			// rejects a parent whose referenced sub-workflow is not yet published.
			const published = await publisher.applyToPackage({
				user,
				publicApi: 'editor_ui',
				persisted: [persisted('CHEDDAR'), persisted('BRIE')],
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: [
					{ id: 'BRIE', name: 'BRIE', usedBy: [{ kind: 'workflow', id: 'CHEDDAR' }] },
				],
			});

			expect(activationOrder()).toEqual(['BRIE', 'CHEDDAR']);
			expect(workflowService.activateWorkflow.mock.calls.map(([, , options]) => options)).toEqual([
				expect.objectContaining({ source: 'import', publicApi: 'editor_ui' }),
				expect.objectContaining({ source: 'import', publicApi: 'editor_ui' }),
			]);
			expect(published.get('BRIE')?.publishing).toEqual({ state: 'published' });
			expect(published.get('CHEDDAR')?.publishing).toEqual({ state: 'published' });
		});

		it('passes the operation context to each publish', async () => {
			const ctx: OperationContext = {
				security: mock<SecurityContext>({ subIdentityId: 'login-1' }),
			};

			await publisher.applyToPackage({
				user,
				publicApi: false,
				ctx,
				persisted: [persisted('BRIE')],
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: undefined,
			});

			expect(workflowService.activateWorkflow).toHaveBeenCalledExactlyOnceWith(
				user,
				'local-BRIE',
				{ versionId: 'v1', source: 'import', publicApi: false },
				ctx,
			);
		});

		it('keeps written order when no sub-workflow dependencies are declared', async () => {
			await publisher.applyToPackage({
				user,
				publicApi: false,
				persisted: [persisted('CHEDDAR'), persisted('BRIE')],
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: undefined,
			});

			expect(activationOrder()).toEqual(['CHEDDAR', 'BRIE']);
		});

		it('never publishes a skipped workflow and reports it as unchanged', async () => {
			const published = await publisher.applyToPackage({
				user,
				publicApi: false,
				persisted: [
					{
						status: 'skipped' as const,
						sourceWorkflowId: 'BRIE',
						workflow: mock<WorkflowEntity>({ id: 'local-BRIE' }),
					},
				],
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: undefined,
			});

			expect(workflowService.activateWorkflow).not.toHaveBeenCalled();
			// Absent from the map; callers report `unchanged` for anything the phase left alone.
			expect(published.has('BRIE')).toBe(false);
		});
	});
});
