import { Logger } from '@n8n/backend-common';
import { N8N_CHAT_INTEGRATION_TYPE, type AgentToolSkippedFile } from '@n8n/api-types';
import { ExecutionsConfig, GlobalConfig } from '@n8n/config';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import type {
	IExecuteResponsePromiseData,
	INode,
	IRun,
	IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import { createRunExecutionData, WAIT_INDEFINITELY } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { ExecutionService } from '@/executions/execution.service';
import { EngineV2ExecutionReader } from '@/executions/engine-v2-execution-reader.service';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import {
	EngineV2RunAwaiter,
	type EngineV2RunOutcome,
} from '@/modules/engine-v2/engine-v2-run-awaiter.service';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import type { EphemeralNodeExecutor } from '@/node-execution/ephemeral-node-executor';
import { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import type { WorkflowRunner } from '@/workflow-runner';
import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';

import { AgentFileBridge } from '../../agent-file-bridge.service';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../../agent-sandbox-principal';
import { AgentBackgroundJobService } from '../../background/agent-background-job.service';
import { runNested, runsInParentPlace, turnDepth } from '../../queue/agent-turn-nesting';
import { withSkillWorkflowTools } from '../../utils/skill-workflow-tools';
import { InstrumentedRunUnsupportedError } from '../instrumented-run-guard';
import {
	executeWorkflow,
	resolveWorkflowTool,
	type WorkflowToolContext,
} from '../workflow-tool-factory';

vi.mock('@n8n/utils/sleep', () => ({ sleep: vi.fn().mockResolvedValue(undefined) }));

const parentPrincipalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });

const triggerNode: INode = {
	id: 'trigger-1',
	name: 'When Executed by Another Workflow',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: { inputSource: 'passthrough' },
};

const workflow = {
	id: 'wf-1',
	name: 'Lookup workflow',
	nodes: [triggerNode],
	connections: {},
} as unknown as WorkflowEntity;

function buildContext(run: ReturnType<typeof vi.fn>, extras: Partial<WorkflowToolContext> = {}) {
	return {
		workflowLoader: {} as never,
		executor: mock<EphemeralNodeExecutor>(),
		workflowRunner: { run } as unknown as WorkflowRunner,
		subworkflowPolicyChecker: mock<SubworkflowPolicyChecker>(),
		activeExecutions: { has: vi.fn().mockReturnValue(false) } as unknown as ActiveExecutions,
		projectId: 'p1',
		executionMode: 'manual',
		...extras,
	} satisfies WorkflowToolContext;
}

describe('executeWorkflow → execution classification', () => {
	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
	});

	afterEach(() => {
		Container.reset();
	});

	it.each(['manual', 'integrated'] as const)(
		'runs agent workflow tools as %s executions',
		async (executionMode) => {
			const run = vi.fn().mockResolvedValue('exec-1');
			const context = {
				...buildContext(run),
				executionMode,
			} as WorkflowToolContext;

			await executeWorkflow(workflow, triggerNode, { value: 1 }, context);

			const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
			expect(runData.executionMode).toBe(executionMode);
			expect(
				runData.executionData?.executionData?.nodeExecutionStack[0].data.main[0]?.[0]?.json,
			).toEqual({ value: 1 });
		},
	);

	it.each([
		{ detached: false, inParentPlace: true },
		{ detached: true, inParentPlace: false },
	])(
		'runs the sub-workflow one level deeper, in the place of its parent: $inParentPlace, when detached is $detached',
		async ({ detached, inParentPlace }) => {
			let inRun: { depth: number; inParentPlace: boolean } | undefined;
			const run = vi.fn().mockImplementation(async () => {
				inRun = { depth: turnDepth(), inParentPlace: runsInParentPlace() };
				return 'exec-1';
			});

			// The caller already runs in a workflow tool of an agent turn.
			await runNested(
				async () =>
					await executeWorkflow(workflow, triggerNode, {}, { ...buildContext(run), detached }),
			);

			// A detached run still counts toward the depth, so a loop through it stops.
			expect(inRun).toEqual({ depth: 2, inParentPlace });
		},
	);

	it('passes a foreground abort to workflow stopping and releases the wait', async () => {
		const controller = new AbortController();
		const started = createDeferredPromise<undefined>();
		const finished = createDeferredPromise<IRun>();
		const stop = vi.fn().mockResolvedValue(undefined);
		Container.set(ExecutionService, mock<ExecutionService>({ stop }));
		const pending = executeWorkflow(
			workflow,
			triggerNode,
			{},
			{
				...buildContext(vi.fn().mockResolvedValue('exec-1'), {
					activeExecutions: mock<ActiveExecutions>({
						has: () => true,
						getPostExecutePromise: async () => {
							started.resolve(undefined);
							return await finished.promise;
						},
					}),
				}),
				abortSignal: controller.signal,
			},
		);
		await started.promise;
		controller.abort(new Error('Response stopped'));
		await expect(pending).rejects.toThrow('Response stopped');
		expect(stop).toHaveBeenCalledExactlyOnceWith('exec-1', ['wf-1']);
		finished.resolve(mock<IRun>({ status: 'canceled' }));
	});

	it.each([false, true])(
		'waits for workflow stopping when its callback rejects (stop fails: %s)',
		async (stopFails) => {
			const controller = new AbortController();
			const started = createDeferredPromise<undefined>();
			const finished = createDeferredPromise<IRun>();
			const stopped = createDeferredPromise<undefined>();
			const stop = vi.fn().mockReturnValue(stopped.promise);
			Container.set(ExecutionService, mock<ExecutionService>({ stop }));
			let settled = false;
			const outcome = executeWorkflow(
				workflow,
				triggerNode,
				{},
				{
					...buildContext(vi.fn().mockResolvedValue('exec-1'), {
						activeExecutions: mock<ActiveExecutions>({
							has: () => true,
							getPostExecutePromise: async () => {
								started.resolve(undefined);
								return await finished.promise;
							},
						}),
					}),
					abortSignal: controller.signal,
				},
			).catch((error: unknown) => {
				settled = true;
				return error;
			});
			await started.promise;
			const reason = new Error('Response stopped');
			controller.abort(reason);
			finished.reject(reason);
			await vi.dynamicImportSettled();
			expect(stop).toHaveBeenCalledExactlyOnceWith('exec-1', ['wf-1']);
			expect(settled).toBe(false);

			const stopError = new Error('Workflow stop failed');
			if (stopFails) stopped.reject(stopError);
			else stopped.resolve(undefined);
			expect(await outcome).toBe(stopFails ? stopError : reason);
		},
	);

	it('does not cancel a workflow after the foreground tool has returned', async () => {
		const controller = new AbortController();
		const stop = vi.fn();
		Container.set(ExecutionService, mock<ExecutionService>({ stop }));
		await executeWorkflow(
			workflow,
			triggerNode,
			{},
			{ ...buildContext(vi.fn().mockResolvedValue('exec-1')), abortSignal: controller.signal },
		);
		controller.abort();
		await vi.dynamicImportSettled();
		expect(stop).not.toHaveBeenCalled();
	});

	it('checks the caller policy before starting the workflow', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');
		const subworkflowPolicyChecker = mock<SubworkflowPolicyChecker>();
		subworkflowPolicyChecker.checkForProject.mockRejectedValue(new Error('denied'));
		const context = buildContext(run, { subworkflowPolicyChecker });

		await expect(executeWorkflow(workflow, triggerNode, {}, context)).rejects.toThrow('denied');

		expect(subworkflowPolicyChecker.checkForProject).toHaveBeenCalledWith(workflow, 'p1');
		expect(run).not.toHaveBeenCalled();
	});

	it('does not execute saved editor pin data', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');
		const workflowWithPinData = {
			...workflow,
			pinData: { 'Pinned Node': [{ json: { value: 'editor-only' } }] },
		} as WorkflowEntity;

		await executeWorkflow(workflowWithPinData, triggerNode, { input: 'live' }, {
			...buildContext(run),
			executionMode: 'integrated',
		} as WorkflowToolContext);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.pinData).toEqual({
			[triggerNode.name]: [{ json: { input: 'live' } }],
		});
		expect(runData.workflowData.pinData).toBeUndefined();
	});

	it('returns complete oversized results from the completed integrated run', async () => {
		const answer = 'x'.repeat(25_000);
		const completedRun = {
			mode: 'integrated',
			status: 'success',
			finished: true,
			startedAt: new Date(),
			stoppedAt: new Date(),
			storedAt: 'db',
			data: createRunExecutionData({
				resultData: {
					runData: {
						Result: [
							{
								data: { main: [[{ json: { answer } }]] },
								executionIndex: 0,
								startTime: 0,
								executionTime: 1,
								source: [],
							},
						],
					},
				},
			}),
		} satisfies IRun;
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue(undefined),
		} as unknown as ExecutionPersistence);
		const run = vi.fn().mockResolvedValue('exec-1');
		const activeExecutions = {
			has: vi.fn().mockReturnValue(true),
			getPostExecutePromise: vi.fn().mockResolvedValue(completedRun),
		} as unknown as ActiveExecutions;

		const result = await executeWorkflow(workflow, triggerNode, {}, {
			...buildContext(run),
			activeExecutions,
			executionMode: 'integrated',
		} as WorkflowToolContext);

		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { Result: [{ answer }] },
		});
	});

	it('reads persisted output for a completed manual run', async () => {
		const completedRun = {
			mode: 'manual',
			status: 'success',
			finished: true,
			startedAt: new Date(),
			stoppedAt: new Date(),
			storedAt: 'db',
			data: createRunExecutionData({ resultData: { runData: {} } }),
		} satisfies IRun;
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: createRunExecutionData({
					resultData: {
						runData: {
							Result: [
								{
									data: { main: [[{ json: { answer: 42 } }]] },
									executionIndex: 0,
									startTime: 0,
									executionTime: 1,
									source: [],
								},
							],
						},
					},
				}),
			}),
		} as unknown as ExecutionPersistence);
		const run = vi.fn().mockResolvedValue('exec-1');
		const activeExecutions = {
			has: vi.fn().mockReturnValue(true),
			getPostExecutePromise: vi.fn().mockResolvedValue(completedRun),
		} as unknown as ActiveExecutions;

		const result = await executeWorkflow(
			workflow,
			triggerNode,
			{},
			{
				...buildContext(run),
				activeExecutions,
			},
		);

		expect(result.data).toEqual({ Result: [{ answer: 42 }] });
	});
});

