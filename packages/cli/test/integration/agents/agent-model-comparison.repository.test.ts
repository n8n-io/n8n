import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { AgentModelComparison } from '@/modules/agent-evals/entities/agent-model-comparison.entity';
import { GoldCaseRepository } from '@/modules/agent-evals/repositories/gold-case.repository';
import { ModelComparisonRecordingRepository } from '@/modules/agent-evals/repositories/model-comparison-recording.repository';
import { ModelComparisonRunRepository } from '@/modules/agent-evals/repositories/model-comparison-run.repository';
import { ModelComparisonRepository } from '@/modules/agent-evals/repositories/model-comparison.repository';

import { createAgent } from '../shared/db/agents';
import { createOwner } from '../shared/db/users';

beforeAll(async () => {
	await testModules.loadModules(['agents', 'agent-evals']);
	await testDb.init();
});

afterAll(async () => {
	await testDb.terminate();
});

async function setup() {
	const owner = await createOwner();
	const project = await createTeamProject();
	const agent = await createAgent({ projectId: project.id });
	const other = await createAgent({ projectId: project.id });
	return { owner, project, agent, other };
}

const baseline = { model: 'openai/gpt-4o-mini', credential: 'cred-1' };
const candidate = { model: 'openai/gpt-4o', credential: 'cred-1' };
const candidateKey = 'openai/gpt-4o@cred-1';

describe('GoldCaseRepository', () => {
	const repo = () => Container.get(GoldCaseRepository);

	const input = (agentId: string, createdBy: string, threadId: string) => ({
		agentId,
		threadId,
		state: 'gold' as const,
		userMessages: ['Where is my order?'],
		createdBy,
	});

	it('keeps one row for a session, changes its state and keeps its goal', async () => {
		const { owner, agent } = await setup();
		const first = await repo().upsert(input(agent.id, owner.id, 'thread-1'));
		await repo().setGoalIfEmpty(first.id, 'Find the order');

		const second = await repo().upsert({
			...input(agent.id, owner.id, 'thread-1'),
			state: 'rejected',
		});

		expect(second.id).toBe(first.id);
		expect(second.state).toBe('rejected');
		expect(second.goal).toBe('Find the order');
		expect(await repo().listByAgent(agent.id)).toHaveLength(1);
	});

	it('lists the gold cases of one agent only', async () => {
		const { owner, agent, other } = await setup();
		await repo().upsert(input(agent.id, owner.id, 'thread-1'));
		await repo().upsert(input(other.id, owner.id, 'thread-2'));

		const rows = await repo().listByAgent(agent.id);

		expect(rows.map((row) => row.threadId)).toEqual(['thread-1']);
	});

	it('finds rows by id for one agent and ignores the ids of another agent', async () => {
		const { owner, agent, other } = await setup();
		const mine = await repo().upsert(input(agent.id, owner.id, 'thread-1'));
		const theirs = await repo().upsert(input(other.id, owner.id, 'thread-2'));

		const rows = await repo().findByIds(agent.id, [mine.id, theirs.id]);

		expect(rows.map((row) => row.id)).toEqual([mine.id]);
		expect(await repo().findByIds(agent.id, [])).toEqual([]);
	});

	it('finds the stored goals of the named sessions of one agent only', async () => {
		const { owner, agent, other } = await setup();
		const withGoal = await repo().upsert(input(agent.id, owner.id, 'thread-1'));
		await repo().setGoalIfEmpty(withGoal.id, 'Find the order');
		await repo().upsert(input(agent.id, owner.id, 'thread-2'));
		const unnamed = await repo().upsert(input(agent.id, owner.id, 'thread-3'));
		await repo().setGoalIfEmpty(unnamed.id, 'Not asked for');
		const theirs = await repo().upsert(input(other.id, owner.id, 'thread-1'));
		await repo().setGoalIfEmpty(theirs.id, 'Goal of another agent');

		const goals = await repo().findGoalsByThreads(agent.id, ['thread-1', 'thread-2']);

		expect(goals).toEqual(new Map([['thread-1', 'Find the order']]));
		expect(await repo().findGoalsByThreads(agent.id, [])).toEqual(new Map());
	});

	it('finds a row by session and removes only that session', async () => {
		const { owner, agent } = await setup();
		await repo().upsert(input(agent.id, owner.id, 'thread-1'));
		await repo().upsert(input(agent.id, owner.id, 'thread-2'));

		await repo().remove(agent.id, 'thread-1');

		expect(await repo().findByThread(agent.id, 'thread-1')).toBeNull();
		expect((await repo().findByThread(agent.id, 'thread-2'))?.threadId).toBe('thread-2');
	});
});

