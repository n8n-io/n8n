import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { SharedSecretIdentityVerifier } from '../../auth';
import { createDataSource, createStores } from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { ActionDeclaration } from '../../execution';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime } from '../../runtime';

const staleness = { queuedMs: 50, runningStepMs: 60_000 };

const toolAction: ActionDeclaration = {
	nodeId: 'tool',
	inputs: { kind: 'inputItem', itemIndex: 0 },
	context: null,
};

describe('round that has not started (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let dataSource: DataSource;

	beforeAll(async () => {
		container = await new PostgreSqlContainer(postgresVersions.primary).start();
		dataSource = createDataSource(container.getConnectionUri());
		await dataSource.initialize();
		await dataSource.runMigrations();
	}, 120_000);

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		if (container) await container.stop();
	});

	/**
	 * Creates an execution whose agent step is `waiting` on round 0 and publishes
	 * no `round:recorded` message, as after a crash right after the round commit.
	 */
	async function createExecutionWithRecordedRound(actions: ActionDeclaration[]): Promise<string> {
		const { executionStore, stepStore } = createStores(dataSource, staleness);
		const executionId = generateId();
		await executionStore.createExecution({
			id: executionId,
			workflowId: 'wf-1',
			status: 'running',
			mode: 'production',
			graph: {
				nodes: [
					{ id: 'trigger', name: 'Webhook', type: 'trigger' },
					{ id: 'agent', name: 'Agent', type: 'v1-node' },
					{ id: 'tool', name: 'Tool', type: 'v1-node' },
				],
				edges: [{ from: 'trigger', to: 'agent', outputIndex: 0, inputIndex: 0 }],
				seeded: [],
			},
			workflow: {},
			triggerOutputs: [{}],
			callerContext: { hostMode: 'trigger' },
			responseExpectation: { kind: 'none' },
			parent: null,
			errorSource: null,
			resolveErrorWorkflowOnFailure: false,
		});
		const created = await stepStore.createGraphSteps(executionId, [
			{ nodeId: 'trigger', iteration: 0, status: 'completed', outputs: [[{ json: {} }]] },
			{ nodeId: 'agent', iteration: 0, status: 'queued' },
		]);
		const agentStepId = created.find(({ nodeId }) => nodeId === 'agent')?.id ?? '';
		await stepStore.claimStep(agentStepId);
		await stepStore.recordRound(agentStepId, 1, { actions, payload: 'round 0' });
		return executionId;
	}

	it.each([
		{ title: 'with one action', actions: [toolAction], expectedCalls: [['tool'], ['agent', 1]] },
		{ title: 'without actions', actions: [], expectedCalls: [['agent', 1]] },
	])(
		'starts a round $title whose round:recorded message was lost, and completes the execution',
		async ({ actions, expectedCalls }) => {
			const executionId = await createExecutionWithRecordedRound(actions);
			const execute = vi.fn<IStepExecutor['execute']>().mockResolvedValue({ outputs: [[]] });
			const runtime = createEngineRuntime({
				dataSource,
				admittance: new AllowAllAdmittance(),
				identityVerifier: new SharedSecretIdentityVerifier('a'.repeat(32)),
				responseSender: noopExecutionResponseSender,
				staleness,
				reconciliationIntervalMs: 20,
				workQueueFactory: createInMemoryWorkQueueFactory(),
				externalDependencies: () => ({ v1StepExecutor: { execute } }),
			});

			runtime.start();
			try {
				const { executionStore } = createStores(dataSource, staleness);
				await vi.waitFor(
					async () =>
						expect(await executionStore.loadExecutionStatus(executionId)).toBe('completed'),
					{ timeout: 5_000, interval: 20 },
				);
			} finally {
				await runtime.stop();
			}

			const calls = execute.mock.calls.map(([{ node, continuation }]) =>
				continuation ? [node.id, continuation.length] : [node.id],
			);
			expect(calls).toEqual(expectedCalls);
		},
	);
});
