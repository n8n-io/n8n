import {
	createTeamProject,
	createWorkflow,
	createWorkflowWithHistory,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import {
	CredentialsRepository,
	ExecutionRepository,
	Person,
	PersonRepository,
	type Role,
	UserRepository,
	WorkflowPublishHistoryRepository,
} from '@n8n/db';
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

	describe('read queries', () => {
		const range = {
			from: new Date('2026-12-01T00:00:00.000Z'),
			to: new Date('2026-12-03T00:00:00.000Z'),
		};
		const at = (iso: string) => new Date(`2026-12-${iso}Z`);

		// Users stay between tests, so each email is unique.
		const createUser = async (name: string) => {
			const person = Object.assign(new Person(), {
				email: `${name}-${randomUUID()}@example.com`,
				role: { slug: 'global:member' } as Role,
			});
			return await Container.get(PersonRepository).save(person);
		};
		const createCredential = async (name: string) => {
			const credentials = Container.get(CredentialsRepository);
			return await credentials.save(credentials.create({ name, type: 'openAiApi', data: '' }));
		};

		describe('listCalls', () => {
			const list = async (
				options: Partial<Parameters<ModelUsageRepository['listCalls']>[0]> = {},
			) =>
				await repository.listCalls(
					{ ...range, skip: 0, take: 10, sortBy: 'finishedAt', sortOrder: 'desc', ...options },
					{},
				);

			it('lists the calls of the range, newest first, with the count of all of them', async () => {
				await repository.insertIgnoringDuplicates(
					[
						row({ callId: 'before', finishedAt: new Date(range.from.getTime() - 1) }),
						row({ callId: 'first', finishedAt: range.from }),
						row({ callId: 'second', finishedAt: at('02T10:00:00') }),
						row({ callId: 'at-end', finishedAt: range.to }),
					],
					{},
				);

				const { count, items } = await list();

				expect(count).toBe(2);
				expect(items.map(({ callId }) => callId)).toEqual(['second', 'first']);
			});

			it('gives each call the names of its workflow, project, users and credential', async () => {
				const user = await createUser('runner');
				const publisher = await createUser('publisher');
				const workflow = await createWorkflow({ name: 'Support bot' });
				const project = await createTeamProject('Support');
				const credential = await createCredential('OpenAI prod');
				await repository.insertIgnoringDuplicates(
					[
						row({
							callId: 'named',
							finishedAt: at('01T10:00:00'),
							workflowId: workflow.id,
							projectId: project.id,
							userId: user.id,
							accountableUserId: user.id,
							credentialId: credential.id,
						}),
						// A production run: no user made the call, and the publisher pays for it.
						row({
							callId: 'production',
							finishedAt: at('01T09:30:00'),
							userId: null,
							accountableUserId: publisher.id,
						}),
						row({ callId: 'deleted-targets', finishedAt: at('01T09:00:00'), workflowId: 'gone' }),
					],
					{},
				);

				const { items } = await list();

				expect(items).toEqual([
					expect.objectContaining({
						callId: 'named',
						workflowName: 'Support bot',
						projectName: 'Support',
						userEmail: user.email,
						accountableUserEmail: user.email,
						credentialId: credential.id,
						credentialName: 'OpenAI prod',
					}),
					expect.objectContaining({
						callId: 'production',
						userEmail: null,
						accountableUserEmail: publisher.email,
					}),
					expect.objectContaining({
						callId: 'deleted-targets',
						workflowName: null,
						projectName: null,
						userEmail: null,
						accountableUserEmail: null,
						credentialName: null,
					}),
				]);
			});

			it.each([
				['asc', ['cheap', 'expensive', 'unpriced']],
				['desc', ['expensive', 'cheap', 'unpriced']],
			] as const)(
				'sorts by cost (%s) with the calls without a price last',
				async (sortOrder, expected) => {
					await repository.insertIgnoringDuplicates(
						[
							row({ callId: 'expensive', finishedAt: at('01T10:00:00'), estimatedCostUsd: 2 }),
							row({ callId: 'unpriced', finishedAt: at('01T11:00:00') }),
							row({ callId: 'cheap', finishedAt: at('01T12:00:00'), estimatedCostUsd: 1 }),
						],
						{},
					);

					const { items } = await list({ sortBy: 'estimatedCostUsd', sortOrder });

					expect(items.map(({ callId }) => callId)).toEqual(expected);
				},
			);

			it('pages through calls with the same sort value without a repeat or a gap', async () => {
				const sameTime = at('01T10:00:00');
				await repository.insertIgnoringDuplicates(
					['a', 'b', 'c', 'd', 'e'].map((callId) => row({ callId, finishedAt: sameTime })),
					{},
				);

				const pages = [
					await list({ skip: 0, take: 2 }),
					await list({ skip: 2, take: 2 }),
					await list({ skip: 4, take: 2 }),
				];

				expect(pages.map(({ items }) => items.map(({ callId }) => callId))).toEqual([
					['e', 'd'],
					['c', 'b'],
					['a'],
				]);
				expect(pages.every(({ count }) => count === 5)).toBe(true);
			});
		});

		describe('dailyTotals', () => {
			it('totals each UTC day, oldest first, and leaves calls without a price out of the cost', async () => {
				await repository.insertIgnoringDuplicates(
					[
						row({
							finishedAt: at('01T23:59:59.999'),
							inputTokens: 10,
							outputTokens: 1,
							cacheReadTokens: 4,
							estimatedCostUsd: 0.5,
						}),
						row({ finishedAt: at('02T00:00:00'), inputTokens: 20, outputTokens: 2 }),
						row({ finishedAt: at('02T12:00:00'), inputTokens: 30, estimatedCostUsd: 0.25 }),
					],
					{},
				);

				expect(await repository.dailyTotals(range, {})).toEqual([
					{
						date: '2026-12-01',
						calls: 1,
						unpricedCalls: 0,
						inputTokens: 10,
						outputTokens: 1,
						cacheReadTokens: 4,
						costUsd: 0.5,
					},
					{
						date: '2026-12-02',
						calls: 2,
						unpricedCalls: 1,
						inputTokens: 50,
						outputTokens: 2,
						cacheReadTokens: 0,
						costUsd: 0.25,
					},
				]);
			});
		});

		describe('totalsByGroup', () => {
			const top = async (
				groupBy: Parameters<ModelUsageRepository['totalsByGroup']>[0]['groupBy'],
			) =>
				(await repository.totalsByGroup({ ...range, groupBy, limit: 2 }, {})).map(
					({ key, label, calls, costUsd }) => ({ key, label, calls, costUsd }),
				);

			it('ranks workflows by cost, with their names, and leaves calls without a workflow out', async () => {
				const cheap = await createWorkflow({ name: 'Cheap' });
				const expensive = await createWorkflow({ name: 'Expensive' });
				const third = await createWorkflow({ name: 'Third' });
				const call = (workflowId: string | null, estimatedCostUsd: number) =>
					row({ finishedAt: at('01T10:00:00'), workflowId, estimatedCostUsd });
				await repository.insertIgnoringDuplicates(
					[
						call(cheap.id, 1),
						call(expensive.id, 2),
						call(expensive.id, 3),
						call(third.id, 0.5),
						call(null, 100),
					],
					{},
				);

				expect(await top('workflow')).toEqual([
					{ key: expensive.id, label: 'Expensive', calls: 2, costUsd: 5 },
					{ key: cheap.id, label: 'Cheap', calls: 1, costUsd: 1 },
				]);
			});

			it('keeps groups that tie in the order of their keys', async () => {
				await repository.insertIgnoringDuplicates(
					['c', 'a', 'b'].map((workflowId) => row({ finishedAt: at('01T10:00:00'), workflowId })),
					{},
				);

				expect((await top('workflow')).map(({ key }) => key)).toEqual(['a', 'b']);
			});

			it('ranks users by who pays, with their email', async () => {
				const runner = await createUser('runner');
				const publisher = await createUser('publisher');
				await repository.insertIgnoringDuplicates(
					[
						row({
							finishedAt: at('01T10:00:00'),
							userId: runner.id,
							accountableUserId: runner.id,
							estimatedCostUsd: 1,
						}),
						row({
							finishedAt: at('01T10:00:00'),
							userId: null,
							accountableUserId: publisher.id,
							estimatedCostUsd: 3,
						}),
					],
					{},
				);

				expect(await top('user')).toEqual([
					{ key: publisher.id, label: publisher.email, calls: 1, costUsd: 3 },
					{ key: runner.id, label: runner.email, calls: 1, costUsd: 1 },
				]);
			});

			it('ranks credentials with their names, and the keys that n8n manages apart', async () => {
				const credential = await createCredential('OpenAI prod');
				await repository.insertIgnoringDuplicates(
					[
						row({
							finishedAt: at('01T10:00:00'),
							credentialId: credential.id,
							estimatedCostUsd: 1,
						}),
						row({ finishedAt: at('01T10:00:00'), managedBy: 'aiGateway', estimatedCostUsd: 2 }),
						row({ finishedAt: at('01T10:00:00'), estimatedCostUsd: 50 }),
					],
					{},
				);

				expect(await top('credential')).toEqual([
					{ key: 'managed:aiGateway', label: '', calls: 1, costUsd: 2 },
					{ key: credential.id, label: 'OpenAI prod', calls: 1, costUsd: 1 },
				]);
			});

			it('ranks models and agents by their keys', async () => {
				await repository.insertIgnoringDuplicates(
					[
						row({
							finishedAt: at('01T10:00:00'),
							callerType: 'agent',
							agentId: 'agent-1',
							estimatedCostUsd: 1,
						}),
						row({
							finishedAt: at('01T10:00:00'),
							provider: 'anthropic',
							model: 'claude-opus-4-5',
							estimatedCostUsd: 4,
						}),
					],
					{},
				);

				expect(await top('model')).toEqual([
					{
						key: 'anthropic/claude-opus-4-5',
						label: 'anthropic/claude-opus-4-5',
						calls: 1,
						costUsd: 4,
					},
					{ key: 'openai/gpt-5', label: 'openai/gpt-5', calls: 1, costUsd: 1 },
				]);
				expect(await top('agent')).toEqual([{ key: 'agent-1', label: '', calls: 1, costUsd: 1 }]);
			});

			it('leaves the system agents of the n8n Assistant out of the top agents', async () => {
				await repository.insertIgnoringDuplicates(
					[
						row({
							finishedAt: at('01T10:00:00'),
							callerType: 'agent',
							agentId: 'agent-1',
							estimatedCostUsd: 1,
						}),
						row({
							finishedAt: at('01T10:00:00'),
							callerType: 'instance-ai',
							agentId: 'self-healing',
							estimatedCostUsd: 5,
						}),
					],
					{},
				);

				expect(await top('agent')).toEqual([{ key: 'agent-1', label: '', calls: 1, costUsd: 1 }]);
			});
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