describe('ModelComparisonRepository', () => {
	const repo = () => Container.get(ModelComparisonRepository);

	const create = async (agentId: string, createdBy: string) =>
		await repo().create({
			agentId,
			createdBy,
			baseline,
			models: [candidate],
			repeats: 3,
			skipped: [],
		});

	it('finds nothing for an id that is not a UUID, and removes nothing', async () => {
		const { agent } = await setup();

		expect(await repo().find(agent.id, 'cmp-1')).toBeNull();
		expect(await repo().remove(agent.id, 'cmp-1')).toBe(false);
	});

	it('creates a queued comparison that only its agent can find', async () => {
		const { owner, agent, other } = await setup();

		const created = await create(agent.id, owner.id);

		expect(created.status).toBe('queued');
		expect((await repo().find(agent.id, created.id))?.models).toEqual([candidate]);
		expect(await repo().find(other.id, created.id)).toBeNull();
	});

	it('stores the skipped cases with the comparison', async () => {
		const { owner, agent } = await setup();
		const skipped = [
			{ goldCaseId: 'c1', threadId: 't1', caseTitle: 'Where is my order?', reason: 'No goal.' },
		];

		const created = await repo().create({
			agentId: agent.id,
			createdBy: owner.id,
			baseline,
			models: [candidate],
			repeats: 3,
			skipped,
		});

		expect((await repo().find(agent.id, created.id))?.skipped).toEqual(skipped);
	});

	it('lists the comparisons of an agent, newest first', async () => {
		const { owner, agent } = await setup();
		const older = await create(agent.id, owner.id);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const newer = await create(agent.id, owner.id);

		const rows = await repo().listByAgent(agent.id);

		expect(rows.map((row) => row.id)).toEqual([newer.id, older.id]);
	});

	it('changes the status and the dates', async () => {
		const { owner, agent } = await setup();
		const created = await create(agent.id, owner.id);
		const startedAt = new Date('2026-12-04T10:00:00.000Z');

		await repo().update(created.id, { status: 'running', startedAt });

		const saved = await repo().find(agent.id, created.id);
		expect(saved?.status).toBe('running');
		expect(saved?.startedAt?.toISOString()).toBe(startedAt.toISOString());
	});

	/** Sets the heartbeat of a comparison, as if its job last wrote it at `at`. */
	const setHeartbeat = async (id: string, at: Date) =>
		await Container.get(DataSource)
			.getRepository(AgentModelComparison)
			.update({ id }, { updatedAt: at });

	it('fails only the unfinished comparisons with no heartbeat since the cutoff', async () => {
		const { owner, agent } = await setup();
		const old = new Date(Date.now() - 10 * 60_000);
		const cutoff = new Date(Date.now() - 2 * 60_000);
		const staleQueued = await create(agent.id, owner.id);
		const staleRunning = await create(agent.id, owner.id);
		const liveRunning = await create(agent.id, owner.id);
		const oldCompleted = await create(agent.id, owner.id);
		await repo().update(staleRunning.id, { status: 'running' });
		await repo().update(liveRunning.id, { status: 'running' });
		await repo().update(oldCompleted.id, { status: 'completed' });
		await setHeartbeat(staleQueued.id, old);
		await setHeartbeat(staleRunning.id, old);
		await setHeartbeat(oldCompleted.id, old);

		const count = await repo().markStaleAsFailed(cutoff, 'The instance stopped.');

		expect(count).toBeGreaterThanOrEqual(2);
		const status = async (id: string) => (await repo().find(agent.id, id))?.status;
		expect(await status(staleQueued.id)).toBe('failed');
		expect(await status(staleRunning.id)).toBe('failed');
		expect(await status(liveRunning.id)).toBe('running');
		expect(await status(oldCompleted.id)).toBe('completed');
		expect((await repo().find(agent.id, staleRunning.id))?.error).toBe('The instance stopped.');
	});

	it('cancels the unfinished runs of a stale comparison and keeps its finished runs', async () => {
		const { owner, agent } = await setup();
		const stale = await create(agent.id, owner.id);
		await repo().update(stale.id, { status: 'running' });
		await setHeartbeat(stale.id, new Date(Date.now() - 10 * 60_000));
		const runs = Container.get(ModelComparisonRunRepository);
		const rows = await runs.insertMany(
			[0, 1, 2].map((repeatIndex) => ({
				comparisonId: stale.id,
				goldCaseId: null,
				originalThreadId: 'thread-1',
				caseTitle: 'Where is my order?',
				goal: 'Find the order',
				userMessages: ['Where is my order?'],
				modelKey: 'openai/gpt-4o@cred-1',
				model: 'openai/gpt-4o',
				isBaseline: false,
				repeatIndex,
			})),
		);
		await runs.update(rows[1].id, { status: 'running' });
		await runs.update(rows[2].id, { status: 'completed' });

		await repo().markStaleAsFailed(new Date(Date.now() - 2 * 60_000), 'The instance stopped.');

		const statuses = (await runs.listByComparison(stale.id))
			.sort((a, b) => a.repeatIndex - b.repeatIndex)
			.map(({ status }) => status);
		expect(statuses).toEqual(['cancelled', 'cancelled', 'completed']);
		// The run keeps the goal and the user messages that it was given when the comparison started.
		const stored = await runs.listByComparison(stale.id);
		expect(stored.map(({ goal }) => goal)).toEqual([
			'Find the order',
			'Find the order',
			'Find the order',
		]);
		expect(stored.map(({ userMessages }) => userMessages)).toEqual([
			['Where is my order?'],
			['Where is my order?'],
			['Where is my order?'],
		]);
	});

	it('keeps a comparison whose job writes a heartbeat', async () => {
		const { owner, agent } = await setup();
		const running = await create(agent.id, owner.id);
		await repo().update(running.id, { status: 'running' });
		await setHeartbeat(running.id, new Date(Date.now() - 10 * 60_000));

		await repo().touch(running.id);
		await repo().markStaleAsFailed(new Date(Date.now() - 2 * 60_000), 'The instance stopped.');

		expect((await repo().find(agent.id, running.id))?.status).toBe('running');
	});

	it('does not touch a finished comparison', async () => {
		const { owner, agent } = await setup();
		const completed = await create(agent.id, owner.id);
		await repo().update(completed.id, { status: 'completed' });
		const old = new Date('2026-01-01T00:00:00.000Z');
		await setHeartbeat(completed.id, old);

		await repo().touch(completed.id);

		expect((await repo().find(agent.id, completed.id))?.updatedAt.toISOString()).toBe(
			old.toISOString(),
		);
	});

	it('tells whether an agent has a queued or running comparison', async () => {
		const { owner, agent, other } = await setup();
		const created = await create(agent.id, owner.id);

		expect(await repo().hasUnfinished(agent.id)).toBe(true);
		expect(await repo().hasUnfinished(other.id)).toBe(false);

		await repo().update(created.id, { status: 'running' });
		expect(await repo().hasUnfinished(agent.id)).toBe(true);

		await repo().update(created.id, { status: 'cancelled' });
		expect(await repo().hasUnfinished(agent.id)).toBe(false);
	});

	it('creates a comparison only when the agent has no unfinished one', async () => {
		const { owner, agent, other } = await setup();
		const input = (agentId: string) => ({
			agentId,
			createdBy: owner.id,
			baseline,
			models: [candidate],
			repeats: 1,
			skipped: [],
		});

		const first = await repo().createIfIdle(input(agent.id));
		expect(first?.status).toBe('queued');
		expect(await repo().createIfIdle(input(agent.id))).toBeNull();
		// Another agent is not busy.
		expect(await repo().createIfIdle(input(other.id))).not.toBeNull();

		await repo().update(first!.id, { status: 'completed' });
		expect(await repo().createIfIdle(input(agent.id))).not.toBeNull();
	});

	it('claims no comparison for a replay while another comparison of the agent is unfinished', async () => {
		const { owner, agent } = await setup();
		const finished = await create(agent.id, owner.id);
		await repo().update(finished.id, { status: 'completed' });
		const running = await create(agent.id, owner.id);

		expect(await repo().claimForReplay(agent.id, finished.id)).toBe(false);

		await repo().update(running.id, { status: 'cancelled' });
		expect(await repo().claimForReplay(agent.id, finished.id)).toBe(true);
	});

	it('claims only a finished comparison of the agent for a replay, once', async () => {
		const { owner, agent, other } = await setup();
		const created = await create(agent.id, owner.id);
		const startedAt = new Date('2026-12-04T10:00:00.000Z');

		// A queued comparison is not finished.
		expect(await repo().claimForReplay(agent.id, created.id)).toBe(false);

		await repo().update(created.id, {
			status: 'failed',
			error: 'Old error',
			startedAt,
			finishedAt: new Date('2026-12-04T11:00:00.000Z'),
		});
		expect(await repo().claimForReplay(other.id, created.id)).toBe(false);
		expect(await repo().claimForReplay(agent.id, created.id)).toBe(true);
		// The second claim finds it running.
		expect(await repo().claimForReplay(agent.id, created.id)).toBe(false);

		const saved = await repo().find(agent.id, created.id);
		expect(saved?.status).toBe('running');
		expect(saved?.error).toBeNull();
		expect(saved?.finishedAt).toBeNull();
		expect(saved?.startedAt?.getTime()).toBeGreaterThan(startedAt.getTime());
		// The client tells a replay apart from a new scheduled check by this.
		expect(saved?.replayedAt).toBeInstanceOf(Date);
	});

	it('records the first start of each candidate once', async () => {
		const { owner, agent } = await setup();
		const created = await create(agent.id, owner.id);
		const untouched = await create(agent.id, owner.id);
		const otherKey = 'anthropic/claude-sonnet-4@cred-2';
		expect(created.candidateStartedAt).toBeNull();

		await repo().recordCandidateStart(
			created.id,
			candidateKey,
			new Date('2026-01-01T00:00:05.000Z'),
		);
		// A later start of the same candidate does not replace the first one.
		await repo().recordCandidateStart(
			created.id,
			candidateKey,
			new Date('2026-01-01T00:00:09.000Z'),
		);
		await repo().recordCandidateStart(created.id, otherKey, new Date('2026-01-01T00:00:07.000Z'));

		expect((await repo().find(agent.id, created.id))?.candidateStartedAt).toEqual({
			[candidateKey]: '2026-01-01T00:00:05.000Z',
			[otherKey]: '2026-01-01T00:00:07.000Z',
		});
		expect((await repo().find(agent.id, untouched.id))?.candidateStartedAt).toBeNull();
	});

	it('keeps each first start when the candidates start at the same time', async () => {
		const { owner, agent } = await setup();
		const created = await create(agent.id, owner.id);
		const keys = Array.from({ length: 5 }, (_, index) => `openai/model-${index}@cred-1`);

		await Promise.all(
			keys.map(
				async (key) =>
					await repo().recordCandidateStart(created.id, key, new Date('2026-01-01T00:00:05.000Z')),
			),
		);

		const saved = await repo().find(agent.id, created.id);
		expect(Object.keys(saved?.candidateStartedAt ?? {}).sort()).toEqual(keys);
	});

	it('keeps the first starts of the candidates when a replay claims the comparison', async () => {
		const { owner, agent } = await setup();
		const created = await create(agent.id, owner.id);
		await repo().recordCandidateStart(
			created.id,
			candidateKey,
			new Date('2026-01-01T00:00:05.000Z'),
		);
		await repo().update(created.id, { status: 'completed' });

		expect(await repo().claimForReplay(agent.id, created.id)).toBe(true);
		// The runs of the replay start later.
		await repo().recordCandidateStart(created.id, candidateKey, new Date());

		const saved = await repo().find(agent.id, created.id);
		expect(saved?.candidateStartedAt).toEqual({ [candidateKey]: '2026-01-01T00:00:05.000Z' });
		expect((await repo().listByAgent(agent.id))[0].candidateStartedAt).toEqual({
			[candidateKey]: '2026-01-01T00:00:05.000Z',
		});
	});

	it('removes only a finished comparison for the retention of checks', async () => {
		const { owner, agent } = await setup();
		const claimed = await create(agent.id, owner.id);
		await repo().update(claimed.id, { status: 'completed' });
		await repo().claimForReplay(agent.id, claimed.id);

		// A replay claimed it after the retention listed it.
		expect(await repo().removeIfFinished(agent.id, claimed.id)).toBe(false);
		expect(await repo().find(agent.id, claimed.id)).not.toBeNull();

		await repo().update(claimed.id, { status: 'completed' });
		expect(await repo().removeIfFinished(agent.id, claimed.id)).toBe(true);
		expect(await repo().find(agent.id, claimed.id)).toBeNull();
	});

	it('removes a comparison with its runs and recordings, only for its agent', async () => {
		const { owner, agent, other } = await setup();
		const created = await create(agent.id, owner.id);
		const [run] = await Container.get(ModelComparisonRunRepository).insertMany([
			{
				comparisonId: created.id,
				goldCaseId: null,
				originalThreadId: 'thread-1',
				caseTitle: 'Where is my order?',
				goal: 'Find the order',
				userMessages: ['Where is my order?'],
				modelKey: 'openai/gpt-4o@cred-1',
				model: 'openai/gpt-4o',
				isBaseline: false,
				repeatIndex: 0,
			},
		]);
		const goldCase = await Container.get(GoldCaseRepository).upsert({
			agentId: agent.id,
			threadId: 'thread-1',
			state: 'gold',
			userMessages: ['Where is my order?'],
			createdBy: owner.id,
		});
		const key = { comparisonId: created.id, goldCaseId: goldCase.id };
		await Container.get(ModelComparisonRecordingRepository).save(key, [], 0);

		expect(await repo().remove(other.id, created.id)).toBe(false);
		expect(await repo().remove(agent.id, created.id)).toBe(true);

		expect(await repo().find(agent.id, created.id)).toBeNull();
		expect(await Container.get(ModelComparisonRunRepository).listByComparison(created.id)).toEqual(
			[],
		);
		expect(await Container.get(ModelComparisonRecordingRepository).load(key)).toBeUndefined();
		expect(run.id).toBeDefined();
	});
});

