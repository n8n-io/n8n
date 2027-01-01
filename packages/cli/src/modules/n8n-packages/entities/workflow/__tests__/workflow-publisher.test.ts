import type { Mock } from 'vitest';
import type { WorkflowPublicationDetails } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { WorkflowsConfig } from '@n8n/config';
import type {
	OperationContext,
	Project,
	User,
	WebhookRepository,
	WorkflowEntity,
	WorkflowHistory,
} from '@n8n/db';
import { FormTrigger } from 'n8n-nodes-base/nodes/Form/FormTrigger.node';
import type { INode } from 'n8n-workflow';
import type { SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { ForbiddenError, NotFoundError } from '@n8n/errors';
import type { NodeTypes } from '@/node-types';
import type { ProjectService } from '@/services/project.service.ee';
import { WebhookService } from '@/webhooks/webhook.service';
import type { WorkflowService } from '@/workflows/workflow.service';
import type { WorkflowPublicationStatusService } from '@/workflows/publication/workflow-publication-status.service';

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
	const statusService = mock<WorkflowPublicationStatusService>();
	const webhookService = mock<WebhookService>();
	const config = mock<WorkflowsConfig>();
	let publisher: WorkflowPublisher;

	beforeEach(() => {
		vi.clearAllMocks();
		config.useWorkflowPublicationService = true;
		webhookService.getStaticWebhookKeys.mockReturnValue([]);
		webhookService.getRegisteredStaticWebhookKeys.mockResolvedValue(new Map());
		publisher = new WorkflowPublisher(
			logger,
			projectRepository as never,
			projectService,
			workflowService,
			webhookService,
			statusService,
			config,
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
		const update = (
			id: string,
			path: string,
			oldPath: string,
			publishingAction: 'publish' | 'unpublish' = 'publish',
		): PersistedWorkflowOutcome => {
			const workflow = mock<WorkflowEntity>({
				id,
				versionId: 'v2',
				activeVersionId: 'v1',
				activeVersion: mock<WorkflowHistory>({ nodes: [mock<INode>({ name: oldPath })] }),
				nodes: [mock<INode>({ name: path })],
			});
			return {
				status: 'updated',
				projectId: 'project-1',
				sourceWorkflowId: id,
				workflow,
				item: {
					action: 'update',
					existing: mock<WorkflowEntity>({ id }),
					entity: workflow,
					sourceWorkflowId: id,
					sourceArchived: false,
					parentFolderId: null,
					publishingAction,
					archiveTransition: null,
				},
			};
		};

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

		it.each([
			{ action: 'publish', caller: false, versionId: 'v2', state: 'published' },
			{ action: 'publish', caller: true, versionId: 'v2', state: 'published' },
			{ action: 'unpublish', caller: false, versionId: 'v1', state: 'unpublished' },
		] as const)(
			'waits for the route owner to $action before the next workflow uses its path (caller $caller)',
			async ({ action, caller, versionId, state }) => {
				webhookService.getStaticWebhookKeys.mockImplementation(([node]) => [node.name]);
				let released = false;
				statusService.waitForPublication.mockImplementationOnce(async (id, version) => {
					released = id === 'A' && version === versionId;
					return mock<WorkflowPublicationDetails>({
						status: action === 'publish' ? 'published' : 'not_published',
					});
				});
				workflowService.deactivateWorkflow.mockResolvedValue(mock<WorkflowEntity>({ id: 'A' }));
				workflowService.activateWorkflow.mockImplementation(async (_user, id) => {
					if (id === 'B' && !released) throw new Error('Route still registered');
					return mock<WorkflowEntity>({ id: String(id), activeVersionId: 'v2' });
				});

				const published = await publisher.applyToPackage({
					user,
					publicApi: false,
					persisted: [
						update('A', 'GET two', 'GET one', action),
						update('B', 'GET one', 'GET three'),
					],
					policy: WorkflowPublishingPolicy.MatchSource,
					subWorkflowRequirements: caller
						? [{ id: 'external', name: 'External', usedBy: [{ kind: 'workflow', id: 'A' }] }]
						: undefined,
				});

				expect(workflowService.republishFromImport).not.toHaveBeenCalled();
				expect(activationOrder()).toEqual(action === 'publish' ? ['A', 'B'] : ['B']);
				expect(published.get('A')?.publishing.state).toBe(state);
				expect(published.get('B')?.publishing.state).toBe('published');
			},
		);

		it.each(['v1', 'v2'])(
			'waits for the live route after a failed publication of %s',
			async (activeVersionId) => {
				webhookService.getStaticWebhookKeys.mockImplementation(([node]) => [node.name]);
				webhookService.getRegisteredStaticWebhookKeys.mockResolvedValueOnce(
					new Map([['A', ['GET one']]]),
				);
				let released = false;
				statusService.waitForPublication.mockImplementationOnce(async (id, version) => {
					released = id === 'A' && version === 'v2';
					return mock<WorkflowPublicationDetails>({ status: 'published' });
				});
				workflowService.activateWorkflow.mockImplementation(async (_user, id) => {
					if (id === 'B' && !released) throw new Error('Route still registered');
					return mock<WorkflowEntity>({ id: String(id) });
				});

				const owner = update('A', activeVersionId === 'v1' ? 'GET three' : 'GET two', 'GET two');
				owner.workflow.activeVersionId = activeVersionId;
				const target =
					activeVersionId === 'v1' ? update('B', 'GET one', 'GET four') : persisted('B');
				target.workflow.id = 'B';
				target.workflow.nodes = [mock<INode>({ name: 'GET one' })];
				const published = await publisher.applyToPackage({
					user,
					publicApi: false,
					persisted: [owner, target],
					policy: WorkflowPublishingPolicy.PublishAll,
					subWorkflowRequirements: undefined,
				});

				expect(workflowService.republishFromImport).not.toHaveBeenCalled();
				expect(published.get('B')?.publishing.state).toBe('published');
			},
		);

		it.each([true, false])(
			'keeps the normal route checks when a live lookup is unavailable (outbox %s)',
			async (enabled) => {
				config.useWorkflowPublicationService = enabled;
				webhookService.getStaticWebhookKeys.mockImplementation(([node]) => [node.name]);
				webhookService.getRegisteredStaticWebhookKeys.mockRejectedValue(new Error('Read failed'));
				workflowService.activateWorkflow.mockImplementation(async (_user, id) => {
					if (id === 'B') throw new Error('Route still registered');
					return mock<WorkflowEntity>({ id: String(id) });
				});
				const published = await publisher.applyToPackage({
					user,
					publicApi: false,
					persisted: [update('A', 'GET two', 'GET one'), update('B', 'GET one', 'GET three')],
					policy: WorkflowPublishingPolicy.PublishAll,
					subWorkflowRequirements: undefined,
				});
				expect(webhookService.getRegisteredStaticWebhookKeys).toHaveBeenCalledTimes(
					enabled ? 1 : 0,
				);
				expect(published.get('A')?.publishing.state).toBe('published');
				expect(published.get('B')?.publishing).toEqual({
					state: 'failed',
					error: 'Route still registered',
				});
			},
		);

		it('checks the route again when the previous owner cannot unpublish', async () => {
			webhookService.getStaticWebhookKeys.mockImplementation(([node]) => [node.name]);
			workflowService.deactivateWorkflow.mockRejectedValueOnce(
				new ForbiddenError('Cannot unpublish'),
			);
			workflowService.activateWorkflow.mockRejectedValueOnce(new Error('Route still registered'));

			const published = await publisher.applyToPackage({
				user,
				publicApi: false,
				persisted: [
					update('A', 'GET two', 'GET one', 'unpublish'),
					update('B', 'GET one', 'GET three'),
				],
				policy: WorkflowPublishingPolicy.MatchSource,
				subWorkflowRequirements: undefined,
			});

			expect(published.get('A')?.publishing).toEqual({
				state: 'failed',
				error: 'Cannot unpublish',
			});
			expect(published.get('B')?.publishing).toEqual({
				state: 'failed',
				error: 'Route still registered',
			});
			expect(statusService.waitForPublication).not.toHaveBeenCalled();
		});

		it('publishes separately if a previous trigger type is no longer installed', async () => {
			webhookService.getStaticWebhookKeys.mockImplementation(([node]) => {
				if (node.name === 'missing') throw new Error('Unknown node type');
				return [node.name];
			});
			const published = await publisher.applyToPackage({
				user,
				publicApi: false,
				persisted: [update('A', 'x', 'missing'), update('B', 'y', 'old-b')],
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: undefined,
			});

			expect(workflowService.republishFromImport).not.toHaveBeenCalled();
			expect(activationOrder()).toEqual(['A', 'B']);
			expect(published.get('A')?.publishing.state).toBe('published');
		});

		it('rejects a second form on the same path before the worker registers the first', async () => {
			const trigger = new FormTrigger().getNodeType(2.8);
			const nodeTypes = mock<NodeTypes>({ getByNameAndVersion: () => trigger });
			const repository = mock<WebhookRepository>();
			repository.find.mockResolvedValue([]);
			const service = new WorkflowPublisher(
				logger,
				mock(),
				projectService,
				workflowService,
				new WebhookService(logger, repository, mock(), nodeTypes),
				statusService,
				config,
			);
			const forms = [update('A', 'x', 'one'), update('B', 'y', 'two')];
			for (const { workflow } of forms) {
				workflow.nodes = [
					{
						id: workflow.id,
						name: 'On form submission',
						type: 'n8n-nodes-base.formTrigger',
						typeVersion: 2.8,
						webhookId: workflow.id,
						parameters: { options: { path: 'shared' } },
						position: [0, 0],
					},
				];
				workflow.activeVersion = mock<WorkflowHistory>({ nodes: [] });
			}

			const published = await service.applyToPackage({
				user,
				publicApi: false,
				persisted: forms,
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements: undefined,
			});

			expect(published.get('A')?.publishing).toEqual({ state: 'published' });
			expect(published.get('B')?.publishing).toEqual({
				state: 'failed',
				error: 'There is a conflict with one of the webhooks.',
			});
			expect(activationOrder()).toEqual(['A']);
			expect(workflowService.republishFromImport).not.toHaveBeenCalled();
		});

		it.each([
			{
				scenario: 'keeps a published route and releases the route of a failed update',
				lastPath: 'y',
				subWorkflowRequirements: undefined,
				individual: ['C'],
				lastState: 'failed',
			},
			{
				scenario: 'publishes a caller with a free route separately after its dependency',
				lastPath: 'z',
				subWorkflowRequirements: [
					{ id: 'B', name: 'B', usedBy: [{ kind: 'workflow' as const, id: 'D' }] },
				],
				individual: ['C', 'D'],
				lastState: 'published',
			},
		])('$scenario', async ({ lastPath, subWorkflowRequirements, individual, lastState }) => {
			const updates = [
				update('A', 'x', 'old-a'),
				update('B', 'y', 'old-b'),
				update('C', 'x', 'old-c'),
				update('D', lastPath, 'old-d'),
			];
			webhookService.getStaticWebhookKeys.mockImplementation(([node]) => [node.name]);
			workflowService.republishFromImport.mockResolvedValueOnce(
				new Map([
					['A', { workflow: updates[0].workflow, error: new Error('Review pending') }],
					['B', { workflow: updates[1].workflow }],
				]),
			);

			const published = await publisher.applyToPackage({
				user,
				publicApi: false,
				persisted: updates,
				policy: WorkflowPublishingPolicy.PublishAll,
				subWorkflowRequirements,
			});

			const batches = workflowService.republishFromImport.mock.calls.map(([, drafts]) =>
				drafts.map(({ id }) => id),
			);
			expect(batches).toEqual([['A', 'B']]);
			expect(workflowService.republishFromImport).toHaveBeenCalledBefore(
				workflowService.activateWorkflow,
			);
			expect(activationOrder()).toEqual(individual);
			expect(published.get('A')?.publishing).toEqual({ state: 'failed', error: 'Review pending' });
			expect(published.get('B')?.publishing.state).toBe('published');
			expect(published.get('C')?.publishing.state).toBe('published');
			expect(published.get('D')?.publishing.state).toBe(lastState);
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
