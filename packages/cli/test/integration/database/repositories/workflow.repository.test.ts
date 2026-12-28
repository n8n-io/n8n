import {
	createTeamProject,
	createWorkflowWithHistory,
	createActiveWorkflow,
	createWorkflow,
	testDb,
	getWorkflowById,
	setActiveVersion,
} from '@n8n/backend-test-utils';
import {
	DataSource,
	DbConnectionOptions,
	SharedWorkflow,
	WorkflowRepository,
	WorkflowDependency,
	WorkflowDependencyRepository,
	WorkflowDependencies,
	WORKFLOW_DEPENDENCY_INDEX_VERSION,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { Scope } from '@n8n/permissions';

import { createTestRun } from '../../shared/db/evaluation';

// Test helper functions
async function shareWorkflowsToProject(
	workflows: Array<{ id: string }>,
	projectId: string,
	role: 'workflow:editor' | 'workflow:owner',
) {
	const { SharedWorkflowRepository } = await import('@n8n/db');
	const sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
	await sharedWorkflowRepository.save(
		workflows.map((w) => ({
			workflowId: w.id,
			projectId,
			role,
		})),
	);
}

function expectWorkflowsMatch(
	oldWorkflows: Array<Record<string, unknown> & { id: string }>,
	newWorkflows: Array<Record<string, unknown> & { id: string }>,
) {
	// Sort by ID for consistent order-independent comparison
	const oldSorted = [...oldWorkflows].sort((a, b) => a.id.localeCompare(b.id));
	const newSorted = [...newWorkflows].sort((a, b) => a.id.localeCompare(b.id));

	// Vitest's toEqual does deep recursive comparison of all fields
	expect(newSorted).toEqual(oldSorted);
}

describe('WorkflowRepository', () => {
	beforeAll(async () => {
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate([
			'WorkflowDependency',
			'WorkflowEntity',
			'WorkflowHistory',
			'WorkflowPublishHistory',
		]);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	describe('getActiveIds', () => {
		it('should return all active workflow IDs when invoked without maxResults', async () => {
			//
			// ARRANGE
			//
			const workflows = await Promise.all([
				createActiveWorkflow(),
				createWorkflowWithHistory(),
				createWorkflowWithHistory(),
			]);

			//
			// ACT
			//
			const activeIds = await Container.get(WorkflowRepository).getActiveIds();

			//
			// ASSERT
			//
			expect(activeIds).toEqual([workflows[0].id]);
			expect(activeIds).toHaveLength(1);
		});

		it('should return a capped number of active workflow IDs when invoked with maxResults', async () => {
			//
			// ARRANGE
			//
			await Promise.all([
				createActiveWorkflow(),
				createWorkflowWithHistory(),
				createActiveWorkflow(),
			]);

			//
			// ACT
			//
			const activeIds = await Container.get(WorkflowRepository).getActiveIds({ maxResults: 1 });

			//
			// ASSERT
			//
			expect(activeIds).toHaveLength(1);
		});
	});

	describe('getAllActiveIds', () => {
		it('should exclude archived workflows', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const activeNonArchived = await createActiveWorkflow();
			const activeArchived = await createActiveWorkflow();
			await workflowRepository.update(activeArchived.id, { isArchived: true });

			const activeIds = await workflowRepository.getAllActiveIds();

			expect(activeIds).toEqual([activeNonArchived.id]);
		});
	});

	describe('getWorkflowsWithEvaluationCount', () => {
		it('should return 0 when no workflows have test runs', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			await createWorkflow();
			await createWorkflow();

			//
			// ACT
			//
			const count = await workflowRepository.getWorkflowsWithEvaluationCount();

			//
			// ASSERT
			//
			expect(count).toBe(0);
		});

		it('should return correct count when some workflows have test runs', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow1 = await createWorkflow();
			await createWorkflow();
			const workflow3 = await createWorkflow();

			await createTestRun(workflow1.id);
			await createTestRun(workflow3.id);

			//
			// ACT
			//
			const count = await workflowRepository.getWorkflowsWithEvaluationCount();

			//
			// ASSERT
			//
			expect(count).toBe(2);
		});

		it('should count each workflow only once even with multiple test runs', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow1 = await createWorkflow();
			const workflow2 = await createWorkflow();

			await createTestRun(workflow1.id);
			await createTestRun(workflow1.id);
			await createTestRun(workflow1.id);
			await createTestRun(workflow2.id);
			await createTestRun(workflow2.id);

			//
			// ACT
			//
			const count = await workflowRepository.getWorkflowsWithEvaluationCount();

			//
			// ASSERT
			//
			expect(count).toBe(2);
		});
	});

	describe('versionCounter trigger', () => {
		it('should bump versionCounter when nodes change', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflow();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.update(workflow.id, {
				nodes: [
					{
						id: 'new-node',
						name: 'New Node',
						type: 'n8n-nodes-base.httpRequest',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
			});

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion + 1);
		});

		it('should bump versionCounter when settings change', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflow();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.update(workflow.id, {
				settings: { errorWorkflow: 'some-other-workflow' },
			});

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion + 1);
		});

		it('should not bump versionCounter when triggerCount changes', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflow();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.updateWorkflowTriggerCount(workflow.id, 42);

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion);
			expect(updated?.triggerCount).toBe(42);
		});

		it('should not bump versionCounter when active state changes', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflowWithHistory();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.update(workflow.id, {
				active: true,
				activeVersionId: workflow.versionId,
			});

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion);
		});

		it('should not bump versionCounter when name or description changes', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflow();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.update(workflow.id, {
				name: 'Renamed Workflow',
				description: 'Something new',
			});

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion);
		});

		it('should not bump versionCounter when isArchived changes', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			const workflow = await createWorkflow();
			const initialVersion = workflow.versionCounter;

			await workflowRepository.update(workflow.id, { isArchived: true });

			const updated = await getWorkflowById(workflow.id);
			expect(updated?.versionCounter).toBe(initialVersion);
		});
	});

	describe('isActive()', () => {
		it('should return `true` for active workflow in storage', async () => {
			const workflowRepository = Container.get(WorkflowRepository);

			const workflow = await createWorkflowWithHistory();
			await setActiveVersion(workflow.id, workflow.versionId);

			await expect(workflowRepository.isActive(workflow.id)).resolves.toBe(true);
		});

		it('should return `false` for inactive workflow in storage', async () => {
			const workflowRepository = Container.get(WorkflowRepository);

			const workflow = await createWorkflowWithHistory();

			await expect(workflowRepository.isActive(workflow.id)).resolves.toBe(false);
		});
	});

	describe('findWorkflowsNeedingIndexing', () => {
		it('should return workflows with no dependencies or outdated dependencies', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			const workflowDependencyRepository = Container.get(WorkflowDependencyRepository);

			// Workflow 1: No dependencies (empty nodes so no auto-added dependencies)
			const workflow1 = await createWorkflow({ versionCounter: 5, nodes: [] });

			// Workflow 2: Has dependencies but with outdated version
			const workflow2 = await createWorkflow({ versionCounter: 10, nodes: [] });
			const dependencies2 = new WorkflowDependencies(workflow2.id, 7);
			dependencies2.add({
				dependencyType: 'credentialId',
				dependencyKey: 'cred-123',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow2.id,
				dependencies2,
				{},
			);

			// Workflow 3: Has up-to-date dependencies
			const workflow3 = await createWorkflow({ versionCounter: 15, nodes: [] });
			const dependencies3 = new WorkflowDependencies(workflow3.id, 15);
			dependencies3.add({
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				workflow3.id,
				dependencies3,
				{},
			);

			//
			// ACT
			//
			const workflowsNeedingIndexing = await workflowRepository.findWorkflowsNeedingIndexing();

			//
			// ASSERT
			//
			expect(workflowsNeedingIndexing).toHaveLength(2);
			const workflowIds = workflowsNeedingIndexing.map((w) => w.id);
			expect(workflowIds).toContain(workflow1.id);
			expect(workflowIds).toContain(workflow2.id);
			expect(workflowIds).not.toContain(workflow3.id);
		});

		it('should return workflows whose rows an older indexer version wrote', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			const workflowDependencyRepository = Container.get(WorkflowDependencyRepository);

			// Indexed at the current version counter, but by an older indexer version.
			const outdatedWorkflow = await createWorkflow({ versionCounter: 3, nodes: [] });
			await Container.get(DataSource)
				.getRepository(WorkflowDependency)
				.insert({
					workflowId: outdatedWorkflow.id,
					workflowVersionId: 3,
					publishedVersionId: null,
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.httpRequest',
					dependencyInfo: null,
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
				});

			// Indexed by the current indexer version.
			const currentWorkflow = await createWorkflow({ versionCounter: 3, nodes: [] });
			const dependencies = new WorkflowDependencies(currentWorkflow.id, 3);
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				currentWorkflow.id,
				dependencies,
				{},
			);

			//
			// ACT
			//
			const workflowsNeedingIndexing = await workflowRepository.findWorkflowsNeedingIndexing();

			//
			// ASSERT
			//
			const workflowIds = workflowsNeedingIndexing.map((w) => w.id);
			expect(workflowIds).toContain(outdatedWorkflow.id);
			expect(workflowIds).not.toContain(currentWorkflow.id);
		});

		it('should respect the batch size limit', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);

			// Create 5 workflows with no dependencies (empty nodes so no auto-added dependencies)
			for (let i = 0; i < 5; i++) {
				await createWorkflow({ versionCounter: 1, nodes: [] });
			}

			//
			// ACT
			//
			const batchSize = 3;
			const workflowsNeedingIndexing =
				await workflowRepository.findWorkflowsNeedingIndexing(batchSize);

			//
			// ASSERT
			//
			expect(workflowsNeedingIndexing).toHaveLength(batchSize);
		});
	});

	describe('findWorkflowsNeedingPublishedVersionIndexing', () => {
		it('should return active workflows with missing or outdated published rows', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			const workflowDependencyRepository = Container.get(WorkflowDependencyRepository);

			// Active, but no published dependency rows exist.
			const unindexedWorkflow = await createActiveWorkflow();

			// Published rows exist, but an older indexer version wrote them.
			const outdatedWorkflow = await createActiveWorkflow();
			await Container.get(DataSource)
				.getRepository(WorkflowDependency)
				.insert({
					workflowId: outdatedWorkflow.id,
					workflowVersionId: 1,
					publishedVersionId: outdatedWorkflow.activeVersionId,
					dependencyType: 'nodeType',
					dependencyKey: 'n8n-nodes-base.httpRequest',
					dependencyInfo: null,
					indexVersionId: WORKFLOW_DEPENDENCY_INDEX_VERSION - 1,
				});

			// Published rows exist at the current indexer version.
			const currentWorkflow = await createActiveWorkflow();
			const dependencies = new WorkflowDependencies(
				currentWorkflow.id,
				1,
				currentWorkflow.activeVersionId,
			);
			dependencies.add({
				dependencyType: 'nodeType',
				dependencyKey: 'n8n-nodes-base.httpRequest',
				dependencyInfo: null,
			});
			await workflowDependencyRepository.updateDependenciesForWorkflow(
				currentWorkflow.id,
				dependencies,
				{},
			);

			//
			// ACT
			//
			const workflowsNeedingIndexing =
				await workflowRepository.findWorkflowsNeedingPublishedVersionIndexing();

			//
			// ASSERT
			//
			const workflowIds = workflowsNeedingIndexing.map((w) => w.id);
			expect(workflowIds).toContain(unindexedWorkflow.id);
			expect(workflowIds).toContain(outdatedWorkflow.id);
			expect(workflowIds).not.toContain(currentWorkflow.id);
		});
	});

	describe('findWorkflowsWithNodeType', () => {
		it('should return workflows that have the specified node type in workflow_dependency', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);

			// Workflow 1: Has chat trigger node type
			const workflow1 = await createWorkflow({
				nodes: [
					{
						id: 'node1',
						type: 'n8n-nodes-base.chatTrigger',
						name: 'Chat',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			// Workflow 2: Has HTTP request node type (different)
			const workflow2 = await createWorkflow({
				nodes: [
					{
						id: 'node2',
						type: 'n8n-nodes-base.httpRequest',
						name: 'HTTP',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			// Workflow 3: Also has chat trigger node type
			const workflow3 = await createWorkflow({
				nodes: [
					{
						id: 'node3',
						type: 'n8n-nodes-base.chatTrigger',
						name: 'Chat 2',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			//
			// ACT
			//
			const workflows = await workflowRepository.findWorkflowsWithNodeType([
				'n8n-nodes-base.chatTrigger',
			]);

			//
			// ASSERT
			//
			expect(workflows).toHaveLength(2);
			const workflowIds = workflows.map((w) => w.id);
			expect(workflowIds).toContain(workflow1.id);
			expect(workflowIds).toContain(workflow3.id);
			expect(workflowIds).not.toContain(workflow2.id);
		});

		it('should return workflows matching any of the specified node types', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);

			// Workflow 1: Has chat trigger
			const workflow1 = await createWorkflow({
				nodes: [
					{
						id: 'node1',
						type: 'n8n-nodes-base.chatTrigger',
						name: 'Chat',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			// Workflow 2: Has webhook trigger
			const workflow2 = await createWorkflow({
				nodes: [
					{
						id: 'node2',
						type: 'n8n-nodes-base.webhook',
						name: 'Webhook',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			// Workflow 3: Has neither (just set node)
			const workflow3 = await createWorkflow({
				nodes: [
					{
						id: 'node3',
						type: 'n8n-nodes-base.set',
						name: 'Set',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			//
			// ACT
			//
			const workflows = await workflowRepository.findWorkflowsWithNodeType([
				'n8n-nodes-base.chatTrigger',
				'n8n-nodes-base.webhook',
			]);

			//
			// ASSERT
			//
			expect(workflows).toHaveLength(2);
			const workflowIds = workflows.map((w) => w.id);
			expect(workflowIds).toContain(workflow1.id);
			expect(workflowIds).toContain(workflow2.id);
			expect(workflowIds).not.toContain(workflow3.id);
		});

		it('should return empty array when no workflows match', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);

			await createWorkflow({
				nodes: [
					{
						id: 'node1',
						type: 'n8n-nodes-base.httpRequest',
						name: 'HTTP',
						parameters: {},
						typeVersion: 1,
						position: [0, 0],
					},
				],
			});

			//
			// ACT
			//
			const workflows = await workflowRepository.findWorkflowsWithNodeType([
				'n8n-nodes-base.chatTrigger',
			]);

			//
			// ASSERT
			//
			expect(workflows).toHaveLength(0);
		});

		it('should return empty array when workflow_dependency table is empty', async () => {
			//
			// ARRANGE
			//
			const workflowRepository = Container.get(WorkflowRepository);
			// Create workflow with no nodes, so no dependencies are added
			await createWorkflow({ nodes: [] });

			//
			// ACT
			//
			const workflows = await workflowRepository.findWorkflowsWithNodeType([
				'n8n-nodes-base.chatTrigger',
			]);

			//
			// ASSERT
			//
			expect(workflows).toHaveLength(0);
		});
	});

	describe.runIf(process.env.DB_TYPE === 'postgresdb')('unpublishVersionOwnedBy', () => {
		it('keeps the version published when another transaction moves the workflow away and commits', async () => {
			const projectA = await createTeamProject();
			const projectB = await createTeamProject();
			const workflow = await createActiveWorkflow({}, projectB);
			const moveDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await moveDataSource.initialize();
			const sharedTable = moveDataSource
				.getMetadata(SharedWorkflow)
				.tablePath.split('.')
				.map((part) => `"${part}"`)
				.join('.');
			const otherMove = moveDataSource.createQueryRunner();
			await otherMove.startTransaction();
			await otherMove.query(
				`UPDATE ${sharedTable} SET "projectId" = $1 WHERE "workflowId" = $2 AND "role" = 'workflow:owner'`,
				[projectA.id, workflow.id],
			);

			let settled = false;
			const unpublished = Container.get(WorkflowRepository)
				.unpublishVersionOwnedBy(
					workflow.id,
					workflow.activeVersionId!,
					projectB.id,
					workflow.updatedAt,
					{},
				)
				.finally(() => {
					settled = true;
				});
			let waitingLocks = 0;
			for (let attempt = 0; !settled && waitingLocks === 0 && attempt < 100; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				const [row]: Array<{ count: number }> = await otherMove.query(
					'SELECT count(*)::int AS count FROM pg_locks WHERE NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())',
				);
				waitingLocks = row.count;
			}
			await otherMove.commitTransaction();
			await otherMove.release();
			await moveDataSource.destroy();

			expect({
				unpublished: await unpublished,
				activeVersionId: (await getWorkflowById(workflow.id))?.activeVersionId,
			}).toEqual({ unpublished: false, activeVersionId: workflow.activeVersionId });
		});
	});

	describe('hasAnyWorkflowsWithErrorWorkflow', () => {
		it('should return false when no workflows have error workflow configured', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			await createWorkflow({ settings: {} });
			await createWorkflow({ settings: { executionOrder: 'v1' } });

			const result = await workflowRepository.hasAnyWorkflowsWithErrorWorkflow();

			expect(result).toBe(false);
		});

		it('should return true when at least one workflow has error workflow configured', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			await createWorkflow({ settings: {} });
			await createWorkflow({ settings: { errorWorkflow: 'error-workflow-id-123' } });

			const result = await workflowRepository.hasAnyWorkflowsWithErrorWorkflow();

			expect(result).toBe(true);
		});

		it('should return true when multiple workflows have error workflow configured', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			await createWorkflow({ settings: { errorWorkflow: 'error-workflow-1' } });
			await createWorkflow({ settings: { errorWorkflow: 'error-workflow-2' } });
			await createWorkflow({ settings: {} });

			const result = await workflowRepository.hasAnyWorkflowsWithErrorWorkflow();

			expect(result).toBe(true);
		});

		it('should return false when workflows have null settings', async () => {
			const workflowRepository = Container.get(WorkflowRepository);
			await createWorkflow({ settings: null as any });

			const result = await workflowRepository.hasAnyWorkflowsWithErrorWorkflow();

			expect(result).toBe(false);
		});
	});

	describe('getManyAndCountWithSharingSubquery', () => {
		let workflowRepository: WorkflowRepository;

		beforeEach(async () => {
			await testDb.truncate([
				'SharedWorkflow',
				'ProjectRelation',
				'WorkflowEntity',
				'Project',
				'User',
			]);
			workflowRepository = Container.get(WorkflowRepository);
		});

		it('should fetch workflows using subquery for standard user with roles', async () => {
			// ARRANGE
			const { createMember } = await import('../../shared/db/users.js');
			const { createTeamProject, linkUserToProject } = await import('@n8n/backend-test-utils');

			const member = await createMember();
			const teamProject = await createTeamProject('test-project');
			await linkUserToProject(member, teamProject, 'project:editor');

			const workflows = await Promise.all([
				createWorkflow({ name: 'Team Workflow 1' }),
				createWorkflow({ name: 'Team Workflow 2' }),
			]);

			await shareWorkflowsToProject(workflows, teamProject.id, 'workflow:editor');

			const sharingOptions = {
				scopes: ['workflow:read'] as Scope[],
				projectRoles: ['project:editor'],
				workflowRoles: ['workflow:editor'],
			};

			// ACT
			const result = await workflowRepository.getManyAndCountWithSharingSubquery(
				member,
				sharingOptions,
				{},
			);

			// ASSERT
			expect(result.workflows).toHaveLength(2);
			expect(result.count).toBe(2);
			expect(result.workflows.map((w) => w.name)).toEqual(
				expect.arrayContaining(['Team Workflow 1', 'Team Workflow 2']),
			);
		});

		it('should handle personal project filtering correctly', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Personal Workflow 1' }),
				createWorkflow({ name: 'Personal Workflow 2' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			// ACT
			const result = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				{ isPersonalProject: true, personalProjectOwnerId: owner.id },
				{ filter: { projectId: personalProject.id } },
			);

			// ASSERT
			expect(result.workflows).toHaveLength(2);
			expect(result.count).toBe(2);
		});

		it('should handle onlySharedWithMe filter correctly', async () => {
			// ARRANGE
			const { createMember } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');

			const member = await createMember();
			const memberPersonalProject = await getPersonalProject(member);

			const sharedWorkflow = await createWorkflow({ name: 'Shared Workflow' });
			await shareWorkflowsToProject([sharedWorkflow], memberPersonalProject.id, 'workflow:editor');

			// ACT
			const result = await workflowRepository.getManyAndCountWithSharingSubquery(
				member,
				{ onlySharedWithMe: true },
				{},
			);

			// ASSERT
			expect(result.workflows).toHaveLength(1);
			expect(result.count).toBe(1);
			expect(result.workflows[0].name).toBe('Shared Workflow');
		});

		it('should apply filters correctly with subquery approach', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Test Workflow Alpha' }),
				createWorkflow({ name: 'Test Workflow Beta' }),
				createWorkflow({ name: 'Production Workflow' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			// ACT
			const result = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				{ isPersonalProject: true, personalProjectOwnerId: owner.id },
				{ filter: { projectId: personalProject.id, query: 'Test' } },
			);

			// ASSERT
			expect(result.workflows).toHaveLength(2);
			expect(result.count).toBe(2);
			expect(result.workflows.map((w) => w.name)).toEqual(
				expect.arrayContaining(['Test Workflow Alpha', 'Test Workflow Beta']),
			);
		});

		it('should handle pagination correctly with subquery approach', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Workflow 1' }),
				createWorkflow({ name: 'Workflow 2' }),
				createWorkflow({ name: 'Workflow 3' }),
				createWorkflow({ name: 'Workflow 4' }),
				createWorkflow({ name: 'Workflow 5' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			const sharingOptions = { isPersonalProject: true, personalProjectOwnerId: owner.id };

			// ACT
			const page1 = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				sharingOptions,
				{
					filter: { projectId: personalProject.id },
					take: 2,
					skip: 0,
				},
			);

			const page2 = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				sharingOptions,
				{
					filter: { projectId: personalProject.id },
					take: 2,
					skip: 2,
				},
			);

			// ASSERT
			expect(page1.workflows).toHaveLength(2);
			expect(page1.count).toBe(5);
			expect(page2.workflows).toHaveLength(2);
			expect(page2.count).toBe(5);

			// Verify no overlap between pages
			const page1Ids = page1.workflows.map((w) => w.id);
			const page2Ids = page2.workflows.map((w) => w.id);
			const intersection = page1Ids.filter((id) => page2Ids.includes(id));
			expect(intersection).toHaveLength(0);
		});
	});

	describe('getWorkflowsAndFoldersWithCountWithSharingSubquery', () => {
		let workflowRepository: WorkflowRepository;

		beforeEach(async () => {
			await testDb.truncate([
				'SharedWorkflow',
				'ProjectRelation',
				'WorkflowEntity',
				'Folder',
				'Project',
				'User',
			]);
			workflowRepository = Container.get(WorkflowRepository);
		});

		it('should fetch both workflows and folders using subquery approach', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');
			const { createFolder } = await import('../../shared/db/folders.js');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflow = await createWorkflow({ name: 'Workflow 1' });
			await shareWorkflowsToProject([workflow], personalProject.id, 'workflow:owner');
			await createFolder(personalProject, { name: 'Folder 1' });

			// ACT
			const [results, count] =
				await workflowRepository.getWorkflowsAndFoldersWithCountWithSharingSubquery(
					owner,
					{ isPersonalProject: true, personalProjectOwnerId: owner.id },
					{ filter: { projectId: personalProject.id } },
				);

			// ASSERT
			expect(count).toBe(2);
			expect(results).toHaveLength(2);

			const resources = results.map((r) => r.resource);
			expect(resources).toContain('workflow');
			expect(resources).toContain('folder');
		});

		it('should handle complex filtering in union query with subquery', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');
			const { createFolder } = await import('../../shared/db/folders.js');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Search Workflow' }),
				createWorkflow({ name: 'Other Workflow' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			await createFolder(personalProject, { name: 'Search Folder' });
			await createFolder(personalProject, { name: 'Other Folder' });

			// ACT
			const [results, count] =
				await workflowRepository.getWorkflowsAndFoldersWithCountWithSharingSubquery(
					owner,
					{ isPersonalProject: true, personalProjectOwnerId: owner.id },
					{ filter: { projectId: personalProject.id, query: 'Search' } },
				);

			// ASSERT
			expect(count).toBe(2);
			expect(results).toHaveLength(2);

			const names = results.map((r) => r.name);
			expect(names).toContain('Search Workflow');
			expect(names).toContain('Search Folder');
		});
	});

	describe('Comparison: Old vs New Approach', () => {
		let workflowRepository: WorkflowRepository;

		beforeEach(async () => {
			await testDb.truncate([
				'SharedWorkflow',
				'ProjectRelation',
				'WorkflowEntity',
				'Project',
				'User',
			]);
			workflowRepository = Container.get(WorkflowRepository);
		});

		it('should return identical results for standard user with both approaches', async () => {
			// ARRANGE
			const { createMember } = await import('../../shared/db/users.js');
			const { createTeamProject, linkUserToProject } = await import('@n8n/backend-test-utils');
			const { WorkflowSharingService } = await import('@n8n/backend-services');
			const { RoleService } = await import('@n8n/backend-services');

			const member = await createMember();
			const teamProject = await createTeamProject('test-project');
			await linkUserToProject(member, teamProject, 'project:editor');

			const workflows = await Promise.all([
				createWorkflow({ name: 'Workflow A' }),
				createWorkflow({ name: 'Workflow B' }),
				createWorkflow({ name: 'Workflow C' }),
			]);

			await shareWorkflowsToProject(workflows, teamProject.id, 'workflow:editor');

			const roleService = Container.get(RoleService);
			const workflowSharingService = Container.get(WorkflowSharingService);

			const scopes: Scope[] = ['workflow:read'];
			const projectRoles = await roleService.rolesWithScope('project', scopes);
			const workflowRoles = await roleService.rolesWithScope('workflow', scopes);

			// ACT - Old Approach (pre-fetch IDs then query)
			const sharedWorkflowIds = await workflowSharingService.getSharedWorkflowIds(member, {
				scopes,
			});
			const oldResult = await workflowRepository.getManyAndCount(sharedWorkflowIds, {});

			// ACT - New Approach (subquery)
			const newResult = await workflowRepository.getManyAndCountWithSharingSubquery(
				member,
				{ scopes, projectRoles, workflowRoles },
				{},
			);

			// ASSERT
			expect(newResult.count).toBe(oldResult.count);
			expect(newResult.workflows).toHaveLength(oldResult.workflows.length);
			expectWorkflowsMatch(oldResult.workflows, newResult.workflows);
		});

		it('should return identical results for personal project with both approaches', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');
			const { WorkflowSharingService } = await import('@n8n/backend-services');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Personal A' }),
				createWorkflow({ name: 'Personal B' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			const workflowSharingService = Container.get(WorkflowSharingService);
			const scopes: Scope[] = ['workflow:read'];

			// ACT - Old Approach
			const sharedWorkflowIds = await workflowSharingService.getSharedWorkflowIds(owner, {
				scopes,
				projectId: personalProject.id,
			});
			const oldResult = await workflowRepository.getManyAndCount(sharedWorkflowIds, {
				filter: { projectId: personalProject.id },
			});

			// ACT - New Approach
			const newResult = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				{ isPersonalProject: true, personalProjectOwnerId: owner.id },
				{ filter: { projectId: personalProject.id } },
			);

			// ASSERT
			expect(newResult.count).toBe(oldResult.count);
			expect(newResult.workflows).toHaveLength(oldResult.workflows.length);
			expectWorkflowsMatch(oldResult.workflows, newResult.workflows);
		});

		it('should return identical results with filters and pagination', async () => {
			// ARRANGE
			const { createOwner } = await import('../../shared/db/users.js');
			const { getPersonalProject } = await import('@n8n/backend-test-utils');
			const { WorkflowSharingService } = await import('@n8n/backend-services');

			const owner = await createOwner();
			const personalProject = await getPersonalProject(owner);

			const workflows = await Promise.all([
				createWorkflow({ name: 'Alpha Test' }),
				createWorkflow({ name: 'Beta Test' }),
				createWorkflow({ name: 'Gamma Production' }),
				createWorkflow({ name: 'Delta Test' }),
			]);

			await shareWorkflowsToProject(workflows, personalProject.id, 'workflow:owner');

			const workflowSharingService = Container.get(WorkflowSharingService);
			const scopes: Scope[] = ['workflow:read'];

			const options = {
				filter: { projectId: personalProject.id, query: 'Test' },
				take: 2,
				skip: 0,
				sortBy: 'name:asc' as const,
			};

			// ACT - Old Approach
			const sharedWorkflowIds = await workflowSharingService.getSharedWorkflowIds(owner, {
				scopes,
				projectId: personalProject.id,
			});
			const oldResult = await workflowRepository.getManyAndCount(sharedWorkflowIds, options);

			// ACT - New Approach
			const newResult = await workflowRepository.getManyAndCountWithSharingSubquery(
				owner,
				{ isPersonalProject: true, personalProjectOwnerId: owner.id },
				options,
			);

			// ASSERT
			expect(newResult.count).toBe(oldResult.count);
			expect(newResult.workflows).toHaveLength(oldResult.workflows.length);

			// Check same workflows in same order (sorting should be consistent)
			const oldIds = oldResult.workflows.map((w) => w.id);
			const newIds = newResult.workflows.map((w) => w.id);
			expect(newIds).toEqual(oldIds);
		});

		it('should correctly filter workflows by project when workflows belong to multiple projects', async () => {
			// ARRANGE
			const { createMember } = await import('../../shared/db/users.js');
			const { createTeamProject, linkUserToProject } = await import('@n8n/backend-test-utils');
			const { WorkflowSharingService } = await import('@n8n/backend-services');
			const { RoleService } = await import('@n8n/backend-services');

			const member = await createMember();

			// Create two different projects
			const projectA = await createTeamProject('project-a');
			const projectB = await createTeamProject('project-b');
			await linkUserToProject(member, projectA, 'project:editor');
			await linkUserToProject(member, projectB, 'project:editor');

			// Create workflows in project A
			const workflowsA = await Promise.all([
				createWorkflow({ name: 'Project A Workflow 1' }),
				createWorkflow({ name: 'Project A Workflow 2' }),
				createWorkflow({ name: 'Project A Workflow 3' }),
			]);
			await shareWorkflowsToProject(workflowsA, projectA.id, 'workflow:editor');

			// Create workflows in project B
			const workflowsB = await Promise.all([
				createWorkflow({ name: 'Project B Workflow 1' }),
				createWorkflow({ name: 'Project B Workflow 2' }),
			]);
			await shareWorkflowsToProject(workflowsB, projectB.id, 'workflow:editor');

			const roleService = Container.get(RoleService);
			const workflowSharingService = Container.get(WorkflowSharingService);

			const scopes: Scope[] = ['workflow:read'];
			const projectRoles = await roleService.rolesWithScope('project', scopes);
			const workflowRoles = await roleService.rolesWithScope('workflow', scopes);

			// ACT - Filter by project A using old approach
			const sharedWorkflowIdsA = await workflowSharingService.getSharedWorkflowIds(member, {
				scopes,
				projectId: projectA.id,
			});
			const oldResultA = await workflowRepository.getManyAndCount(sharedWorkflowIdsA, {
				filter: { projectId: projectA.id },
			});

			// ACT - Filter by project A using new approach
			const newResultA = await workflowRepository.getManyAndCountWithSharingSubquery(
				member,
				{ scopes, projectRoles, workflowRoles },
				{ filter: { projectId: projectA.id } },
			);

			// ACT - Filter by project B using old approach
			const sharedWorkflowIdsB = await workflowSharingService.getSharedWorkflowIds(member, {
				scopes,
				projectId: projectB.id,
			});
			const oldResultB = await workflowRepository.getManyAndCount(sharedWorkflowIdsB, {
				filter: { projectId: projectB.id },
			});

			// ACT - Filter by project B using new approach
			const newResultB = await workflowRepository.getManyAndCountWithSharingSubquery(
				member,
				{ scopes, projectRoles, workflowRoles },
				{ filter: { projectId: projectB.id } },
			);

			// ASSERT - Project A results
			expect(newResultA.count).toBe(3);
			expect(oldResultA.count).toBe(3);
			expect(newResultA.workflows).toHaveLength(3);
			expectWorkflowsMatch(oldResultA.workflows, newResultA.workflows);

			// ASSERT - Project B results
			expect(newResultB.count).toBe(2);
			expect(oldResultB.count).toBe(2);
			expect(newResultB.workflows).toHaveLength(2);
			expectWorkflowsMatch(oldResultB.workflows, newResultB.workflows);
		});

		it('should correctly isolate workflows by user - each user sees only their workflows', async () => {
			// ARRANGE
			const { createMember } = await import('../../shared/db/users.js');
			const { createTeamProject, linkUserToProject } = await import('@n8n/backend-test-utils');
			const { WorkflowSharingService } = await import('@n8n/backend-services');
			const { RoleService } = await import('@n8n/backend-services');

			// Create two separate users
			const userA = await createMember();
			const userB = await createMember();

			// Create separate projects for each user
			const projectA = await createTeamProject('user-a-project');
			const projectB = await createTeamProject('user-b-project');
			await linkUserToProject(userA, projectA, 'project:editor');
			await linkUserToProject(userB, projectB, 'project:editor');

			// Create workflows for User A
			const workflowsUserA = await Promise.all([
				createWorkflow({ name: 'User A Workflow 1' }),
				createWorkflow({ name: 'User A Workflow 2' }),
			]);
			await shareWorkflowsToProject(workflowsUserA, projectA.id, 'workflow:editor');

			// Create workflows for User B
			const workflowsUserB = await Promise.all([
				createWorkflow({ name: 'User B Workflow 1' }),
				createWorkflow({ name: 'User B Workflow 2' }),
				createWorkflow({ name: 'User B Workflow 3' }),
			]);
			await shareWorkflowsToProject(workflowsUserB, projectB.id, 'workflow:editor');

			const roleService = Container.get(RoleService);
			const workflowSharingService = Container.get(WorkflowSharingService);

			const scopes: Scope[] = ['workflow:read'];
			const projectRoles = await roleService.rolesWithScope('project', scopes);
			const workflowRoles = await roleService.rolesWithScope('workflow', scopes);

			// ACT - Query workflows for User A (old approach)
			const sharedWorkflowIdsA = await workflowSharingService.getSharedWorkflowIds(userA, {
				scopes,
			});
			const oldResultA = await workflowRepository.getManyAndCount(sharedWorkflowIdsA, {});

			// ACT - Query workflows for User A (new approach)
			const newResultA = await workflowRepository.getManyAndCountWithSharingSubquery(
				userA,
				{ scopes, projectRoles, workflowRoles },
				{},
			);

			// ACT - Query workflows for User B (old approach)
			const sharedWorkflowIdsB = await workflowSharingService.getSharedWorkflowIds(userB, {
				scopes,
			});
			const oldResultB = await workflowRepository.getManyAndCount(sharedWorkflowIdsB, {});

			// ACT - Query workflows for User B (new approach)
			const newResultB = await workflowRepository.getManyAndCountWithSharingSubquery(
				userB,
				{ scopes, projectRoles, workflowRoles },
				{},
			);

			// ASSERT - User A should only see their 2 workflows
			expect(newResultA.count).toBe(2);
			expect(oldResultA.count).toBe(2);
			expect(newResultA.workflows).toHaveLength(2);
			expectWorkflowsMatch(oldResultA.workflows, newResultA.workflows);

			// ASSERT - User B should only see their 3 workflows
			expect(newResultB.count).toBe(3);
			expect(oldResultB.count).toBe(3);
			expect(newResultB.workflows).toHaveLength(3);
			expectWorkflowsMatch(oldResultB.workflows, newResultB.workflows);

			// ASSERT - Verify no cross-contamination: User A workflows should not appear in User B results
			const userBWorkflowIds = newResultB.workflows.map((w) => w.id);
			const userAWorkflowIds = workflowsUserA.map((w) => w.id);
			const contamination = userAWorkflowIds.filter((id) => userBWorkflowIds.includes(id));
			expect(contamination).toHaveLength(0);

			// ASSERT - Verify no cross-contamination: User B workflows should not appear in User A results
			const userAResultIds = newResultA.workflows.map((w) => w.id);
			const userBWorkflowIdsOriginal = workflowsUserB.map((w) => w.id);
			const reverseContamination = userBWorkflowIdsOriginal.filter((id) =>
				userAResultIds.includes(id),
			);
			expect(reverseContamination).toHaveLength(0);
		});
	});

	describe('agent tool references across projects', () => {
		let workflowRepository: WorkflowRepository;

		beforeEach(async () => {
			await testDb.truncate([
				'SharedWorkflow',
				'ProjectRelation',
				'WorkflowEntity',
				'Project',
				'User',
			]);
			workflowRepository = Container.get(WorkflowRepository);
		});

		async function setupProjects() {
			const { createTeamProject } = await import('@n8n/backend-test-utils');
			const agentProject = await createTeamProject('agent-project');
			const otherProject = await createTeamProject('other-project');
			return { agentProject, otherProject };
		}

		async function createOwnedWorkflow(
			projectId: string,
			attributes: Parameters<typeof createWorkflow>[0] = {},
		) {
			const workflow = await createWorkflow(attributes);
			await shareWorkflowsToProject([workflow], projectId, 'workflow:owner');
			return workflow;
		}

		describe('findIdsWithAnyCallerPolicy', () => {
			it('returns the ids and owner project ids of any-policy workflows only', async () => {
				const { agentProject, otherProject } = await setupProjects();
				const anyPolicy = await createOwnedWorkflow(otherProject.id, {
					settings: { callerPolicy: 'any' },
				});
				const sameOwnerPolicy = await createOwnedWorkflow(otherProject.id, {
					settings: { callerPolicy: 'workflowsFromSameOwner' },
				});
				const noPolicy = await createOwnedWorkflow(agentProject.id, { settings: {} });

				const rows = await workflowRepository.findIdsWithAnyCallerPolicy([
					anyPolicy.id,
					sameOwnerPolicy.id,
					noPolicy.id,
				]);

				expect(rows).toEqual([{ id: anyPolicy.id, ownerProjectId: otherProject.id }]);
			});

			it('returns an empty list for empty input', async () => {
				await expect(workflowRepository.findIdsWithAnyCallerPolicy([])).resolves.toEqual([]);
			});

			it('counts a workflow without a stored policy when the default policy is "any"', async () => {
				const { GlobalConfig } = await import('@n8n/config');
				const globalConfig = Container.get(GlobalConfig);
				const previousDefault = globalConfig.workflows.callerPolicyDefaultOption;
				globalConfig.workflows.callerPolicyDefaultOption = 'any';
				try {
					const { agentProject } = await setupProjects();
					const noPolicy = await createOwnedWorkflow(agentProject.id, { settings: {} });

					const rows = await workflowRepository.findIdsWithAnyCallerPolicy([noPolicy.id]);

					expect(rows).toEqual([{ id: noPolicy.id, ownerProjectId: agentProject.id }]);
				} finally {
					globalConfig.workflows.callerPolicyDefaultOption = previousDefault;
				}
			});

			it('ignores a workflow without a stored policy when the default policy is not "any"', async () => {
				const { agentProject } = await setupProjects();
				const noPolicy = await createOwnedWorkflow(agentProject.id, { settings: {} });

				await expect(workflowRepository.findIdsWithAnyCallerPolicy([noPolicy.id])).resolves.toEqual(
					[],
				);
			});
		});

		describe('findManyCallableByAnyProject', () => {
			it('returns unarchived any-policy workflows of every project', async () => {
				const { agentProject, otherProject } = await setupProjects();
				const callable = await createOwnedWorkflow(otherProject.id, {
					name: 'Callable',
					settings: { callerPolicy: 'any' },
				});
				await createOwnedWorkflow(agentProject.id, {
					name: 'Same owner only',
					settings: { callerPolicy: 'workflowsFromSameOwner' },
				});
				const archived = await createOwnedWorkflow(otherProject.id, {
					name: 'Archived',
					settings: { callerPolicy: 'any' },
				});
				await workflowRepository.update(archived.id, { isArchived: true });

				const workflows = await workflowRepository.findManyCallableByAnyProject();

				expect(workflows.map((workflow) => workflow.id)).toEqual([callable.id]);
			});
		});

		describe('findManyByAgentToolReferences', () => {
			it('resolves a foreign any-policy id only with the cross-project flag', async () => {
				const { agentProject, otherProject } = await setupProjects();
				const foreign = await createOwnedWorkflow(otherProject.id, {
					settings: { callerPolicy: 'any' },
				});

				await expect(
					workflowRepository.findManyByAgentToolReferences(agentProject.id, [foreign.id], []),
				).resolves.toEqual([]);
				const withFlag = await workflowRepository.findManyByAgentToolReferences(
					agentProject.id,
					[foreign.id],
					[],
					true,
				);
				expect(withFlag.map((workflow) => workflow.id)).toEqual([foreign.id]);
			});

			it('never resolves a foreign workflow by name, even with the cross-project flag', async () => {
				const { agentProject, otherProject } = await setupProjects();
				await createOwnedWorkflow(otherProject.id, {
					name: 'Foreign Name',
					settings: { callerPolicy: 'any' },
				});

				await expect(
					workflowRepository.findManyByAgentToolReferences(
						agentProject.id,
						[],
						['Foreign Name'],
						true,
					),
				).resolves.toEqual([]);
			});

			it('does not resolve a foreign id whose policy is not "any", even with the flag', async () => {
				const { agentProject, otherProject } = await setupProjects();
				const foreign = await createOwnedWorkflow(otherProject.id, {
					settings: { callerPolicy: 'workflowsFromSameOwner' },
				});

				await expect(
					workflowRepository.findManyByAgentToolReferences(agentProject.id, [foreign.id], [], true),
				).resolves.toEqual([]);
			});
		});

		describe('findOneByAgentToolReference', () => {
			it('resolves a foreign any-policy id only with the cross-project flag', async () => {
				const { agentProject, otherProject } = await setupProjects();
				const foreign = await createOwnedWorkflow(otherProject.id, {
					name: 'Foreign',
					settings: { callerPolicy: 'any' },
				});
				const reference = { workflowId: foreign.id, workflowName: 'Foreign' };

				await expect(
					workflowRepository.findOneByAgentToolReference(agentProject.id, reference),
				).resolves.toBeNull();
				const withFlag = await workflowRepository.findOneByAgentToolReference(
					agentProject.id,
					reference,
					{},
					true,
				);
				expect(withFlag?.id).toBe(foreign.id);
			});
		});
	});
});