describe('executeWorkflow → eval instrumentation', () => {
	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
	});

	afterEach(() => {
		Container.reset();
	});

	it('sets configureAdditionalData on the run data when instrumented', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');
		const instrumentToolAdditionalData = vi.fn();

		await executeWorkflow(
			workflow,
			triggerNode,
			{ input: 'hello' },
			buildContext(run, { instrumentToolAdditionalData }),
			false,
			'Lookup_workflow',
		);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.configureAdditionalData).toBeDefined();

		const additionalData = {};
		void runData.configureAdditionalData!(additionalData as never);
		expect(instrumentToolAdditionalData).toHaveBeenCalledWith(additionalData, {
			toolName: 'Lookup_workflow',
			toolKind: 'workflow',
		});
	});

	it('marks the workflow execution as simulated in its custom data when instrumented', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');

		await executeWorkflow(
			workflow,
			triggerNode,
			{},
			buildContext(run, { instrumentToolAdditionalData: vi.fn() }),
			false,
			'Lookup_workflow',
		);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.executionData?.resultData.metadata).toEqual({ simulated: 'true' });
	});

	it('leaves the run data untouched when not instrumented', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');

		await executeWorkflow(workflow, triggerNode, {}, buildContext(run), false);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.configureAdditionalData).toBeUndefined();
		expect(runData.executionData?.resultData.metadata).toBeUndefined();
	});

	it('leaves the run data untouched when instrumented but no tool name is bound', async () => {
		const run = vi.fn().mockResolvedValue('exec-1');

		await executeWorkflow(
			workflow,
			triggerNode,
			{},
			buildContext(run, { instrumentToolAdditionalData: vi.fn() }),
			false,
		);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.configureAdditionalData).toBeUndefined();
	});
});

describe('executeWorkflow → instrumented runs stay on main', () => {
	const v2Workflow = {
		...workflow,
		settings: { engineType: 'v2' },
	} as unknown as WorkflowEntity;

	function setQueue(mode: 'regular' | 'queue') {
		Container.set(ExecutionsConfig, { mode } as ExecutionsConfig);
	}

	async function runInstrumented(
		target: WorkflowEntity,
		run: ReturnType<typeof vi.fn>,
		executionMode: 'manual' | 'integrated' = 'manual',
	) {
		return await executeWorkflow(
			target,
			triggerNode,
			{},
			buildContext(run, { instrumentToolAdditionalData: vi.fn(), executionMode }),
			false,
			'Lookup_workflow',
		);
	}

	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
	});

	afterEach(() => {
		Container.reset();
	});

	it('refuses an Engine v2 workflow before it starts', async () => {
		setQueue('regular');
		const run = vi.fn().mockResolvedValue('exec-1');

		await expect(runInstrumented(v2Workflow, run)).rejects.toThrow(
			'Test runs and evaluations do not support Engine v2 workflows yet.',
		);
		expect(run).not.toHaveBeenCalled();
	});

	it('still runs an Engine v2 workflow that is not instrumented', async () => {
		setQueue('regular');
		const run = vi.fn().mockResolvedValue('exec-1');
		// An integrated run is not routed to engine v2.
		Container.set(EngineV2Dispatcher, {
			routesToEngineV2: () => false,
		} as unknown as EngineV2Dispatcher);

		await executeWorkflow(
			v2Workflow,
			triggerNode,
			{},
			{ ...buildContext(run), executionMode: 'integrated' },
			false,
		);

		expect(run).toHaveBeenCalledOnce();
	});

	it('still runs a manual workflow in queue mode when it is not instrumented', async () => {
		setQueue('queue');
		const run = vi.fn().mockResolvedValue('exec-1');

		await executeWorkflow(workflow, triggerNode, {}, buildContext(run), false);

		expect(run).toHaveBeenCalledOnce();
	});

	it.each(['manual', 'integrated'] as const)(
		'runs an instrumented %s workflow in queue mode with its hooks',
		async (executionMode) => {
			setQueue('queue');
			const run = vi.fn().mockResolvedValue('exec-1');

			await runInstrumented(workflow, run, executionMode);

			const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
			// The runner keeps a run with this hook on main, see `runsOnQueueWorker`.
			expect(runData.configureAdditionalData).toBeDefined();
		},
	);

	it('stops a run that paused and refuses its result', async () => {
		setQueue('regular');
		const stop = vi.fn().mockResolvedValue(undefined);
		Container.set(ExecutionService, mock<ExecutionService>({ stop }));
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'waiting',
				waitTill: new Date(Date.now() + 10 * 60_000),
				data: { resultData: { runData: {} }, waitTill: new Date(Date.now() + 10 * 60_000) },
			}),
		} as unknown as ExecutionPersistence);
		const run = vi.fn().mockResolvedValue('exec-1');

		await expect(runInstrumented(workflow, run)).rejects.toThrow('This workflow paused to wait');
		expect(stop).toHaveBeenCalledExactlyOnceWith('exec-1', ['wf-1']);
	});

	describe('backstop when the runner skips the instrumentation', () => {
		const configuringRun = vi.fn(async (runData: IWorkflowExecutionDataProcess) => {
			await runData.configureAdditionalData?.(mock());
			return 'exec-1';
		});

		async function runWith(run: ReturnType<typeof vi.fn>, stillActive: boolean) {
			return await executeWorkflow(
				workflow,
				triggerNode,
				{},
				buildContext(run, {
					instrumentToolAdditionalData: vi.fn(),
					activeExecutions: mock<ActiveExecutions>({
						has: () => stillActive,
						getPostExecutePromise: async () =>
							await Promise.resolve({
								status: 'success',
								data: { resultData: { runData: {} } },
							} as unknown as IRun),
					}),
				}),
				false,
				'Lookup_workflow',
			);
		}

		it('stops a run that went on without the instrumentation and fails loudly', async () => {
			setQueue('regular');
			const stop = vi.fn().mockResolvedValue(undefined);
			Container.set(ExecutionService, mock<ExecutionService>({ stop }));
			const run = vi.fn().mockResolvedValue('exec-1');

			const failure = runWith(run, true);

			await expect(failure).rejects.toThrow('started outside the test run, without its mocks');
			await expect(failure).rejects.not.toBeInstanceOf(InstrumentedRunUnsupportedError);
			expect(stop).toHaveBeenCalledWith('exec-1', ['wf-1']);
		});

		it('lets a run through when the runner applied the instrumentation', async () => {
			setQueue('regular');
			const stop = vi.fn();
			Container.set(ExecutionService, mock<ExecutionService>({ stop }));

			await expect(runWith(configuringRun, true)).resolves.toMatchObject({
				executionId: 'exec-1',
			});
			expect(stop).not.toHaveBeenCalled();
		});

		it('reports the result of a run that failed before it started', async () => {
			setQueue('regular');
			const stop = vi.fn();
			Container.set(ExecutionService, mock<ExecutionService>({ stop }));
			const run = vi.fn().mockResolvedValue('exec-1');

			await expect(runWith(run, false)).resolves.toMatchObject({ executionId: 'exec-1' });
			expect(stop).not.toHaveBeenCalled();
		});
	});

	it('fails loudly, not as a safe refusal, when the paused run cannot be stopped', async () => {
		setQueue('regular');
		Container.set(Logger, mock<Logger>());
		Container.set(
			ExecutionService,
			mock<ExecutionService>({ stop: vi.fn().mockRejectedValue(new Error('db down')) }),
		);
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'waiting',
				data: { resultData: { runData: {} }, waitTill: new Date(Date.now() + 10 * 60_000) },
			}),
		} as unknown as ExecutionPersistence);
		const run = vi.fn().mockResolvedValue('exec-1');

		const failure = runInstrumented(workflow, run);

		await expect(failure).rejects.toThrow('could not be stopped');
		await expect(failure).rejects.not.toBeInstanceOf(InstrumentedRunUnsupportedError);
	});
});

