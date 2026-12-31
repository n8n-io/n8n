import { LicenseState, Logger, ModuleRegistry } from '@n8n/backend-common';
import { CodeSandboxModule } from '@n8n/backend-module-code-sandbox';
import { PostHogClient } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import type { User, WorkflowEntity, Project } from '@n8n/db';
import {
	WorkflowRepository,
	DbConnection,
	AuthRolesService,
	BinaryDataRepository,
	DeploymentKeyRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { Tournament } from '@n8n/tournament';
import { ErrorReporter } from 'n8n-core';
import type { ExecutionError, INode, IRun } from 'n8n-workflow';
import { Expression } from 'n8n-workflow';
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

import { BaseCommand } from '../base-command';
import { Execute } from '../execute';

const taskRunnerModule = mockInstance(TaskRunnerModule);
const codeSandboxModule = mockInstance(CodeSandboxModule);
const workflowRepository = mockInstance(WorkflowRepository);
const ownershipService = mockInstance(OwnershipService);
const workflowRunner = mockInstance(WorkflowRunner);
const activeExecutions = mockInstance(ActiveExecutions);
const loadNodesAndCredentials = mockInstance(LoadNodesAndCredentials);
const shutdownService = mockInstance(ShutdownService);
const deprecationService = mockInstance(DeprecationService);
mockInstance(MessageEventBus);
const expressionObservability = mockInstance(ExpressionObservabilityProvider);
const posthogClient = mockInstance(PostHogClient);
const telemetryEventRelay = mockInstance(TelemetryEventRelay);
const externalHooks = mockInstance(ExternalHooks);
mockInstance(License);
mockInstance(LicenseState);
mockInstance(CommunityPackagesService);
mockInstance(ActivityEventRelay);
mockInstance(WorkflowFailureNotificationEventRelay);

const logger = mockInstance(Logger);
const errorReporter = mockInstance(ErrorReporter);
const dbConnection = mockInstance(DbConnection);
dbConnection.init.mockResolvedValue(undefined);
dbConnection.migrate.mockResolvedValue(undefined);
mockInstance(AuthRolesService);
mockInstance(BinaryDataRepository);

const deploymentKeyRepository = mockInstance(DeploymentKeyRepository);
deploymentKeyRepository.findActiveIdentifier.mockResolvedValue(null);
deploymentKeyRepository.seedActiveIdentifier.mockResolvedValue(undefined);

// BaseCommand.init() wires the encryption key provider; this command-init test
// does not exercise encryption, so keep the bootstrap a no-op.
mockInstance(EncryptionBootstrapService);

// minimal command for exercising BaseCommand.init():
// Execute.init() chains singletons that cannot init twice per process
class ReadOnlyCommand extends BaseCommand {}

// default config for every test, so none depends on what an earlier test leaked
// into the container; tests that need different values set their own
beforeEach(() => {
	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: { engine: 'legacy' },
			// must be numeric: the SIGTERM/SIGINT handlers registered by init() compute
			// a setTimeout delay from it, and a mock proxy yields NaN at pool teardown
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);
});

test('should start a task runner and the policy modules', async () => {
	// arrange

	const workflow = mock<WorkflowEntity>({
		id: '123',
		nodes: [{ type: 'n8n-nodes-base.manualTrigger' }],
	});

	const run = mock<IRun>({ data: { resultData: { error: undefined } } });

	loadNodesAndCredentials.init.mockResolvedValue(undefined);
	shutdownService.shutdown.mockReturnValue();
	deprecationService.warn.mockReturnValue();
	posthogClient.init.mockResolvedValue();
	telemetryEventRelay.init.mockResolvedValue();
	externalHooks.init.mockResolvedValue();

	workflowRepository.findOneBy.mockResolvedValue(workflow);
	ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: '123' }));
	ownershipService.getWorkflowProjectCached.mockResolvedValue(
		mock<Project>({ id: 'project-id-1', name: 'Mock Project' }),
	);
	workflowRunner.run.mockResolvedValue('123');
	activeExecutions.getPostExecutePromise.mockResolvedValue(run);

	const initModules = vi.spyOn(Container.get(ModuleRegistry), 'initModules');

	const cmd = new Execute();
	// @ts-expect-error Protected property
	cmd.flags = { id: '123' };

	// act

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
});

const violation = new PolicyViolationError([
	{ kind: 'execution-limit', checkId: 'execution-limit', message: 'The limit is reached' },
]);
const checkFailure = new PolicyCheckFailedError('executionAdmission', [
	'correlation-1',
	'correlation-2',
]);
const checkFailureLines = [
	'Correlation IDs of the failed policy checks: correlation-1, correlation-2',
	checkFailure.message,
];

