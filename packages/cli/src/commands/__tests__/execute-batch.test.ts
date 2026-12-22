import { LicenseState, LockService, Logger, ModuleRegistry } from '@n8n/backend-common';
import { PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { User, WorkflowEntity } from '@n8n/db';
import {
	WorkflowRepository,
	DbConnection,
	AuthRolesService,
	BinaryDataRepository,
	DeploymentKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { type SelectQueryBuilder } from '@n8n/typeorm';
import fs from 'fs';
import { ErrorReporter } from 'n8n-core';
import {
	createEmptyRunExecutionData,
	jsonParse,
	type ExecutionError,
	type INode,
	type IRun,
} from 'n8n-workflow';
import os from 'os';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { DeprecationService } from '@/deprecation/deprecation.service';
import { EncryptionBootstrapService } from '@/encryption/encryption-bootstrap.service';
import { MessageEventBus } from '@/eventbus/message-event-bus/message-event-bus';
import { ActivityEventRelay } from '@/events/relays/activity.event-relay';
import { TelemetryEventRelay } from '@/events/relays/telemetry.event-relay';
import { WorkflowFailureNotificationEventRelay } from '@/events/relays/workflow-failure-notification.event-relay';
import { ExpressionObservabilityProvider } from '@/expression-observability/expression-observability.provider';
import { ExternalHooks } from '@/external-hooks';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CommunityPackagesService } from '@/modules/community-packages/community-packages.service';
import { PolicyCheckFailedError } from '@/policy/policy-check-failed.error';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { RedisLockService } from '@/scaling/redis-lock.service';
import { OwnershipService } from '@/services/ownership.service';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { TaskRunnerModule } from '@/task-runners/task-runner-module';
import type { IResult } from '@/types/commands.types';
import { WorkflowRunner } from '@/workflow-runner';

import { ExecuteBatch } from '../execute-batch';

const logger = mockInstance(Logger);
const errorReporter = mockInstance(ErrorReporter);
const taskRunnerModule = mockInstance(TaskRunnerModule);
const workflowRepository = mockInstance(WorkflowRepository);
const ownershipService = mockInstance(OwnershipService);
const workflowRunner = mockInstance(WorkflowRunner);
const activeExecutions = mockInstance(ActiveExecutions);
const loadNodesAndCredentials = mockInstance(LoadNodesAndCredentials);
const shutdownService = mockInstance(ShutdownService);
const deprecationService = mockInstance(DeprecationService);
mockInstance(MessageEventBus);
mockInstance(ExpressionObservabilityProvider);
const posthogClient = mockInstance(PostHogClient);
const telemetryEventRelay = mockInstance(TelemetryEventRelay);
const externalHooks = mockInstance(ExternalHooks);
mockInstance(License);
mockInstance(LicenseState);
mockInstance(CommunityPackagesService);
mockInstance(ActivityEventRelay);
mockInstance(WorkflowFailureNotificationEventRelay);

const dbConnection = mockInstance(DbConnection);
dbConnection.init.mockResolvedValue(undefined);
dbConnection.migrate.mockResolvedValue(undefined);
mockInstance(AuthRolesService);
mockInstance(BinaryDataRepository);

const deploymentKeyRepository = mockInstance(DeploymentKeyRepository);
deploymentKeyRepository.findActiveIdentifier.mockResolvedValue(null);
deploymentKeyRepository.seedActiveIdentifier.mockResolvedValue(undefined);
mockInstance(EncryptionBootstrapService);
const redisLockService = mockInstance(RedisLockService);

function completedRun(error?: Error): IRun {
	const data = createEmptyRunExecutionData();
	if (error) {
		// The engine flattens errors into plain objects before it returns the run.
		data.resultData.error = { ...error, message: error.message } as ExecutionError;
	}
	return {
		mode: 'cli',
		status: error ? 'error' : 'success',
		storedAt: 'db',
		startedAt: new Date('2026-01-01T00:00:00Z'),
		stoppedAt: new Date('2026-01-01T00:00:01Z'),
		data,
	};
}

test('keeps the Redis lock provider and initializes execution modules in regular mode', async () => {
	loadNodesAndCredentials.init.mockResolvedValue(undefined);
	shutdownService.shutdown.mockReturnValue();
	deprecationService.warn.mockReturnValue();
	posthogClient.init.mockResolvedValue();
	telemetryEventRelay.init.mockResolvedValue();
	externalHooks.init.mockResolvedValue();

	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			executions: { mode: 'queue' },
			multiMainSetup: { enabled: false },
			cache: { backend: 'auto' },
			database: { type: 'postgresdb' },
			expressionEngine: { engine: 'legacy' },
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);

	const setLockProvider = vi.spyOn(Container.get(LockService), 'setProvider');
	const initModules = vi.spyOn(Container.get(ModuleRegistry), 'initModules');
	const modesAtModuleInit: string[] = [];
	initModules.mockImplementation(async () => {
		modesAtModuleInit.push(Container.get(GlobalConfig).executions.mode);
	});

	await new ExecuteBatch().init();

	expect(setLockProvider).toHaveBeenCalledWith(redisLockService);
	expect(taskRunnerModule.start).toHaveBeenCalledTimes(1);
	expect(initModules).toHaveBeenCalledWith(expect.anything(), [
		'policy-infrastructure',
		'type-availability-policies',
	]);
	expect(initModules).toHaveBeenCalledWith(expect.anything(), ['execution-limits']);
	expect(initModules).toHaveBeenCalledWith(expect.anything(), ['execution-ledger']);
	expect(modesAtModuleInit).toEqual(['regular', 'regular', 'regular']);
});