describe('executeWorkflow → webhook response', () => {
	const relay = mock<WebhookResponseRelay>();

	const runnerResolving = (response: IExecuteResponsePromiseData) =>
		vi.fn(
			(
				_runData: IWorkflowExecutionDataProcess,
				_loadStaticData?: boolean,
				_realtime?: boolean,
				_restartExecutionId?: string,
				responsePromise?: IDeferredPromise<IExecuteResponsePromiseData>,
			) => {
				responsePromise?.resolve(response);
				return 'exec-1';
			},
		);

	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
		Container.set(WebhookResponseRelay, relay);
	});

	afterEach(() => {
		Container.reset();
	});

	it('embeds the restored body rather than the store reference it arrived as', async () => {
		const relayed = {
			body: { binaryData: { id: 'database:abc' } },
			headers: {},
			statusCode: 200,
		} as IExecuteResponsePromiseData;
		const restored = { body: { hello: 'world' }, headers: {}, statusCode: 200 };
		relay.restoreOffloadedBody.mockResolvedValue(restored);

		const result = await executeWorkflow(
			workflow,
			triggerNode,
			{},
			buildContext(runnerResolving(relayed)),
			false,
		);

		expect(relay.restoreOffloadedBody).toHaveBeenCalledWith(relayed, {
			reclaim: true,
			context: { workflowId: 'wf-1', executionId: 'exec-1' },
		});
		expect(result.data?.response).toEqual(restored);
	});

	const responseBodyOf = async (body: unknown) => {
		const relayed = { body: { binaryData: { id: 'database:abc' } } } as IExecuteResponsePromiseData;
		relay.restoreOffloadedBody.mockResolvedValue({ body, headers: {}, statusCode: 200 });

		const result = await executeWorkflow(
			workflow,
			triggerNode,
			{},
			buildContext(runnerResolving(relayed)),
			false,
		);

		return (result.data?.response as { body: unknown }).body;
	};

	it('returns complete oversized results for serializable webhook bodies', async () => {
		const body = { blob: 'x'.repeat(50_000) };

		expect(await responseBodyOf(body)).toEqual(body);
	});

	// Whatever its size: measuring a Buffer costs 12x the body, so it is never serialized.
	it.each([
		['a large Buffer body', 4 * 1024 * 1024],
		['a small Buffer body', 5],
	])('describes %s by its size instead of serializing it', async (_label, byteLength) => {
		expect(await responseBodyOf(Buffer.alloc(byteLength))).toEqual({
			_truncated: true,
			_byteLength: byteLength,
		});
	});

	// Reachable in regular mode only: a relayed body was serialized once already.
	it('describes a cyclic body it cannot serialize', async () => {
		const body: Record<string, unknown> = { name: 'cycle' };
		body.self = body;

		expect(await responseBodyOf(body)).toEqual({ _truncated: true });
	});
});

describe('workflow tool → Wait-node handoff', () => {
	const waitWorkflow = {
		id: 'wf-1',
		name: 'Approval workflow',
		nodes: [triggerNode],
		connections: {},
	} as unknown as WorkflowEntity;

	const RESUME_URL = 'https://n8n.example.com/webhook-waiting/exec-1?signature=tok-123';

	/** Parked at a Wait node. Carries the signed URL so the leak test has something to catch. */
	const parkedData = (
		waitTill: Date,
		metadata: Record<string, string> = { resumeUrl: RESUME_URL },
	) =>
		createRunExecutionData({
			resultData: {
				runData: {
					Wait: [
						{
							data: { main: [[]] },
							executionIndex: 0,
							startTime: 0,
							executionTime: 1,
							source: [],
							metadata,
						},
					],
				},
				lastNodeExecuted: 'Wait',
			},
			waitTill,
		});

	const parkedRun = (waitTill: Date, metadata?: Record<string, string>): IRun => ({
		mode: 'integrated',
		status: 'waiting',
		finished: false,
		startedAt: new Date(),
		storedAt: 'db',
		waitTill,
		data: parkedData(waitTill, metadata),
	});

	const parkedInDb = (waitTill: Date) => ({ status: 'waiting', data: parkedData(waitTill) });

	const settledInDb = () => ({
		status: 'success',
		data: createRunExecutionData({
			resultData: {
				runData: {
					Result: [
						{
							data: { main: [[{ json: { approved: true } }]] },
							executionIndex: 0,
							startTime: 0,
							executionTime: 1,
							source: [],
						},
					],
				},
			},
		}),
	});

	function setPersistence(...results: unknown[]) {
		const findSingleExecution = vi.fn();
		for (const result of results) findSingleExecution.mockResolvedValueOnce(result);
		// Repeat the last result for any further poll.
		findSingleExecution.mockResolvedValue(results[results.length - 1]);
		Container.set(ExecutionPersistence, {
			findSingleExecution,
		} as unknown as ExecutionPersistence);
		return findSingleExecution;
	}

	async function buildWaitTool(activeExecutions: ActiveExecutions) {
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(waitWorkflow);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Approval workflow' }, {
			...buildContext(run, { workflowLoader, activeExecutions }),
			executionMode: 'integrated',
		} as WorkflowToolContext);
		return { tool, run };
	}

	const activeExecutionsParkedAt = (waitTill: Date, metadata?: Record<string, string>) =>
		({
			has: vi.fn().mockReturnValue(true),
			getPostExecutePromise: vi.fn().mockResolvedValue(parkedRun(waitTill, metadata)),
		}) as unknown as ActiveExecutions;

	function makeCtx(overrides: Record<string, unknown> = {}) {
		const suspend = vi.fn().mockResolvedValue(undefined);
		return { ctx: { suspend, ...overrides } as never, suspend };
	}

	const suspendedCard = (suspend: ReturnType<typeof vi.fn>) =>
		suspend.mock.calls[0][0] as {
			title: string;
			components: Array<Record<string, unknown>>;
		};

	beforeEach(() => {
		vi.mocked(sleep).mockClear().mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		Container.reset();
	});

	it('parks the agent run when the workflow waits indefinitely', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(WAIT_INDEFINITELY));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		expect(suspend).toHaveBeenCalledTimes(1);
		expect(suspend.mock.calls[0][1]).toEqual({ continuation: { executionId: 'exec-1' } });

		const card = suspendedCard(suspend);
		expect(card.title).toBe('Waiting on "Approval workflow"');
		// An indefinite wait has no deadline to report.
		expect(card.components.some((component) => component.type === 'fields')).toBe(false);
	});

	// Delivering that URL to the right recipient is the waiting workflow's job.
	it('never puts the signed resume URL in the card', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(WAIT_INDEFINITELY));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		expect(JSON.stringify(suspendedCard(suspend))).not.toContain(RESUME_URL);
	});

	// No resumable checkpoint (inline, sub-agent) or a context that throws on suspend.
	it('reports the waiting status instead of parking when the run cannot be resumed', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(waitWorkflow);
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Approval workflow' }, {
			...buildContext(vi.fn().mockResolvedValue('exec-1'), {
				workflowLoader,
				activeExecutions: activeExecutionsParkedAt(WAIT_INDEFINITELY),
				supportsHitl: false,
			}),
			executionMode: 'integrated',
		} as WorkflowToolContext);
		const { ctx, suspend } = makeCtx();

		const result = await tool.handler?.({}, ctx);

		expect(suspend).not.toHaveBeenCalled();
		expect(result).toEqual({ executionId: 'exec-1', status: 'waiting' });
	});

	it('polls a bounded wait through and returns the final output in the same call', async () => {
		const waitTill = new Date(Date.now() + 30_000);
		const findSingleExecution = setPersistence(settledInDb());
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(waitTill));
		const { ctx, suspend } = makeCtx();

		const result = await tool.handler?.({}, ctx);

		expect(suspend).not.toHaveBeenCalled();
		// One status probe, then one full read for the output.
		expect(findSingleExecution).toHaveBeenCalledTimes(2);
		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { Result: [{ approved: true }] },
		});
	});

	// A resumed execution passes through `running` before it finishes; stopping there
	// would hand the model a `running` status and no output.
	it('keeps polling through the running status until the workflow finishes', async () => {
		const waitTill = new Date(Date.now() + 30_000);
		const findSingleExecution = setPersistence(
			{ status: 'running', data: parkedData(waitTill) },
			settledInDb(),
		);
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(waitTill));
		const { ctx, suspend } = makeCtx();

		const result = await tool.handler?.({}, ctx);

		expect(suspend).not.toHaveBeenCalled();
		// Two status probes (running, then success) plus the full read for the output.
		expect(findSingleExecution).toHaveBeenCalledTimes(3);
		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { Result: [{ approved: true }] },
		});
	});

	it('hands off to the user when a bounded wait outlasts the poll budget', async () => {
		const waitTill = new Date(Date.now() + 30_000);
		setPersistence(parkedInDb(waitTill));
		// Advance a virtual clock per sleep so the poll budget is reached without waiting.
		let now = Date.now();
		vi.spyOn(Date, 'now').mockImplementation(() => now);
		vi.mocked(sleep).mockImplementation(async (ms: number) => {
			await Promise.resolve();
			now += ms;
		});
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(waitTill));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		expect(vi.mocked(sleep).mock.calls.length).toBeGreaterThan(1);
		expect(suspend).toHaveBeenCalledTimes(1);
	});

	it('returns the settled output on resume without re-running the workflow', async () => {
		setPersistence(settledInDb());
		const { tool, run } = await buildWaitTool(mock<ActiveExecutions>());
		const { ctx, suspend } = makeCtx({ continuation: { executionId: 'exec-1' } });

		const result = await tool.handler?.({}, ctx);

		expect(run).not.toHaveBeenCalled();
		expect(suspend).not.toHaveBeenCalled();
		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { Result: [{ approved: true }] },
		});
	});

	// The card is read by a person in a chat, so the deadline is spelled out in
	// the instance timezone instead of handing them a machine timestamp.
	it('renders the deadline as a readable local time, not an ISO string', async () => {
		Container.set(GlobalConfig, { generic: { timezone: 'UTC' } } as GlobalConfig);
		const waitTill = new Date('2027-01-15T18:03:00.000Z');
		setPersistence(parkedInDb(waitTill));
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(waitTill));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		expect(
			suspendedCard(suspend).components.find((component) => component.type === 'fields'),
		).toEqual({
			type: 'fields',
			fields: [{ label: 'Continues at', value: '15 Jan 2027, 18:03 UTC' }],
		});
	});

	// A zone the instance cannot resolve would otherwise render "Invalid DateTime".
	it('falls back to UTC when the instance timezone is unusable', async () => {
		Container.set(GlobalConfig, { generic: { timezone: 'Not/AZone' } } as GlobalConfig);
		const waitTill = new Date('2027-01-15T18:03:00.000Z');
		setPersistence(parkedInDb(waitTill));
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(waitTill));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		expect(JSON.stringify(suspendedCard(suspend))).toContain('15 Jan 2027, 18:03 UTC');
	});

	it('offers both a check and a stop-waiting button, tagged as a wait suspension', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const { tool } = await buildWaitTool(activeExecutionsParkedAt(WAIT_INDEFINITELY));
		const { ctx, suspend } = makeCtx();

		await tool.handler?.({}, ctx);

		const card = suspendedCard(suspend);
		// The marker is what lets the preview chat and the session trace tell a
		// wait apart from a question or an approval.
		expect(card).toMatchObject({ type: 'workflow_wait' });
		expect(card.components.filter((component) => component.type === 'button')).toEqual([
			{ type: 'button', label: 'Check for the result', value: 'continue', style: 'primary' },
			{ type: 'button', label: 'Stop waiting', value: 'cancel', style: 'danger' },
		]);
	});

	it('stops waiting instead of parking again when the user cancels the wait', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const { tool, run } = await buildWaitTool(mock<ActiveExecutions>());
		const { ctx, suspend } = makeCtx({
			continuation: { executionId: 'exec-1' },
			resumeData: { type: 'button', value: 'cancel' },
		});

		const result = await tool.handler?.({}, ctx);

		expect(run).not.toHaveBeenCalled();
		expect(suspend).not.toHaveBeenCalled();
		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'waiting',
			note: expect.stringContaining('stopped waiting'),
		});
	});

	// A bounded wait due within the poll window would otherwise block the
	// cancellation for up to a minute before parking again.
	it('does not poll a due-soon wait when the user cancels it', async () => {
		const waitTill = new Date(Date.now() + 30_000);
		setPersistence(parkedInDb(waitTill));
		const { tool } = await buildWaitTool(mock<ActiveExecutions>());
		const { ctx, suspend } = makeCtx({
			continuation: { executionId: 'exec-1' },
			resumeData: { type: 'button', value: 'cancel' },
		});

		await tool.handler?.({}, ctx);

		expect(vi.mocked(sleep)).not.toHaveBeenCalled();
		expect(suspend).not.toHaveBeenCalled();
	});

	it('parks again when the workflow is still waiting on resume', async () => {
		setPersistence(parkedInDb(WAIT_INDEFINITELY));
		const { tool, run } = await buildWaitTool(mock<ActiveExecutions>());
		const { ctx, suspend } = makeCtx({ continuation: { executionId: 'exec-1' } });

		await tool.handler?.({}, ctx);

		expect(run).not.toHaveBeenCalled();
		expect(suspend).toHaveBeenCalledTimes(1);
		expect(suspend.mock.calls[0][1]).toEqual({ continuation: { executionId: 'exec-1' } });
	});
});

