import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { TransactionRunner } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource, type Repository } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';

import { AgentTaskRunLock } from '@/modules/agents/entities/agent-task-run-lock.entity';
import { AgentTaskRunLockRepository } from '@/modules/agents/repositories/agent-task-run-lock.repository';

describe('AgentTaskRunLockRepository', () => {
	let repository: AgentTaskRunLockRepository;
	let rows: Repository<AgentTaskRunLock>;
	let agentId: string;
	let otherAgentId: string;

	const holder1 = '11111111-1111-4111-8111-111111111111';
	const holder2 = '22222222-2222-4222-8222-222222222222';

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		const project = await createTeamProject();
		const agent = await createAgent({
			id: randomUUID(),
			name: 'Agent 1',
			projectId: project.id,
			integrations: [],
			tools: {},
		});
		const otherAgent = await createAgent({
			id: randomUUID(),
			name: 'Agent 2',
			projectId: project.id,
			integrations: [],
			tools: {},
		});
		agentId = agent.id;
		otherAgentId = otherAgent.id;
		repository = Container.get(AgentTaskRunLockRepository);
		rows = Container.get(DataSource).getRepository(AgentTaskRunLock);
	}, 60_000);

	afterEach(async () => {
		await rows.clear();
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('claims a new lock, rejects a competing holder, and scopes locks by agent and task', async () => {
		const handle = await repository.acquire(
			agentId,
			'task-1',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		expect(handle).toEqual({
			agentId,
			taskId: 'task-1',
			holderId: holder1,
			heldUntil: expect.any(Date),
		});

		await expect(
			repository.acquire(agentId, 'task-1', { ttlMs: 60_000, holderId: holder2 }, {}),
		).resolves.toBeNull();

		await expect(
			repository.acquire(agentId, 'task-2', { ttlMs: 60_000, holderId: holder2 }, {}),
		).resolves.toMatchObject({ agentId, taskId: 'task-2', holderId: holder2 });

		await expect(
			repository.acquire(otherAgentId, 'task-1', { ttlMs: 60_000, holderId: holder2 }, {}),
		).resolves.toMatchObject({ agentId: otherAgentId, taskId: 'task-1', holderId: holder2 });

		expect(await rows.findOneByOrFail({ agentId, taskId: 'task-1' })).toMatchObject({
			holderId: holder1,
		});
	});

	it('allows the same holder to reclaim and another holder to take over an expired lock', async () => {
		const initial = await repository.acquire(
			agentId,
			'task-1',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		expect(initial).not.toBeNull();
		const otherAgentLock = await repository.acquire(
			otherAgentId,
			'task-1',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		expect(otherAgentLock).not.toBeNull();

		const reclaimed = await repository.acquire(
			agentId,
			'task-1',
			{ ttlMs: 120_000, holderId: holder1 },
			{},
		);
		expect(reclaimed).not.toBeNull();
		const reclaimedRow = await rows.findOneByOrFail({ agentId, taskId: 'task-1' });
		expect(reclaimedRow.heldUntil.getTime()).toBeGreaterThan(initial!.heldUntil.getTime());
		expect(
			(await rows.findOneByOrFail({ agentId: otherAgentId, taskId: 'task-1' })).heldUntil,
		).toEqual(otherAgentLock!.heldUntil);
		expect(await rows.count()).toBe(2);

		await repository.acquire(agentId, 'task-2', { ttlMs: 60_000, holderId: holder1 }, {});
		await rows.update({ agentId, taskId: 'task-1' }, { heldUntil: new Date(Date.now() - 1000) });

		const takenOver = await repository.acquire(
			agentId,
			'task-1',
			{ ttlMs: 60_000, holderId: holder2 },
			{},
		);
		expect(takenOver).toMatchObject({ agentId, taskId: 'task-1', holderId: holder2 });
		expect(await rows.findOneByOrFail({ agentId, taskId: 'task-1' })).toMatchObject({
			holderId: holder2,
			heldUntil: takenOver!.heldUntil,
		});
		expect(await rows.findOneByOrFail({ agentId, taskId: 'task-2' })).toMatchObject({
			holderId: holder1,
		});
		expect(await rows.findOneByOrFail({ agentId: otherAgentId, taskId: 'task-1' })).toMatchObject({
			holderId: holder1,
			heldUntil: otherAgentLock!.heldUntil,
		});
	});

	it('renews and releases only the lock owned by the matching holder', async () => {
		const handle = await repository.acquire(
			agentId,
			'task-1',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		expect(handle).not.toBeNull();

		await expect(repository.renew({ ...handle!, holderId: holder2 }, 120_000, {})).resolves.toBe(
			false,
		);
		expect((await rows.findOneByOrFail({ agentId, taskId: 'task-1' })).heldUntil).toEqual(
			handle!.heldUntil,
		);

		await expect(repository.renew(handle!, 120_000, {})).resolves.toBe(true);
		const renewed = await rows.findOneByOrFail({ agentId, taskId: 'task-1' });
		expect(renewed.heldUntil.getTime()).toBeGreaterThan(handle!.heldUntil.getTime());

		await repository.release({ ...handle!, holderId: holder2 }, {});
		expect(await rows.count()).toBe(1);

		await repository.release(handle!, {});
		expect(await rows.count()).toBe(0);

		await expect(
			repository.acquire(agentId, 'task-1', { ttlMs: 60_000, holderId: holder2 }, {}),
		).resolves.toMatchObject({ agentId, taskId: 'task-1', holderId: holder2 });
	});

	it('uses the supplied transaction for every query and rolls back writes on failure', async () => {
		const existing = await repository.acquire(
			agentId,
			'task-existing',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		const toRelease = await repository.acquire(
			agentId,
			'task-release',
			{ ttlMs: 60_000, holderId: holder1 },
			{},
		);
		const original = await rows.find({ order: { taskId: 'ASC' } });
		const failure = new Error('Roll back lock changes');

		await expect(
			Container.get(TransactionRunner).run({}, async (ctx) => {
				await expect(
					repository.acquire(agentId, 'task-new', { ttlMs: 60_000, holderId: holder2 }, ctx),
				).resolves.toMatchObject({ agentId, taskId: 'task-new', holderId: holder2 });
				await expect(repository.renew(existing!, 120_000, ctx)).resolves.toBe(true);
				await repository.release(toRelease!, ctx);
				await expect(
					repository.acquire(agentId, 'task-release', { ttlMs: 60_000, holderId: holder2 }, ctx),
				).resolves.toMatchObject({ agentId, taskId: 'task-release', holderId: holder2 });
				throw failure;
			}),
		).rejects.toBe(failure);

		expect(await rows.find({ order: { taskId: 'ASC' } })).toEqual(original);
	});
});