const rethrownByRun = async (error: Error) => {
	workflowRepository.findOneBy.mockResolvedValue(
		mock<WorkflowEntity>({ id: '123', nodes: [{ type: 'n8n-nodes-base.manualTrigger' }] }),
	);
	ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: '123' }));
	ownershipService.getWorkflowProjectCached.mockResolvedValue(
		mock<Project>({ id: 'project-id-1', name: 'Mock Project' }),
	);
	workflowRunner.run.mockResolvedValue('123');
	activeExecutions.getPostExecutePromise.mockResolvedValue(
		mock<IRun>({ data: { resultData: { error: error as ExecutionError } } }),
	);
	const cmd = new Execute();
	// @ts-expect-error Protected property
	cmd.flags = { id: '123' };

	return await cmd.run().then(
		() => {
			throw new Error('Expected the run to throw');
		},
		(thrown: Error) => thrown,
	);
};

test.each([
	['a policy violation', async () => violation, [violation.message]],
	[
		'a policy violation rethrown by the run',
		async () => await rethrownByRun(violation),
		[violation.message],
	],
	['a failed policy check', async () => checkFailure, checkFailureLines],
	[
		'a failed policy check rethrown by the run',
		async () => await rethrownByRun(checkFailure),
		checkFailureLines,
	],
])('logs %s once, without the stack', async (_label, getError, expectedLines) => {
	const error = await getError();
	logger.error.mockClear();
	const command = new Execute();

	await command.catch(error);
	await command.finally(error);

	expect(logger.error.mock.calls.map(([line]) => line)).toEqual(expectedLines);
});

describe('code execution backend', () => {
	class CodeExecutionCommand extends BaseCommand {
		override needsCodeExecution = true;
	}

	test('should start the code sandbox and not the task runner when the backend is sandbox', async () => {
		Container.set(
			GlobalConfig,
			mock<GlobalConfig>({
				taskRunners: {},
				codeExecution: {
					backend: 'sandbox',
					sandbox: { url: 'https://code-sandbox.example.com', apiKey: 'secret' },
				},
				nodes: {},
				expressionEngine: { engine: 'legacy' },
				generic: { gracefulShutdownTimeout: 30 },
			}),
		);
		codeSandboxModule.start.mockClear();
		taskRunnerModule.start.mockClear();

		await new CodeExecutionCommand().init();

		expect(codeSandboxModule.start).toHaveBeenCalledTimes(1);
		expect(taskRunnerModule.start).not.toHaveBeenCalled();
	});

	test('should start the task runner and not the code sandbox by default', async () => {
		codeSandboxModule.start.mockClear();
		taskRunnerModule.start.mockClear();

		await new CodeExecutionCommand().init();

		expect(taskRunnerModule.start).toHaveBeenCalledTimes(1);
		expect(codeSandboxModule.start).not.toHaveBeenCalled();
	});
});

test('should not seed the instance identity and should tolerate deployment key read errors', async () => {
	// arrange

	deploymentKeyRepository.seedActiveIdentifier.mockClear();
	deploymentKeyRepository.findActiveIdentifier.mockRejectedValueOnce(
		new Error('permission denied'),
	);

	const cmd = new ReadOnlyCommand();

	// act

	await cmd.init();

	// assert

	expect(deploymentKeyRepository.seedActiveIdentifier).not.toHaveBeenCalled();
});

test('should not init the expression engine for commands that do not need it', async () => {
	// arrange

	const initSpy = vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue(undefined);
	const setEngineSpy = vi.spyOn(Expression, 'setExpressionEngine').mockReturnValue(undefined);
	const registerLegacySpy = vi.spyOn(Expression, 'registerLegacyEvaluator');
	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: { engine: 'vm' },
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);

	const cmd = new ReadOnlyCommand();

	// act

	await cmd.init();

	// assert

	// a caller of the legacy evaluator still finds it on a command with no engine
	expect(registerLegacySpy).toHaveBeenCalledWith(Tournament);
	expect(initSpy).not.toHaveBeenCalled();
	// the configured engine is still recorded, so evaluating an expression without
	// an initialized engine throws instead of silently using the legacy engine
	expect(setEngineSpy).toHaveBeenCalledWith('vm');
});

