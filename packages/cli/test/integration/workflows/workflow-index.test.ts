import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import {
	testDb,
	createWorkflow,
	createWorkflowHistory,
	newWorkflow,
	setActiveVersion,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import type { IWorkflowDb } from '@n8n/db';
import {
	DataSource,
	WorkflowDependency,
	WorkflowDependencyRepository,
	WorkflowEntity,
	WorkflowRepository,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { IsNull, Not, QueryFailedError, type Repository } from '@n8n/typeorm';
import { ErrorReporter, Tracing } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { WorkflowIndexService } from '@/modules/workflow-index';
import { retryUntil } from '@test-integration/retry-until';

import { createOwner } from '../shared/db/users';

let workflowIndexService: WorkflowIndexService;
let eventService: EventService;
let workflowRepository: WorkflowRepository;
let workflowDependencyRepository: WorkflowDependencyRepository;
let workflowDependencyRawRepo: Repository<WorkflowDependency>;

beforeAll(async () => {
	await testDb.init();

	// Get real instances from the container
	workflowRepository = Container.get(WorkflowRepository);
	workflowDependencyRepository = Container.get(WorkflowDependencyRepository);
	workflowDependencyRawRepo = Container.get(DataSource).getRepository(WorkflowDependency);
	eventService = Container.get(EventService);

	// Create the WorkflowIndexService with real dependencies
	workflowIndexService = new WorkflowIndexService(
		workflowDependencyRepository,
		workflowRepository,
		eventService,
		Container.get(Logger),
		Container.get(ErrorReporter),
		Container.get(Tracing),
		Container.get(WorkflowsConfig),
	);

	// Initialize the service to register event listeners
	workflowIndexService.init();
});

afterEach(async () => {
	await testDb.truncate(['WorkflowEntity', 'WorkflowDependency', 'WorkflowHistory']);
});

afterAll(async () => {
	await testDb.terminate();
});

describe('WorkflowIndexService Integration', () => {
	const createUserPayload = (owner: Awaited<ReturnType<typeof createOwner>>) => ({
		id: owner.id,
		email: owner.email,
		firstName: owner.firstName,
		lastName: owner.lastName,
		role: { slug: owner.role.slug },
	});

	/**
	 * Creates a workflow with draft content, indexes it, then creates and indexes
	 * a published version with different content.
	 * Returns the workflow (with published nodes) and the published version ID.
	 */
	async function createAndIndexDraftAndPublishedWorkflow(
		owner: Awaited<ReturnType<typeof createOwner>>,
	) {
		const draftWorkflow = await createWorkflow({
			name: 'Workflow with Draft and Published',
			nodes: [
				{
					id: 'node-1',
					name: 'HTTP Request',
					type: 'n8n-nodes-base.httpRequest',
					typeVersion: 1,
					position: [250, 300] as [number, number],
					parameters: {},
				},
			],
		});

		// Index the draft version
		eventService.emit('workflow-created', {
			user: createUserPayload(owner),
			workflow: draftWorkflow,
			publicApi: false,
			projectId: uuid(),
			projectType: 'personal',
		});

		await retryUntil(async () => {
			const deps = await workflowDependencyRawRepo.find({
				where: { workflowId: draftWorkflow.id },
			});
			expect(deps).toHaveLength(1);
		});

		// Create and activate a published version with different content
		const publishedVersionId = uuid();
		const publishedNodes = [
			{
				id: 'node-2',
				name: 'Slack',
				type: 'n8n-nodes-base.slack',
				typeVersion: 2,
				position: [250, 300] as [number, number],
				parameters: {},
			},
		];

		draftWorkflow.active = true;
		draftWorkflow.versionCounter = 2;
		draftWorkflow.nodes = publishedNodes;
		const savedWorkflow = await workflowRepository.save(draftWorkflow);

		await createWorkflowHistory({
			...savedWorkflow,
			versionId: publishedVersionId,
			nodes: publishedNodes,
		});
		await setActiveVersion(savedWorkflow.id, publishedVersionId);
		savedWorkflow.activeVersionId = publishedVersionId;

		// Index the published version, as `WorkflowService` does on publish
		await workflowIndexService.updateIndexForPublished(
			savedWorkflow,
			publishedVersionId,
			savedWorkflow.nodes,
		);

		// Wait for both draft and published entries to be indexed with their expected content
		await retryUntil(async () => {
			const deps = await workflowDependencyRawRepo.find({
				where: { workflowId: savedWorkflow.id },
			});
			expect(deps).toHaveLength(2);

			const draftDep = deps.find((d) => d.publishedVersionId === null);
			const publishedDep = deps.find((d) => d.publishedVersionId === publishedVersionId);
			expect(draftDep?.dependencyKey).toBe('n8n-nodes-base.httpRequest');
			expect(publishedDep?.dependencyKey).toBe('n8n-nodes-base.slack');
		});

		return { workflow: savedWorkflow, publishedVersionId };
	}

	describe('indexNewWorkflows', () => {
		it('keeps the node IDs of each use with its workflow, version, agent and credential state', async () => {
			const credentials = { auth: { id: 'key', name: 'Key' } };
			const agent = (id: string, agentId: string): INode => ({
				id,
				name: id,
				type: 'n8n-nodes-base.messageAnAgent',
				typeVersion: 1,
				parameters: { agentId: { value: agentId } },
				position: [0, 0],
			});
			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				const workflows = await em.save([
					newWorkflow({
						id: 'one',
						nodes: [
							{ ...agent('a', 'alpha'), credentials: { ...credentials, other: credentials.auth } },
							{ ...agent('b', 'alpha'), credentials, disabled: true },
							agent('c', 'beta'),
							{ ...agent('d', 'alpha'), typeVersion: 2 },
						],
					}),
					newWorkflow({ id: 'two', nodes: [agent('e', 'alpha')] }),
				]);
				expect(await workflowIndexService.indexNewWorkflows(workflows, ctx)).toBe(true);
			});

			const rows = await workflowDependencyRawRepo.find({ order: { id: 'ASC' } });
			expect(
				rows.map(({ workflowId, dependencyType, dependencyInfo }) => [
					workflowId,
					dependencyType,
					dependencyInfo,
				]),
			).toEqual([
				['one', 'nodeType', { nodeId: 'a', nodeVersion: 1, agentId: 'alpha' }],
				['one', 'credentialId', { nodeId: 'a', nodeVersion: 1 }],
				['one', 'credentialId', { nodeId: 'a', nodeVersion: 1 }],
				['one', 'nodeType', { nodeId: 'b', nodeVersion: 1, agentId: 'alpha' }],
				['one', 'credentialId', { nodeId: 'b', nodeVersion: 1, disabled: true }],
				['one', 'nodeType', { nodeId: 'c', nodeVersion: 1, agentId: 'beta' }],
				['one', 'nodeType', { nodeId: 'd', nodeVersion: 2, agentId: 'alpha' }],
				['two', 'nodeType', { nodeId: 'e', nodeVersion: 1, agentId: 'alpha' }],
			]);
		});

		it('writes draft rows and empty workflow markers in the create transaction', async () => {
			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				const workflows = await em.save([
					newWorkflow({ id: 'empty', nodes: [] }),
					newWorkflow({ id: 'caller', settings: { errorWorkflow: 'empty' } }),
				]);

				expect(await workflowIndexService.indexNewWorkflows(workflows, ctx)).toBe(true);
				const rows = await em.find(WorkflowDependency, { order: { dependencyType: 'ASC' } });
				expect(rows).toMatchObject([
					{ workflowId: 'caller', dependencyType: 'errorWorkflow', dependencyKey: 'empty' },
					{
						workflowId: 'caller',
						workflowVersionId: 1,
						publishedVersionId: null,
						dependencyType: 'nodeType',
						dependencyKey: 'n8n-nodes-base.scheduleTrigger',
						dependencyInfo: { nodeId: 'uuid-1234', nodeVersion: 1 },
						indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
					},
					{ workflowId: 'empty', dependencyType: 'workflowIndexed', dependencyKey: '__INDEXED__' },
				]);
			});
		});

		it('aborts the write if the database cannot create the index savepoint', async () => {
			const save = workflowRepository.runInTransaction({}, async (em, ctx) => {
				const workflow = await em.save(newWorkflow({ id: 'first' }));
				// Send an incomplete statement so the database also sees the error.
				const query = em.query.bind(em);
				vi.spyOn(em, 'query').mockImplementationOnce(async () => await query('SAVEPOINT'));
				return await workflowIndexService.indexNewWorkflows([workflow], ctx);
			});

			await expect(save).rejects.toThrow(QueryFailedError);
			expect(await workflowRepository.count()).toBe(0);
			expect(await workflowDependencyRawRepo.count()).toBe(0);
		});

		it('keeps the workflows but rolls back all index rows if a later insert fails', async () => {
			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				const [first, second] = await em.save([
					newWorkflow({ id: 'first' }),
					newWorkflow({ id: 'second' }),
				]);
				const indexed = await workflowIndexService.indexNewWorkflows(
					[
						{
							...first,
							nodes: Array.from({ length: 4_000 }, (_, i) => ({
								...first.nodes[0],
								type: 'type-' + i,
							})),
						},
						// The draft index requires the workflow version.
						{ ...second, versionCounter: undefined },
					],
					ctx,
				);

				expect(indexed).toBe(false);
			});
			expect(await workflowRepository.count()).toBe(2);
			expect(await workflowDependencyRawRepo.count()).toBe(0);
		});
	});

	describe('indexUpdatedWorkflows', () => {
		it('reuses current drafts and replaces only the changed draft at its stored version', async () => {
			const changed = await createWorkflow({ id: 'changed' });
			const unchanged = await createWorkflow({ id: 'unchanged' });
			await workflowDependencyRawRepo.insert({
				workflowId: changed.id,
				workflowVersionId: 1,
				publishedVersionId: 'published',
				dependencyType: 'nodeType',
				dependencyKey: 'live',
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
			const retained = await workflowDependencyRawRepo.find({
				where: [{ workflowId: unchanged.id }, { publishedVersionId: 'published' }],
				order: { id: 'ASC' },
			});

			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				changed.nodes = ['first', 'second'].map((id) => ({
					...changed.nodes[0],
					id,
					type: 'n8n-nodes-base.set',
				}));
				unchanged.name = 'New name';
				await em.save([changed, unchanged]);
				// SQLite returns the version from before its AFTER UPDATE trigger.
				changed.versionCounter = 1;
				expect(await workflowIndexService.indexUpdatedWorkflows([changed, unchanged], ctx)).toBe(
					true,
				);
			});

			const draft = {
				workflowId: 'changed',
				workflowVersionId: 2,
				publishedVersionId: null,
				dependencyKey: 'n8n-nodes-base.set',
			};
			expect(await workflowDependencyRawRepo.find({ order: { id: 'ASC' } })).toEqual([
				...retained,
				expect.objectContaining({ ...draft, dependencyInfo: { nodeId: 'first', nodeVersion: 1 } }),
				expect.objectContaining({ ...draft, dependencyInfo: { nodeId: 'second', nodeVersion: 1 } }),
			]);
		});

		it('repairs missing drafts, old index versions and workflow versions above the stored one', async () => {
			const missing = await createWorkflow({ id: 'missing', nodes: [] });
			const old = await createWorkflow({ id: 'old' });
			const ahead = await createWorkflow({ id: 'ahead' });
			await workflowDependencyRawRepo.update({ workflowId: old.id }, { indexVersionId: 1 });
			await workflowDependencyRawRepo.update({ workflowId: ahead.id }, { workflowVersionId: 99 });

			await workflowRepository.runInTransaction({}, async (_em, ctx) => {
				expect(await workflowIndexService.indexUpdatedWorkflows([missing, old, ahead], ctx)).toBe(
					true,
				);
			});

			const rows = await workflowDependencyRawRepo.find({ order: { workflowId: 'ASC' } });
			expect(
				rows.map((row) => [
					row.workflowId,
					row.dependencyType,
					row.workflowVersionId,
					row.indexVersionId,
				]),
			).toEqual([
				['ahead', 'nodeType', 1, WORKFLOW_DEPENDENCY_INDEX_VERSION],
				['missing', 'workflowIndexed', 1, WORKFLOW_DEPENDENCY_INDEX_VERSION],
				['old', 'nodeType', 1, WORKFLOW_DEPENDENCY_INDEX_VERSION],
			]);
		});

		it('restores the previous draft on failure so the save event can retry', async () => {
			const changed = await createWorkflow();
			const original = await workflowDependencyRawRepo.find();

			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				changed.settings = { errorWorkflow: 'handler' };
				await em.save(changed);
				Object.defineProperty(changed, 'nodes', {
					get() {
						throw new Error('Cannot read nodes');
					},
				});
				expect(await workflowIndexService.indexUpdatedWorkflows([changed], ctx)).toBe(false);
			});

			expect(await workflowDependencyRawRepo.find()).toEqual(original);
			expect(await workflowRepository.findOneByOrFail({ id: changed.id })).toMatchObject({
				settings: { errorWorkflow: 'handler' },
			});
		});
	});

	describe('indexPublishedWorkflows', () => {
		async function preparePublish(id: string) {
			const workflow = await createWorkflow({ id });
			await workflowDependencyRawRepo.insert({
				workflowId: id,
				workflowVersionId: 1,
				publishedVersionId: 'old-' + id,
				dependencyType: 'nodeType',
				dependencyKey: 'old',
			});
			workflow.activeVersionId = uuid();
			workflow.nodes = ['first', 'second'].map((nodeId) => ({
				...workflow.nodes[0],
				id: nodeId,
				type: 'n8n-nodes-base.httpRequest',
				credentials: { auth: { id: 'key', name: 'Key' } },
			}));
			await createWorkflowHistory(workflow, undefined, undefined, {
				versionId: workflow.activeVersionId,
			});
			return workflow;
		}

		it('replaces previous published rows and keeps the drafts intact', async () => {
			const workflows = [await preparePublish('one'), await preparePublish('two')];
			const readDrafts = async () =>
				await workflowDependencyRawRepo.find({
					where: { publishedVersionId: IsNull() },
					order: { id: 'ASC' },
				});
			const drafts = await readDrafts();

			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				for (const { id, activeVersionId } of workflows) {
					await em.update(WorkflowEntity, id, { activeVersionId });
				}
				expect(await workflowIndexService.indexPublishedWorkflows(workflows, ctx)).toBe(true);
			});

			expect(await readDrafts()).toEqual(drafts);
			for (const { id, activeVersionId } of workflows) {
				const published = await workflowDependencyRawRepo.find({
					where: { workflowId: id, publishedVersionId: Not(IsNull()) },
					order: { id: 'ASC' },
				});
				const ref = (nodeId: string) => ({
					publishedVersionId: activeVersionId,
					workflowVersionId: 1,
					dependencyInfo: { nodeId, nodeVersion: 1 },
				});
				expect(published).toMatchObject([
					{
						...ref('first'),
						dependencyType: 'nodeType',
						dependencyKey: 'n8n-nodes-base.httpRequest',
					},
					{ ...ref('first'), dependencyType: 'credentialId', dependencyKey: 'key' },
					{
						...ref('second'),
						dependencyType: 'nodeType',
						dependencyKey: 'n8n-nodes-base.httpRequest',
					},
					{ ...ref('second'), dependencyType: 'credentialId', dependencyKey: 'key' },
				]);
			}
		});

		it('keeps the existing draft when a workflow has no active version', async () => {
			const workflow = await createWorkflow();
			const before = await workflowDependencyRawRepo.find();

			await workflowRepository.runInTransaction({}, async (_em, ctx) => {
				expect(await workflowIndexService.indexPublishedWorkflows([workflow], ctx)).toBe(false);
			});

			expect(await workflowDependencyRawRepo.find()).toEqual(before);
		});

		it('restores previous published rows on insert failure and allows a retry', async () => {
			const workflow = await preparePublish('failed');
			const before = await workflowDependencyRawRepo.find({ order: { id: 'ASC' } });
			await workflowRepository.runInTransaction({}, async (em, ctx) => {
				await em.update(WorkflowEntity, workflow.id, { activeVersionId: workflow.activeVersionId });
				// The draft and published indexes both require a valid workflow version.
				workflow.versionCounter = Number.NaN;
				expect(await workflowIndexService.indexPublishedWorkflows([workflow], ctx)).toBe(false);
			});
			expect(await workflowDependencyRawRepo.find({ order: { id: 'ASC' } })).toEqual(before);
			expect(await workflowRepository.findOneByOrFail({ id: workflow.id })).toMatchObject({
				activeVersionId: workflow.activeVersionId,
			});
		});
	});

	describe('workflow-created event', () => {
		it('should index a new workflow with a single node', async () => {
			const owner = await createOwner();
			const workflowId = uuid();
			const versionId = uuid();

			const workflow = {
				id: workflowId,
				name: 'Test Workflow',
				active: false,
				activeVersionId: null,
				versionCounter: 1,
				versionId,
				nodes: [
					{
						id: 'node-1',
						name: 'HTTP Request',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 1,
						position: [250, 300] as [number, number],
						parameters: {},
					},
				],
				connections: {},
				settings: {},
				triggerCount: 0,
				isArchived: false,
				createdAt: new Date(),
				updatedAt: new Date(),
			} satisfies IWorkflowDb;

			const savedWorkflow = await workflowRepository.save(workflow);

			eventService.emit('workflow-created', {
				user: createUserPayload(owner),
				workflow: savedWorkflow,
				publicApi: false,
				projectId: uuid(),
				projectType: 'personal',
			});

			await retryUntil(async () => {
				const dependencies = await workflowDependencyRawRepo.find({
					where: { workflowId },
				});

				expect(dependencies).toHaveLength(1);
				expect(dependencies[0]).toMatchObject({
					workflowId,
					workflowVersionId: 1,
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.httpRequest',
					dependencyInfo: {
						nodeId: 'node-1',
						nodeVersion: 1,
					},
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
				});
			});
		});
	});

	describe('published version indexing', () => {
		it('should keep draft and published dependencies separate', async () => {
			const owner = await createOwner();
			const { workflow, publishedVersionId } = await createAndIndexDraftAndPublishedWorkflow(owner);

			await retryUntil(async () => {
				const allDependencies = await workflowDependencyRawRepo.find({
					where: { workflowId: workflow.id },
					order: { publishedVersionId: 'ASC' },
				});

				expect(allDependencies).toHaveLength(2);

				const draftDep = allDependencies.find((d) => d.publishedVersionId === null);
				expect(draftDep).toMatchObject({
					workflowId: workflow.id,
					publishedVersionId: null,
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.httpRequest',
					dependencyInfo: {
						nodeId: 'node-1',
						nodeVersion: 1,
					},
				});

				const publishedDep = allDependencies.find((d) => d.publishedVersionId !== null);
				expect(publishedDep).toMatchObject({
					workflowId: workflow.id,
					publishedVersionId,
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.slack',
					dependencyInfo: {
						nodeId: 'node-2',
						nodeVersion: 2,
					},
				});
			});
		});
	});

	describe('buildIndex (server startup re-indexing)', () => {
		const httpRequestNode: INode = {
			id: 'node-1',
			name: 'HTTP Request',
			type: 'n8n-nodes-base.httpRequest',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};

		const webhookNode: INode = {
			id: 'node-2',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 1,
			position: [200, 0],
			parameters: { path: 'my-webhook' },
		};

		const manualTriggerNode: INode = {
			id: 'node-3',
			name: 'Manual Trigger',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [400, 0],
			parameters: {},
		};

		function getDependencyKeys(
			deps: Array<{ dependencyType: string; dependencyKey: string }>,
			type: string,
		) {
			return deps.filter((d) => d.dependencyType === type).map((d) => d.dependencyKey);
		}

		it('should use published version nodes (not draft) during batch re-indexing', async () => {
			// 1. Create a workflow, publish it, then modify the draft
			const publishedNodes = [httpRequestNode, webhookNode];
			const workflow = await createWorkflow({ nodes: publishedNodes });
			await createWorkflowHistory(workflow);
			await setActiveVersion(workflow.id, workflow.versionId);

			// 2. Modify the draft nodes (different from published)
			const draftNodes = [manualTriggerNode];
			await workflowRepository.update(workflow.id, {
				nodes: draftNodes,
				versionCounter: 2,
			});

			// 3. Run buildIndex (simulates server startup re-indexing)
			await workflowIndexService.buildIndex();

			// 4. Verify the published index was built from published nodes, not draft
			const allDeps = await workflowDependencyRawRepo.find({
				where: { workflowId: workflow.id },
				order: { dependencyType: 'ASC', dependencyKey: 'ASC' },
			});

			const draftDeps = allDeps.filter((d) => d.publishedVersionId === null);
			const publishedDeps = allDeps.filter((d) => d.publishedVersionId !== null);

			// Draft index should reflect the modified nodes
			const draftNodeTypes = getDependencyKeys(draftDeps, 'nodeType').sort();
			expect(draftNodeTypes).toEqual(['n8n-nodes-base.manualTrigger']);

			// Published index should reflect the original published nodes
			const publishedNodeTypes = getDependencyKeys(publishedDeps, 'nodeType').sort();
			expect(publishedNodeTypes).toEqual(['n8n-nodes-base.httpRequest', 'n8n-nodes-base.webhook']);
			expect(getDependencyKeys(publishedDeps, 'webhookPath')).toContain('my-webhook');
		});

		it('should index the other workflows when a node has no parameters', async () => {
			// The public API accepts a node without `parameters`.
			const nodeWithoutParameters = {
				id: 'node-4',
				name: 'Execute Workflow',
				type: 'n8n-nodes-base.executeWorkflow',
				typeVersion: 1,
				position: [0, 0],
			} as unknown as INode;
			const errorTriggerNode: INode = {
				id: 'node-5',
				name: 'Error Trigger',
				type: 'n8n-nodes-base.errorTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const workflowWithoutParameters = await createWorkflow({ nodes: [nodeWithoutParameters] });
			const errorWorkflow = await createWorkflow({ nodes: [errorTriggerNode] });
			// `createWorkflow` writes index rows. Remove them, so that `buildIndex` has work to do.
			await workflowDependencyRawRepo.delete({});

			await workflowIndexService.buildIndex();

			const deps = await workflowDependencyRawRepo.find({
				where: { dependencyType: 'nodeType', publishedVersionId: IsNull() },
			});
			const keysOf = (workflowId: string) =>
				deps.filter((d) => d.workflowId === workflowId).map((d) => d.dependencyKey);
			expect(keysOf(workflowWithoutParameters.id)).toEqual(['n8n-nodes-base.executeWorkflow']);
			expect(keysOf(errorWorkflow.id)).toEqual(['n8n-nodes-base.errorTrigger']);
		});

		it('should index the other rows of a workflow when a key is too long for the index', async () => {
			// Postgres rejects a value longer than the `dependencyKey` column, and with it all
			// rows of the insert.
			const longPathWebhookNode: INode = { ...webhookNode, parameters: { path: 'a'.repeat(300) } };
			const errorTriggerNode: INode = {
				id: 'node-5',
				name: 'Error Trigger',
				type: 'n8n-nodes-base.errorTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const workflow = await createWorkflow({ nodes: [longPathWebhookNode, errorTriggerNode] });
			await workflowDependencyRawRepo.delete({});

			await workflowIndexService.updateIndexForDraft(workflow);

			const deps = await workflowDependencyRawRepo.find({ where: { workflowId: workflow.id } });
			expect(getDependencyKeys(deps, 'nodeType').sort()).toEqual([
				'n8n-nodes-base.errorTrigger',
				'n8n-nodes-base.webhook',
			]);
			expect(getDependencyKeys(deps, 'webhookPath')).toEqual([]);
		});

		it('should replace rows of a version above the version counter of the workflow', async () => {
			// An older import could lower the version counter below the version of the index rows.
			const workflow = await createWorkflow({ nodes: [manualTriggerNode] });
			const { versionCounter } = await workflowRepository.findOneByOrFail({ id: workflow.id });
			await workflowDependencyRawRepo.delete({});
			await workflowDependencyRawRepo.insert({
				workflowId: workflow.id,
				workflowVersionId: versionCounter + 5,
				publishedVersionId: null,
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.errorTrigger',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});

			await workflowIndexService.buildIndex();

			const deps = await workflowDependencyRawRepo.find({ where: { workflowId: workflow.id } });
			expect(getDependencyKeys(deps, 'nodeType')).toEqual(['n8n-nodes-base.manualTrigger']);
			expect(deps.map((d) => d.workflowVersionId)).toEqual([versionCounter]);
		});

		it('should remove published dependencies of unpublished workflows', async () => {
			const publishedWorkflow = await createWorkflow({ nodes: [httpRequestNode] });
			await createWorkflowHistory(publishedWorkflow);
			await setActiveVersion(publishedWorkflow.id, publishedWorkflow.versionId);

			const unpublishedWorkflow = await createWorkflow({ nodes: [webhookNode] });
			await createWorkflowHistory(unpublishedWorkflow);
			await setActiveVersion(unpublishedWorkflow.id, unpublishedWorkflow.versionId);

			await workflowIndexService.buildIndex();
			await workflowRepository.update(unpublishedWorkflow.id, { activeVersionId: null });

			await workflowIndexService.buildIndex();

			expect(
				await workflowDependencyRawRepo.existsBy({
					workflowId: unpublishedWorkflow.id,
					publishedVersionId: Not(IsNull()),
				}),
			).toBe(false);
			expect(
				await workflowDependencyRawRepo.existsBy({
					workflowId: unpublishedWorkflow.id,
					publishedVersionId: IsNull(),
				}),
			).toBe(true);
			expect(
				await workflowDependencyRawRepo.existsBy({
					workflowId: publishedWorkflow.id,
					publishedVersionId: publishedWorkflow.versionId,
				}),
			).toBe(true);
		});

		it('should record the error workflow from the settings in the draft index', async () => {
			const workflow = await createWorkflow({
				nodes: [httpRequestNode],
				settings: { errorWorkflow: 'error-workflow-1' },
			});
			// A newer version than the indexed one makes the startup scan pick the workflow up.
			await workflowRepository.update(workflow.id, { versionCounter: 2 });

			await workflowIndexService.buildIndex();

			const draftDeps = await workflowDependencyRawRepo.find({
				where: { workflowId: workflow.id, publishedVersionId: IsNull() },
			});
			expect(getDependencyKeys(draftDeps, 'errorWorkflow')).toEqual(['error-workflow-1']);
		});

		it('should record the error workflow from the settings in the published index', async () => {
			const workflow = await createWorkflow({
				nodes: [httpRequestNode],
				settings: { errorWorkflow: 'error-workflow-1' },
			});
			await createWorkflowHistory(workflow);
			await setActiveVersion(workflow.id, workflow.versionId);

			await workflowIndexService.buildIndex();

			const publishedDeps = await workflowDependencyRawRepo.find({
				where: { workflowId: workflow.id, publishedVersionId: Not(IsNull()) },
			});
			expect(getDependencyKeys(publishedDeps, 'errorWorkflow')).toEqual(['error-workflow-1']);
		});
	});

	describe('workflow-deactivated event (unpublish)', () => {
		const nodeWithCredential = (credentialId: string): INode => ({
			id: 'bq-node',
			name: 'Google BigQuery',
			type: 'n8n-nodes-base.googleBigQuery',
			typeVersion: 2,
			position: [0, 0],
			parameters: {},
			credentials: { googleApi: { id: credentialId, name: `Credential ${credentialId}` } },
		});

		const credentialKeys = async (workflowId: string) => {
			const deps = await workflowDependencyRawRepo.find({ where: { workflowId } });
			return deps
				.filter((d) => d.dependencyType === 'credentialId')
				.map((d) => d.dependencyKey)
				.sort();
		};

		it('should stop listing the old credential after unpublish and a draft save with a new credential', async () => {
			const owner = await createOwner();
			const oldCredentialId = 'old-credential-x';
			const newCredentialId = 'new-credential-y';

			const workflow = await createWorkflow({ nodes: [nodeWithCredential(oldCredentialId)] });
			await workflowDependencyRepository.removeDependenciesForWorkflow(workflow.id, {});
			eventService.emit('workflow-created', {
				user: createUserPayload(owner),
				workflow,
				publicApi: false,
				projectId: uuid(),
				projectType: 'personal',
			});
			await retryUntil(async () => {
				expect(await credentialKeys(workflow.id)).toEqual([oldCredentialId]);
			});

			const publishedVersionId = uuid();
			await createWorkflowHistory({ ...workflow, versionId: publishedVersionId });
			await setActiveVersion(workflow.id, publishedVersionId);
			workflow.activeVersionId = publishedVersionId;
			await workflowIndexService.updateIndexForPublished(
				workflow,
				publishedVersionId,
				workflow.nodes,
			);
			await retryUntil(async () => {
				const deps = await workflowDependencyRawRepo.find({
					where: { workflowId: workflow.id, publishedVersionId },
				});
				expect(deps.some((d) => d.dependencyKey === oldCredentialId)).toBe(true);
			});

			await workflowRepository.update(workflow.id, { active: false, activeVersionId: null });
			workflow.active = false;
			workflow.activeVersionId = null;
			eventService.emit('workflow-deactivated', {
				user: createUserPayload(owner),
				workflowId: workflow.id,
				workflow,
				publicApi: false,
				deactivatedVersionId: publishedVersionId,
			});

			workflow.nodes = [nodeWithCredential(newCredentialId)];
			workflow.versionCounter = workflow.versionCounter + 1;
			const savedWorkflow = await workflowRepository.save(workflow);
			eventService.emit('workflow-saved', {
				user: createUserPayload(owner),
				workflow: savedWorkflow,
				publicApi: false,
			});

			await retryUntil(async () => {
				expect(await credentialKeys(workflow.id)).toEqual([newCredentialId]);
			});
		});
	});

	describe('workflow-deleted event', () => {
		it('should remove both draft and published index entries', async () => {
			const owner = await createOwner();
			const { workflow } = await createAndIndexDraftAndPublishedWorkflow(owner);

			// Delete the workflow
			eventService.emit('workflow-deleted', {
				user: createUserPayload(owner),
				workflowId: workflow.id,
				workflowName: workflow.name,
				projectId: undefined,
				publicApi: false,
			});

			// Verify all entries are removed
			await retryUntil(async () => {
				const remainingDeps = await workflowDependencyRawRepo.find({
					where: { workflowId: workflow.id },
				});
				expect(remainingDeps).toHaveLength(0);
			});
		});
	});
});
