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

test('should start a task runner and the policy modules', async () => {
	// arrange

	const workflow = mock<WorkflowEntity>({
		id: '123',
		nodes: [{ type: 'n8n-nodes-base.manualTrigger' }],
	});

	const run = mock<IRun>({ data: { resultData: { error: undefined } } });

	const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
		andWhere: vi.fn().mockReturnThis(),
		getMany: vi.fn().mockResolvedValue([workflow]),
	});

	loadNodesAndCredentials.init.mockResolvedValue(undefined);
	shutdownService.shutdown.mockReturnValue();
	deprecationService.warn.mockReturnValue();
	posthogClient.init.mockResolvedValue();
	telemetryEventRelay.init.mockResolvedValue();
	externalHooks.init.mockResolvedValue();

	workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
	ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: '123' }));
	workflowRunner.run.mockResolvedValue('123');
	activeExecutions.getPostExecutePromise.mockResolvedValue(run);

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
		}),
	);

	const setLockProvider = vi.spyOn(Container.get(LockService), 'setProvider');
	const initModules = vi.spyOn(Container.get(ModuleRegistry), 'initModules');
	const modesAtModuleInit: string[] = [];
	initModules.mockImplementation(async () => {
		modesAtModuleInit.push(Container.get(GlobalConfig).executions.mode);
	});

	const cmd = new ExecuteBatch();
	// @ts-expect-error Protected property
	cmd.flags = {};
	// @ts-expect-error Private property
	cmd.runTests = vi.fn().mockResolvedValue({ summary: { failedExecutions: 0 } });

	// act

	ExecuteBatch.cancelled = false;
	await cmd.init();
	await cmd.run();

	// assert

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
		activeExecutions.getPostExecutePromise.mockResolvedValue({
			...mock<IRun>(),
			startedAt: new Date('2026-01-01T00:00:00Z'),
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			data: createEmptyRunExecutionData(),
		});
		workflowRunner.run.mockClear();

		const result = await new ExecuteBatch().startThread(workflow);

		expect(result.error).toBeUndefined();
		expect(result.executionStatus).toBe('success');
		expect(workflowRunner.run).toHaveBeenCalledExactlyOnceWith({
			executionMode: 'cli',
			triggerToStartFrom: { name: startingNode.name },
			workflowData: workflow,
			userId: 'owner-id',
		});
	},
);