test('execute:batch needs the expression engine', () => {
	expect(new ExecuteBatch().needsExpressionEngine).toBe(true);
});

test.each([true, false])(
	'starts from the selected trigger when pinned data is %s',
	async (pinned) => {
		const startingNode = mock<INode>({
			name: 'Execute Workflow Trigger',
			type: 'n8n-nodes-base.executeWorkflowTrigger',
			notes: '',
		});
		const workflow = mock<WorkflowEntity>({
			id: '123',
			nodes: [
				mock<INode>({
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					notes: '',
				}),
				startingNode,
			],
			pinData: pinned ? { [startingNode.name]: [{ json: {} }] } : undefined,
		});
		ExecuteBatch.instanceOwner = mock<User>({ id: 'owner-id' });
		ExecuteBatch.cancelled = false;
		workflowRunner.run.mockResolvedValue('execution-id');
		activeExecutions.getPostExecutePromise.mockResolvedValue(completedRun());
		workflowRunner.run.mockClear();

		const { execution } = await new ExecuteBatch().startThread(workflow);

		expect(execution.error).toBeUndefined();
		expect(execution.executionStatus).toBe('success');
		expect(workflowRunner.run).toHaveBeenCalledExactlyOnceWith({
			executionMode: 'cli',
			triggerToStartFrom: { name: startingNode.name },
			workflowData: workflow,
			userId: 'owner-id',
		});
	},
);

