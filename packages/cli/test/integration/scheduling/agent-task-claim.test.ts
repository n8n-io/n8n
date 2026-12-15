import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { DataSource } from '@n8n/db';
import { Container } from '@n8n/di';
import { randomUUID } from 'node:crypto';

import { createAgent } from '@test-integration/db/agents';

import { AgentHistory } from '@/modules/agents/entities/agent-history.entity';
import { AgentTaskRepository } from '@/modules/agents/repositories/agent-task.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';

describe('one-time agent task claims', () => {
	let tasks: AgentTaskRepository;
	let agents: AgentRepository;
	let agentId: string;
	let versionId: string;
	let taskId: string;
	const runAt = '2026-02-01T00:00:00.000Z';
	const draftRunAt = '2026-01-01T00:00:00.000Z';

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		tasks = Container.get(AgentTaskRepository);
		agents = Container.get(AgentRepository);
	});

	beforeEach(async () => {
		versionId = randomUUID();
		taskId = randomUUID().replaceAll('-', '');
		const project = await createTeamProject();
		agentId = (await createAgent({ projectId: project.id, versionId })).id;
		await Container.get(DataSource).getRepository(AgentHistory).insert({
			agentId,
			versionId,
			author: 'test',
			schema: null,
			tools: null,
		});
		await agents.update({ id: agentId }, { activeVersionId: versionId });
		await tasks.insert({
			id: taskId,
			agentId,
			name: 'Report',
			objective: 'Send report',
			cronExpression: null,
			runAt: new Date(draftRunAt),
		});
	});

	afterAll(async () => await testDb.terminate());

	it('allows only one dispatch of the published schedule even if the draft changed', async () => {
		const results = await Promise.all([
			tasks.claimOneTime(agentId, taskId, runAt, versionId),
			tasks.claimOneTime(agentId, taskId, runAt, versionId),
		]);
		expect(results.sort()).toEqual([false, true]);
	});

	it('rejects stale versions and deleted tasks without recording a dispatch', async () => {
		expect(await tasks.claimOneTime(agentId, taskId, runAt, randomUUID())).toBe(false);
		await tasks.delete({ agentId, id: taskId });
		expect(await tasks.claimOneTime(agentId, taskId, runAt, versionId)).toBe(false);
		expect(await tasks.findLastRuns(agentId)).toEqual(new Map());
	});

	it('keeps each claim and reports the latest dispatch until the agent is deleted', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'));
			expect(await tasks.claimOneTime(agentId, taskId, runAt, versionId)).toBe(true);
			vi.setSystemTime(new Date('2026-04-01T00:00:00.000Z'));
			expect(await tasks.claimOneTime(agentId, taskId, draftRunAt, versionId)).toBe(true);
			expect(await tasks.claimOneTime(agentId, taskId, runAt, versionId)).toBe(false);
		} finally {
			vi.useRealTimers();
		}
		expect(await tasks.findLastRuns(agentId)).toEqual(
			new Map([[taskId, '2026-04-01T00:00:00.000Z']]),
		);
		await agents.delete({ id: agentId });
		expect(await tasks.findLastRuns(agentId)).toEqual(new Map());
	});
});