describe('workflow tool → parentAgentRun stamping', () => {
	const agentCtx = {
		suspend: vi.fn().mockResolvedValue(undefined),
		runId: 'run-1',
		toolCallId: 'call-1',
		persistence: { threadId: 'agent-1:slack:C123', resourceId: 'user-1' },
	};

	async function runToolWith(contextExtras: Partial<WorkflowToolContext>, ctx: object) {
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Lookup workflow' }, {
			...buildContext(run, { workflowLoader, ...contextExtras }),
			projectId: 'project-1',
			executionMode: 'integrated',
		} as WorkflowToolContext);
		await tool.handler?.({}, ctx as never);
		return (run.mock.calls[0][0] as IWorkflowExecutionDataProcess).executionData;
	}

	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
	});

	afterEach(() => {
		Container.reset();
	});

	it('stamps the agent run onto the sub-execution so a Wait node can resume it', async () => {
		const executionData = await runToolWith(
			{ agentId: 'agent-1', integrationType: 'slack' },
			agentCtx,
		);

		expect(executionData?.parentAgentRun).toEqual({
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: 'agent-1:slack:C123',
			runId: 'run-1',
			toolCallId: 'call-1',
			integrationType: 'slack',
		});
	});

	// The preview marker cannot be inferred on wake-up: MCP and AI Assistant test
	// runs are `n8n_chat` too, so it has to travel on the marker itself.
	it('stamps the preview marker so the wake-up resumes in preview mode', async () => {
		const executionData = await runToolWith(
			{ agentId: 'agent-1', integrationType: N8N_CHAT_INTEGRATION_TYPE, previewChat: true },
			agentCtx,
		);

		expect(executionData?.parentAgentRun).toEqual(expect.objectContaining({ previewChat: true }));
	});

	it.each([true, false])(
		'keeps the runtime choice when a task workflow waits (published=%s)',
		async (published) => {
			const executionData = await runToolWith(
				{ agentId: 'agent-1', integrationType: 'task', usePublishedWorkflowVersion: published },
				agentCtx,
			);
			expect(executionData?.parentAgentRun).toMatchObject({ integrationType: 'task', published });
		},
	);

	it('stamps the production n8n Chat marker so the wake-up uses the published runtime', async () => {
		const executionData = await runToolWith(
			{
				agentId: 'agent-1',
				integrationType: N8N_CHAT_INTEGRATION_TYPE,
				userId: 'user-1',
				publishedN8nChat: true,
			},
			agentCtx,
		);

		expect(executionData?.parentAgentRun).toEqual(
			expect.objectContaining({ publishedN8nChat: true, userId: 'user-1' }),
		);
	});

	it('stamps the person who asked on a published run that has no user in its context', async () => {
		const executionData = await runToolWith(
			{ agentId: 'agent-1', integrationType: N8N_CHAT_INTEGRATION_TYPE, publishedN8nChat: true },
			{ ...agentCtx, hostContext: { requester: { id: 'user-2', type: 'person' } } },
		);

		const agentRun = executionData?.parentAgentRun;
		expect(agentRun?.requesterId).toBe('user-2');
		expect(agentRun?.userId).toBeUndefined();
	});

	it('omits the preview marker for every other draft surface', async () => {
		const executionData = await runToolWith(
			{ agentId: 'agent-1', integrationType: N8N_CHAT_INTEGRATION_TYPE },
			agentCtx,
		);

		expect(executionData?.parentAgentRun).not.toHaveProperty('previewChat');
	});

	it('stamps the service account and the delegating agent for log attribution', async () => {
		const executionData = await runToolWith(
			{
				agentId: 'agent-1',
				integrationType: 'slack',
				agentServiceAccountId: 'sa-1',
				delegatingAgentId: 'parent-agent-1',
			},
			agentCtx,
		);

		expect(executionData?.parentAgentRun).toEqual({
			agentId: 'agent-1',
			projectId: 'project-1',
			threadId: 'agent-1:slack:C123',
			runId: 'run-1',
			toolCallId: 'call-1',
			integrationType: 'slack',
			agentServiceAccountId: 'sa-1',
			delegatingAgentId: 'parent-agent-1',
		});
	});

	it('does not run the execution as the agent or its service account', async () => {
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Lookup workflow' }, {
			...buildContext(run, { workflowLoader, agentId: 'agent-1', agentServiceAccountId: 'sa-1' }),
			projectId: 'project-1',
			executionMode: 'integrated',
		} as WorkflowToolContext);
		await tool.handler?.({}, agentCtx as never);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.executionData?.parentAgentRun?.agentServiceAccountId).toBe('sa-1');
		expect(runData.userId).toBeUndefined();
	});

	it('checks workflow credentials as the acting user', async () => {
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Lookup workflow' }, {
			...buildContext(run, {
				workflowLoader,
				agentId: 'agent-1',
				userId: 'asker-1',
				actingUserId: 'publisher-1',
			}),
			projectId: 'project-1',
			executionMode: 'integrated',
		} as WorkflowToolContext);
		await tool.handler?.({}, agentCtx as never);

		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.userId).toBe('publisher-1');
		expect(runData.executionData?.parentAgentRun?.userId).toBe('asker-1');
	});

	it('omits the integration type for a run with no chat platform', async () => {
		const executionData = await runToolWith({ agentId: 'agent-1' }, agentCtx);

		expect(executionData?.parentAgentRun).toEqual(
			expect.objectContaining({ agentId: 'agent-1', threadId: 'agent-1:slack:C123' }),
		);
		expect(executionData?.parentAgentRun).not.toHaveProperty('integrationType');
	});

	// A partial marker would leave the resume path guessing, so it is not written at all.
	it.each([
		['no agentId (inline agent)', {}, agentCtx],
		['no thread', { agentId: 'agent-1' }, { ...agentCtx, persistence: undefined }],
		['no runId', { agentId: 'agent-1' }, { ...agentCtx, runId: undefined }],
		['no toolCallId', { agentId: 'agent-1' }, { ...agentCtx, toolCallId: undefined }],
	])('writes no marker when there is %s', async (_label, contextExtras, ctx) => {
		const executionData = await runToolWith(contextExtras, ctx);

		expect(executionData?.parentAgentRun).toBeUndefined();
	});

	// Attribution rides on the marker, so a tool call without a full marker names no agent.
	it.each([
		['no thread', { ...agentCtx, persistence: undefined }],
		['no runId', { ...agentCtx, runId: undefined }],
		['no toolCallId', { ...agentCtx, toolCallId: undefined }],
	])('writes no attribution when there is %s', async (_label, ctx) => {
		const executionData = await runToolWith(
			{ agentId: 'agent-1', agentServiceAccountId: 'sa-1' },
			ctx,
		);

		expect(executionData?.parentAgentRun).toBeUndefined();
	});
});

