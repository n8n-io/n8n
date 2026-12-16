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
});
