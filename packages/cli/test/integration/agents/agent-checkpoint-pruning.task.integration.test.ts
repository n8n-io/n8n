import type { SerializableAgentState } from '@n8n/agents';
import type { Logger } from '@n8n/backend-common';
import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import { AgentsConfig, DatabaseConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { TransactionRunner, DbConnectionOptions } from '@n8n/db';
import { Container } from '@n8n/di';
import type { QueryRunner } from '@n8n/typeorm';
import { DataSource, IsNull, Not } from '@n8n/typeorm';
import { sleep } from '@n8n/utils/sleep';
import { v4 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { createAgent } from '@test-integration/db/agents';

import { AgentCheckpointPruningTask } from '@/modules/agents/agent-checkpoint-pruning.task';
import { AgentAttentionFlagEntity } from '@/modules/agents/entities/agent-attention-flag.entity';
import { AgentBackgroundJob } from '@/modules/agents/entities/agent-background-job.entity';
import { AgentCheckpoint } from '@/modules/agents/entities/agent-checkpoint.entity';
import { AgentBackgroundJobService } from '@/modules/agents/background/agent-background-job.service';
import { AgentBackgroundJobRepository } from '@/modules/agents/repositories/agent-background-job.repository';
import { N8NCheckpointStorage } from '@/modules/agents/integrations/n8n-checkpoint-storage';
import { AgentCheckpointRepository } from '@/modules/agents/repositories/agent-checkpoint.repository';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { AgentMessageQueueRepository } from '@/modules/agents/repositories/agent-message-queue.repository';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { AgentExecutionThreadRepository } from '@/modules/agents/repositories/agent-execution-thread.repository';

const suspendedState: SerializableAgentState = {
	status: 'suspended',
	persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
	messageList: { messages: [], historyIds: [], inputIds: [], responseIds: [] },
	pendingToolCalls: {},
};
const suspendedJson = JSON.stringify(suspendedState);

const PRUNED = { expired: true, state: null };

const isPostgres = process.env.DB_TYPE === 'postgresdb';

describe('AgentCheckpointPruningTask', () => {
	const logger = mock<Logger>({ scoped: vi.fn().mockReturnThis() });
	let agentRepository: AgentRepository;
	let checkpointRepository: AgentCheckpointRepository;
	let config: AgentsConfig;
	let storage: N8NCheckpointStorage;
	let task: AgentCheckpointPruningTask;
	let agentId: string;
	let projectId: string;
	let stale: Date;

	function makeStorage(repository: AgentCheckpointRepository) {
		return new N8NCheckpointStorage(
			repository,
			logger,
			config,
			Container.get(TransactionRunner),
			Container.get(AgentExecutionRepository),
			Container.get(AgentExecutionThreadRepository),
			Container.get(AgentMessageQueueRepository),
		);
	}

	beforeAll(async () => {
		await testModules.loadModules(['agents']);
		await testDb.init();
		agentRepository = Container.get(AgentRepository);
		checkpointRepository = Container.get(AgentCheckpointRepository);
		config = Container.get(AgentsConfig);
		storage = makeStorage(checkpointRepository);
		task = new AgentCheckpointPruningTask(
			Container.get(DatabaseConfig),
			storage,
			Container.get(AgentBackgroundJobService),
			Container.get(AgentExecutionRepository),
			Container.get(TransactionRunner),
		);
		stale = new Date(Date.now() - (config.checkpointTtlSeconds + Time.hours.toSeconds) * 1000);
	});

	beforeEach(async () => {
		logger.info.mockClear();
		projectId = (await createTeamProject()).id;
		const agent = await createAgent({
			id: uuid(),
			name: 'Test Agent',
			projectId,
			schema: { name: 'Test Agent', model: 'm', instructions: 'i' },
			integrations: [],
			tools: {},
			skills: {},
			versionId: 'version-1',
			activeVersionId: null,
		});
		agentId = agent.id;
	});

	afterEach(async () => {
		await checkpointRepository.delete({});
		await agentRepository.delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('flags an awaiting session only after its retained approval is consumed and expires', async () => {
		const jobs = Container.get(AgentBackgroundJobRepository);
		const threads = Container.get(AgentExecutionThreadRepository);
		const executions = Container.get(AgentExecutionRepository);
		const flags = Container.get(DataSource).getRepository(AgentAttentionFlagEntity);
		const thread = await threads.save(
			threads.create({
				id: 'approval-thread',
				agentId,
				agentName: 'Test Agent',
				projectId,
				accessScope: 'project',
				ownerId: null,
			}),
		);
		const execution = await executions.save(
			executions.create({
				threadId: thread.id,
				status: 'awaiting',
				startedAt: new Date(),
				storedAt: 'db',
			}),
		);
		const { signal } = new AbortController();
		await checkpointRepository.insert({
			runId: 'approval-run',
			agentId,
			threadId: 'approval-thread',
			state: suspendedJson,
			expired: false,
			createdAt: stale,
			updatedAt: stale,
		});
		await Container.get(DataSource).getRepository(AgentBackgroundJob).insert({
			id: uuid(),
			kind: 'approval',
			parentRunId: 'approval-run',
			status: 'completed',
			parentAgentId: agentId,
			parentThreadId: 'approval-thread',
			parentResourceId: 'resource',
			parentPrincipalHash: 'principal',
			title: 'Approval',
			childExecutionId: 'approval-execution',
			result: '{"approved":true}',
		});
		expect(await checkpointRepository.isRetainedForApproval('approval-run')).toBe(true);
		expect(await storage.load('approval-run', agentId)).toMatchObject({ status: 'suspended' });
		expect(await storage.getStatus('approval-run', agentId)).toMatchObject({ status: 'active' });
		await checkpointRepository.insert({
			runId: 'other-run',
			agentId,
			threadId: 'approval-thread',
			state: suspendedJson,
			expired: false,
			createdAt: stale,
			updatedAt: stale,
		});
		await task.run(signal);
		expect(await executions.findOneByOrFail({ id: execution.id })).toMatchObject({
			status: 'awaiting',
		});
		expect(await flags.countBy({ sessionId: thread.id })).toBe(0);
		expect(await checkpointRepository.findByRunId('approval-run')).toMatchObject({
			expired: false,
		});
		expect(await checkpointRepository.findByRunId('other-run')).toMatchObject(PRUNED);
		expect(await jobs.findWakeableUnconsumed('approval-thread', {})).toEqual([]);
		expect(await jobs.findThreadsWithUnconsumedMail({})).not.toContain('approval-thread');
		await jobs.consumeApprovalJob('approval-execution', {});
		await task.run(signal);
		expect(await executions.findOneByOrFail({ id: execution.id })).toMatchObject({
			status: 'error',
		});
		expect(await flags.countBy({ sessionId: thread.id, type: 'session-error' })).toBe(1);
		expect(await checkpointRepository.findByRunId('approval-run')).toMatchObject(PRUNED);
	});

	async function insertCheckpoints(
		prefix: string,
		count: number,
		updatedAt: Date,
	): Promise<string[]> {
		const runIds = Array.from({ length: count }, (_, i) => `${prefix}-${i}`);
		for (let start = 0; start < runIds.length; start += 500) {
			await checkpointRepository.insert(
				runIds.slice(start, start + 500).map((runId) => ({
					runId,
					agentId,
					state: suspendedJson,
					expired: false,
					createdAt: updatedAt,
					updatedAt,
				})),
			);
		}
		return runIds;
	}

	async function counts(): Promise<{ expired: number; open: number }> {
		return {
			expired: await checkpointRepository.count({ where: { expired: true, state: IsNull() } }),
			open: await checkpointRepository.count({ where: { expired: false, state: Not(IsNull()) } }),
		};
	}

	function expiredTotal(): number {
		return logger.info.mock.calls
			.filter(([message]) => message === 'Marked stale agent checkpoints as expired')
			.reduce((sum, [, meta]) => sum + (meta as { count: number }).count, 0);
	}

	it('should expire each stale checkpoint once across repeated runs', async () => {
		// Arrange: 3000 checkpoints past the TTL and 200 inside it.
		const [runId] = await insertCheckpoints('stale', 3000, stale);
		await insertCheckpoints('fresh', 200, new Date());
		await checkpointRepository.update(runId, { threadId: 'paused-child', updatedAt: stale });
		const jobId = uuid();
		const notifiedAt = new Date();
		const jobs = Container.get(AgentBackgroundJobRepository);
		await Container.get(DataSource).getRepository(AgentBackgroundJob).insert({
			id: jobId,
			kind: 'subagent',
			status: 'paused',
			pauseRequestId: uuid(),
			parentAgentId: agentId,
			parentThreadId: 'paused-parent',
			parentResourceId: 'draft-chat:user-1',
			parentPrincipalHash: 'principal-hash',
			title: 'Paused task',
			subAgentId: agentId,
			childThreadId: 'paused-child',
			settledAt: new Date(),
			notifiedAt,
		});

		// Act: four prune runs at once. The pool may serialize them, so this is
		// the idempotency check; the two-connection tests below cover the race.
		await Promise.all(
			Array.from({ length: 4 }, async () => await task.run(new AbortController().signal)),
		);

		// Assert: the stale rows are expired, the fresh rows are untouched, and the
		// logged counts sum to the stale rows, so no run expired a row twice.
		expect(await counts()).toEqual({ expired: 3000, open: 200 });
		expect(expiredTotal()).toBe(3000);
		expect(await jobs.findById(jobId, {})).toMatchObject({ status: 'failed', notifiedAt });
		expect(await jobs.findRequestedPauses('paused-parent', {})).toEqual([]);
	});

	// A second connection holds one side of the race open in a transaction, so the
	// other side has to wait on the row lock like it would across two mains.
	describe.skipIf(!isPostgres)('across two connections', () => {
		let otherConnection: DataSource;
		let otherRunner: QueryRunner;
		let otherStorage: N8NCheckpointStorage;

		beforeAll(async () => {
			otherConnection = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await otherConnection.initialize();
		});

		beforeEach(async () => {
			otherRunner = otherConnection.createQueryRunner();
			await otherRunner.startTransaction();
			const repository = new AgentCheckpointRepository(
				{
					manager: otherRunner.manager,
				} as DataSource,
				Container.get(TransactionRunner),
			);
			otherStorage = makeStorage(repository);
		});

		afterEach(async () => {
			if (otherRunner.isTransactionActive) await otherRunner.rollbackTransaction();
			await otherRunner.release();
		});

		afterAll(async () => {
			await otherConnection.destroy();
		});

		async function isPending(promise: Promise<unknown>): Promise<boolean> {
			return await Promise.race([promise.then(() => false), sleep(250).then(() => true)]);
		}

		it('does not expire a checkpoint that a save refreshed', async () => {
			const [runId] = await insertCheckpoints('stale', 1, stale);
			await checkpointRepository.update(runId, { threadId: 'thread-live', updatedAt: stale });
			await otherRunner.manager.update(
				AgentCheckpoint,
				{ runId },
				{ updatedAt: new Date(), expired: false },
			);

			// The refresh holds the row. Prune waits, then sees the new updatedAt.
			const prune = storage.pruneStaleSuspensions();
			expect(await isPending(prune)).toBe(true);
			await otherRunner.commitTransaction();

			await expect(prune).resolves.toEqual([]);
			expect(await checkpointRepository.findByRunId(runId)).toMatchObject({
				expired: false,
				threadId: 'thread-live',
				state: suspendedJson,
			});
		});

		it('rejects expired approval while pruning is uncommitted', async () => {
			// Arrange: the other connection prunes the row but does not commit.
			const [runId] = await insertCheckpoints('stale', 1, stale);
			await otherStorage.pruneStaleSuspensions();

			// Expiry rejects the claim before it needs the pruning lock.
			const claim = storage.claimForResume(runId, suspendedState, agentId);
			expect(await claim).toBe(false);
			await otherRunner.commitTransaction();

			// Assert: the resume sees the expired row and loses.
			expect(await claim).toBe(false);
			expect(await checkpointRepository.findByRunId(runId)).toMatchObject(PRUNED);
		});

		it('rejects expired approval before the pruning pass', async () => {
			const [runId] = await insertCheckpoints('stale', 1, stale);
			expect(await otherStorage.claimForResume(runId, suspendedState, agentId)).toBe(false);
			await otherRunner.commitTransaction();
			expect(await checkpointRepository.findByRunId(runId)).toMatchObject({
				expired: false,
				state: suspendedJson,
			});
			await expect(storage.load(runId, agentId)).rejects.toThrow('expired');
		});
	});

	it('returns thread ids only for checkpoints it expires', async () => {
		const [staleRun, freshRun, namelessRun] = await insertCheckpoints('mixed', 3, stale);
		const [sibling] = await insertCheckpoints('sibling', 1, stale);
		const freshAt = new Date();
		await checkpointRepository.update(staleRun, { threadId: 'thread-stale', updatedAt: stale });
		await checkpointRepository.update(sibling, { threadId: 'thread-stale', updatedAt: stale });
		await checkpointRepository.update(freshRun, { threadId: 'thread-fresh', updatedAt: freshAt });
		await checkpointRepository.update(namelessRun, { threadId: null, updatedAt: stale });

		const cutoff = new Date(Date.now() - config.checkpointTtlSeconds * Time.seconds.toMilliseconds);
		const { affected, threadIds } = await checkpointRepository.expireStale(cutoff);

		expect(affected).toBe(3);
		expect(threadIds).toEqual(['thread-stale']);
		expect(await checkpointRepository.findByRunId(freshRun)).toMatchObject({
			expired: false,
			threadId: 'thread-fresh',
			state: suspendedJson,
		});
	});
});