test('should exit with a crash when expression engine init fails', async () => {
	// arrange

	const initSpy = vi
		.spyOn(Expression, 'initExpressionEngine')
		.mockRejectedValue(new Error('isolated-vm failed to load'));
	const exitSpy = vi
		.spyOn(BaseCommand.prototype, 'exitWithCrash')
		.mockResolvedValue(undefined as never);

	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: {
				engine: 'vm',
				poolSize: 4,
				maxCodeCacheSize: 1024,
				bridgeTimeout: 5000,
				bridgeMemoryLimit: 128,
				idleTimeout: 30,
				lazyAcquire: false,
				compileCache: false,
				nativeEvaluation: false,
				nativeEvaluationVerifySample: 0.01,
			},
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);
	errorReporter.isSentryActive.mockReturnValue(true);

	class ExpressionCommand extends BaseCommand {
		override needsExpressionEngine = true;
	}
	const cmd = new ExpressionCommand();

	// act

	await cmd.init();

	// assert

	expect(initSpy).toHaveBeenCalledTimes(1);
	expect(initSpy).toHaveBeenCalledWith({
		engine: 'vm',
		poolSize: 4,
		maxCodeCacheSize: 1024,
		bridgeTimeout: 5000,
		bridgeMemoryLimit: 128,
		idleTimeoutMs: 30_000, // the config value is in seconds
		lazyAcquire: false,
		compileCache: false,
		nativeEvaluation: false,
		nativeEvaluationVerifySample: 0.01,
		reportNativeVerifyMismatch: expect.any(Function),
		canReportNativeVerifyMismatch: expect.any(Function),
		observability: expressionObservability,
	});
	expect(exitSpy).toHaveBeenCalledWith(expect.stringContaining('isolated-vm'), expect.any(Error));
});

test('reports a native verify mismatch to Sentry without the request scope', async () => {
	// arrange

	const initSpy = vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue();
	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: {
				engine: 'vm',
				nativeEvaluation: false,
				nativeEvaluationVerifySample: 0.01,
			},
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);
	errorReporter.isSentryActive.mockReturnValue(true);

	class ExpressionCommand extends BaseCommand {
		override needsExpressionEngine = true;
	}
	await new ExpressionCommand().init();

	// act

	const [{ reportNativeVerifyMismatch }] = initSpy.mock.calls[0];
	reportNativeVerifyMismatch?.({
		skeleton: '{{ $json.<id> }}',
		engine: 'vm',
		nativeResultType: 'string',
		engineResultType: 'number',
		workflowId: 'wf-1',
	});

	// assert

	expect(errorReporter.info).toHaveBeenCalledWith(
		'Native evaluation result differs from the expression engine',
		{
			tags: { expressionEngine: 'vm' },
			extra: {
				skeleton: '{{ $json.<id> }}',
				nativeResultType: 'string',
				engineResultType: 'number',
				workflowId: 'wf-1',
			},
			fingerprint: ['native-evaluation-verify-mismatch', '{{ $json.<id> }}'],
			shouldIsolate: true,
		},
	);
});

test('stops native verify reports when Sentry turns off', async () => {
	// arrange

	const initSpy = vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue();
	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: {
				engine: 'vm',
				nativeEvaluation: false,
				nativeEvaluationVerifySample: 0.01,
			},
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);
	errorReporter.isSentryActive.mockReturnValue(true);

	class ExpressionCommand extends BaseCommand {
		override needsExpressionEngine = true;
	}
	await new ExpressionCommand().init();
	const [{ canReportNativeVerifyMismatch }] = initSpy.mock.calls[0];

	// act

	errorReporter.isSentryActive.mockReturnValue(false);

	// assert

	expect(canReportNativeVerifyMismatch?.()).toBe(false);
});

const verifyLog = {
	active: 'Native evaluation verify mode is active',
	nativeEnabled: 'Native evaluation verify mode does nothing because native evaluation is enabled',
	legacy: 'Native evaluation verify mode does nothing because the expression engine is legacy',
	noSentry: 'Native evaluation verify mode does nothing because Sentry is not active',
};