describe('batch results and retries', () => {
	const violation = new PolicyViolationError([
		{
			kind: 'execution-limit',
			checkId: 'execution-limit',
			message: 'The execution limit of this project is reached (429 of 429).',
		},
	]);
	const checkFailure = new PolicyCheckFailedError('executionAdmission', [
		'correlation-1',
		'correlation-2',
	]);
	const warning = completedRun(new Error('Service unavailable 503'));
	const failure = new Error('node execution failed');

	beforeEach(() => {
		vi.clearAllMocks();
		ExecuteBatch.cancelled = false;
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		ExecuteBatch.cancelled = false;
		ExecuteBatch.githubWorkflow = false;
		ExecuteBatch.concurrency = 1;
	});

	async function runBatch(
		attempts: Record<string, Array<Error | IRun>>,
		options: { retries?: number; githubWorkflow?: boolean; concurrency?: number } = {},
	) {
		const workflows = Object.keys(attempts).map((id) =>
			mock<WorkflowEntity>({
				id,
				name: `Workflow ${id}`,
				nodes: [
					mock<INode>({ name: 'Manual Trigger', type: 'n8n-nodes-base.manualTrigger', notes: '' }),
				],
			}),
		);
		const query = mock<SelectQueryBuilder<WorkflowEntity>>();
		query.getMany.mockResolvedValue(workflows);
		workflowRepository.createQueryBuilder.mockReturnValue(query);

		const runs = new Map<string, IRun>();
		workflowRunner.run.mockImplementation(async ({ workflowData: { id } }) => {
			const attempt = attempts[id].shift();
			if (!attempt) throw new Error(`Unexpected retry for workflow ${id}`);
			if (attempt instanceof Error) throw attempt;
			runs.set(id, attempt);
			return id;
		});
		activeExecutions.getPostExecutePromise.mockImplementation(async (id) => runs.get(id));

		const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		const cmd = new ExecuteBatch();
		Object.assign(cmd, {
			flags: { debug: false, concurrency: 1, retries: 1, ...options },
			errorReporter,
		});
		await cmd.run();

		const output = logger.info.mock.calls.find(([line]) => line.trimStart().startsWith('{'));
		if (!output) throw new Error('Expected JSON output from execute-batch');
		return {
			result: jsonParse<IResult>(output[0]),
			calls: workflowRunner.run.mock.calls.map(([data]) => data.workflowData.id),
			exit,
		};
	}

	test('keeps thrown and serialized refusals as errors and retries only transient failures', async () => {
		const serializedFailure = new PolicyCheckFailedError('executionAdmission', ['correlation-3']);
		const { result, calls, exit } = await runBatch(
			{
				'201': [violation],
				'202': [checkFailure],
				'203': [completedRun(violation)],
				'204': [completedRun(serializedFailure)],
				'205': [failure, completedRun()],
			},
			{ retries: 2 },
		);

		expect(calls).toEqual(['201', '202', '203', '204', '205', '205']);
		expect(result.summary).toEqual({
			successfulExecutions: 1,
			failedExecutions: 4,
			warningExecutions: 0,
			errors: [
				{ workflowId: '201', error: violation.message },
				{ workflowId: '202', error: checkFailure.message },
				{ workflowId: '203', error: violation.message },
				{ workflowId: '204', error: serializedFailure.message },
			],
			warnings: [],
		});
		expect(result.coveredNodes).toEqual({ 'n8n-nodes-base.manualTrigger': 1 });
		expect(errorReporter.error).toHaveBeenCalledTimes(2);
		expect(errorReporter.error).toHaveBeenCalledWith(checkFailure, {
			extra: { workflowId: '202' },
		});
		expect(errorReporter.error).toHaveBeenCalledWith(failure, { extra: { workflowId: '205' } });
		expect(logger.error).toHaveBeenCalledWith(
			'Correlation IDs of the failed policy checks: correlation-1, correlation-2',
		);
		expect(logger.error).toHaveBeenCalledWith(
			'Correlation IDs of the failed policy checks: correlation-3',
		);
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('writes one Slack message with all refusals, including those on retry', async () => {
		vi.stubEnv('GITHUB_OUTPUT', 'github-output');
		const append = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {});
		const { result, calls, exit } = await runBatch(
			{
				'301': [warning, violation],
				'302': [violation],
				'303': [failure, warning, completedRun()],
			},
			{ retries: 2, githubWorkflow: true },
		);

		expect(calls).toEqual(['301', '302', '303', '301', '303', '303']);
		const expected = `*2 Executions errors*. Workflows failing: *302*: ${violation.message} *301*: ${violation.message} `;
		expect(append).toHaveBeenCalledExactlyOnceWith(
			'github-output',
			`slackMessage=${JSON.stringify(expected)}${os.EOL}`,
		);
		expect(result.slackMessage).toBe(expected);
		expect(result.summary).toMatchObject({
			successfulExecutions: 1,
			failedExecutions: 2,
			warningExecutions: 0,
		});
		expect(exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test.each([
		{
			first: failure,
			retry: warning,
			status: 'error',
			message: 'Workflow failed to execute: node execution failed',
		},
		{
			first: failure,
			retry: new Error('final failure'),
			status: 'error',
			message: 'Workflow failed to execute: final failure',
		},
		{
			first: warning,
			retry: completedRun(new Error('Gateway timeout 504')),
			status: 'warning',
			message: 'Gateway timeout 504',
		},
		{ first: warning, retry: violation, status: 'error', message: violation.message },
	])('reports $status with "$message" after a retry', async ({ first, retry, status, message }) => {
		const { result, calls, exit } = await runBatch({ '401': [first, retry] });

		expect(calls).toEqual(['401', '401']);
		if (retry === warning) {
			expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledExactlyOnceWith('401');
		}
		expect(result.executions).toMatchObject([
			{ workflowId: '401', executionStatus: status, error: message },
		]);
		const entry = { workflowId: '401', error: message };
		if (status === 'error') {
			expect(result.summary.errors).toEqual([entry]);
			expect(result.summary.warnings).toEqual([]);
			expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		} else {
			expect(result.summary.warnings).toEqual([entry]);
			expect(result.summary.errors).toEqual([]);
			expect(exit).not.toHaveBeenCalled();
		}
	});

	test('counts each successful workflow once across concurrent attempts', async () => {
		const { result, calls, exit } = await runBatch(
			{
				'501': [completedRun()],
				'502': [warning, completedRun()],
				'503': [failure, completedRun()],
			},
			{ concurrency: 2 },
		);

		expect(calls.sort()).toEqual(['501', '502', '502', '503', '503']);
		expect(result.totalWorkflows).toBe(3);
		expect(result.executions).toHaveLength(3);
		for (const execution of result.executions) {
			expect(execution.executionStatus).toBe('success');
			expect(execution).not.toHaveProperty('retryable');
		}
		expect(result.summary).toEqual({
			successfulExecutions: 3,
			failedExecutions: 0,
			warningExecutions: 0,
			errors: [],
			warnings: [],
		});
		expect(result.coveredNodes).toEqual({ 'n8n-nodes-base.manualTrigger': 3 });
		expect(exit).not.toHaveBeenCalled();
	});
});
