import { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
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
import { ErrorReporter } from 'n8n-core';
import {
	createEmptyRunExecutionData,
	type ExecutionError,
	type INode,
	type IRun,
} from 'n8n-workflow';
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
		}),
	);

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

	test('does not retry a policy-refused workflow while still retrying other failures and exiting with 1', async () => {
		const blockedWorkflow = makeWorkflow('201');
		const flakyWorkflow = makeWorkflow('202');

		const queryBuilder = mock<SelectQueryBuilder<WorkflowEntity>>({
			andWhere: vi.fn().mockReturnThis(),
			getMany: vi.fn().mockResolvedValue([blockedWorkflow, flakyWorkflow]),
		});
		workflowRepository.createQueryBuilder.mockReturnValue(queryBuilder);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		activeExecutions.shutdown.mockResolvedValue(undefined);

		let flakyAttempts = 0;
		workflowRunner.run.mockImplementation(async ({ workflowData }) => {
			if (workflowData.id === '201') {
				throw violation;
			}
			flakyAttempts++;
			if (flakyAttempts === 1) {
				throw new Error('transient error');
			}
			return 'exec-202';
		});
		activeExecutions.getPostExecutePromise.mockResolvedValue({
			...mock<IRun>(),
			startedAt: new Date('2026-01-01T00:00:00Z'),
			stoppedAt: new Date('2026-01-01T00:00:01Z'),
			data: createEmptyRunExecutionData(),
		});

		const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
		try {
			const cmd = new ExecuteBatch();
			// @ts-expect-error Protected property
			cmd.flags = { debug: false, concurrency: 1, retries: 1 };
			// @ts-expect-error Protected property
			cmd.errorReporter = errorReporter;

			await cmd.run();

			const callsByWorkflow = workflowRunner.run.mock.calls.map(([data]) => data.workflowData.id);
			expect(callsByWorkflow).toEqual(['201', '202', '202']);
			expect(exitSpy).toHaveBeenCalledWith(1);
		} finally {
			exitSpy.mockRestore();
			ExecuteBatch.cancelled = false;
		}
	});
});