test.each([
	{
		nativeEvaluation: false,
		sample: 0.01,
		engine: 'vm',
		sentryActive: true,
		warn: undefined,
		info: verifyLog.active,
	},
	{
		nativeEvaluation: false,
		sample: 0.01,
		engine: 'quickjs',
		sentryActive: true,
		warn: undefined,
		info: verifyLog.active,
	},
	{
		nativeEvaluation: false,
		sample: 0.01,
		engine: 'vm',
		sentryActive: false,
		warn: verifyLog.noSentry,
		info: undefined,
	},
	{
		nativeEvaluation: false,
		sample: 0.01,
		engine: 'legacy',
		sentryActive: true,
		warn: verifyLog.legacy,
		info: undefined,
	},
	{
		nativeEvaluation: true,
		sample: 0.01,
		engine: 'vm',
		sentryActive: true,
		warn: verifyLog.nativeEnabled,
		info: undefined,
	},
	{
		nativeEvaluation: false,
		sample: 0,
		engine: 'vm',
		sentryActive: true,
		warn: undefined,
		info: undefined,
	},
] as const)(
	'logs verify mode status at startup: native $nativeEvaluation, sample $sample on $engine, Sentry active $sentryActive',
	async ({ nativeEvaluation, sample, engine, sentryActive, warn, info }) => {
		// arrange

		vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue();
		Container.set(
			GlobalConfig,
			mock<GlobalConfig>({
				taskRunners: {},
				codeExecution: { backend: 'task-runners' },
				nodes: {},
				expressionEngine: { engine, nativeEvaluation, nativeEvaluationVerifySample: sample },
				generic: { gracefulShutdownTimeout: 30 },
			}),
		);
		errorReporter.isSentryActive.mockReturnValue(sentryActive);

		class ExpressionCommand extends BaseCommand {
			override needsExpressionEngine = true;
		}

		// act

		await new ExpressionCommand().init();

		// assert

		const verifyWarnings = logger.warn.mock.calls.filter(([message]) =>
			message.startsWith('Native evaluation verify mode'),
		);
		const verifyInfos = logger.info.mock.calls.filter(([message]) =>
			message.startsWith('Native evaluation verify mode'),
		);
		expect(verifyWarnings).toEqual(warn ? [[warn]] : []);
		expect(verifyInfos).toEqual(info ? [[info, { sample, engine }]] : []);
	},
);

test('passes no verify reporter when Sentry is not active', async () => {
	// arrange

	const initSpy = vi.spyOn(Expression, 'initExpressionEngine').mockResolvedValue();
	Container.set(
		GlobalConfig,
		mock<GlobalConfig>({
			taskRunners: {},
			codeExecution: { backend: 'task-runners' },
			nodes: {},
			expressionEngine: {
				engine: 'vm',
				nativeEvaluation: false,
				nativeEvaluationVerifySample: 0.01,
			},
			generic: { gracefulShutdownTimeout: 30 },
		}),
	);
	errorReporter.isSentryActive.mockReturnValue(false);

	class ExpressionCommand extends BaseCommand {
		override needsExpressionEngine = true;
	}

	// act

	await new ExpressionCommand().init();

	// assert

	expect(initSpy.mock.calls[0][0].reportNativeVerifyMismatch).toBeUndefined();
});

test('exitWithCrash logs the crash message to the console', async () => {
	// arrange

	const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
	vi.useFakeTimers();

	const cmd = new ReadOnlyCommand();
	// @ts-expect-error Protected property, set directly to avoid another init() traversal
	cmd.errorReporter = errorReporter;

	const cause = new Error('isolated-vm failed to load');

	// act

	try {
		// @ts-expect-error Protected method
		const promise: Promise<void> = cmd.exitWithCrash('something broke', cause);
		await vi.advanceTimersByTimeAsync(2000);
		await promise;
	} finally {
		vi.useRealTimers();
	}

	// assert

	// the error reporter may only reach Sentry, so the message must also hit the console
	expect(logger.error).toHaveBeenCalledWith('something broke', { error: cause });
	expect(exitSpy).toHaveBeenCalledWith(1);
});

test('execute needs the expression engine', () => {
	expect(new Execute().needsExpressionEngine).toBe(true);
});

test.each([true, false])(
	'starts from the selected trigger when pinned data is %s',
	async (pinned) => {
		const startingNode = mock<INode>({
			name: 'Execute Workflow Trigger',
			type: 'n8n-nodes-base.executeWorkflowTrigger',
		});
		const workflow = mock<WorkflowEntity>({
			id: '123',
			nodes: [
				mock<INode>({ name: 'Manual Trigger', type: 'n8n-nodes-base.manualTrigger' }),
				startingNode,
			],
			pinData: pinned ? { [startingNode.name]: [{ json: {} }] } : undefined,
		});
		workflowRepository.findOneBy.mockResolvedValue(workflow);
		ownershipService.getInstanceOwner.mockResolvedValue(mock<User>({ id: 'owner-id' }));
		ownershipService.getWorkflowProjectCached.mockResolvedValue(
			mock<Project>({ id: 'project-id', name: 'Project' }),
		);
		workflowRunner.run.mockResolvedValue('execution-id');
		activeExecutions.getPostExecutePromise.mockResolvedValue(
			mock<IRun>({ data: { resultData: { error: undefined } } }),
		);
		workflowRunner.run.mockClear();

		const cmd = new Execute();
		// @ts-expect-error Protected property
		cmd.flags = { id: workflow.id };

		await cmd.run();

		expect(workflowRunner.run).toHaveBeenCalledExactlyOnceWith({
			executionMode: 'cli',
			triggerToStartFrom: { name: startingNode.name },
			workflowData: workflow,
			userId: 'owner-id',
		});
	},
);