describe('ModelComparisonRunRepository', () => {
	it('inserts queued runs with ids and defaults, patches them and lists them', async () => {
		const { owner, agent } = await setup();
		const comparison = await Container.get(ModelComparisonRepository).create({
			agentId: agent.id,
			createdBy: owner.id,
			baseline,
			models: [candidate],
			repeats: 1,
			skipped: [],
		});
		const repo = Container.get(ModelComparisonRunRepository);

		const rows = await repo.insertMany(
			[0, 1].map((repeatIndex) => ({
				comparisonId: comparison.id,
				goldCaseId: null,
				originalThreadId: 'thread-1',
				caseTitle: 'Where is my order?',
				goal: 'Find the order',
				userMessages: ['Where is my order?'],
				modelKey: 'openai/gpt-4o@cred-1',
				model: 'openai/gpt-4o',
				isBaseline: false,
				repeatIndex,
			})),
		);

		expect(rows).toHaveLength(2);
		expect(new Set(rows.map((row) => row.id)).size).toBe(2);
		expect(rows.every((row) => row.status === 'queued' && row.turns === 0)).toBe(true);

		await repo.update(rows[0].id, {
			status: 'completed',
			verdict: 'achieved',
			costUsd: null,
			totalTokens: 120,
			deviations: 2,
		});

		const listed = await repo.listByComparison(comparison.id);
		const patched = listed.find((row) => row.id === rows[0].id);
		expect(patched).toMatchObject({
			status: 'completed',
			verdict: 'achieved',
			costUsd: null,
			totalTokens: 120,
			deviations: 2,
		});
		expect(listed).toHaveLength(2);
	});

	it('counts the runs and the finished runs of several comparisons in one call', async () => {
		const { owner, agent } = await setup();
		const comparisons = Container.get(ModelComparisonRepository);
		const create = async () =>
			await comparisons.create({
				agentId: agent.id,
				createdBy: owner.id,
				baseline,
				models: [candidate],
				repeats: 1,
				skipped: [],
			});
		const [first, second, empty] = [await create(), await create(), await create()];
		const repo = Container.get(ModelComparisonRunRepository);
		const insert = async (comparisonId: string, count: number) =>
			await repo.insertMany(
				Array.from({ length: count }, (_, repeatIndex) => ({
					comparisonId,
					goldCaseId: null,
					originalThreadId: 'thread-1',
					caseTitle: 'Where is my order?',
					goal: 'Find the order',
					userMessages: ['Where is my order?'],
					modelKey: 'openai/gpt-4o@cred-1',
					model: 'openai/gpt-4o',
					isBaseline: false,
					repeatIndex,
				})),
			);
		const firstRuns = await insert(first.id, 5);
		const secondRuns = await insert(second.id, 2);
		await repo.update(firstRuns[0].id, { status: 'completed' });
		await repo.update(firstRuns[1].id, { status: 'failed' });
		await repo.update(firstRuns[2].id, { status: 'cancelled' });
		await repo.update(firstRuns[3].id, { status: 'running' });
		await repo.update(secondRuns[0].id, { status: 'completed' });
		const [cancelledOnly] = await repo.insertMany([
			{
				comparisonId: first.id,
				goldCaseId: null,
				originalThreadId: 'thread-1',
				caseTitle: 'Where is my order?',
				goal: 'Find the order',
				userMessages: ['Where is my order?'],
				modelKey: 'anthropic/claude-sonnet-4@cred-2',
				model: 'anthropic/claude-sonnet-4',
				isBaseline: false,
				repeatIndex: 0,
			},
		]);
		await repo.update(cancelledOnly.id, { status: 'cancelled' });

		const counts = await repo.countByComparisons([first.id, second.id, empty.id]);

		expect(counts.get(first.id)).toEqual({
			total: 6,
			finished: 4,
			modelKeysWithRuns: ['openai/gpt-4o@cred-1'],
		});
		expect(counts.get(second.id)).toEqual({
			total: 2,
			finished: 1,
			modelKeysWithRuns: ['openai/gpt-4o@cred-1'],
		});
		expect(counts.has(empty.id)).toBe(false);
		expect(await repo.countByComparisons([])).toEqual(new Map());
	});
});

describe('ModelComparisonRecordingRepository', () => {
	it('saves, replaces, loads and removes the entries of a recording', async () => {
		const { owner, agent } = await setup();
		const comparison = await Container.get(ModelComparisonRepository).create({
			agentId: agent.id,
			createdBy: owner.id,
			baseline,
			models: [candidate],
			repeats: 1,
			skipped: [],
		});
		const goldCase = await Container.get(GoldCaseRepository).upsert({
			agentId: agent.id,
			threadId: 'thread-1',
			state: 'gold',
			userMessages: ['Where is my order?'],
			createdBy: owner.id,
		});
		const repo = Container.get(ModelComparisonRecordingRepository);
		const key = { comparisonId: comparison.id, goldCaseId: goldCase.id };
		const entries = [{ key: 'linear_list_teams:{}', overlay: { teams: [] }, shallow: false }];

		expect(await repo.load(key)).toBeUndefined();
		await repo.save(key, entries, 1);
		expect(await repo.load(key)).toEqual(entries);

		await repo.save(key, [], 0);
		expect(await repo.load(key)).toEqual([]);

		await repo.remove(key);
		expect(await repo.load(key)).toBeUndefined();
	});
});
