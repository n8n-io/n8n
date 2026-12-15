import { reportModelUsage, setModelUsageSink } from '@n8n/ai-utilities/model-usage';
import { createWorkflowWithHistory, testDb, testModules } from '@n8n/backend-test-utils';
import { ExecutionRepository, UserRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';

import { ModelUsageEntity } from '../database/entities/model-usage.entity';
import { ModelUsageCollector } from '../model-usage-collector.service';
import { ModelUsageConfig } from '../model-usage.config';
import { ModelUsageModule } from '../model-usage.module';

describe('model usage capture', () => {
	let module: ModelUsageModule;
	let dataSource: DataSource;

	const createUser = async () => {
		const users = Container.get(UserRepository);
		return await users.save(users.create({ role: { slug: 'global:owner' } }));
	};

	const createExecution = async (workflowId: string, workflowVersionId: string) =>
		await Container.get(ExecutionRepository).save({
			finished: false,
			mode: 'trigger',
			status: 'running',
			createdAt: new Date(),
			startedAt: new Date(),
			workflowId,
			workflowVersionId,
		});

	/** Writes the buffer now, instead of waiting for the timer. */
	const storedRows = async () => {
		await Container.get(ModelUsageCollector).flush();
		return await dataSource.getRepository(ModelUsageEntity).find();
	};

	beforeAll(async () => {
		await testModules.loadModules(['model-usage'], {
			'model-usage': async () => await import('../model-usage.module.js'),
		});
		await testDb.init();
		dataSource = Container.get(DataSource);
		Container.get(ModelUsageConfig).enabled = true;
		module = Container.get(ModelUsageModule);
		await module.init();
	});

	beforeEach(async () => {
		await dataSource.getRepository(ModelUsageEntity).delete({});
	});

	afterAll(async () => {
		await module.shutdown();
		setModelUsageSink(undefined);
		await testDb.terminate();
	});

	it('stores a reported call', async () => {
		const user = await createUser();

		reportModelUsage(
			{
				provider: 'openai',
				model: 'gpt-4o',
				providerResponseId: 'chatcmpl-1',
				inputTokens: 120,
				outputTokens: 30,
				cacheReadTokens: 100,
				startedAt: new Date('2026-12-15T10:00:00.000Z'),
				finishedAt: new Date('2026-12-15T10:00:02.000Z'),
				capturedBy: 'langchain',
				credential: { id: 'cred-1' },
			},
			{ callerType: 'node', workflowId: 'wf-1', executionMode: 'manual', userId: user.id },
		);

		expect(await storedRows()).toEqual([
			expect.objectContaining({
				callerType: 'node',
				capturedBy: 'langchain',
				workflowId: 'wf-1',
				executionMode: 'manual',
				userId: user.id,
				accountableUserId: user.id,
				credentialId: 'cred-1',
				provider: 'openai',
				model: 'gpt-4o',
				providerResponseId: 'chatcmpl-1',
				inputTokens: 120,
				outputTokens: 30,
				cacheReadTokens: 100,
				cacheWriteTokens: 0,
				durationMs: 2000,
				estimatedCostUsd: null,
			}),
		]);
	});

	it('makes the publisher of the version that a run without a user runs accountable for its calls', async () => {
		const publisher = await createUser();
		const workflow = await createWorkflowWithHistory({}, undefined, {
			event: 'activated',
			userId: publisher.id,
		});
		const execution = await createExecution(workflow.id, workflow.versionId);

		reportModelUsage(
			{
				provider: 'openai',
				model: 'gpt-4o',
				inputTokens: 10,
				outputTokens: 5,
				finishedAt: new Date(),
			},
			{ callerType: 'node', workflowId: workflow.id, executionId: execution.id },
		);

		expect(await storedRows()).toEqual([
			expect.objectContaining({
				executionId: execution.id,
				userId: null,
				accountableUserId: publisher.id,
			}),
		]);
	});

	it('does not guess the publisher of a version that was never activated', async () => {
		const otherVersionPublisher = await createUser();
		const workflow = await createWorkflowWithHistory({}, undefined, {
			event: 'activated',
			userId: otherVersionPublisher.id,
		});
		const execution = await createExecution(workflow.id, 'never-activated-version');

		reportModelUsage(
			{
				provider: 'openai',
				model: 'gpt-4o',
				inputTokens: 10,
				outputTokens: 5,
				finishedAt: new Date(),
			},
			{ callerType: 'node', workflowId: workflow.id, executionId: execution.id },
		);

		expect(await storedRows()).toEqual([
			expect.objectContaining({ executionId: execution.id, accountableUserId: null }),
		]);
	});
});