describe('workflow tool → binary output', () => {
	const binaryItem = {
		json: { revisedPrompt: 'a cat' },
		binary: { data: { id: 'filesystem-v2:x', data: 'filesystem-v2', mimeType: 'image/png' } },
	};
	const file = { fileId: 'aid-1', fileName: 'data.png', mimeType: 'image/png', sizeBytes: 3 };

	async function runTool(ctx: object, skippedFiles: AgentToolSkippedFile[] = []) {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: { resultData: { runData: { OpenAI: [{ data: { main: [[binaryItem]] } }] } } },
			}),
		} as unknown as ExecutionPersistence);
		const bridge = mock<AgentFileBridge>();
		bridge.adoptFromItems.mockResolvedValue({
			items: [{ json: { revisedPrompt: 'a cat' }, binary: { data: 'aid-1' } }],
			files: [file],
			skippedFiles,
		});
		Container.set(AgentFileBridge, bridge);

		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const tool = await resolveWorkflowTool(
			{ type: 'workflow', workflow: 'Lookup workflow' },
			buildContext(vi.fn().mockResolvedValue('exec-1'), { workflowLoader, agentId: 'agent-1' }),
		);
		const output = await tool.handler?.({}, ctx as never);
		return { output, bridge, tool };
	}

	afterEach(() => {
		Container.reset();
	});

	it('adopts binary output as agent files and lists them as metadata', async () => {
		const { output, bridge, tool } = await runTool({
			persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' },
		});

		expect(bridge.adoptFromItems).toHaveBeenCalledWith(
			[binaryItem],
			expect.objectContaining({
				agentId: 'agent-1',
				projectId: 'p1',
				threadId: 't-1',
				resourceId: 'draft-chat:user-1',
				workflowId: workflow.id,
			}),
			expect.any(Map),
			expect.any(Set),
		);
		expect(output).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { OpenAI: [{ revisedPrompt: 'a cat', binary: { data: 'aid-1' } }] },
			files: [file],
		});
		// The model sees the same JSON, with no file parts.
		expect(tool.toModelOutput).toBeUndefined();
	});

	it('lists the files that are too large to store', async () => {
		const skipped = { fileName: 'big.mp4', reason: 'larger than 50 MB' };
		const { output } = await runTool(
			{ persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' } },
			[skipped],
		);

		expect(output).toMatchObject({ files: [file], skippedFiles: [skipped] });
	});

	it('drops the binary when the run has no thread', async () => {
		const { output, bridge } = await runTool({});

		expect(bridge.adoptFromItems).not.toHaveBeenCalled();
		expect(output).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { OpenAI: [{ revisedPrompt: 'a cat' }] },
		});
	});
});