describe('policy refusal handling', () => {
	const makeWorkflow = (id: string) =>
		mock<WorkflowEntity>({
			id,
			name: `Workflow ${id}`,
			nodes: [
				mock<INode>({
					name: 'Manual Trigger',
					type: 'n8n-nodes-base.manualTrigger',
					notes: '',
				}),
			],
		});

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

	beforeEach(() => {
		ExecuteBatch.instanceOwner = mock<User>({ id: 'owner-id' });
		ExecuteBatch.cancelled = false;
		ExecuteBatch.concurrency = 1;
		ExecuteBatch.debug = false;
		ExecuteBatch.githubWorkflow = false;
		ExecuteBatch.shallow = false;
		workflowRunner.run.mockReset();
		activeExecutions.getPostExecutePromise.mockReset();
		errorReporter.error.mockReset();
		logger.error.mockReset();
		logger.info.mockReset();
	});

	test('reports a policy violation message without sending it to the error reporter', async () => {
		const workflow = makeWorkflow('101');
		workflowRunner.run.mockRejectedValue(violation);

		const cmd = new ExecuteBatch();
		// @ts-expect-error Protected property, set directly to avoid another init() traversal
		cmd.errorReporter = errorReporter;

		const result = await cmd.startThread(workflow);

		expect(result.executionStatus).toBe('error');
		expect(result.error).toBe('The execution limit of this project is reached (429 of 429).');
		expect(errorReporter.error).not.toHaveBeenCalled();
	});

	test('logs correlation IDs and reports an error when a policy check fails', async () => {
		const workflow = makeWorkflow('102');
		workflowRunner.run.mockRejectedValue(checkFailure);

		const cmd = new ExecuteBatch();
		// @ts-expect-error Protected property, set directly to avoid another init() traversal
		cmd.errorReporter = errorReporter;

		const result = await cmd.startThread(workflow);

		expect(result.executionStatus).toBe('error');
		expect(result.error).toBe(
			'Could not verify policy for executionAdmission, so the action was blocked',
		);
		expect(logger.error).toHaveBeenCalledWith(
			'Correlation IDs of the failed policy checks: correlation-1, correlation-2',
		);
		expect(errorReporter.error).toHaveBeenCalledWith(checkFailure, {
			extra: { workflowId: '102' },
		});
	});

	test('keeps a policy refusal in resultData.error as an error even when the message contains 429', async () => {
		const workflow = makeWorkflow('103');
		workflowRunner.run.mockResolvedValue('exec-103');
		activeExecutions.getPostExecutePromise.mockResolvedValue({
			...mock<IRun>(),
			startedAt: new Date('2026-01-01T00:00:00Z'),
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			data: {
				...createEmptyRunExecutionData(),
				resultData: {
					runData: {},
					error: Object.assign(
						mock<ExecutionError>({
							message: violation.message,
							description: undefined,
						}),
						{ isPolicyRefusal: true },
					),
				},
			},
		});

		const result = await new ExecuteBatch().startThread(workflow);

		expect(result.executionStatus).toBe('error');
		expect(result.error).toBe('The execution limit of this project is reached (429 of 429).');
	});

	test('does not retry policy-refused workflows while still retrying other failures and exiting with 1', async () => {
		const violationWorkflow = makeWorkflow('201');
		const checkFailureWorkflow = makeWorkflow('202');
		const serializedViolationWorkflow = makeWorkflow('203');
		const serializedCheckFailureWorkflow = makeWorkflow('204');
		const flakyWorkflow = makeWorkflow('205');

		const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi
				.fn()
				.mockResolvedValue([
					violationWorkflow,
					checkFailureWorkflow,
					serializedViolationWorkflow,
					serializedCheckFailureWorkflow,
					flakyWorkflow,
				]),
		});
		workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);

		let flakyAttempts = 0;
		const transientError = new Error('transient error');
		workflowRunner.run.mockImplementation(async ({ workflowData }) => {
			if (workflowData.id === '201') {
				throw violation;
			}
			if (workflowData.id === '202') {
				throw checkFailure;
			}
			if (workflowData.id === '203') {
				return 'exec-203';
			}
			if (workflowData.id === '204') {
				return 'exec-204';
			}
			flakyAttempts++;
			if (flakyAttempts === 1) {
				throw transientError;
			}
			return 'exec-205';
		});
		activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
			if (executionId === 'exec-203') {
				return {
					...mock<IRun>(),
					startedAt: new Date('2026-01-01T00:00:00Z'),
					stoppedAt: new Date('2026-01-01T00:00:01Z'),
					data: {
						...createEmptyRunExecutionData(),
						resultData: {
							runData: {},
							error: Object.assign(
								mock<ExecutionError>({
									message: violation.message,
									description: undefined,
								}),
								{ isPolicyRefusal: true },
							),
						},
					},
				};
			}
			if (executionId === 'exec-204') {
				return {
					...mock<IRun>(),
					startedAt: new Date('2026-01-01T00:00:00Z'),
					stoppedAt: new Date('2026-01-01T00:00:01Z'),
					data: {
						...createEmptyRunExecutionData(),
						resultData: {
							runData: {},
							error: Object.assign(
								mock<ExecutionError>({
									message: checkFailure.message,
									description: undefined,
								}),
								{
									isPolicyCheckFailure: true,
									meta: { correlationIds: ['correlation-3'] },
								},
							),
						},
					},
				};
			}
			return {
				...mock<IRun>(),
				startedAt: new Date('2026-01-01T00:00:00Z'),
				stoppedAt: new Date('2026-01-01T00:00:01Z'),
				data: createEmptyRunExecutionData(),
			};
		});

		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			const cmd = new ExecuteBatch();
			// @ts-expect-error Protected property
			cmd.flags = { debug: false, concurrency: 1, retries: 2 };
			// @ts-expect-error Protected property
			cmd.errorReporter = errorReporter;

			await cmd.run();

			const callsByWorkflow = workflowRunner.run.mock.calls.map(([data]) => data.workflowData.id);
			expect(callsByWorkflow).toEqual(['201', '202', '203', '204', '205', '205']);
			expect(errorReporter.error).toHaveBeenCalledTimes(2);
			expect(errorReporter.error).toHaveBeenCalledWith(checkFailure, {
				extra: { workflowId: '202' },
			});
			expect(errorReporter.error).toHaveBeenCalledWith(transientError, {
				extra: { workflowId: '205' },
			});
			expect(logger.error).toHaveBeenCalledWith(
				'Correlation IDs of the failed policy checks: correlation-1, correlation-2',
			);
			expect(logger.error).toHaveBeenCalledWith(
				'Correlation IDs of the failed policy checks: correlation-3',
			);
			const jsonOutput = logger.info.mock.calls
				.map(([message]) => message)
				.find((message) => typeof message === 'string' && message.trimStart().startsWith('{'));
			expect(JSON.parse(jsonOutput!)).toMatchObject({
				summary: {
					successfulExecutions: 1,
					failedExecutions: 4,
					warningExecutions: 0,
				},
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			exitSpy.mockRestore();
			ExecuteBatch.cancelled = false;
		}
	});

	test('writes slackMessage once from the merged results after retries when githubWorkflow is enabled', async () => {
		const refusedWorkflow = makeWorkflow('301');
		const flakyWorkflow = makeWorkflow('302');

		const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue([refusedWorkflow, flakyWorkflow]),
		});
		workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);

		let flakyAttempts = 0;
		workflowRunner.run.mockImplementation(async ({ workflowData }) => {
			if (workflowData.id === '301') {
				throw violation;
			}
			flakyAttempts++;
			if (flakyAttempts === 1) {
				throw new Error('transient error');
			}
			return 'exec-302';
		});
		activeExecutions.getPostExecutePromise.mockResolvedValue({
			...mock<IRun>(),
			startedAt: new Date('2026-01-01T00:00:00Z'),
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			data: createEmptyRunExecutionData(),
		});

		const previousGithubOutput = process.env.GITHUB_OUTPUT;
		process.env.GITHUB_OUTPUT = '/tmp/github-output';
		const appendFileSyncSpy = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			const cmd = new ExecuteBatch();
			// @ts-expect-error Protected property
			cmd.flags = { debug: false, concurrency: 1, retries: 1, githubWorkflow: true };
			// @ts-expect-error Protected property
			cmd.errorReporter = errorReporter;

			await cmd.run();

			const expectedMessage =
				'*1 Executions errors*. Workflows failing: *301*: The execution limit of this project is reached (429 of 429). ';
			expect(appendFileSyncSpy).toHaveBeenCalledTimes(1);
			expect(appendFileSyncSpy).toHaveBeenCalledWith(
				'/tmp/github-output',
				`slackMessage=${JSON.stringify(expectedMessage)}${os.EOL}`,
			);
			const jsonOutput = logger.info.mock.calls
				.map(([message]) => message)
				.find((message) => typeof message === 'string' && message.trimStart().startsWith('{'));
			expect(JSON.parse(jsonOutput!)).toMatchObject({
				slackMessage: expectedMessage,
				summary: {
					successfulExecutions: 1,
					failedExecutions: 1,
				},
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			appendFileSyncSpy.mockRestore();
			exitSpy.mockRestore();
			if (previousGithubOutput === undefined) {
				delete process.env.GITHUB_OUTPUT;
			} else {
				process.env.GITHUB_OUTPUT = previousGithubOutput;
			}
			ExecuteBatch.githubWorkflow = false;
			ExecuteBatch.cancelled = false;
		}
	});

	test('merges retry outcomes into summary, slackMessage, and exit code across warning and error retries', async () => {
		const warningThenRefusedWorkflow = makeWorkflow('401');
		const repeatedWarningWorkflow = makeWorkflow('402');
		const updatedErrorWorkflow = makeWorkflow('403');

		const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi
				.fn()
				.mockResolvedValue([
					warningThenRefusedWorkflow,
					repeatedWarningWorkflow,
					updatedErrorWorkflow,
				]),
		});
		workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);

		let attempts401 = 0;
		let attempts402 = 0;
		let attempts403 = 0;
		workflowRunner.run.mockImplementation(async ({ workflowData }) => {
			if (workflowData.id === '401') {
				attempts401++;
				if (attempts401 === 1) {
					return 'exec-401-warn';
				}
				throw violation;
			}
			if (workflowData.id === '402') {
				attempts402++;
				if (attempts402 === 1) {
					return 'exec-402-warn-1';
				}
				if (attempts402 === 2) {
					return 'exec-402-warn-2';
				}
				return 'exec-402-warn-3';
			}
			attempts403++;
			if (attempts403 === 1) {
				throw new Error('initial failure');
			}
			if (attempts403 === 2) {
				throw new Error('second failure');
			}
			throw new Error('final failure');
		});
		activeExecutions.getPostExecutePromise.mockImplementation(async (executionId) => {
			const messages: Record<string, string> = {
				'exec-401-warn': 'Request failed with status code 429',
				'exec-402-warn-1': 'Service unavailable 503',
				'exec-402-warn-2': 'Bad gateway 502',
				'exec-402-warn-3': 'Gateway timeout 504',
			};
			return {
				...mock<IRun>(),
				startedAt: new Date('2026-01-01T00:00:00Z'),
				stoppedAt: new Date('2026-01-01T00:00:01Z'),
				data: {
					...createEmptyRunExecutionData(),
					resultData: {
						runData: {},
						error: mock<ExecutionError>({
							message: messages[executionId],
							description: undefined,
						}),
					},
				},
			};
		});

		const previousGithubOutput = process.env.GITHUB_OUTPUT;
		process.env.GITHUB_OUTPUT = '/tmp/github-output';
		const appendFileSyncSpy = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			const cmd = new ExecuteBatch();
			// @ts-expect-error Protected property
			cmd.flags = { debug: false, concurrency: 1, retries: 2, githubWorkflow: true };
			// @ts-expect-error Protected property
			cmd.errorReporter = errorReporter;

			await cmd.run();

			const callsByWorkflow = workflowRunner.run.mock.calls.map(([data]) => data.workflowData.id);
			expect(callsByWorkflow).toEqual(['401', '402', '403', '401', '402', '403', '402', '403']);

			const expectedMessage =
				'*2 Executions errors*. Workflows failing: *401*: The execution limit of this project is reached (429 of 429). *403*: Workflow failed to execute: final failure ';
			expect(appendFileSyncSpy).toHaveBeenCalledTimes(1);
			expect(appendFileSyncSpy).toHaveBeenCalledWith(
				'/tmp/github-output',
				`slackMessage=${JSON.stringify(expectedMessage)}${os.EOL}`,
			);

			const jsonOutput = logger.info.mock.calls
				.map(([message]) => message)
				.find((message) => typeof message === 'string' && message.trimStart().startsWith('{'));
			expect(JSON.parse(jsonOutput!)).toMatchObject({
				slackMessage: expectedMessage,
				summary: {
					successfulExecutions: 0,
					failedExecutions: 2,
					warningExecutions: 1,
					errors: [
						{
							workflowId: '401',
							error: 'The execution limit of this project is reached (429 of 429).',
						},
						{
							workflowId: '403',
							error: 'Workflow failed to execute: final failure',
						},
					],
					warnings: [
						{
							workflowId: '402',
							error: 'Gateway timeout 504',
						},
					],
				},
				executions: [
					expect.objectContaining({
						workflowId: '401',
						executionStatus: 'error',
						error: 'The execution limit of this project is reached (429 of 429).',
					}),
					expect.objectContaining({
						workflowId: '402',
						executionStatus: 'warning',
						error: 'Gateway timeout 504',
					}),
					expect.objectContaining({
						workflowId: '403',
						executionStatus: 'error',
						error: 'Workflow failed to execute: final failure',
					}),
				],
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			appendFileSyncSpy.mockRestore();
			exitSpy.mockRestore();
			if (previousGithubOutput === undefined) {
				delete process.env.GITHUB_OUTPUT;
			} else {
				process.env.GITHUB_OUTPUT = previousGithubOutput;
			}
			ExecuteBatch.githubWorkflow = false;
			ExecuteBatch.cancelled = false;
		}
	});

	test('keeps an earlier error when a retry produces a warning so slackMessage and exit code report the failure', async () => {
		const errorThenWarningWorkflow = makeWorkflow('501');

		const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue([errorThenWarningWorkflow]),
		});
		workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);

		let attempts = 0;
		workflowRunner.run.mockImplementation(async () => {
			attempts++;
			if (attempts === 1) {
				throw new Error('node execution failed');
			}
			return 'exec-501-warn';
		});
		activeExecutions.getPostExecutePromise.mockResolvedValue({
			...mock<IRun>(),
			startedAt: new Date('2026-01-01T00:00:00Z'),
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			data: {
				...createEmptyRunExecutionData(),
				resultData: {
					runData: {},
					error: mock<ExecutionError>({
						message: 'Service unavailable 503',
						description: undefined,
					}),
				},
			},
		});

		const previousGithubOutput = process.env.GITHUB_OUTPUT;
		process.env.GITHUB_OUTPUT = '/tmp/github-output';
		const appendFileSyncSpy = vi.spyOn(fs, 'appendFileSync').mockImplementation(() => {});
		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			const cmd = new ExecuteBatch();
			// @ts-expect-error Protected property
			cmd.flags = { debug: false, concurrency: 1, retries: 1, githubWorkflow: true };
			// @ts-expect-error Protected property
			cmd.errorReporter = errorReporter;

			await cmd.run();

			const callsByWorkflow = workflowRunner.run.mock.calls.map(([data]) => data.workflowData.id);
			expect(callsByWorkflow).toEqual(['501', '501']);
			expect(activeExecutions.getPostExecutePromise).toHaveBeenCalledExactlyOnceWith(
				'exec-501-warn',
			);

			const expectedMessage =
				'*1 Executions errors*. Workflows failing: *501*: Workflow failed to execute: node execution failed ';
			expect(appendFileSyncSpy).toHaveBeenCalledTimes(1);
			expect(appendFileSyncSpy).toHaveBeenCalledWith(
				'/tmp/github-output',
				`slackMessage=${JSON.stringify(expectedMessage)}${os.EOL}`,
			);

			const jsonOutput = logger.info.mock.calls
				.map(([message]) => message)
				.find((message) => typeof message === 'string' && message.trimStart().startsWith('{'));
			expect(JSON.parse(jsonOutput!)).toMatchObject({
				slackMessage: expectedMessage,
				summary: {
					successfulExecutions: 0,
					failedExecutions: 1,
					warningExecutions: 0,
					errors: [
						{
							workflowId: '501',
							error: 'Workflow failed to execute: node execution failed',
						},
					],
					warnings: [],
				},
				executions: [
					expect.objectContaining({
						workflowId: '501',
						executionStatus: 'error',
						error: 'Workflow failed to execute: node execution failed',
					}),
				],
			});
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			appendFileSyncSpy.mockRestore();
			exitSpy.mockRestore();
			if (previousGithubOutput === undefined) {
				delete process.env.GITHUB_OUTPUT;
			} else {
				process.env.GITHUB_OUTPUT = previousGithubOutput;
			}
			ExecuteBatch.githubWorkflow = false;
			ExecuteBatch.cancelled = false;
		}
	});
});
