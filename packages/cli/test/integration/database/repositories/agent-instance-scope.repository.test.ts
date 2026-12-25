import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { v4 as uuid } from 'uuid';

import { createAgent, ensureInstanceAgent } from '@test-integration/db/agents';

import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { getAgentOrThrow } from '@/modules/agents/utils/get-agent-or-throw';

describe('AgentRepository instance scope', () => {
	let agentRepo: AgentRepository;
	let projectId: string;
	let projectAgentId: string;
	const instanceAgentId = 'test-instance-agent';

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		agentRepo = Container.get(AgentRepository);
	});

	beforeEach(async () => {
		projectId = (await createTeamProject()).id;
		projectAgentId = uuid();
		await createAgent({
			id: projectAgentId,
			name: 'Project agent',
			projectId,
			schema: null,
			availableInMCP: true,
		});
		await ensureInstanceAgent(instanceAgentId, 'Instance agent');
		// Match the project agent, so only the scope filter can tell them apart.
		await agentRepo.update({ id: instanceAgentId }, { availableInMCP: true });
	});

	afterEach(async () => {
		await agentRepo.delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	// Through `SystemAgentRegistrationService.ensureInstanceAgent`, which owns the seeding.
	describe('seeding instance agent rows', () => {
		it('creates an instance agent without a project', async () => {
			const row = await agentRepo.findOneByOrFail({ id: instanceAgentId });

			expect(row).toMatchObject({
				name: 'Instance agent',
				scope: 'instance',
				projectId: null,
				schema: null,
			});
		});

		it('renames an existing instance agent and does not create a second row', async () => {
			await ensureInstanceAgent(instanceAgentId, 'Renamed agent');

			const rows = await agentRepo.findBy({ id: instanceAgentId });
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ name: 'Renamed agent', scope: 'instance' });
		});

		it('stores a config and replaces it on the next start', async () => {
			const config = { name: 'Instance agent', model: '', instructions: 'First.' };
			await ensureInstanceAgent(instanceAgentId, 'Instance agent', config);
			expect((await agentRepo.findOneByOrFail({ id: instanceAgentId })).schema).toEqual(config);

			const next = { ...config, instructions: 'Second.' };
			await ensureInstanceAgent(instanceAgentId, 'Instance agent', next);
			expect((await agentRepo.findOneByOrFail({ id: instanceAgentId })).schema).toEqual(next);
		});

		it('keeps the stored config when a start gives none', async () => {
			const config = { name: 'Instance agent', model: '', instructions: 'First.' };
			await ensureInstanceAgent(instanceAgentId, 'Instance agent', config);
			await ensureInstanceAgent(instanceAgentId, 'Instance agent');

			expect((await agentRepo.findOneByOrFail({ id: instanceAgentId })).schema).toEqual(config);
		});

		it('refuses to take over a project agent with the same id', async () => {
			await expect(ensureInstanceAgent(projectAgentId, 'Taken over')).rejects.toThrow(
				'exists as a project agent',
			);

			expect(await agentRepo.findOneByOrFail({ id: projectAgentId })).toMatchObject({
				name: 'Project agent',
				scope: 'project',
				projectId,
			});
		});

		it('creates one row when called concurrently for a new id', async () => {
			const id = 'test-concurrent-instance-agent';

			await Promise.all([
				ensureInstanceAgent(id, 'Concurrent agent'),
				ensureInstanceAgent(id, 'Concurrent agent'),
				ensureInstanceAgent(id, 'Concurrent agent'),
			]);

			const rows = await agentRepo.findBy({ id });
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({ name: 'Concurrent agent', scope: 'instance' });
		});
	});

	describe('project-scoped writes', () => {
		it('do not change an instance agent', async () => {
			const before = await agentRepo.findOneByOrFail({ id: instanceAgentId });

			expect(await agentRepo.saveDraftFenced({ ...before, name: 'Changed', schema: null })).toBe(
				false,
			);
			expect(
				await agentRepo.setActiveVersionFenced(instanceAgentId, before.publicationRevision, null),
			).toBe(false);
			expect(await agentRepo.updateIntegrations(instanceAgentId, [], before, uuid())).toBe(false);
			expect(await agentRepo.claimSetupCompleted(instanceAgentId, new Date())).toBe(false);
			await agentRepo.setAvailableInMCP([instanceAgentId], false);
			await agentRepo.updateDraftSchema(
				{ id: instanceAgentId, schema: null, updatedAt: new Date() },
				{},
			);

			const after = await agentRepo.findOneByOrFail({ id: instanceAgentId });
			expect(after).toMatchObject({
				name: before.name,
				revision: before.revision,
				versionId: before.versionId,
				availableInMCP: true,
				setupCompletedAt: null,
			});
			expect(after.updatedAt).toEqual(before.updatedAt);
		});
	});

	describe('project-scoped queries', () => {
		it('never return instance agents', async () => {
			const ids = <T extends { id: string }>(rows: T[]) => rows.map((row) => row.id);

			expect(await agentRepo.findById(instanceAgentId)).toBeNull();
			expect(await agentRepo.getProjectIdById(instanceAgentId)).toBeNull();
			expect(await agentRepo.findBudgetAlertTarget(instanceAgentId)).toBeNull();
			expect(await agentRepo.findIntegrationState(instanceAgentId)).toBeNull();
			expect(await agentRepo.findActiveVersionId(instanceAgentId)).toBeNull();
			expect(await agentRepo.findChatReachableById(instanceAgentId, null)).toBeNull();

			expect(
				ids((await agentRepo.findByProjectIdsPaginated(null, { offset: 0, limit: 50 })).data),
			).toEqual([projectAgentId]);
			expect(ids(await agentRepo.findSummariesByProjectIds(null))).toEqual([projectAgentId]);
			expect(ids(await agentRepo.findSummariesByIds([projectAgentId, instanceAgentId]))).toEqual([
				projectAgentId,
			]);
			expect(ids(await agentRepo.findMcpAvailabilityCandidates({ all: true }))).toEqual([
				projectAgentId,
			]);
			expect(
				ids(await agentRepo.findMcpAvailabilityCandidates({ ids: [instanceAgentId] })),
			).toEqual([]);
			expect(ids(await agentRepo.findDependencyIndexAgentIdsBatch(null, 50))).toEqual([
				projectAgentId,
			]);
			expect(
				ids(await agentRepo.findByIntegrationCredentialAnyProject('slack', 'credential', 'none')),
			).toEqual([]);
		});

		it('keep returning project agents', async () => {
			expect(await agentRepo.findById(projectAgentId)).toMatchObject({ projectId });
			expect(await agentRepo.findByIdAndProjectId(projectAgentId, projectId)).toMatchObject({
				id: projectAgentId,
			});
			expect(await agentRepo.getProjectIdById(projectAgentId)).toBe(projectId);
			expect(await agentRepo.existsByIdAndProjectId(projectAgentId, projectId)).toBe(true);
		});
	});

	describe('findNamesByIds', () => {
		it('names project and instance agents, and leaves out missing ones', async () => {
			const names = await agentRepo.findNamesByIds([projectAgentId, instanceAgentId, 'missing']);

			expect(names).toEqual(
				expect.arrayContaining([
					{ id: projectAgentId, name: 'Project agent' },
					{ id: instanceAgentId, name: 'Instance agent' },
				]),
			);
			expect(names).toHaveLength(2);
		});
	});

	describe('getAgentOrThrow', () => {
		it('reports an instance agent as not found', async () => {
			await expect(getAgentOrThrow(agentRepo, instanceAgentId, projectId)).rejects.toThrow(
				NotFoundError,
			);
		});

		it('reports a missing agent as not found', async () => {
			await expect(getAgentOrThrow(agentRepo, uuid(), projectId)).rejects.toThrow(NotFoundError);
		});
	});
});