describe('workflow tool → background job handoff', () => {
	const waitWorkflow = {
		id: 'wf-1',
		name: 'Approval workflow',
		nodes: [triggerNode],
		connections: {},
	} as unknown as WorkflowEntity;

	const parkedRun = (waitTill = WAIT_INDEFINITELY): IRun => ({
		mode: 'integrated',
		status: 'waiting',
		finished: false,
		startedAt: new Date(),
		storedAt: 'db',
		waitTill,
		data: createRunExecutionData({
			resultData: { runData: {} },
			waitTill,
		}),
	});

	const settledInDb = () => ({
		status: 'success',
		data: createRunExecutionData({
			resultData: {
				runData: {
					Result: [
						{
							data: { main: [[{ json: { approved: true } }]] },
							executionIndex: 0,
							startTime: 0,
							executionTime: 1,
							source: [],
						},
					],
				},
			},
		}),
	});

	const parkedActiveExecutions = (waitTill = WAIT_INDEFINITELY) =>
		({
			has: vi.fn().mockReturnValue(true),
			getPostExecutePromise: vi.fn().mockResolvedValue(parkedRun(waitTill)),
		}) as unknown as ActiveExecutions;

	function setPersistence(...results: unknown[]) {
		const findSingleExecution = vi.fn();
		for (const result of results) findSingleExecution.mockResolvedValueOnce(result);
		findSingleExecution.mockResolvedValue(results[results.length - 1]);
		Container.set(ExecutionPersistence, {
			findSingleExecution,
		} as unknown as ExecutionPersistence);
		return findSingleExecution;
	}

	function setJobService() {
		const jobService = mock<AgentBackgroundJobService>();
		jobService.registerWorkflowJob.mockResolvedValue({ status: 'started', jobId: 'job-1' });
		jobService.settle.mockResolvedValue(true);
		Container.set(AgentBackgroundJobService, jobService);
		return jobService;
	}

	async function buildBackgroundTool(waitTill = WAIT_INDEFINITELY) {
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(waitWorkflow);
		const tool = await resolveWorkflowTool({ type: 'workflow', workflow: 'Approval workflow' }, {
			...buildContext(vi.fn().mockResolvedValue('exec-1'), {
				workflowLoader,
				activeExecutions: parkedActiveExecutions(waitTill),
				agentId: 'agent-1',
				backgroundTasksEnabled: true,
			}),
			executionMode: 'integrated',
		} as WorkflowToolContext);
		return tool;
	}

	function makeParentCtx(resourceId = 'resource-1') {
		const suspend = vi.fn().mockResolvedValue(undefined);

		return {
			ctx: {
				suspend,
				runId: 'run-1',
				toolCallId: 'call-1',
				persistence: {
					threadId: 'thread-1',
					resourceId,
					hostMetadata: encodeAgentSandboxHostMetadata({
						projectId: 'p1',
						principalHash: parentPrincipalHash,
					}),
				},
			} as never,
			suspend,
		};
	}

	afterEach(() => {
		vi.restoreAllMocks();
		Container.reset();
	});

	it('registers a draft workflow only when it becomes a background task', async () => {
		setPersistence({ status: 'waiting' });
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx('draft-chat:user-1');
		await tool.handler?.({}, ctx);

		expect(jobService.registerWorkflowJob).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				executionId: 'exec-1',
				parentThreadId: 'thread-1',
				parentResourceId: 'draft-chat:user-1',
			}),
		);
		expect(jobService.registerWorkflowJob).toHaveBeenCalledTimes(1);
	});

	it('returns a receipt for a waiting execution instead of polling or suspending', async () => {
		const findSingleExecution = setPersistence({ status: 'waiting' });
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(result).toMatchObject({
			executionId: 'exec-1',
			status: 'running_in_background',
			jobId: 'job-1',
			note: expect.stringContaining('background_jobs with action "check"'),
		});
		expect(jobService.registerWorkflowJob).toHaveBeenCalledWith({
			id: expect.any(String),
			parentAgentId: 'agent-1',
			parentThreadId: 'thread-1',
			parentResourceId: 'resource-1',
			parentPrincipalHash,
			title: 'Approval workflow',
			workflowId: 'wf-1',
			executionId: 'exec-1',
		});
		expect(suspend).not.toHaveBeenCalled();
		// One recheck read; the inline wait polling stays off.
		expect(findSingleExecution).toHaveBeenCalledTimes(1);
	});

	it('stops the workflow when the foreground run is aborted during registration', async () => {
		setPersistence({ status: 'canceled' });
		const jobService = setJobService();
		const controller = new AbortController();
		const registering = createDeferredPromise<undefined>();
		const registered = createDeferredPromise<{ status: 'started'; jobId: string }>();
		jobService.registerWorkflowJob.mockImplementation(async () => {
			registering.resolve(undefined);
			return await registered.promise;
		});
		const stop = vi.fn().mockResolvedValue(undefined);
		Container.set(ExecutionService, mock<ExecutionService>({ stop }));
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();
		const pending = tool.handler?.({}, {
			...(ctx as object),
			abortSignal: controller.signal,
		} as never);
		await registering.promise;

		controller.abort(new Error('Response stopped'));
		await expect(pending).rejects.toThrow('Response stopped');
		expect(stop).toHaveBeenCalledExactlyOnceWith('exec-1', ['wf-1']);

		registered.resolve({ status: 'started', jobId: 'job-1' });
		await vi.dynamicImportSettled();
		expect(suspend).not.toHaveBeenCalled();
	});

	it('polls a wait due soon to completion instead of backgrounding it', async () => {
		setPersistence(settledInDb());
		const jobService = setJobService();
		const tool = await buildBackgroundTool(new Date(Date.now() + 30_000));
		const { ctx, suspend } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(jobService.registerWorkflowJob).not.toHaveBeenCalled();
		expect(suspend).not.toHaveBeenCalled();
		expect(result).toEqual({
			executionId: 'exec-1',
			status: 'success',
			data: { Result: [{ approved: true }] },
		});
	});

	it('settles inline and returns the real result when the workflow finished during registration', async () => {
		setPersistence(settledInDb());
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(jobService.settle).toHaveBeenCalledWith('job-1', {
			status: 'completed',
			result: '{"Result":[{"approved":true}]}',
			error: null,
			files: null,
			skippedFiles: null,
		});
		expect(jobService.markMailConsumed).toHaveBeenCalledWith('thread-1', ['job-1']);
		expect(result).toMatchObject({
			status: 'success',
			jobId: 'job-1',
			data: { Result: [{ approved: true }] },
		});
		expect(suspend).not.toHaveBeenCalled();
	});

	it('keeps the input files when the workflow finished during registration', async () => {
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const settled = settledInDb();
		settled.data.resultData.runData.Result[0].data = { main: [[{ json: {}, binary }]] };
		setPersistence(settled);
		setJobService();
		const inputFile = { fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 };
		const bridge = mock<AgentFileBridge>();
		bridge.toBinary.mockResolvedValue({ binary, stored: new Map([['fs:x', inputFile]]) });
		bridge.adoptFromItems.mockResolvedValue({ items: [], files: [], skippedFiles: [] });
		Container.set(AgentFileBridge, bridge);
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx();

		const result = await tool.handler?.({ files: { data: 'aid-1' } }, ctx);

		expect(result).toMatchObject({ status: 'success', jobId: 'job-1' });
		const stored = bridge.adoptFromItems.mock.calls[0][2];
		expect(stored?.get('fs:x')).toEqual(inputFile);
	});

	it('returns the inline result when marking it as delivered fails', async () => {
		setPersistence(settledInDb());
		const jobService = setJobService();
		jobService.markMailConsumed.mockRejectedValue(new Error('database unavailable'));
		const logger = mock<Logger>();
		Container.set(Logger, logger);
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(result).toMatchObject({ status: 'success', jobId: 'job-1' });
		expect(suspend).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalled();
	});

	it('marks the inline result as delivered even if the settle hook settled the job first', async () => {
		setPersistence(settledInDb());
		const jobService = setJobService();
		jobService.settle.mockResolvedValue(false);
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(result).toMatchObject({ status: 'success', jobId: 'job-1' });
		expect(jobService.markMailConsumed).toHaveBeenCalledWith('thread-1', ['job-1']);
	});

	it('settles a failed inline finish with its error and no result', async () => {
		const failed = settledInDb();
		failed.status = 'error';
		failed.data.resultData.error = { message: 'boom' } as never;
		setPersistence(failed);
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx();

		await tool.handler?.({}, ctx);

		expect(jobService.settle).toHaveBeenCalledWith('job-1', {
			status: 'failed',
			result: null,
			error: 'boom',
			files: null,
			skippedFiles: null,
		});
	});

	it.each([
		[
			'the host scope belongs to another project',
			{
				hostMetadata: encodeAgentSandboxHostMetadata({
					projectId: 'p-other',
					principalHash: parentPrincipalHash,
				}),
			},
		],
		['the thread carries no host metadata', { hostMetadata: undefined }],
		['the thread has no memory resource', { resourceId: undefined }],
		['the session belongs to a task run', { resourceId: 'task:task-1' }],
	])('falls back to suspending when %s', async (_name, persistenceOverrides) => {
		setPersistence({
			status: 'waiting',
			data: createRunExecutionData({ resultData: { runData: {} } }),
		});
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();
		const persistence = {
			...(ctx as { persistence: object }).persistence,
			...persistenceOverrides,
		};

		await tool.handler?.({}, { ...(ctx as object), persistence } as never);

		expect(jobService.registerWorkflowJob).not.toHaveBeenCalled();
		expect(suspend).toHaveBeenCalledTimes(1);
	});

	it('falls back to suspending when the run has no parent identity', async () => {
		setPersistence({
			status: 'waiting',
			data: createRunExecutionData({ resultData: { runData: {} } }),
		});
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		// No persistence/runId/toolCallId — a job row would be unreachable.
		const suspend = vi.fn().mockResolvedValue(undefined);

		await tool.handler?.({}, { suspend } as never);

		expect(jobService.registerWorkflowJob).not.toHaveBeenCalled();
		expect(suspend).toHaveBeenCalledTimes(1);
	});

	it('falls back to the legacy wait handling when registration fails, instead of erroring', async () => {
		setPersistence({ status: 'waiting' });
		const jobService = setJobService();
		jobService.registerWorkflowJob.mockRejectedValue(new Error('db down'));
		const logger = mock<Logger>();
		Container.set(Logger, logger);
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();

		// The execution is already running: a registration failure must reach the
		// suspend path, never the model as a tool error it would answer by retrying.
		await tool.handler?.({}, ctx);

		expect(suspend).toHaveBeenCalledTimes(1);
		expect(logger.error).toHaveBeenCalled();
	});

	it('settles the job as outcome-unknown when the finished execution was not retained', async () => {
		setPersistence(undefined);
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx, suspend } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(jobService.settle).toHaveBeenCalledWith('job-1', {
			status: 'failed',
			error: expect.stringContaining('outcome is unknown'),
		});
		expect(jobService.markMailConsumed).toHaveBeenCalledWith('thread-1', ['job-1']);
		expect(result).toMatchObject({
			executionId: 'exec-1',
			status: 'unknown',
			jobId: 'job-1',
			note: expect.stringContaining('Do not run the workflow again'),
		});
		expect(suspend).not.toHaveBeenCalled();
	});

	it('settles as outcome-unknown when the execution is pruned between the status and data reads', async () => {
		setPersistence({ status: 'success' }, undefined);
		const jobService = setJobService();
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(jobService.settle).toHaveBeenCalledWith('job-1', {
			status: 'failed',
			error: expect.stringContaining('outcome is unknown'),
		});
		expect(result).toMatchObject({ status: 'unknown', jobId: 'job-1' });
	});

	it('points at the background jobs check when the settle hook already recorded the outcome', async () => {
		setPersistence(undefined);
		const jobService = setJobService();
		jobService.settle.mockResolvedValue(false);
		const tool = await buildBackgroundTool();
		const { ctx } = makeParentCtx();

		const result = await tool.handler?.({}, ctx);

		expect(result).toMatchObject({
			status: 'unknown',
			jobId: 'job-1',
			note: expect.stringContaining('background_jobs with action "check"'),
		});
		// The settle hook recorded the actual outcome. Leave it pending for delivery.
		expect(jobService.markMailConsumed).not.toHaveBeenCalled();
	});
});

