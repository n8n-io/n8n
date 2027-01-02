import {
	testDb,
	createActiveWorkflow,
	createWorkflow,
	createTeamProject,
	linkUserToProject,
} from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import {
	DataSource,
	SharedWorkflowRepository,
	TransactionRunner,
	WorkflowDependency,
	WorkflowDependencyRepository,
	WorkflowDependencies,
	WorkflowRepository,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
} from '@n8n/db';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Repository } from '@n8n/typeorm';

import { createMember, createOwner } from '../../shared/db/users';

describe('WorkflowDependencyRepository', () => {
	let workflowDependencyRepository: WorkflowDependencyRepository;
	let rawRepository: Repository<WorkflowDependency>;

	const isPostgres = process.env.DB_TYPE === 'postgresdb';

	beforeAll(async () => {
		Container.get(GlobalConfig).database.postgresdb.poolSize = 4;
		await testDb.init();
		workflowDependencyRepository = Container.get(WorkflowDependencyRepository);
		rawRepository = Container.get(DataSource).getRepository(WorkflowDependency);
	});

	beforeEach(async () => {
		// Truncate in correct order to respect foreign key constraints
		await testDb.truncate(['WorkflowDependency', 'SharedWorkflow', 'WorkflowEntity']);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('updateDependenciesForWorkflow()', () => {
		it('should insert new dependencies for a workflow with no existing dependencies', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });
			const dependencies = new WorkflowDependencies(workflow.id, 1);
			dependencies.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-123',
				dependencyInfo: { name: 'Test Credential' },
			});
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(true);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
				order: { dependencyType: 'ASC' },
			});
			expect(savedDependencies).toHaveLength(2);
			expect(savedDependencies[0]).toMatchObject({
				workflowId: workflow.id,
				workflowVersionId: 1,
				dependencyType: 'credentialId',
				dependencyKey: 'cred-123',
				dependencyInfo: { name: 'Test Credential' },
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
			expect(savedDependencies[1]).toMatchObject({
				workflowId: workflow.id,
				workflowVersionId: 1,
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
		});

		it('should replace existing dependencies with newer version', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1' });

			// Insert initial dependencies with version 1
			const initialDeps = new WorkflowDependencies(workflow.id, 1);
			initialDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-old',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				initialDeps,
				{},
			);

			// Create new dependencies with version 2
			const updatedDeps = new WorkflowDependencies(workflow.id, 2);
			updatedDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-new',
				dependencyInfo: { updated: true },
			});
			updatedDeps.add({
				dependencyType: 'webhookPath',
				dependencyKey: '/webhook/test',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				updatedDeps,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(true);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
				order: { dependencyType: 'ASC' },
			});
			expect(savedDependencies).toHaveLength(2);
			expect(savedDependencies[0].dependencyKey).toBe('cred-new');
			expect(savedDependencies[0].workflowVersionId).toBe(2);
			expect(savedDependencies[1].dependencyType).toBe('webhookPath');
			expect(savedDependencies[1].workflowVersionId).toBe(2);
		});

		it('should not update when incoming version is older than existing version', async () => {
			//
			// ARRANGE
			//
			// The stored counter is 2, so a write for version 1 is really old. With a counter
			// of 1, the version 2 rows are stale rows from an older import, which a write replaces.
			const workflow = await createWorkflow({ versionId: 'v2', versionCounter: 2, nodes: [] });

			// Insert dependencies with version 2
			const newerDeps = new WorkflowDependencies(workflow.id, 2);
			newerDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-new',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, newerDeps, {});

			// Try to update with older version 1
			const olderDeps = new WorkflowDependencies(workflow.id, 1);
			olderDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-old',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				olderDeps,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(false);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(savedDependencies).toHaveLength(1);
			expect(savedDependencies[0].dependencyKey).toBe('cred-new');
			expect(savedDependencies[0].workflowVersionId).toBe(2);
		});

		it('should replace rows an older indexer version wrote for the same workflow version', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });

			// Seed rows directly, as an older indexer version would have written them.
			await rawRepository.insert({
				workflowId: workflow.id,
				workflowVersionId: 1,
				publishedVersionId: null,
				dependencyType: 'credentialId',
				dependencyKey: 'cred-old',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
			});

			const sameVersionDeps = new WorkflowDependencies(workflow.id, 1);
			sameVersionDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-new',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				sameVersionDeps,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(true);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(savedDependencies).toHaveLength(1);
			expect(savedDependencies[0]).toMatchObject({
				dependencyKey: 'cred-new',
				workflowVersionId: 1,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
		});

		it('should not let a stale request replace rows a newer workflow version wrote', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });

			// Rows an older indexer version wrote for a newer workflow version.
			await rawRepository.insert({
				workflowId: workflow.id,
				workflowVersionId: 5,
				publishedVersionId: null,
				dependencyType: 'credentialId',
				dependencyKey: 'cred-newer',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
			});

			const staleDeps = new WorkflowDependencies(workflow.id, 3);
			staleDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-stale',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				staleDeps,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(false);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(savedDependencies).toHaveLength(1);
			expect(savedDependencies[0]).toMatchObject({
				dependencyKey: 'cred-newer',
				workflowVersionId: 5,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
			});
		});

		it('should replace rows an older indexer version wrote for a version above the current version counter', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });
			// An import can move the version counter below the version older rows recorded.
			await Container.get(WorkflowRepository).update(workflow.id, { versionCounter: 3 });

			await rawRepository.insert({
				workflowId: workflow.id,
				workflowVersionId: 5,
				publishedVersionId: null,
				dependencyType: 'credentialId',
				dependencyKey: 'cred-old',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
			});

			const currentDeps = new WorkflowDependencies(workflow.id, 3);
			currentDeps.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-current',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				currentDeps,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(true);
			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(savedDependencies).toHaveLength(1);
			expect(savedDependencies[0]).toMatchObject({
				dependencyKey: 'cred-current',
				workflowVersionId: 3,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
		});

		it('should prevent races between concurrent updates', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: '2' });

			const depsVersion1 = new WorkflowDependencies(workflow.id, 1);
			depsVersion1.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-1',
				dependencyInfo: null,
			});

			const depsVersion2 = new WorkflowDependencies(workflow.id, 2);
			depsVersion2.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-2',
				dependencyInfo: null,
			});

			//
			// ACT
			//
			// Run the two updates concurrently. Due to the versioning logic,
			// the second update should always be applied. If there's a race,
			// this test may intermittently fail.

			//
			// ASSERT
			//
			await Promise.all([
				workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, depsVersion1, {}),
				workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, depsVersion2, {}),
			]);

			const savedDependencies = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(savedDependencies).toHaveLength(1);
			expect(savedDependencies[0].workflowVersionId).toBe(2);
			expect(savedDependencies[0].dependencyKey).toBe('cred-2');
		});

		it('should not replace the rows of the live version with a delayed write for a replaced version', async () => {
			const workflow = await createActiveWorkflow({ nodes: [] });
			const live = new WorkflowDependencies(workflow.id, 1, workflow.activeVersionId);
			live.add({ dependencyType: 'nodeType', dependencyKey: 'live-trigger', dependencyInfo: null });
			await workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, live, {});

			// A write for a version that was replaced arrives late, with a higher draft counter.
			const delayed = new WorkflowDependencies(workflow.id, 2, 'replaced-version');
			delayed.add({
				dependencyType: 'nodeType',
				dependencyKey: 'replaced-trigger',
				dependencyInfo: null,
			});
			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				delayed,
				{},
			);

			expect(result).toBe(false);
			const rows = await rawRepository.find({ where: { workflowId: workflow.id } });
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				dependencyKey: 'live-trigger',
				publishedVersionId: workflow.activeVersionId,
			});
		});

		it('should write one set of rows when it replaces rows of a version above the version counter', async () => {
			const workflow = await createWorkflow({ versionId: 'v2', versionCounter: 2, nodes: [] });
			// An older import lowered the counter to 2. Rows for version 5 are stale, and rows for
			// version 2 also exist.
			await rawRepository.insert(
				[5, 2].map((workflowVersionId) => ({
					workflowId: workflow.id,
					workflowVersionId,
					publishedVersionId: null,
					dependencyType: 'nodeType' as const,
					dependencyKey: `old-v${workflowVersionId}`,
					dependencyInfo: null,
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
				})),
			);
			const dependencies = new WorkflowDependencies(workflow.id, 2);
			dependencies.add({ dependencyType: 'nodeType', dependencyKey: 'new', dependencyInfo: null });

			const result = await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			expect(result).toBe(true);
			const rows = await rawRepository.find({ where: { workflowId: workflow.id } });
			expect(rows.map((row) => row.dependencyKey)).toEqual(['new']);
		});
	});

	describe('findWorkflowCalls()', () => {
		it('should return the workflow calls of the given callers only', async () => {
			const caller = await createActiveWorkflow({ nodes: [] });
			const other = await createActiveWorkflow({ nodes: [] });
			const add = async (
				{ id: workflowId, activeVersionId }: typeof caller,
				dependencyKey: string,
			) => {
				const dependencies = new WorkflowDependencies(workflowId, 1, activeVersionId);
				dependencies.add({ dependencyType: 'workflowCall', dependencyKey, dependencyInfo: null });
				dependencies.add({
					dependencyType: 'credentialId',
					dependencyKey: 'cred',
					dependencyInfo: null,
				});
				await workflowDependencyRepository.updateDependenciesForWorkflow(
					workflowId,
					dependencies,
					{},
				);
			};
			await add(caller, 'child');
			await add(other, 'other-child');

			expect(await workflowDependencyRepository.findWorkflowCalls([caller.id], {})).toEqual([
				{ callerWorkflowId: caller.id, calledWorkflowId: 'child' },
			]);
		});
	});

	describe('findWorkflowsCallingAgent()', () => {
		let project: Project;

		beforeEach(async () => {
			project = await createTeamProject();
		});

		const messageAnAgentRow = (agentId?: string, nodeType = 'n8n-nodes-base.messageAnAgent') => ({
			dependencyType: 'nodeType',
			dependencyKey: nodeType,
			dependencyInfo: agentId
				? { nodeId: 'node', nodeVersion: 1, agentId }
				: { nodeId: 'node', nodeVersion: 1 },
		});

		const addAgentCalls = async (
			workflowId: string,
			publishedVersionId: string | null,
			agentIds: string[],
		) => {
			const dependencies = new WorkflowDependencies(workflowId, 1, publishedVersionId);
			for (const agentId of agentIds) {
				dependencies.add(messageAnAgentRow(agentId));
			}
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflowId,
				dependencies,
				{},
			);
		};

		it('should return each calling workflow once, sorted by name', async () => {
			const published = await createActiveWorkflow({ name: 'Bravo', nodes: [] }, project);
			const draftOnly = await createWorkflow(
				{ name: 'Alpha', versionId: 'v1', nodes: [] },
				project,
			);
			await addAgentCalls(published.id, null, ['agent-1', 'agent-1']);
			await addAgentCalls(published.id, published.versionId, ['agent-1']);
			await addAgentCalls(draftOnly.id, null, ['agent-1']);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([
				{ workflowId: draftOnly.id, workflowName: 'Alpha', published: false },
				{ workflowId: published.id, workflowName: 'Bravo', published: true },
			]);
		});

		it('should ignore published rows of a version that is not the current published version', async () => {
			const workflow = await createActiveWorkflow({ name: 'Stale', nodes: [] }, project);
			await addAgentCalls(workflow.id, 'old-version', ['agent-1']);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([]);
		});

		it('should find calls from the Message an Agent tool node', async () => {
			const workflow = await createWorkflow(
				{ name: 'Tool caller', versionId: 'v1', nodes: [] },
				project,
			);
			const dependencies = new WorkflowDependencies(workflow.id, 1);
			dependencies.add(messageAnAgentRow('agent-1', 'n8n-nodes-base.messageAnAgentTool'));
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([{ workflowId: workflow.id, workflowName: 'Tool caller', published: false }]);
		});

		it('should skip workflows that another project owns', async () => {
			const otherProject = await createTeamProject();
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] }, otherProject);
			await addAgentCalls(workflow.id, null, ['agent-1']);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([]);
		});

		it('should skip archived workflows', async () => {
			const archived = await createWorkflow(
				{ versionId: 'v1', nodes: [], isArchived: true },
				project,
			);
			await addAgentCalls(archived.id, null, ['agent-1']);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([]);
		});

		it('should skip other agents, rows without an agent and other node types', async () => {
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] }, project);
			const dependencies = new WorkflowDependencies(workflow.id, 1);
			dependencies.add(messageAnAgentRow('agent-2'));
			dependencies.add(messageAnAgentRow());
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: { nodeId: 'node', nodeVersion: 1, agentId: 'agent-1' },
			});
			dependencies.add({
				dependencyType: 'credentialId',
				dependencyKey: 'agent-1',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			expect(
				await workflowDependencyRepository.findWorkflowsCallingAgent('agent-1', project.id, {}),
			).toEqual([]);
		});
	});

	describe('findWorkflowsCallingAgents()', () => {
		it('returns the calls of each agent with the project that owns the workflow', async () => {
			const project = await createTeamProject();
			const otherProject = await createTeamProject();
			const published = await createActiveWorkflow({ name: 'Published', nodes: [] }, project);
			const other = await createWorkflow(
				{ name: 'Other', versionId: 'v1', nodes: [] },
				otherProject,
			);
			const archived = await createWorkflow(
				{ name: 'Archived', versionId: 'v1', nodes: [], isArchived: true },
				project,
			);
			const calls = async (
				workflowId: string,
				publishedVersionId: string | null,
				agentId: string,
			) => {
				const dependencies = new WorkflowDependencies(workflowId, 1, publishedVersionId);
				dependencies.add({
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.messageAnAgent',
					dependencyInfo: { nodeId: 'node', nodeVersion: 1, agentId },
				});
				await workflowDependencyRepository.updateDependenciesForWorkflow(
					workflowId,
					dependencies,
					{},
				);
			};
			await calls(published.id, published.versionId, 'agent-1');
			await calls(other.id, null, 'agent-2');
			await calls(archived.id, null, 'agent-1');

			const rows = await workflowDependencyRepository.findWorkflowsCallingAgents(
				['agent-1', 'agent-2', 'agent-3'],
				{},
			);

			expect(rows).toEqual(
				expect.arrayContaining([
					{
						agentId: 'agent-1',
						workflowId: published.id,
						ownerProjectId: project.id,
						publishedVersionId: published.versionId,
					},
					{
						agentId: 'agent-2',
						workflowId: other.id,
						ownerProjectId: otherProject.id,
						publishedVersionId: null,
					},
				]),
			);
			expect(rows).toHaveLength(2);
		});

		it('returns nothing for no agents, without a query', async () => {
			await expect(
				workflowDependencyRepository.findWorkflowsCallingAgents([], {}),
			).resolves.toEqual([]);
		});
	});

	describe('isCalledBy()', () => {
		it('should match workflow calls of the given published versions only', async () => {
			const workflow = await createActiveWorkflow({ nodes: [] });
			const currentVersion = workflow.activeVersionId!;
			const add = async (dependencyKey: string, publishedVersionId: string | null) => {
				const dependencies = new WorkflowDependencies(workflow.id, 1, publishedVersionId);
				dependencies.add({ dependencyType: 'workflowCall', dependencyKey, dependencyInfo: null });
				await workflowDependencyRepository.updateDependenciesForWorkflow(
					workflow.id,
					dependencies,
					{},
				);
			};
			// The write accepts only rows of the active version, so seed rows of an older one directly.
			await rawRepository.insert({
				workflowId: workflow.id,
				workflowVersionId: 1,
				publishedVersionId: 'old-version',
				dependencyType: 'workflowCall',
				dependencyKey: 'old-child',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});
			await add('draft-child', null);
			await add('child', currentVersion);

			expect(await workflowDependencyRepository.isCalledBy('child', [currentVersion], {})).toBe(
				true,
			);
			expect(await workflowDependencyRepository.isCalledBy('old-child', [currentVersion], {})).toBe(
				false,
			);
			expect(
				await workflowDependencyRepository.isCalledBy('draft-child', [currentVersion], {}),
			).toBe(false);
		});

		it('should skip other dependency types', async () => {
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });
			const dependencies = new WorkflowDependencies(workflow.id, 1, 'current-version');
			dependencies.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			expect(await workflowDependencyRepository.isCalledBy('cred', ['current-version'], {})).toBe(
				false,
			);
		});
	});

	describe('removePublishedDependenciesForUnpublishedWorkflow()', () => {
		it('should remove the published rows of an unpublished workflow and keep its draft rows', async () => {
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });
			const draft = new WorkflowDependencies(workflow.id, 1);
			draft.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-draft',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, draft, {});
			// Published rows left behind after the workflow was unpublished. The write accepts only
			// rows of the active version, so seed them directly.
			await rawRepository.insert({
				workflowId: workflow.id,
				workflowVersionId: 1,
				publishedVersionId: 'v1',
				dependencyType: 'credentialId',
				dependencyKey: 'cred-published',
				dependencyInfo: null,
				indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
			});

			const result =
				await workflowDependencyRepository.removePublishedDependenciesForUnpublishedWorkflow(
					workflow.id,
					{},
				);

			expect(result).toBe(true);
			const remaining = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(remaining).toHaveLength(1);
			expect(remaining[0]).toMatchObject({ dependencyKey: 'cred-draft', publishedVersionId: null });
		});

		it('should keep the published rows of a published workflow', async () => {
			const workflow = await createActiveWorkflow({ nodes: [] });
			const published = new WorkflowDependencies(
				workflow.id,
				workflow.versionCounter,
				workflow.versionId,
			);
			published.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-published',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(workflow.id, published, {});

			const result =
				await workflowDependencyRepository.removePublishedDependenciesForUnpublishedWorkflow(
					workflow.id,
					{},
				);

			expect(result).toBe(false);
			const remaining = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(remaining.filter((row) => row.publishedVersionId !== null)).toHaveLength(1);
		});

		describe.runIf(isPostgres)('with a concurrent published index update', () => {
			const PAUSE_WRITER = 42407001;

			it('should wait for the update instead of deadlocking', async () => {
				const dataSource = Container.get(DataSource);
				const table = dataSource.driver.escape(rawRepository.metadata.tableName);
				const workflow = await createActiveWorkflow({ nodes: [] });

				// Rows of the version that was published before. The write accepts only rows of the
				// active version, so seed them directly.
				await rawRepository.insert({
					workflowId: workflow.id,
					workflowVersionId: 1,
					publishedVersionId: 'v1',
					dependencyType: 'credentialId',
					dependencyKey: 'cred-y',
					dependencyInfo: null,
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
				});

				await dataSource.query(`CREATE FUNCTION pause_dependency_writer() RETURNS trigger LANGUAGE plpgsql AS $$
						BEGIN
							PERFORM pg_advisory_xact_lock(${PAUSE_WRITER});
							RETURN OLD;
						END $$`);
				await dataSource.query(`CREATE TRIGGER pause_dependency_writer AFTER DELETE ON ${table}
						FOR EACH ROW WHEN (OLD."workflowVersionId" = 1) EXECUTE FUNCTION pause_dependency_writer()`);

				const waitForLockWaiters = async (sql: string) =>
					await expect
						.poll(
							async () => {
								const rows = await dataSource.query<Array<{ count: string }>>(sql);
								return Number(rows[0].count);
							},
							{ timeout: 5_000 },
						)
						.toBeGreaterThanOrEqual(1);

				const newPublished = new WorkflowDependencies(workflow.id, 2, workflow.activeVersionId);
				newPublished.add({
					dependencyType: 'credentialId',
					dependencyKey: 'cred-z',
					dependencyInfo: null,
				});

				const barrier = dataSource.createQueryRunner();
				await barrier.connect();
				let writer: Promise<boolean> | undefined;
				let cleanup: Promise<boolean> | undefined;

				try {
					await barrier.query(`SELECT pg_advisory_lock(${PAUSE_WRITER})`);

					writer = workflowDependencyRepository.updateDependenciesForWorkflow(
						workflow.id,
						newPublished,
						{},
					);
					await waitForLockWaiters(
						`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = ${PAUSE_WRITER} AND NOT granted`,
					);

					cleanup = workflowDependencyRepository.removePublishedDependenciesForUnpublishedWorkflow(
						workflow.id,
						{},
					);
					await waitForLockWaiters(
						`SELECT count(*) FROM pg_stat_activity
						  WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event <> 'advisory'`,
					);

					await barrier.query(`SELECT pg_advisory_unlock(${PAUSE_WRITER})`);

					const [writerResult, cleanupResult] = await Promise.allSettled([writer, cleanup]);
					expect(writerResult).toEqual({ status: 'fulfilled', value: true });
					// The workflow is still published, so the cleanup keeps the rows of the live version.
					expect(cleanupResult).toEqual({ status: 'fulfilled', value: false });
				} finally {
					await barrier.query('SELECT pg_advisory_unlock_all()');
					await Promise.allSettled([writer, cleanup]);
					await barrier.release();
					await dataSource.query(`DROP TRIGGER pause_dependency_writer ON ${table}`);
					await dataSource.query('DROP FUNCTION pause_dependency_writer()');
				}

				const remaining = await rawRepository.find({
					where: { workflowId: workflow.id },
				});
				expect(remaining).toHaveLength(1);
				expect(remaining[0]).toMatchObject({
					dependencyKey: 'cred-z',
					publishedVersionId: workflow.activeVersionId,
				});
			}, 20_000);
		});
	});

	describe('removeDependenciesForWorkflow()', () => {
		it('should remove all dependencies for a workflow', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1' });
			const dependencies = new WorkflowDependencies(workflow.id, 1);
			dependencies.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-1',
				dependencyInfo: null,
			});
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: 'node-1',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow.id,
				dependencies,
				{},
			);

			//
			// ACT
			//
			const result = await workflowDependencyRepository.removeDependenciesForWorkflow(
				workflow.id,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(true);
			const remainingDeps = await rawRepository.find({
				where: { workflowId: workflow.id },
			});
			expect(remainingDeps).toHaveLength(0);
		});

		it('should return false when no dependencies exist to remove', async () => {
			//
			// ARRANGE
			//
			const workflow = await createWorkflow({ versionId: 'v1', nodes: [] });

			//
			// ACT
			//
			const result = await workflowDependencyRepository.removeDependenciesForWorkflow(
				workflow.id,
				{},
			);

			//
			// ASSERT
			//
			expect(result).toBe(false);
		});
	});

	describe('transaction participation', () => {
		it('should share an active TransactionRunner transaction across writes and reads', async () => {
			const transactionRunner = Container.get(TransactionRunner);
			const workflow = await createActiveWorkflow({ nodes: [] });
			const publishedVersionId = workflow.activeVersionId!;
			const dependencies = new WorkflowDependencies(workflow.id, 1, publishedVersionId);
			dependencies.add({
				dependencyType: 'workflowCall',
				dependencyKey: 'child-wf',
				dependencyInfo: null,
			});

			const abortError = new Error('rollback');
			await expect(
				transactionRunner.run({}, async (ctx) => {
					await workflowDependencyRepository.updateDependenciesForWorkflow(
						workflow.id,
						dependencies,
						ctx,
					);

					expect(await workflowDependencyRepository.findWorkflowCalls([workflow.id], ctx)).toEqual([
						{ callerWorkflowId: workflow.id, calledWorkflowId: 'child-wf' },
					]);
					expect(
						await workflowDependencyRepository.isCalledBy('child-wf', [publishedVersionId], ctx),
					).toBe(true);

					throw abortError;
				}),
			).rejects.toThrow(abortError);

			expect(await workflowDependencyRepository.findWorkflowCalls([workflow.id], {})).toEqual([]);
		});
	});
});

