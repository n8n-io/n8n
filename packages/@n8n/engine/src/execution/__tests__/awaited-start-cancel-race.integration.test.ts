import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AllowAllAdmittance } from '../../admittance';
import { mintIdentityToken, SharedSecretIdentityVerifier } from '../../auth';
import { createDataSource, WorkflowExecution, WorkflowStepExecution } from '../../database';
import { generateId } from '../../database/generate-id';
import type { IStepExecutor } from '../../dependencies';
import type { LifecycleEvent } from '../../lifecycle-events';
import { createInMemoryWorkQueueFactory } from '../../queue';
import { noopExecutionResponseSender } from '../../response-channel';
import { createEngineRuntime } from '../../runtime';
import type { StartExecutionResult } from '../start-execution.service';

const secret = 'a'.repeat(32);

const authHeader = () => ({
	authorization: `Bearer ${mintIdentityToken(secret, { cpId: 'cp-1', tenantId: 'tenant-1' })}`,
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	return { promise, resolve };
}

/** Fails with `reason` when `promise` does not settle in time, so a stuck gate names its cause. */
async function within(promise: Promise<void>, reason: string, ms = 5_000) {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(reason)), ms);
	});
	try {
		await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

const trigger = { id: 'trigger', name: 'Webhook', type: 'trigger' } as const;
const call = { id: 'call', name: 'Execute Sub-workflow', type: 'v1-node' } as const;

describe('a cancel between the suspend and the start of an awaited sub-execution (integration)', () => {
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

	it('cancels the waiting step instead of failing it', async () => {
		// The order this forces:
		// 1. The step suspends on the sub-execution, while the execution is live.
		// 2. The cancel request ends the execution.
		// 3. The start refuses the parent link, because the execution ended.
		// 4. The step worker tries to fail the waiting step.
		// 5. The cancel request cancels the pending steps.
		const suspended = deferred();
		const executionCancelled = deferred();
		const startAttempted = deferred();
		const events: LifecycleEvent[] = [];

		const executor: IStepExecutor = {
			execute: async () => ({
				subExecution: {
					executionId: generateId(),
					workflowId: 'wf-sub',
					graph: { nodes: [trigger], edges: [] },
					workflow: {},
					triggerOutputs: [{}],
					awaited: true,
				},
			}),
		};

		const runtime = createEngineRuntime({
			dataSource,
			admittance: new AllowAllAdmittance(),
			identityVerifier: new SharedSecretIdentityVerifier(secret),
			responseSender: noopExecutionResponseSender,
			workQueueFactory: createInMemoryWorkQueueFactory(),
			externalDependencies: ({ stepStore }) => {
				const suspendStep = stepStore.suspendStep.bind(stepStore);
				vi.spyOn(stepStore, 'suspendStep').mockImplementation(async (...args) => {
					const recorded = await suspendStep(...args);
					suspended.resolve();
					await executionCancelled.promise;
					return recorded;
				});

				const failWaitingStep = stepStore.failWaitingStep.bind(stepStore);
				vi.spyOn(stepStore, 'failWaitingStep').mockImplementation(async (...args) => {
					try {
						return await failWaitingStep(...args);
					} finally {
						startAttempted.resolve();
					}
				});

				const cancelPendingSteps = stepStore.cancelPendingSteps.bind(stepStore);
				let first = true;
				vi.spyOn(stepStore, 'cancelPendingSteps').mockImplementation(async (id) => {
					if (first) {
						// The cancel request: its execution write is committed here.
						first = false;
						executionCancelled.resolve();
						await startAttempted.promise;
					}
					await cancelPendingSteps(id);
				});

				return {
					v1StepExecutor: executor,
					lifecycleEventCallback: async (batch) => {
						events.push(...batch);
					},
				};
			},
		});
		runtime.start();

		let executionId: string;
		let cancel: Promise<unknown> | undefined;
		try {
			const started = await request(runtime.app)
				.post('/api/workflow-executions')
				.set(authHeader())
				.send({
					workflowId: 'wf-parent',
					graph: {
						nodes: [trigger, call],
						edges: [{ from: trigger.id, to: call.id, outputIndex: 0, inputIndex: 0 }],
					},
					workflow: {},
					triggerOutputs: [{}],
					executionId: generateId(),
					callerContext: { hostMode: 'trigger' },
					lifecycleEventSubscription: { kind: 'all' },
				})
				.expect(201);
			executionId = (started.body as StartExecutionResult).executionId;

			await within(suspended.promise, 'The step never suspended on the sub-execution.');
			cancel = request(runtime.app)
				.post(`/api/workflow-executions/${executionId}/cancel`)
				.set(authHeader())
				.expect(200)
				.then();
			await within(startAttempted.promise, 'The step worker never tried to fail the waiting step.');
			await cancel;
		} finally {
			suspended.resolve();
			executionCancelled.resolve();
			startAttempted.resolve();
			await cancel?.catch(() => undefined);
			await runtime.stop();
		}

		const execution = await dataSource
			.getRepository(WorkflowExecution)
			.findOneOrFail({ where: { id: executionId } });
		const step = await dataSource
			.getRepository(WorkflowStepExecution)
			.findOneOrFail({ where: { executionId, nodeId: call.id } });

		expect(execution.status).toBe('cancelled');
		expect({ status: step.status, error: step.error?.message }).toEqual({
			status: 'cancelled',
			error: undefined,
		});
		expect(events.map(({ type }) => type)).not.toContain('step:failed');
	});
});