describe('workflow tool → file input', () => {
	afterEach(() => {
		Container.reset();
	});

	it('passes file IDs to the trigger item as binary', async () => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: { resultData: { runData: {} } },
			}),
		} as unknown as ExecutionPersistence);
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const bridge = mock<AgentFileBridge>();
		bridge.toBinary.mockResolvedValue({ binary, stored: new Map() });
		Container.set(AgentFileBridge, bridge);
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool(
			{ type: 'workflow', workflow: 'Lookup workflow' },
			buildContext(run, { workflowLoader }),
		);

		await tool.handler?.({ files: { data: 'aid-1' } }, {
			persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' },
		} as never);

		expect(bridge.toBinary).toHaveBeenCalledWith(
			{ data: 'aid-1' },
			{ projectId: 'p1', threadId: 't-1' },
		);
		const runData = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		const { pinData } = runData;
		const [triggerItems] = Object.values(pinData ?? {});
		expect(triggerItems[0].binary).toEqual(binary);
		expect(triggerItems[0].json).not.toHaveProperty('files');
		expect(runData.binaryDataAccess).toEqual(['fs:x']);
		expect(runData.executionData?.binaryDataAccess).toEqual(['fs:x']);
	});

	it('passes the input files to adoptFromItems, so an unchanged file keeps its ID', async () => {
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const inputFile = { fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 };
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: { resultData: { runData: { Edit: [{ data: { main: [[{ json: {}, binary }]] } }] } } },
			}),
		} as unknown as ExecutionPersistence);
		const bridge = mock<AgentFileBridge>();
		bridge.toBinary.mockResolvedValue({ binary, stored: new Map([['fs:x', inputFile]]) });
		bridge.adoptFromItems.mockResolvedValue({
			items: [{ json: {}, binary: { data: 'aid-1' } }],
			files: [],
			skippedFiles: [],
		});
		Container.set(AgentFileBridge, bridge);
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const tool = await resolveWorkflowTool(
			{ type: 'workflow', workflow: 'Lookup workflow' },
			buildContext(vi.fn().mockResolvedValue('exec-1'), { workflowLoader }),
		);

		const output = await tool.handler?.({ files: { data: 'aid-1' } }, {
			persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' },
		} as never);

		const stored = bridge.adoptFromItems.mock.calls[0][2];
		expect(stored?.get('fs:x')).toEqual(inputFile);
		expect(output).toMatchObject({ data: { Edit: [{ binary: { data: 'aid-1' } }] }, files: [] });
	});

	it('keeps a workflow input named files in the JSON and does not resolve it as files', async () => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: { resultData: { runData: {} } },
			}),
		} as unknown as ExecutionPersistence);
		const bridge = mock<AgentFileBridge>();
		Container.set(AgentFileBridge, bridge);
		const fieldsTrigger = {
			...triggerNode,
			parameters: {
				inputSource: 'workflowInputs',
				workflowInputs: { values: [{ name: 'files', type: 'string' }] },
			},
		};
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue({
			...workflow,
			nodes: [fieldsTrigger],
		} as unknown as WorkflowEntity);
		const run = vi.fn().mockResolvedValue('exec-1');
		const tool = await resolveWorkflowTool(
			{ type: 'workflow', workflow: 'Lookup workflow' },
			buildContext(run, { workflowLoader }),
		);

		await tool.handler?.({ files: 'a.txt' }, {
			persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' },
		} as never);

		expect(bridge.toBinary).not.toHaveBeenCalled();
		const { pinData } = run.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		const [triggerItems] = Object.values(pinData ?? {});
		expect(triggerItems[0].json).toEqual({ files: 'a.txt' });
		expect(triggerItems[0].binary).toBeUndefined();
	});

	it('restores the input files on resume, so an unchanged file keeps its ID', async () => {
		const binary = { data: { id: 'fs:x', data: 'fs', mimeType: 'image/png' } };
		const inputFile = { fileId: 'aid-1', fileName: 'cat.png', mimeType: 'image/png', sizeBytes: 3 };
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi.fn().mockResolvedValue({
				status: 'success',
				data: { resultData: { runData: { Edit: [{ data: { main: [[{ json: {}, binary }]] } }] } } },
			}),
		} as unknown as ExecutionPersistence);
		const bridge = mock<AgentFileBridge>();
		bridge.adoptFromItems.mockResolvedValue({
			items: [{ json: {}, binary: { data: 'aid-1' } }],
			files: [],
			skippedFiles: [],
		});
		Container.set(AgentFileBridge, bridge);
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn();
		const tool = await resolveWorkflowTool(
			{ type: 'workflow', workflow: 'Lookup workflow' },
			buildContext(run, { workflowLoader }),
		);

		const output = await tool.handler?.({}, {
			persistence: { threadId: 't-1', resourceId: 'draft-chat:user-1' },
			continuation: { executionId: 'exec-1', inputFiles: { 'fs:x': inputFile } },
		} as never);

		expect(run).not.toHaveBeenCalled();
		expect(bridge.toBinary).not.toHaveBeenCalled();
		const stored = bridge.adoptFromItems.mock.calls[0][2];
		expect(stored?.get('fs:x')).toEqual(inputFile);
		expect(output).toMatchObject({ data: { Edit: [{ binary: { data: 'aid-1' } }] } });
	});
});

describe('workflow tool → workflow that a skill mentions', () => {
	beforeEach(() => {
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
	});

	afterEach(() => {
		Container.reset();
	});

	it('builds a tool that runs the workflow of a link in the skill body', async () => {
		const { config } = withSkillWorkflowTools(
			{
				name: 'Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Be helpful',
				skills: [{ type: 'skill', id: 'skill-1' }],
			},
			{
				'skill-1': {
					name: 'Lookup',
					description: 'Looks up a customer',
					instructions: 'Call [Lookup workflow](n8n://workflow/wf-1) first.',
				},
			},
		);
		const [descriptor] = config.tools ?? [];
		if (descriptor?.type !== 'workflow') throw new Error('Expected a workflow tool');
		const workflowLoader = mock<CallableWorkflowLoader>();
		workflowLoader.loadWorkflow.mockResolvedValue(workflow);
		const run = vi.fn().mockResolvedValue('exec-1');

		const tool = await resolveWorkflowTool(
			descriptor,
			buildContext(run, { workflowLoader, projectId: 'project-1' }),
		);
		await tool.handler?.({}, {} as never);

		expect(tool.name).toBe('workflow_wf-1');
		expect(tool.description).toContain('Workflow ID: wf-1.');
		expect(workflowLoader.loadWorkflow).toHaveBeenCalledWith(
			'project-1',
			{ workflowId: 'wf-1', workflowName: 'Lookup workflow' },
			{ usePublishedVersion: false },
		);
		expect(run).toHaveBeenCalledTimes(1);
	});
});

