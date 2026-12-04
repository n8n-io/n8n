import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { AgentGoldCase } from '@/modules/agent-evals/entities/agent-gold-case.entity';
import { AgentModelComparison } from '@/modules/agent-evals/entities/agent-model-comparison.entity';
import { AgentModelComparisonRecording } from '@/modules/agent-evals/entities/agent-model-comparison-recording.entity';
import { AgentModelComparisonRun } from '@/modules/agent-evals/entities/agent-model-comparison-run.entity';
import { Agent } from '@/modules/agents/entities/agent.entity';

import { createAgent } from '../shared/db/agents';
import { createOwner } from '../shared/db/users';

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

describe('gold case and model comparison tables', () => {
	const dataSource = () => Container.get(DataSource);

	async function setup() {
		const owner = await createOwner();
		const project = await createTeamProject();
		const agent = await createAgent({ projectId: project.id });
		return { owner, project, agent };
	}

	const goldCase = (agentId: string, createdBy: string, threadId: string) => ({
		id: randomUUID(),
		agentId,
		threadId,
		state: 'gold' as const,
		userMessages: ['Where is my order?'],
		goal: null,
		createdBy,
	});

	const comparison = (agentId: string, projectId: string, createdBy: string) => ({
		id: randomUUID(),
		agentId,
		projectId,
		createdBy,
		status: 'queued' as const,
		baseline: { model: 'openai/gpt-4o-mini', credential: 'cred-1' },
		models: [{ model: 'openai/gpt-4o', credential: 'cred-1' }],
		repeats: 3,
		error: null,
		startedAt: null,
		finishedAt: null,
	});

	const run = (comparisonId: string, goldCaseId: string | null) => ({
		id: randomUUID(),
		comparisonId,
		goldCaseId,
		originalThreadId: 'thread-1',
		caseTitle: 'Where is my order?',
		modelKey: 'openai/gpt-4o@cred-1',
		model: 'openai/gpt-4o',
		isBaseline: false,
		repeatIndex: 0,
		status: 'queued' as const,
		turns: 0,
		readsRecorded: 0,
		readsServed: 0,
		deviations: 0,
	});

	const recording = (comparisonId: string, goldCaseId: string) => ({
		id: `${comparisonId}:${goldCaseId}`,
		comparisonId,
		goldCaseId,
		entries: [{ key: 'linear_list_teams:{}', overlay: { teams: [] }, shallow: false }],
		readCount: 1,
	});

	it('stores one row for each agent and session', async () => {
		const { owner, agent } = await setup();
		const cases = dataSource().getRepository(AgentGoldCase);
		await cases.insert(goldCase(agent.id, owner.id, 'thread-1'));

		await expect(cases.insert(goldCase(agent.id, owner.id, 'thread-1'))).rejects.toThrow();
		await cases.insert(goldCase(agent.id, owner.id, 'thread-2'));

		expect(await cases.countBy({ agentId: agent.id })).toBe(2);
	});

	it('deletes the runs and the recordings of a comparison with it', async () => {
		const { owner, project, agent } = await setup();
		const cases = dataSource().getRepository(AgentGoldCase);
		const comparisons = dataSource().getRepository(AgentModelComparison);
		const runs = dataSource().getRepository(AgentModelComparisonRun);
		const recordings = dataSource().getRepository(AgentModelComparisonRecording);
		const gold = goldCase(agent.id, owner.id, 'thread-1');
		await cases.insert(gold);
		const cmp = comparison(agent.id, project.id, owner.id);
		await comparisons.insert(cmp);
		await runs.insert(run(cmp.id, gold.id));
		await recordings.insert(recording(cmp.id, gold.id));

		await comparisons.delete({ id: cmp.id });

		expect(await runs.countBy({ comparisonId: cmp.id })).toBe(0);
		expect(await recordings.countBy({ comparisonId: cmp.id })).toBe(0);
		expect(await cases.countBy({ id: gold.id })).toBe(1);
	});

	it('keeps a run without a gold case id when its gold case is deleted', async () => {
		const { owner, project, agent } = await setup();
		const cases = dataSource().getRepository(AgentGoldCase);
		const comparisons = dataSource().getRepository(AgentModelComparison);
		const runs = dataSource().getRepository(AgentModelComparisonRun);
		const gold = goldCase(agent.id, owner.id, 'thread-1');
		await cases.insert(gold);
		const cmp = comparison(agent.id, project.id, owner.id);
		await comparisons.insert(cmp);
		const row = run(cmp.id, gold.id);
		await runs.insert(row);

		await cases.delete({ id: gold.id });

		const kept = await runs.findOneByOrFail({ id: row.id });
		expect(kept.goldCaseId).toBeNull();
		expect(kept.originalThreadId).toBe('thread-1');
		expect(kept.caseTitle).toBe('Where is my order?');
	});

	it('deletes the gold cases and the comparisons of an agent with it', async () => {
		const { owner, project, agent } = await setup();
		const cases = dataSource().getRepository(AgentGoldCase);
		const comparisons = dataSource().getRepository(AgentModelComparison);
		await cases.insert(goldCase(agent.id, owner.id, 'thread-1'));
		await comparisons.insert(comparison(agent.id, project.id, owner.id));

		await dataSource().getRepository(Agent).delete({ id: agent.id });

		expect(await cases.countBy({ agentId: agent.id })).toBe(0);
		expect(await comparisons.countBy({ agentId: agent.id })).toBe(0);
	});

	it('round-trips the JSON columns', async () => {
		const { owner, project, agent } = await setup();
		const comparisons = dataSource().getRepository(AgentModelComparison);
		const cmp = comparison(agent.id, project.id, owner.id);
		await comparisons.insert(cmp);

		const saved = await comparisons.findOneByOrFail({ id: cmp.id });

		expect(saved.baseline).toEqual(cmp.baseline);
		expect(saved.models).toEqual(cmp.models);
	});
});
