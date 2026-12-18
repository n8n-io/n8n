import {
	createWorkflow,
	createWorkflowWithHistory,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { ExecutionRepository, UserRepository, WorkflowPublishHistoryRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { ModelUsageEntity } from '../database/entities/model-usage.entity';
import {
	ModelUsageRepository,
	type NewModelUsageRow,
	versionKey,
} from '../database/repositories/model-usage.repository';

const row = (overrides: Partial<NewModelUsageRow> = {}): NewModelUsageRow => ({
	callId: randomUUID(),
	finishedAt: new Date('2026-12-01T10:00:00.123Z'),
	callerType: 'node',
	provider: 'openai',
	model: 'gpt-5',
	...overrides,
});

describe('ModelUsageRepository', () => {
	let repository: ModelUsageRepository;
	let dataSource: DataSource;

	const storedRows = async () =>
		await dataSource.getRepository(ModelUsageEntity).find({ order: { callId: 'ASC' } });

	beforeAll(async () => {
		await testModules.loadModules(['model-usage'], {
			'model-usage': async () => await import('../model-usage.module.js'),
		});
		await testDb.init();
		repository = Container.get(ModelUsageRepository);
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		await dataSource.getRepository(ModelUsageEntity).delete({});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('stores every column and reads it back', async () => {
		const full: NewModelUsageRow = {
			callId: 'a'.repeat(64),
			startedAt: new Date('2026-12-01T09:59:58.500Z'),
			finishedAt: new Date('2026-12-01T10:00:00.123Z'),
			durationMs: 1623,
			callerType: 'agent',
			capturedBy: 'ai-sdk',
			workflowId: 'wf-1',
			executionId: randomUUID(),
			executionMode: 'manual',
			nodeName: 'AI Agent',
			nodeType: '@n8n/n8n-nodes-langchain.agent',
			agentId: 'agent-1',
			threadId: 'thread-1',
			projectId: 'project-1',
			userId: randomUUID(),
			accountableUserId: randomUUID(),
			credentialId: null,
			managedBy: 'aiGateway',
			provider: 'anthropic',
			model: 'claude-sonnet-5-5',
			providerResponseId: 'msg_123',
			inputTokens: 1200,
			outputTokens: 300,
			reasoningTokens: 120,
			cacheReadTokens: 800,
			cacheWriteTokens: 200,
			cacheWriteLongTtlTokens: 50,
			usageEstimated: true,
			units: { webSearchCall: 2, codeExecutionCall: 1 },
			estimatedCostUsd: 0.0123,
		};

		await repository.insertIgnoringDuplicates([full], {});

		const [stored] = await storedRows();
		expect({ ...stored }).toEqual(full);
	});

	it('applies NULL and the defaults to columns that a row leaves out', async () => {
		const minimal = row();

		await repository.insertIgnoringDuplicates([minimal], {});

		const [stored] = await storedRows();
		expect(stored).toMatchObject({
			...minimal,
			startedAt: null,
			capturedBy: null,
			userId: null,
			accountableUserId: null,
			units: null,
			inputTokens: 0,
			outputTokens: 0,
			reasoningTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			cacheWriteLongTtlTokens: 0,
			usageEstimated: false,
			estimatedCostUsd: null,
		});
	});

	it('skips a row whose callId is already stored and keeps the first one', async () => {
		const callId = randomUUID();
		await repository.insertIgnoringDuplicates([row({ callId, model: 'first' })], {});

		await repository.insertIgnoringDuplicates(
			[row({ callId, model: 'second' }), row({ model: 'other' })],
			{},
		);

		const stored = await storedRows();
		expect(stored).toHaveLength(2);
		expect(stored.find((r) => r.callId === callId)?.model).toBe('first');
	});

	it('skips a duplicate callId within one insert', async () => {
		const callId = randomUUID();

		await repository.insertIgnoringDuplicates(
			[row({ callId, capturedBy: 'langchain' }), row({ callId, capturedBy: 'http' })],
			{},
		);

		const stored = await storedRows();
		expect(stored).toHaveLength(1);
		expect(stored[0].capturedBy).toBe('langchain');
	});

	it('inserts more rows than one chunk', async () => {
		const rows = Array.from({ length: 1201 }, () => row());

		await repository.insertIgnoringDuplicates(rows, {});

		expect(await dataSource.getRepository(ModelUsageEntity).count()).toBe(1201);
	});

	it('does nothing for an empty list', async () => {
		await repository.insertIgnoringDuplicates([], {});

		expect(await dataSource.getRepository(ModelUsageEntity).count()).toBe(0);
	});

	describe('findWorkflowVersions', () => {
		const createExecution = async (workflowId: string, workflowVersionId: string | null) =>
			await Container.get(ExecutionRepository).save({
				finished: true,
				mode: 'trigger',
				status: 'success',
				createdAt: new Date(),
				startedAt: new Date(),
				workflowId,
				workflowVersionId,
			});

		it('gives the version of each execution, also of a deleted one', async () => {
			const workflow = await createWorkflow();
			const kept = await createExecution(workflow.id, 'version-1');
			const deleted = await createExecution(workflow.id, 'version-2');
			const withoutVersion = await createExecution(workflow.id, null);
			await Container.get(ExecutionRepository).softDelete(deleted.id);

			const versions = await repository.findWorkflowVersions(
				[kept.id, deleted.id, withoutVersion.id, '999999'],
				{},
			);

			expect(versions).toEqual(
				new Map([
					[kept.id, { workflowId: workflow.id, versionId: 'version-1' }],
					[deleted.id, { workflowId: workflow.id, versionId: 'version-2' }],
				]),
			);
		});

		it('leaves out an execution ID that is not a number, without failing the query', async () => {
			const workflow = await createWorkflow();
			const execution = await createExecution(workflow.id, 'version-1');

			const versions = await repository.findWorkflowVersions([execution.id, 'exec-1'], {});

			expect([...versions.keys()]).toEqual([execution.id]);
		});
	});

	describe('findPublishers', () => {
		const createUser = async () => {
			const users = Container.get(UserRepository);
			return await users.save(users.create({ role: { slug: 'global:owner' } }));
		};

		it('gives the user of the latest activation of each exact version', async () => {
			const firstPublisher = await createUser();
			const latestPublisher = await createUser();
			const published = await createWorkflowWithHistory({}, undefined, {
				event: 'activated',
				userId: firstPublisher.id,
			});
			await Container.get(WorkflowPublishHistoryRepository).save({
				workflowId: published.id,
				versionId: published.versionId,
				event: 'activated',
				userId: latestPublisher.id,
			});
			const neverPublished = await createWorkflowWithHistory();
			const publishedVersion = { workflowId: published.id, versionId: published.versionId };

			const publishers = await repository.findPublishers(
				[publishedVersion, { workflowId: neverPublished.id, versionId: neverPublished.versionId }],
				{},
			);

			expect(publishers).toEqual(new Map([[versionKey(publishedVersion), latestPublisher.id]]));
		});

		it('does nothing for an empty list', async () => {
			expect(await repository.findPublishers([], {})).toEqual(new Map());
		});
	});

	describe('deleteFinishedBefore', () => {
		const cutoff = new Date('2026-12-01T00:00:00.000Z');
		const finishedAt = (msFromCutoff: number) => new Date(cutoff.getTime() + msFromCutoff);

		it('deletes the calls that finished before the cutoff and keeps the others', async () => {
			await repository.insertIgnoringDuplicates(
				[
					row({ callId: 'old', finishedAt: finishedAt(-1) }),
					row({ callId: 'at-cutoff', finishedAt: finishedAt(0) }),
					row({ callId: 'new', finishedAt: finishedAt(1) }),
				],
				{},
			);

			const deleted = await repository.deleteFinishedBefore(cutoff, 100, {});

			expect(deleted).toBe(1);
			expect((await storedRows()).map((r) => r.callId)).toEqual(['at-cutoff', 'new']);
		});

		it('deletes at most the limit, oldest first', async () => {
			await repository.insertIgnoringDuplicates(
				[
					row({ callId: 'c', finishedAt: finishedAt(-1_000) }),
					row({ callId: 'a', finishedAt: finishedAt(-3_000) }),
					row({ callId: 'b', finishedAt: finishedAt(-2_000) }),
				],
				{},
			);

			const deleted = await repository.deleteFinishedBefore(cutoff, 2, {});

			expect(deleted).toBe(2);
			expect((await storedRows()).map((r) => r.callId)).toEqual(['c']);
		});

		it('clears a backlog larger than the limit over several calls', async () => {
			await repository.insertIgnoringDuplicates(
				Array.from({ length: 25 }, (_, i) => row({ finishedAt: finishedAt(-(i + 1)) })),
				{},
			);

			const deletedPerCall: number[] = [];
			let deleted: number;
			do {
				deleted = await repository.deleteFinishedBefore(cutoff, 10, {});
				deletedPerCall.push(deleted);
			} while (deleted === 10);

			expect(deletedPerCall).toEqual([10, 10, 5]);
			expect(await dataSource.getRepository(ModelUsageEntity).count()).toBe(0);
		});

		it('returns 0 when no call is past the cutoff', async () => {
			await repository.insertIgnoringDuplicates([row({ finishedAt: finishedAt(1) })], {});

			expect(await repository.deleteFinishedBefore(cutoff, 10, {})).toBe(0);
			expect(await dataSource.getRepository(ModelUsageEntity).count()).toBe(1);
		});
	});

	describe('findUnpriced', () => {
		const since = new Date('2026-12-01T00:00:00.000Z');

		it('gives the calls without a price since the date, in call ID order, with their usage', async () => {
			await repository.insertIgnoringDuplicates(
				[
					row({ callId: 'c', finishedAt: since }),
					row({
						callId: 'a',
						inputTokens: 100,
						outputTokens: 10,
						cacheReadTokens: 40,
						cacheWriteTokens: 20,
						cacheWriteLongTtlTokens: 5,
						units: { webSearchCall: 2 },
					}),
					row({ callId: 'priced', estimatedCostUsd: 0 }),
					row({ callId: 'too-old', finishedAt: new Date(since.getTime() - 1) }),
				],
				{},
			);

			expect(await repository.findUnpriced(since, 10, undefined, {})).toEqual([
				{
					callId: 'a',
					provider: 'openai',
					model: 'gpt-5',
					finishedAt: new Date('2026-12-01T10:00:00.123Z'),
					inputTokens: 100,
					outputTokens: 10,
					cacheReadTokens: 40,
					cacheWriteTokens: 20,
					cacheWriteLongTtlTokens: 5,
					units: { webSearchCall: 2 },
				},
				expect.objectContaining({ callId: 'c' }),
			]);
		});

		it('reads all calls page by page after the last call ID of each page', async () => {
			await repository.insertIgnoringDuplicates(
				['e', 'a', 'd', 'b', 'c'].map((callId) => row({ callId })),
				{},
			);

			const pages: string[][] = [];
			let afterCallId: string | undefined;
			let page: Array<{ callId: string }>;
			do {
				page = await repository.findUnpriced(since, 2, afterCallId, {});
				pages.push(page.map(({ callId }) => callId));
				afterCallId = page.at(-1)?.callId;
			} while (page.length === 2);

			expect(pages).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
		});
	});

	describe('setMissingPrices', () => {
		const costOf = async (callId: string) =>
			(await dataSource.getRepository(ModelUsageEntity).findOneByOrFail({ callId }))
				.estimatedCostUsd;

		it('stores the cost of each call, and returns how many it priced', async () => {
			await repository.insertIgnoringDuplicates(
				[row({ callId: 'a' }), row({ callId: 'b' }), row({ callId: 'other' })],
				{},
			);

			const priced = await repository.setMissingPrices(
				[
					{ callId: 'a', estimatedCostUsd: 0.00123 },
					{ callId: 'b', estimatedCostUsd: 0 },
				],
				{},
			);

			expect(priced).toBe(2);
			expect(await costOf('a')).toBeCloseTo(0.00123, 12);
			expect(await costOf('b')).toBe(0);
			expect(await costOf('other')).toBeNull();
		});

		it('never changes a call that has a price', async () => {
			await repository.insertIgnoringDuplicates(
				[row({ callId: 'priced', estimatedCostUsd: 1 })],
				{},
			);

			const priced = await repository.setMissingPrices(
				[{ callId: 'priced', estimatedCostUsd: 2 }],
				{},
			);

			expect(priced).toBe(0);
			expect(await costOf('priced')).toBe(1);
		});

		it('prices more calls than one chunk', async () => {
			const rows = Array.from({ length: 450 }, (_, i) => row({ callId: `call-${i}` }));
			await repository.insertIgnoringDuplicates(rows, {});

			const priced = await repository.setMissingPrices(
				rows.map(({ callId }, i) => ({ callId, estimatedCostUsd: i })),
				{},
			);

			expect(priced).toBe(450);
			expect(await costOf('call-449')).toBe(449);
			expect(await repository.findUnpriced(new Date(0), 10, undefined, {})).toEqual([]);
		});

		it('does nothing for an empty list', async () => {
			expect(await repository.setMissingPrices([], {})).toBe(0);
		});
	});
});