describe('executeWorkflow → engine v2 workflows', () => {
	const v2Workflow = { ...workflow, settings: { engineType: 'v2' } } as unknown as WorkflowEntity;
	const v2Id = 'v2:00000000-0000-4000-8000-000000000001';

	const setup = (outcome: EngineV2RunOutcome, execution: unknown) => {
		const runAndWait = vi.fn().mockResolvedValue({ executionId: v2Id, outcome });
		const findOne = vi.fn().mockResolvedValue(execution);
		const cancelExecution = vi.fn().mockResolvedValue({ cancelled: true });
		Container.set(EngineV2Dispatcher, {
			routesToEngineV2: (data: IWorkflowExecutionDataProcess) => data.executionMode === 'manual',
		} as EngineV2Dispatcher);
		Container.set(EngineV2RunAwaiter, { runAndWait } as unknown as EngineV2RunAwaiter);
		Container.set(EngineV2ExecutionReader, { findOne } as unknown as EngineV2ExecutionReader);
		Container.set(EngineDataPlaneProxyService, {
			cancelExecution,
		} as unknown as EngineDataPlaneProxyService);
		return { runAndWait, findOne, cancelExecution };
	};

	afterEach(() => {
		Container.reset();
	});

	it('starts from the trigger, not at a pinned node, and reads the v2 result', async () => {
		const { runAndWait, findOne } = setup(
			{ kind: 'finished', status: 'success' },
			{
				status: 'success',
				data: {
					resultData: { runData: { Set: [{ data: { main: [[{ json: { ok: true } }]] } }] } },
				},
			},
		);
		const run = vi.fn();

		const result = await executeWorkflow(v2Workflow, triggerNode, { value: 1 }, buildContext(run));

		expect(run).not.toHaveBeenCalled();
		const runData = runAndWait.mock.calls[0][0] as IWorkflowExecutionDataProcess;
		expect(runData.startNodes).toBeUndefined();
		expect(runData.triggerToStartFrom?.name).toBe(triggerNode.name);
		expect(runData.pinData).toBeUndefined();
		expect(runData.triggerToStartFrom?.data?.data?.main).toEqual([[{ json: { value: 1 } }]]);
		expect(findOne).toHaveBeenCalledWith(v2Id, ['wf-1']);
		expect(result).toMatchObject({ executionId: v2Id, status: 'success' });
		expect(result.data).toBeDefined();
	});

	it('surfaces the error of a failed v2 run to the agent', async () => {
		setup(
			{ kind: 'finished', status: 'error' },
			{ status: 'error', data: { resultData: { runData: {}, error: { message: 'HTTP 500' } } } },
		);

		const result = await executeWorkflow(v2Workflow, triggerNode, {}, buildContext(vi.fn()));

		expect(result).toMatchObject({ executionId: v2Id, status: 'error', error: 'HTTP 500' });
	});

	it('stops a v2 run that pauses and tells the agent it is unsupported', async () => {
		const { cancelExecution } = setup({ kind: 'paused' }, { status: 'waiting' });

		await expect(
			executeWorkflow(v2Workflow, triggerNode, {}, buildContext(vi.fn())),
		).rejects.toThrow(
			"This workflow paused at a Wait node. Workflows that wait aren't supported as agent tools on engine v2 yet.",
		);
		expect(cancelExecution).toHaveBeenCalledWith(v2Id);
	});

	it('does not hang on a cancel that never resolves, and still reports the timeout', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const { cancelExecution } = setup({ kind: 'timeout' }, { status: 'running' });
			cancelExecution.mockReturnValue(new Promise(() => {}));
			const logger = mock<Logger>();
			Container.set(Logger, logger);

			let settled = false;
			const pending = executeWorkflow(v2Workflow, triggerNode, {}, buildContext(vi.fn()));
			void pending.finally(() => {
				settled = true;
			});
			for (let i = 0; i < 20 && !settled; i++) await vi.advanceTimersByTimeAsync(5_000);

			expect(settled).toBe(true);
			await expect(pending).resolves.toMatchObject({ status: 'error' });
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to cancel an engine v2 workflow tool run',
				expect.objectContaining({ executionId: v2Id }),
			);
		} finally {
			vi.useRealTimers();
		}
	});

	describe('refuses a workflow with a waiting node before it starts', () => {
		const waitingNode = (overrides: Partial<INode>): INode => ({
			id: 'wait-1',
			name: 'Waiter',
			type: 'n8n-nodes-base.slack',
			typeVersion: 1,
			position: [200, 0],
			parameters: {},
			...overrides,
		});
		/** The trigger runs into `node`, so the run reaches it. */
		const withNode = (node: INode) =>
			({
				...v2Workflow,
				nodes: [triggerNode, node],
				connections: {
					[triggerNode.name]: { main: [[{ node: node.name, type: 'main', index: 0 }]] },
				},
			}) as unknown as WorkflowEntity;
		const refusal = "Waiting workflows on engine v2 aren't supported as agent tools yet";

		// The channel review of the human-review path sends a message and waits for a reply.
		// The decision workflow of that path and the guardrail approval wait on a form or webhook.
		it.each([
			['a send-and-wait operation (channel review)', { parameters: { operation: 'sendAndWait' } }],
			['a dispatch-and-wait operation', { parameters: { operation: 'dispatchAndWait' } }],
			['a Form node (decision workflow)', { type: 'n8n-nodes-base.form' }],
			[
				'a Wait node that resumes on a webhook',
				{ type: 'n8n-nodes-base.wait', parameters: { resume: 'webhook' } },
			],
		])('human review: %s', async (_label, node) => {
			const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);

			await expect(
				executeWorkflow(
					withNode(waitingNode(node)),
					triggerNode,
					{},
					{
						...buildContext(vi.fn()),
						abortSignal: new AbortController().signal,
						agentRun: { agentId: 'a1', threadId: 't1', runId: 'r1', toolCallId: 'c1' } as never,
					},
				),
			).rejects.toThrow(refusal);
			expect(runAndWait).not.toHaveBeenCalled();
		});

		it('guardrail approval: nothing starts, so nothing is sent', async () => {
			const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);

			await expect(
				executeWorkflow(
					withNode(waitingNode({ type: 'n8n-nodes-base.form' })),
					triggerNode,
					{},
					buildContext(vi.fn()),
				),
			).rejects.toThrow(refusal);
			expect(runAndWait).not.toHaveBeenCalled();
		});

		it('runs a workflow whose waiting node is on a path the trigger does not reach', async () => {
			const { runAndWait } = setup(
				{ kind: 'finished', status: 'success' },
				{ status: 'success', data: { resultData: { runData: {} } } },
			);
			const formTrigger = waitingNode({ name: 'Form Trigger', type: 'n8n-nodes-base.formTrigger' });
			const form = waitingNode({ name: 'Form', type: 'n8n-nodes-base.form' });
			const other = waitingNode({ name: 'Set', type: 'n8n-nodes-base.set' });
			const target = {
				...v2Workflow,
				nodes: [triggerNode, other, formTrigger, form],
				connections: {
					[triggerNode.name]: { main: [[{ node: other.name, type: 'main', index: 0 }]] },
					[formTrigger.name]: { main: [[{ node: form.name, type: 'main', index: 0 }]] },
				},
			} as unknown as WorkflowEntity;

			await executeWorkflow(target, triggerNode, {}, buildContext(vi.fn()));

			expect(runAndWait).toHaveBeenCalledOnce();
		});

		it('refuses a send-and-wait tool attached to a reachable AI Agent', async () => {
			const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);
			const agent = waitingNode({ name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent' });
			const tool = waitingNode({
				name: 'Slack Tool',
				type: 'n8n-nodes-base.slackTool',
				parameters: { operation: 'sendAndWait' },
			});
			const target = {
				...v2Workflow,
				nodes: [triggerNode, agent, tool],
				connections: {
					[triggerNode.name]: { main: [[{ node: agent.name, type: 'main', index: 0 }]] },
					[tool.name]: { ai_tool: [[{ node: agent.name, type: 'ai_tool', index: 0 }]] },
				},
			} as unknown as WorkflowEntity;

			await expect(executeWorkflow(target, triggerNode, {}, buildContext(vi.fn()))).rejects.toThrow(
				refusal,
			);
			expect(runAndWait).not.toHaveBeenCalled();
		});

		it('runs a workflow whose disabled AI Agent has a send-and-wait tool', async () => {
			const { runAndWait } = setup(
				{ kind: 'finished', status: 'success' },
				{ status: 'success', data: { resultData: { runData: {} } } },
			);
			const agent = waitingNode({
				name: 'AI Agent',
				type: '@n8n/n8n-nodes-langchain.agent',
				disabled: true,
			});
			const tool = waitingNode({
				name: 'Slack Tool',
				type: 'n8n-nodes-base.slackTool',
				parameters: { operation: 'sendAndWait' },
			});
			const target = {
				...v2Workflow,
				nodes: [triggerNode, agent, tool],
				connections: {
					[triggerNode.name]: { main: [[{ node: agent.name, type: 'main', index: 0 }]] },
					[tool.name]: { ai_tool: [[{ node: agent.name, type: 'ai_tool', index: 0 }]] },
				},
			} as unknown as WorkflowEntity;

			await executeWorkflow(target, triggerNode, {}, buildContext(vi.fn()));

			expect(runAndWait).toHaveBeenCalledOnce();
		});

		it('runs a workflow whose AI Agent with a waiting tool is on an unreachable branch', async () => {
			const { runAndWait } = setup(
				{ kind: 'finished', status: 'success' },
				{ status: 'success', data: { resultData: { runData: {} } } },
			);
			const set = waitingNode({ name: 'Set', type: 'n8n-nodes-base.set' });
			const agent = waitingNode({ name: 'AI Agent', type: '@n8n/n8n-nodes-langchain.agent' });
			const tool = waitingNode({
				name: 'Slack Tool',
				type: 'n8n-nodes-base.slackTool',
				parameters: { operation: 'sendAndWait' },
			});
			const target = {
				...v2Workflow,
				nodes: [triggerNode, set, agent, tool],
				connections: {
					[triggerNode.name]: { main: [[{ node: set.name, type: 'main', index: 0 }]] },
					[tool.name]: { ai_tool: [[{ node: agent.name, type: 'ai_tool', index: 0 }]] },
				},
			} as unknown as WorkflowEntity;

			await executeWorkflow(target, triggerNode, {}, buildContext(vi.fn()));

			expect(runAndWait).toHaveBeenCalledOnce();
		});

		it('refuses a waiting node several steps downstream of the trigger', async () => {
			const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);
			const first = waitingNode({ name: 'Set', type: 'n8n-nodes-base.set' });
			const form = waitingNode({ name: 'Form', type: 'n8n-nodes-base.form' });
			const target = {
				...v2Workflow,
				nodes: [triggerNode, first, form],
				connections: {
					[triggerNode.name]: { main: [[{ node: first.name, type: 'main', index: 0 }]] },
					[first.name]: { main: [[{ node: form.name, type: 'main', index: 0 }]] },
				},
			} as unknown as WorkflowEntity;

			await expect(executeWorkflow(target, triggerNode, {}, buildContext(vi.fn()))).rejects.toThrow(
				refusal,
			);
			expect(runAndWait).not.toHaveBeenCalled();
		});

		it.each([
			['a disabled waiting node', { type: 'n8n-nodes-base.form', disabled: true }],
			[
				'a Wait node on a time interval',
				{ type: 'n8n-nodes-base.wait', parameters: { resume: 'timeInterval' } },
			],
		])('still runs a workflow with %s', async (_label, node) => {
			const { runAndWait } = setup(
				{ kind: 'finished', status: 'success' },
				{ status: 'success', data: { resultData: { runData: {} } } },
			);

			await executeWorkflow(withNode(waitingNode(node)), triggerNode, {}, buildContext(vi.fn()));

			expect(runAndWait).toHaveBeenCalledOnce();
		});
	});

	it('propagates a start failure from the v2 run', async () => {
		const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);
		runAndWait.mockRejectedValue(new Error('Engine v2 is not available'));

		await expect(
			executeWorkflow(v2Workflow, triggerNode, {}, buildContext(vi.fn())),
		).rejects.toThrow('Engine v2 is not available');
	});

	it('cancels a run that is still going at the timeout', async () => {
		const { cancelExecution } = setup({ kind: 'timeout' }, { status: 'running' });

		const result = await executeWorkflow(v2Workflow, triggerNode, {}, buildContext(vi.fn()));

		expect(cancelExecution).toHaveBeenCalledWith(v2Id);
		expect(result.status).toBe('error');
		expect(result.error).toContain('timed out');
	});

	it('cancels the run and rethrows the reason when aborted', async () => {
		const { runAndWait, cancelExecution } = setup({ kind: 'aborted' }, undefined);
		const controller = new AbortController();
		const reason = new Error('Response stopped');
		runAndWait.mockImplementation(async () => {
			controller.abort(reason);
			return { executionId: v2Id, outcome: { kind: 'aborted' } };
		});

		await expect(
			executeWorkflow(
				v2Workflow,
				triggerNode,
				{},
				{
					...buildContext(vi.fn()),
					abortSignal: controller.signal,
				},
			),
		).rejects.toBe(reason);
		expect(cancelExecution).toHaveBeenCalledWith(v2Id);
	});

	it('keeps integrated runs on the v1 path', async () => {
		const { runAndWait } = setup({ kind: 'finished', status: 'success' }, undefined);
		Container.set(ExecutionPersistence, {
			findSingleExecution: vi
				.fn()
				.mockResolvedValue({ status: 'success', data: { resultData: { runData: {} } } }),
		} as unknown as ExecutionPersistence);
		const run = vi.fn().mockResolvedValue('exec-1');

		await executeWorkflow(
			v2Workflow,
			triggerNode,
			{},
			{
				...buildContext(run),
				executionMode: 'integrated',
			},
		);

		expect(runAndWait).not.toHaveBeenCalled();
		expect(run).toHaveBeenCalledTimes(1);
	});
});