const ANTHROPIC = '@n8n/n8n-nodes-langchain.lmChatAnthropic';
const OPENAI = '@n8n/n8n-nodes-langchain.lmChatOpenAi';
const SLACK = 'n8n-nodes-base.slack';

/**
 * These back a context surface the agent reads to learn what a project is built out of, so the
 * thing worth asserting is the scoping: an aggregate that quietly spans projects the caller
 * cannot open would disclose what other teams use.
 */
describe('WorkflowDependencyRepository node usage', () => {
	let repository: WorkflowDependencyRepository;

	/** Roles carrying `workflow:read`, as the caller derives them from scopes. */
	const readerScope = {
		projectRoles: ['project:admin', 'project:editor'],
		workflowRoles: ['workflow:owner', 'workflow:editor'],
	};

	beforeAll(async () => {
		await testDb.init();
		repository = Container.get(WorkflowDependencyRepository);
	});

	beforeEach(async () => {
		await testDb.truncate([
			'WorkflowDependency',
			'SharedWorkflow',
			'WorkflowEntity',
			'ProjectRelation',
			'Project',
			'User',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/** A workflow holding one node per given type. `createWorkflow` indexes it on the way in, so
	 *  these tests read rows the real indexer would have written. */
	const seedWorkflow = async (
		project: Project,
		nodeTypes: string[],
		attributes: Partial<Parameters<typeof createWorkflow>[0]> = {},
	) =>
		await createWorkflow(
			{
				nodes: nodeTypes.map((type, index) => ({
					id: `node-${index}-${type}`,
					name: `${type}-${index}`,
					parameters: {},
					position: [0, 0] as [number, number],
					type,
					typeVersion: 1,
				})),
				...attributes,
			},
			project,
		);

	describe('countNodeTypeUsage()', () => {
		it('counts only workflows in projects the user belongs to', async () => {
			//
			// ARRANGE
			//
			const member = await createMember();
			const theirs = await createTeamProject('theirs');
			await linkUserToProject(member, theirs, 'project:editor');
			const someoneElses = await createTeamProject('someone-elses');

			await seedWorkflow(theirs, [ANTHROPIC]);
			await seedWorkflow(theirs, [ANTHROPIC, SLACK]);
			await seedWorkflow(someoneElses, [OPENAI]);

			//
			// ACT
			//
			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			//
			// ASSERT
			//
			expect(result.workflowsInScope).toBe(2);
			expect(result.nodeTypes).toEqual([
				{ nodeType: ANTHROPIC, workflowCount: 2 },
				{ nodeType: SLACK, workflowCount: 1 },
			]);
			// The whole point of the scoping: the other project's choice must not leak.
			expect(result.nodeTypes.map((row) => row.nodeType)).not.toContain(OPENAI);
		});

		it('narrows to one project when given a projectId', async () => {
			const member = await createMember();
			const first = await createTeamProject('first');
			const second = await createTeamProject('second');
			await linkUserToProject(member, first, 'project:editor');
			await linkUserToProject(member, second, 'project:editor');

			await seedWorkflow(first, [ANTHROPIC]);
			await seedWorkflow(second, [OPENAI]);

			const result = await repository.countNodeTypeUsage(
				member,
				{ ...readerScope, projectId: first.id },
				50,
				{},
			);

			expect(result.workflowsInScope).toBe(1);
			expect(result.nodeTypes).toEqual([{ nodeType: ANTHROPIC, workflowCount: 1 }]);
		});

		it('counts a node type once per workflow however many instances it holds', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			await seedWorkflow(project, [SLACK, SLACK, SLACK]);

			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(result.nodeTypes).toEqual([{ nodeType: SLACK, workflowCount: 1 }]);
		});

		it('excludes archived workflows from the counts and the denominator', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			await seedWorkflow(project, [ANTHROPIC]);
			await seedWorkflow(project, [OPENAI], { isArchived: true });

			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(result.workflowsInScope).toBe(1);
			expect(result.nodeTypes).toEqual([{ nodeType: ANTHROPIC, workflowCount: 1 }]);
		});

		it('reads draft rows, not published ones', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			const workflow = await seedWorkflow(project, [ANTHROPIC]);
			// A published snapshot of the same workflow, which must not double-count or override
			// what the draft says the workflow currently contains.
			const published = new WorkflowDependencies(workflow.id, 2, 'published-version-id');
			published.add({ dependencyType: 'nodeType', dependencyKey: OPENAI, dependencyInfo: null });
			await repository.updateDependenciesForWorkflow(workflow.id, published, {});

			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(result.nodeTypes).toEqual([{ nodeType: ANTHROPIC, workflowCount: 1 }]);
		});

		it('counts every project for a user with global workflow:read', async () => {
			const owner = await createOwner();
			const first = await createTeamProject('first');
			const second = await createTeamProject('second');

			await seedWorkflow(first, [ANTHROPIC]);
			await seedWorkflow(second, [OPENAI]);

			const result = await repository.countNodeTypeUsage(owner, readerScope, 50, {});

			expect(result.workflowsInScope).toBe(2);
			expect(result.nodeTypes).toEqual([
				{ nodeType: ANTHROPIC, workflowCount: 1 },
				{ nodeType: OPENAI, workflowCount: 1 },
			]);
		});

		it('returns nothing for a user who belongs to no project', async () => {
			const member = await createMember();
			const someoneElses = await createTeamProject('someone-elses');
			await seedWorkflow(someoneElses, [ANTHROPIC]);

			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(result).toEqual({ workflowsInScope: 0, nodeTypes: [], truncated: false });
		});

		it('caps the histogram at the limit and says the list is cut', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			// One workflow per type, so every type has the same count and only the limit decides
			// how many come back.
			await seedWorkflow(project, [ANTHROPIC]);
			await seedWorkflow(project, [OPENAI]);
			await seedWorkflow(project, [SLACK]);

			const capped = await repository.countNodeTypeUsage(member, readerScope, 2, {});
			const complete = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(capped.nodeTypes).toHaveLength(2);
			expect(capped.truncated).toBe(true);
			// The denominator still describes the whole scope, not the shown rows.
			expect(capped.workflowsInScope).toBe(3);

			expect(complete.nodeTypes).toHaveLength(3);
			expect(complete.truncated).toBe(false);
		});

		it('keeps the most-used types when it cuts', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			await seedWorkflow(project, [ANTHROPIC, SLACK]);
			await seedWorkflow(project, [ANTHROPIC]);
			await seedWorkflow(project, [OPENAI]);

			const result = await repository.countNodeTypeUsage(member, readerScope, 1, {});

			expect(result.nodeTypes).toEqual([{ nodeType: ANTHROPIC, workflowCount: 2 }]);
			expect(result.truncated).toBe(true);
		});
	});

	describe('findWorkflowsUsingNodeType()', () => {
		it('returns the workflows using a type, most recently updated first, and scopes them', async () => {
			const member = await createMember();
			const theirs = await createTeamProject('theirs');
			await linkUserToProject(member, theirs, 'project:editor');
			const someoneElses = await createTeamProject('someone-elses');

			const older = await seedWorkflow(theirs, [ANTHROPIC], { name: 'older' });
			const newer = await seedWorkflow(theirs, [ANTHROPIC], { name: 'newer' });
			await seedWorkflow(theirs, [OPENAI], { name: 'different type' });
			await seedWorkflow(someoneElses, [ANTHROPIC], { name: 'out of scope' });

			// Make the ordering deterministic rather than relying on insertion timing.
			await Container.get(WorkflowRepository).update(older.id, {
				updatedAt: new Date('2020-01-01T00:00:00.000Z'),
			});
			await Container.get(WorkflowRepository).update(newer.id, {
				updatedAt: new Date('2030-01-01T00:00:00.000Z'),
			});

			const rows = await repository.findWorkflowsUsingNodeType(
				member,
				readerScope,
				ANTHROPIC,
				10,
				{},
			);

			expect(rows.map((row) => row.name)).toEqual(['newer', 'older']);
			expect(rows[0].workflowId).toBe(newer.id);
			expect(rows[0].updatedAt).toBeInstanceOf(Date);
		});

		it('respects the limit', async () => {
			const member = await createMember();
			const project = await createTeamProject('project');
			await linkUserToProject(member, project, 'project:editor');

			await seedWorkflow(project, [SLACK]);
			await seedWorkflow(project, [SLACK]);
			await seedWorkflow(project, [SLACK]);

			const rows = await repository.findWorkflowsUsingNodeType(member, readerScope, SLACK, 2, {});

			expect(rows).toHaveLength(2);
		});
	});

	describe('scale', () => {
		// The design this replaces passed the workflow ids in as bind parameters, which caps out at
		// SQLite's 999-variable limit. Scope is a subquery here, so the assertion is that the counts
		// are exact past that point — not merely that nothing threw.
		it('returns exact counts for a project larger than the bind-parameter limit', async () => {
			const member = await createMember();
			const project = await createTeamProject('large');
			await linkUserToProject(member, project, 'project:editor');

			const workflowCount = 1_200;
			const anthropicCount = 700;

			const workflowRepository = Container.get(WorkflowRepository);
			const sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
			const rawDependencyRepository = Container.get(DataSource).getRepository(WorkflowDependency);

			// Built directly rather than through `createWorkflow` so the seed stays a few bulk
			// inserts instead of 1,200 round trips per table.
			const workflows = Array.from({ length: workflowCount }, (_, index) =>
				workflowRepository.create({
					name: `workflow-${index}`,
					active: false,
					isArchived: false,
					nodes: [],
					connections: {},
					nodeGroups: [],
					settings: {},
					versionId: `version-${index}`,
				}),
			);
			// Chunked: a single multi-row INSERT of this many rows exceeds SQLite's expression-tree
			// depth limit, which is a property of the seed, not of the query under test.
			const insertInChunks = async <T>(rows: T[], insert: (chunk: T[]) => Promise<unknown>) => {
				for (let index = 0; index < rows.length; index += 200) {
					await insert(rows.slice(index, index + 200));
				}
			};

			await insertInChunks(workflows, async (chunk) => await workflowRepository.insert(chunk));
			await insertInChunks(
				workflows.map((workflow) =>
					sharedWorkflowRepository.create({
						projectId: project.id,
						workflowId: workflow.id,
						role: 'workflow:owner',
					}),
				),
				async (chunk) => await sharedWorkflowRepository.insert(chunk),
			);
			await insertInChunks(
				workflows.map((workflow, index) => ({
					workflowId: workflow.id,
					workflowVersionId: 1,
					publishedVersionId: null,
					dependencyType: 'nodeType' as const,
					dependencyKey: index < anthropicCount ? ANTHROPIC : OPENAI,
					dependencyInfo: null,
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION,
				})),
				async (chunk) => await rawDependencyRepository.insert(chunk),
			);

			const result = await repository.countNodeTypeUsage(member, readerScope, 50, {});

			expect(result.workflowsInScope).toBe(workflowCount);
			expect(result.nodeTypes).toEqual([
				{ nodeType: ANTHROPIC, workflowCount: anthropicCount },
				{ nodeType: OPENAI, workflowCount: workflowCount - anthropicCount },
			]);
		});
	});
});
