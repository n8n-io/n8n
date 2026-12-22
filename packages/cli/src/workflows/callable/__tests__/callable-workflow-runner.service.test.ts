import { SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS } from '@n8n/api-types';
import type { InstanceWriteAccessService } from '@n8n/backend-services';
import type { GlobalConfig, WorkflowsConfig } from '@n8n/config';
import {
	type IExecutionResponse,
	type Project,
	type SharedWorkflow,
	WorkflowEntity,
} from '@n8n/db';
import { createDeferredPromise, type IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type {
	IExecuteResponsePromiseData,
	INode,
	IRun,
	IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import type { BinaryDataService } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import type { BinaryDataAccessService } from '@/binary-data/binary-data-access.service';
import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { WebhookResponseRelay } from '@/scaling/webhook-response-relay';
import { EXECUTION_ENDED_WITHOUT_RESPONSE } from '@/webhooks/constants';
import type { WorkflowRunner } from '@/workflow-runner';

import type { CallableWorkflowLoader } from '../callable-workflow-loader.service';
import {
	CallableWorkflowRunner,
	type CallableWorkflowStartedRun,
} from '../callable-workflow-runner.service';
import { CallableWorkflowUnavailableError } from '../callable-workflow-unavailable.error';

const PROJECT_ID = 'project-1';
const WORKFLOW_ID = 'workflow-1';

const trigger: INode = {
	id: 'trigger',
	name: 'Start',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: {
		inputSource: 'workflowInputs',
		workflowInputs: {
			values: [
				{ name: 'email', type: 'string' },
				{ name: 'count', type: 'number' },
			],
		},
	},
};
const setNode: INode = {
	id: 'set',
	name: 'Set',
	type: 'n8n-nodes-base.set',
	typeVersion: 3,
	position: [200, 0],
	parameters: {},
};

function sharedWith(...shares: Array<Pick<SharedWorkflow, 'projectId' | 'role'>>) {
	return shares.map((share) => mock<SharedWorkflow>(share));
}

/** A real entity, because a deep mock answers every unset node field, such as `disabled`. */
function makeWorkflow(overrides: Partial<WorkflowEntity> = {}) {
	return Object.assign(new WorkflowEntity(), {
		id: WORKFLOW_ID,
		name: 'Get pipeline summary',
		description: 'Returns the open deals.',
		nodes: [trigger, setNode],
		connections: { Start: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
		settings: {},
		shared: sharedWith({ projectId: PROJECT_ID, role: 'workflow:owner' }),
		...overrides,
	});
}

const policyDenial = () =>
	new SubworkflowPolicyDenialError({
		subworkflowId: WORKFLOW_ID,
		subworkflowProject: mock<Project>({ type: 'team' }),
		hasReadAccess: false,
		instanceUrl: 'http://localhost:5678',
		callerType: 'agent',
	});

function completedRun(overrides: Partial<IRun> & { error?: string; lastNode?: string } = {}) {
	const { error, lastNode, ...run } = overrides;
	return mock<IRun>({
		status: 'success',
		data: {
			resultData: {
				runData: {
					Start: [{ data: { main: [[{ json: { email: 'a@b.c' } }]] } }],
					Set: [{ data: { main: [[{ json: { deals: 3 } }, { json: { deals: 4 } }]] } }],
				},
				lastNodeExecuted: lastNode ?? 'Set',
				...(error ? { error: { message: error } } : {}),
			},
		},
		...run,
	});
}

/** The execution row of a finished run, as the persistence layer returns it. */
function storedExecution() {
	const { status, data } = completedRun();
	return mock<IExecutionResponse>({ status, data });
}

/** Starts an execution that stays active until the test settles `done`. */
function startExecution(ctx: ReturnType<typeof setup>, executionId = 'exec-1') {
	const done = createDeferredPromise<IRun | undefined>();
	ctx.workflowRunner.run.mockResolvedValueOnce(executionId);
	ctx.activeExecutions.has.mockImplementation((id) => id === executionId);
	ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
		id === executionId ? await done.promise : undefined,
	);
	return done;
}

const WAIT = { waitMs: 60_000 };

function setup({ maxRuns = 20, timezone = 'America/New_York' } = {}) {
	const loader = mock<CallableWorkflowLoader>();
	const policyChecker = mock<SubworkflowPolicyChecker>();
	policyChecker.isCallableByProject.mockReturnValue(true);
	const workflowRunner = mock<WorkflowRunner>();
	const activeExecutions = mock<ActiveExecutions>();
	activeExecutions.has.mockReturnValue(false);
	const executionPersistence = mock<ExecutionPersistence>();
	const webhookResponseRelay = mock<WebhookResponseRelay>();
	webhookResponseRelay.restoreOffloadedBody.mockImplementation(async (response) => response);
	const binaryDataService = mock<BinaryDataService>();
	const binaryDataAccessService = mock<BinaryDataAccessService>();
	binaryDataAccessService.assertIsAllowed.mockResolvedValue(undefined);
	const instanceWriteAccess = mock<InstanceWriteAccessService>();
	instanceWriteAccess.isReadOnly.mockReturnValue(false);
	const runner = new CallableWorkflowRunner(
		loader,
		policyChecker,
		workflowRunner,
		activeExecutions,
		executionPersistence,
		mock<WorkflowsConfig>({ callableMaxConcurrentRuns: maxRuns }),
		mock<GlobalConfig>({ generic: { timezone } }),
		webhookResponseRelay,
		binaryDataService,
		binaryDataAccessService,
		instanceWriteAccess,
	);
	return {
		runner,
		instanceWriteAccess,
		loader,
		policyChecker,
		workflowRunner,
		activeExecutions,
		executionPersistence,
		webhookResponseRelay,
		binaryDataService,
		binaryDataAccessService,
	};
}

describe('CallableWorkflowRunner', () => {
	describe('check', () => {
		it('refuses a workflow that is not in the project', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(null);

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_found',
			});
			expect(loader.loadWorkflow).toHaveBeenCalledWith(
				PROJECT_ID,
				{ workflowId: WORKFLOW_ID, workflowName: '' },
				{ usePublishedVersion: true },
			);
		});

		it('refuses a workflow that the project can see but does not own', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({
					shared: sharedWith(
						{ projectId: 'project-2', role: 'workflow:owner' },
						{ projectId: PROJECT_ID, role: 'workflow:editor' },
					),
				}),
			);

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_found',
			});
		});

		it('refuses a workflow that is not published', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow());

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_published',
			});
		});

		it('reports no_supported_trigger for an unpublished draft that lacks the trigger', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow({ nodes: [setNode] }));

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'no_supported_trigger',
			});
		});

		it('refuses a workflow that is not published and not owned by the project as not found', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(
					makeWorkflow({ shared: sharedWith({ projectId: 'project-2', role: 'workflow:owner' }) }),
				);

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_found',
			});
		});

		it('refuses a workflow without the trigger "When Executed by Another Workflow"', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(makeWorkflow({ nodes: [setNode] }));

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'no_supported_trigger',
			});
		});

		it('refuses a workflow with a node that cannot run as a tool', async () => {
			const { runner, loader } = setup();
			const form = { ...setNode, name: 'Form', type: 'n8n-nodes-base.form' };
			loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({
					nodes: [trigger, form],
					connections: { Start: { main: [[{ node: 'Form', type: 'main', index: 0 }]] } },
				}),
			);

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'incompatible_nodes',
			});
		});

		it('refuses a workflow whose sub-workflow policy does not allow the project, without the denial log', async () => {
			const { runner, loader, policyChecker } = setup();
			const workflow = makeWorkflow();
			loader.loadWorkflow.mockResolvedValue(workflow);
			policyChecker.isCallableByProject.mockReturnValue(false);

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_callable',
			});
			expect(policyChecker.isCallableByProject).toHaveBeenCalledWith(workflow, PROJECT_ID);
			// Only a run logs "Subworkflow execution denied".
			expect(policyChecker.checkForProject).not.toHaveBeenCalled();
		});

		it('accepts a published workflow of the project with the right trigger', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(makeWorkflow());

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({ callable: true });
		});

		it('passes on an unexpected error of the loader', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockRejectedValue(new Error('database down'));

			await expect(runner.check(PROJECT_ID, WORKFLOW_ID)).rejects.toThrow('database down');
		});
	});

	describe('describe', () => {
		it('describes the name, the description, the inputs, and the node names of the published version', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(makeWorkflow());

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: true,
				trigger: 'executeWorkflow',
				name: 'Get pipeline summary',
				description: 'Returns the open deals.',
				inputSchema: {
					type: 'object',
					properties: {
						email: { type: ['string', 'null'], description: 'email' },
						count: { type: ['number', 'null'], description: 'count' },
					},
					additionalProperties: false,
				},
				nodeNames: ['Start', 'Set'],
			});
		});

		it('describes a workflow that accepts all data as an open object', async () => {
			const { runner, loader } = setup();
			const passthrough = { ...trigger, parameters: { inputSource: 'passthrough' } };
			loader.loadWorkflow.mockResolvedValue(makeWorkflow({ nodes: [passthrough, setNode] }));

			const described = await runner.describe(PROJECT_ID, WORKFLOW_ID);

			expect(described).toMatchObject({
				callable: true,
				inputSchema: { type: 'object', additionalProperties: true },
			});
		});

		it('gives the reason when the workflow cannot be a tool', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(makeWorkflow({ nodes: [setNode] }));

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'no_supported_trigger',
			});
		});

		it('describes the draft of an unpublished workflow when allowDraft is set', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow());

			await expect(
				runner.describe(PROJECT_ID, WORKFLOW_ID, { allowDraft: true }),
			).resolves.toMatchObject({
				callable: true,
				published: false,
				name: 'Get pipeline summary',
				nodeNames: ['Start', 'Set'],
			});
		});

		it('still refuses an unpublished workflow without the trigger even when allowDraft is set', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow({ nodes: [setNode] }));

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID, { allowDraft: true })).resolves.toEqual(
				{
					callable: false,
					reason: 'no_supported_trigger',
				},
			);
		});

		it('refuses a valid unpublished draft without allowDraft', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow());

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID)).resolves.toEqual({
				callable: false,
				reason: 'not_published',
			});
		});

		it('still refuses an unpublished draft with a node that cannot run as a tool when allowDraft is set', async () => {
			const { runner, loader } = setup();
			const form = { ...setNode, name: 'Form', type: 'n8n-nodes-base.form' };
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(
					makeWorkflow({
						nodes: [trigger, form],
						connections: { Start: { main: [[{ node: 'Form', type: 'main', index: 0 }]] } },
					}),
				);

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID, { allowDraft: true })).resolves.toEqual(
				{ callable: false, reason: 'incompatible_nodes' },
			);
		});

		it('still refuses an unpublished draft that the sub-workflow policy denies when allowDraft is set, without the denial log', async () => {
			const { runner, loader, policyChecker } = setup();
			const draft = makeWorkflow();
			loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(draft);
			policyChecker.isCallableByProject.mockReturnValue(false);

			await expect(runner.describe(PROJECT_ID, WORKFLOW_ID, { allowDraft: true })).resolves.toEqual(
				{ callable: false, reason: 'not_callable' },
			);
			expect(policyChecker.isCallableByProject).toHaveBeenCalledWith(draft, PROJECT_ID);
			expect(policyChecker.checkForProject).not.toHaveBeenCalled();
		});
	});

	describe('run', () => {
		it('refuses to run a valid unpublished draft and starts nothing', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow
				.mockRejectedValueOnce(
					new CallableWorkflowUnavailableError('not_published', 'not published'),
				)
				.mockResolvedValueOnce(makeWorkflow());

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toEqual({
				status: 'refused',
				reason: 'not_published',
			});
			expect(ctx.workflowRunner.run).not.toHaveBeenCalled();
		});

		it('gives the reason and starts nothing when the workflow cannot be a tool', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(null);

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toEqual({
				status: 'refused',
				reason: 'not_found',
			});
			expect(ctx.workflowRunner.run).not.toHaveBeenCalled();
		});

		it('refuses a run that the sub-workflow policy denies, through the logged check', async () => {
			const ctx = setup();
			const workflow = makeWorkflow();
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);
			ctx.policyChecker.checkForProject.mockRejectedValue(policyDenial());

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toEqual({
				status: 'refused',
				reason: 'not_callable',
			});
			expect(ctx.policyChecker.checkForProject).toHaveBeenCalledWith(workflow, PROJECT_ID);
			expect(ctx.policyChecker.isCallableByProject).not.toHaveBeenCalled();
			expect(ctx.workflowRunner.run).not.toHaveBeenCalled();
		});

		it.each([
			['a value of the wrong type', { count: 'many' }],
			['a list', [1, 2]],
		])('refuses %s as input and starts nothing', async (_label, input) => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());

			const result = await ctx.runner.run(PROJECT_ID, WORKFLOW_ID, input, WAIT);

			expect(result).toMatchObject({ status: 'invalid_input', message: expect.any(String) });
			expect(ctx.workflowRunner.run).not.toHaveBeenCalled();
		});

		it('runs the published version as the project and returns the items of the last node', async () => {
			const ctx = setup();
			const workflow = makeWorkflow();
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, { email: 'a@b.c' }, WAIT);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				executionId: 'exec-1',
				output: [{ deals: 3 }, { deals: 4 }],
			});
			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.executionMode).toBe('integrated');
			expect(runData.projectId).toBe(PROJECT_ID);
			expect(runData.workflowData.id).toBe(WORKFLOW_ID);
			expect(runData.startNodes).toEqual([{ name: 'Start', sourceData: null }]);
			expect(runData.pinData).toEqual({ Start: [{ json: { email: 'a@b.c' } }] });
		});

		it('runs the saved draft of an unpublished workflow as a manual run of the person with the draft option', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow({ name: 'Draft name' }));
			const done = startExecution(ctx);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ email: 'a@b.c' },
				{
					...WAIT,
					draft: { userId: 'user-1' },
				},
			);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({ status: 'success', executionId: 'exec-1' });
			// The current version, not the published one.
			expect(ctx.loader.loadWorkflow).toHaveBeenCalledExactlyOnceWith(
				PROJECT_ID,
				{ workflowId: WORKFLOW_ID, workflowName: '' },
				{ ctx: undefined },
			);
			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.executionMode).toBe('manual');
			expect(runData.userId).toBe('user-1');
			// Queue mode: the worker reads the person from manualData, and the main needs the full data.
			expect(runData.executionData?.manualData?.userId).toBe('user-1');
			expect(runData.forceFullExecutionData).toBe(true);
			expect(runData.workflowData.name).toBe('Draft name');
			expect(runData.pinData).toEqual({ Start: [{ json: { email: 'a@b.c' } }] });
		});

		it('refuses a draft run on a protected instance', async () => {
			const ctx = setup();
			ctx.instanceWriteAccess.isReadOnly.mockReturnValue(true);
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());

			await expect(
				ctx.runner.run(
					PROJECT_ID,
					WORKFLOW_ID,
					{ email: 'a@b.c' },
					{
						...WAIT,
						draft: { userId: 'user-1' },
					},
				),
			).rejects.toThrow('protected instance');
			expect(ctx.workflowRunner.run).not.toHaveBeenCalled();
		});

		it('runs the published version on a protected instance', async () => {
			const ctx = setup();
			ctx.instanceWriteAccess.isReadOnly.mockReturnValue(true);
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, { email: 'a@b.c' }, WAIT);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({ status: 'success' });
		});

		it('runs the saved draft of an engine v2 workflow on engine v1, because v2 cannot start at a pinned node', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({ settings: { engineType: 'v2', timezone: 'Europe/Berlin' } }),
			);
			const done = startExecution(ctx);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ email: 'a@b.c' },
				{ ...WAIT, draft: { userId: 'user-1' } },
			);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({ status: 'success' });
			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.workflowData.settings).toEqual({ timezone: 'Europe/Berlin' });
		});

		it('keeps the engine setting of a published run', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow({ settings: { engineType: 'v2' } }));
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, { email: 'a@b.c' }, WAIT);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({ status: 'success' });
			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.workflowData.settings).toEqual({ engineType: 'v2' });
		});

		it('describes the saved draft of a published workflow with the draft option', async () => {
			const { runner, loader } = setup();
			loader.loadWorkflow.mockResolvedValue(makeWorkflow({ nodes: [trigger] }));

			await expect(
				runner.describe(PROJECT_ID, WORKFLOW_ID, { draft: true }),
			).resolves.toMatchObject({ callable: true, nodeNames: ['Start'] });
			expect(loader.loadWorkflow).toHaveBeenCalledExactlyOnceWith(
				PROJECT_ID,
				{ workflowId: WORKFLOW_ID, workflowName: '' },
				{ ctx: undefined },
			);
		});

		it('keeps the save settings of the owner', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({
					settings: { saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none' },
				}),
			);
			const done = startExecution(ctx);

			const run = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			await vi.waitFor(() => expect(ctx.workflowRunner.run).toHaveBeenCalledTimes(1));

			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.workflowData.settings).toEqual({
				saveDataSuccessExecution: 'none',
				saveDataErrorExecution: 'none',
			});
			done.resolve(completedRun());
			await run;
		});

		it('returns the error message and the node type of a failed run', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			done.resolve(completedRun({ status: 'error', error: 'No deals table', lastNode: 'Set' }));

			await expect(pending).resolves.toMatchObject({
				status: 'error',
				executionId: 'exec-1',
				error: { message: 'No deals table', nodeType: 'n8n-nodes-base.set' },
			});
		});

		it('reads the result from the database when the run finished before the wait', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			ctx.workflowRunner.run.mockResolvedValue('exec-1');
			ctx.executionPersistence.findSingleExecution.mockResolvedValue(storedExecution());

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toMatchObject({
				status: 'success',
				output: [{ deals: 3 }, { deals: 4 }],
			});
			expect(ctx.executionPersistence.findSingleExecution).toHaveBeenCalledWith('exec-1', {
				includeData: true,
				unflattenData: true,
			});
		});

		it.each([
			[
				'a crashed run as an error',
				{
					status: 'crashed',
					resultData: { error: { message: 'Out of memory' }, lastNodeExecuted: 'Set' },
				},
				{ status: 'error', error: { message: 'Out of memory', nodeType: 'n8n-nodes-base.set' } },
			],
			[
				'an error without a message with the fallback text and no node type',
				{ status: 'error', resultData: {} },
				{ status: 'error', error: { message: 'The workflow failed.' } },
			],
			['a stored "unknown"', { status: 'unknown', resultData: {} }, { status: 'unknown' }],
			['a waiting run', { status: 'waiting', resultData: {} }, { status: 'waiting' }],
			['a canceled run', { status: 'canceled', resultData: {} }, { status: 'canceled' }],
		])('reports %s from the stored row', async (_label, row, outcome) => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			ctx.workflowRunner.run.mockResolvedValue('exec-1');
			ctx.executionPersistence.findSingleExecution.mockResolvedValue({
				status: row.status,
				data: { resultData: { runData: {}, ...row.resultData } },
			} as unknown as IExecutionResponse);

			const { finished, ...result } = (await ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{},
				WAIT,
			)) as CallableWorkflowStartedRun;

			expect(result).toEqual({ ...outcome, executionId: 'exec-1', trigger: 'executeWorkflow' });
			await finished;
		});

		it('returns "unknown" when the row of a run that ended before the wait is gone', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			ctx.workflowRunner.run.mockResolvedValue('exec-1');
			ctx.executionPersistence.findSingleExecution.mockResolvedValue(undefined);

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toMatchObject({
				status: 'unknown',
				executionId: 'exec-1',
			});
		});

		it('returns the items of the node that ran last, also when it is not the last key', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			// In a loop, the loop node runs again after the node inside it, so it is not the last key.
			done.resolve(
				completedRun({
					data: {
						resultData: {
							runData: {
								Start: [{ data: { main: [[{ json: {} }]] } }],
								Loop: [
									{ data: { main: [[], [{ json: { batch: 1 } }]] } },
									{ data: { main: [[{ json: { done: true } }], []] } },
								],
								Inside: [{ data: { main: [[{ json: { batch: 1 } }]] } }],
							},
							lastNodeExecuted: 'Loop',
						},
					},
				} as unknown as Partial<IRun>),
			);

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				output: [{ done: true }],
			});
		});

		it('returns the items of all outputs when the last node is an IF node', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			done.resolve(
				completedRun({
					data: {
						resultData: {
							runData: {
								Start: [{ data: { main: [[{ json: {} }]] } }],
								If: [{ data: { main: [[{ json: { kept: true } }], [{ json: { kept: false } }]] } }],
							},
							lastNodeExecuted: 'If',
						},
					},
				} as unknown as Partial<IRun>),
			);

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				output: [{ kept: true }, { kept: false }],
			});
		});

		it('returns "canceled" when the execution is stopped during the wait', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			done.reject(new Error('The execution was stopped.'));

			await expect(pending).resolves.toMatchObject({ status: 'canceled', executionId: 'exec-1' });
		});

		it('returns "running" when the run does not finish in the wait time', async () => {
			vi.useFakeTimers();
			try {
				const ctx = setup();
				ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
				startExecution(ctx);

				const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { waitMs: 1_000 });
				await vi.advanceTimersByTimeAsync(1_000);

				await expect(pending).resolves.toMatchObject({ status: 'running', executionId: 'exec-1' });
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('run limit', () => {
		it('returns "busy" and starts nothing when the limit is full', async () => {
			const ctx = setup({ maxRuns: 1 });
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const done = startExecution(ctx);

			const first = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			await vi.waitFor(() => expect(ctx.workflowRunner.run).toHaveBeenCalledTimes(1));

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toEqual({
				status: 'busy',
			});
			expect(ctx.workflowRunner.run).toHaveBeenCalledTimes(1);
			done.resolve(completedRun());
			await first;
		});

		it('keeps the slot after the wait ends, until the execution finishes', async () => {
			vi.useFakeTimers();
			try {
				const ctx = setup({ maxRuns: 1 });
				ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
				const done = startExecution(ctx);

				const first = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { waitMs: 1_000 });
				await vi.advanceTimersByTimeAsync(1_000);
				const started = await first;
				expect(started).toMatchObject({ status: 'running' });
				await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toEqual({
					status: 'busy',
				});

				done.resolve(completedRun());
				await ('finished' in started && started.finished);
				startExecution(ctx, 'exec-2');
				const second = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { waitMs: 1_000 });
				await vi.advanceTimersByTimeAsync(1_000);
				await expect(second).resolves.toMatchObject({ status: 'running', executionId: 'exec-2' });
			} finally {
				vi.useRealTimers();
			}
		});

		it('frees the slot when the run fails to start', async () => {
			const ctx = setup({ maxRuns: 1 });
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			ctx.workflowRunner.run.mockRejectedValueOnce(new Error('queue down'));

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).rejects.toThrow('queue down');

			ctx.workflowRunner.run.mockResolvedValueOnce('exec-2');
			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toMatchObject({
				executionId: 'exec-2',
			});
		});

		it('frees the slot of a run that finished before the wait', async () => {
			const ctx = setup({ maxRuns: 1 });
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			ctx.workflowRunner.run.mockResolvedValueOnce('exec-1').mockResolvedValueOnce('exec-2');
			ctx.executionPersistence.findSingleExecution.mockResolvedValue(storedExecution());

			await ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);

			await expect(ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT)).resolves.toMatchObject({
				status: 'success',
				executionId: 'exec-2',
			});
		});

		it('has no limit when the limit is -1', async () => {
			const ctx = setup({ maxRuns: -1 });
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow());
			const firstDone = startExecution(ctx, 'exec-1');
			const first = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);
			await vi.waitFor(() => expect(ctx.workflowRunner.run).toHaveBeenCalledTimes(1));
			const secondDone = startExecution(ctx, 'exec-2');

			const second = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, WAIT);

			await vi.waitFor(() => expect(ctx.workflowRunner.run).toHaveBeenCalledTimes(2));
			firstDone.resolve(completedRun());
			secondDone.resolve(completedRun());
			await Promise.all([first, second]);
		});
	});

	describe('other supported triggers', () => {
		const webhookTrigger: INode = {
			id: 'webhook',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 0],
			parameters: {},
		};
		const formTrigger: INode = {
			id: 'form-trigger',
			name: 'On form submission',
			type: 'n8n-nodes-base.formTrigger',
			typeVersion: 2.5,
			position: [0, 0],
			parameters: {
				formFields: {
					values: [
						{ fieldLabel: 'Company', fieldName: 'company', fieldType: 'text', requiredField: true },
						{ fieldLabel: 'Seats', fieldType: 'number' },
					],
				},
			},
		};
		const chatTrigger: INode = {
			id: 'chat-trigger',
			name: 'Chat Trigger',
			type: '@n8n/n8n-nodes-langchain.chatTrigger',
			typeVersion: 1.4,
			position: [0, 0],
			parameters: {},
		};
		const scheduleTrigger: INode = {
			id: 'schedule-trigger',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1.3,
			position: [0, 0],
			parameters: {},
		};

		const MCP_TRIGGERS = { supportedTriggers: SUPPORTED_CUSTOM_MCP_WORKFLOW_TRIGGERS };

		it('checks, describes, and runs a Webhook workflow with webhook pinData', async () => {
			const ctx = setup();
			const workflow = makeWorkflow({
				nodes: [webhookTrigger, setNode],
				connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);

			await expect(ctx.runner.check(PROJECT_ID, WORKFLOW_ID, MCP_TRIGGERS)).resolves.toEqual({
				callable: true,
			});
			await expect(
				ctx.runner.describe(PROJECT_ID, WORKFLOW_ID, MCP_TRIGGERS),
			).resolves.toMatchObject({
				callable: true,
				inputSchema: {
					type: 'object',
					properties: {
						body: { description: 'Request body data' },
						query: { description: 'Query string parameters' },
						headers: { description: 'HTTP headers' },
					},
				},
			});

			const done = startExecution(ctx);
			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ body: { lead: 'Acme' }, query: { dryRun: 'true' } },
				{ ...WAIT, ...MCP_TRIGGERS },
			);
			done.resolve(completedRun());
			await expect(pending).resolves.toMatchObject({ status: 'success' });

			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.startNodes).toEqual([{ name: 'Webhook', sourceData: null }]);
			expect(runData.pinData).toEqual({
				Webhook: [
					{
						json: {
							headers: {},
							params: {},
							query: { dryRun: 'true' },
							body: { lead: 'Acme' },
						},
					},
				],
			});
		});

		it('reports the required form fields by input name without enforcing them on existing tools', async () => {
			const ctx = setup();
			ctx.loader.loadWorkflow.mockResolvedValue(makeWorkflow({ nodes: [formTrigger] }));
			const description = await ctx.runner.describe(PROJECT_ID, WORKFLOW_ID, MCP_TRIGGERS);
			expect(description).toMatchObject({ callable: true, requiredFormInputs: ['company'] });
			expect(description).not.toHaveProperty('inputSchema.required');
		});

		it('runs a Form Trigger workflow with flat form fields and metadata', async () => {
			const ctx = setup();
			const workflow = makeWorkflow({
				nodes: [formTrigger, setNode],
				connections: {
					'On form submission': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
				},
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);
			const done = startExecution(ctx);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ company: 'Acme', Seats: 10 },
				{ ...WAIT, ...MCP_TRIGGERS },
			);
			done.resolve(completedRun());
			await expect(pending).resolves.toMatchObject({ status: 'success' });

			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.startNodes).toEqual([{ name: 'On form submission', sourceData: null }]);
			expect(runData.pinData).toEqual({
				'On form submission': [
					{
						json: {
							submittedAt: expect.any(String),
							formMode: 'mcp',
							company: 'Acme',
							Seats: 10,
						},
					},
				],
			});
		});

		it('runs a Chat Trigger workflow with sendMessage payload', async () => {
			const ctx = setup();
			const workflow = makeWorkflow({
				nodes: [chatTrigger, setNode],
				connections: { 'Chat Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);
			const done = startExecution(ctx);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ chatInput: 'Summarize Q4', sessionId: 'sess-1' },
				{ ...WAIT, ...MCP_TRIGGERS },
			);
			done.resolve(completedRun());
			await expect(pending).resolves.toMatchObject({ status: 'success' });

			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.startNodes).toEqual([{ name: 'Chat Trigger', sourceData: null }]);
			expect(runData.pinData).toEqual({
				'Chat Trigger': [
					{
						json: {
							sessionId: 'sess-1',
							action: 'sendMessage',
							chatInput: 'Summarize Q4',
						},
					},
				],
			});
		});

		it('describes and runs a Schedule Trigger workflow with empty input schema and instance timezone fallback', async () => {
			const ctx = setup({ timezone: 'Asia/Tokyo' });
			const workflow = makeWorkflow({
				nodes: [scheduleTrigger, setNode],
				connections: { 'Schedule Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);

			await expect(
				ctx.runner.describe(PROJECT_ID, WORKFLOW_ID, MCP_TRIGGERS),
			).resolves.toMatchObject({
				callable: true,
				inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			});

			const done = startExecution(ctx);
			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { ...WAIT, ...MCP_TRIGGERS });
			done.resolve(completedRun());
			await expect(pending).resolves.toMatchObject({ status: 'success' });

			const [runData] = ctx.workflowRunner.run.mock.calls[0] as [IWorkflowExecutionDataProcess];
			expect(runData.startNodes).toEqual([{ name: 'Schedule Trigger', sourceData: null }]);
			expect(runData.pinData?.['Schedule Trigger']?.[0]?.json).toMatchObject({
				timestamp: expect.any(String),
				Timezone: expect.stringMatching(/^Asia\/Tokyo \(UTC\+09:00\)$/),
			});
		});

		it('captures Respond to Webhook response via responsePromise and ignores empty sentinels', async () => {
			const ctx = setup();
			const respondWebhookTrigger: INode = {
				...webhookTrigger,
				parameters: { responseMode: 'responseNode' },
			};
			const workflow = makeWorkflow({
				nodes: [respondWebhookTrigger, setNode],
				connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);

			const done = createDeferredPromise<IRun | undefined>();
			ctx.workflowRunner.run.mockImplementationOnce(
				async (_data, _loadStaticData, _realtime, _existing, responsePromise) => {
					(responsePromise as IDeferredPromise<IExecuteResponsePromiseData>).resolve({
						body: { custom: 'response' },
						headers: {},
						statusCode: 200,
					});
					return 'exec-1';
				},
			);
			ctx.activeExecutions.has.mockImplementation((id) => id === 'exec-1');
			ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
				id === 'exec-1' ? await done.promise : undefined,
			);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ body: 'hello' },
				{ ...WAIT, ...MCP_TRIGGERS },
			);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				output: [{ custom: 'response' }],
			});

			// When execution ends without a response node sending data, fall back to last node items.
			const done2 = createDeferredPromise<IRun | undefined>();
			ctx.workflowRunner.run.mockImplementationOnce(
				async (_data, _loadStaticData, _realtime, _existing, responsePromise) => {
					(responsePromise as IDeferredPromise<IExecuteResponsePromiseData>).resolve(
						EXECUTION_ENDED_WITHOUT_RESPONSE,
					);
					return 'exec-2';
				},
			);
			ctx.activeExecutions.has.mockImplementation((id) => id === 'exec-2');
			ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
				id === 'exec-2' ? await done2.promise : undefined,
			);

			const pending2 = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { ...WAIT, ...MCP_TRIGGERS });
			done2.resolve(completedRun());

			await expect(pending2).resolves.toMatchObject({
				status: 'success',
				output: [{ deals: 3 }, { deals: 4 }],
			});
		});

		describe('Respond to Webhook bodies', () => {
			const respondWebhookTrigger: INode = {
				...webhookTrigger,
				parameters: { responseMode: 'responseNode' },
			};

			async function runWithResponse(
				ctx: ReturnType<typeof setup>,
				response: IExecuteResponsePromiseData,
			) {
				ctx.loader.loadWorkflow.mockResolvedValue(
					makeWorkflow({
						nodes: [respondWebhookTrigger, setNode],
						connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
					}),
				);
				const done = createDeferredPromise<IRun | undefined>();
				ctx.workflowRunner.run.mockImplementationOnce(
					async (_data, _loadStaticData, _realtime, _existing, responsePromise) => {
						(responsePromise as IDeferredPromise<IExecuteResponsePromiseData>).resolve(response);
						return 'exec-binary';
					},
				);
				ctx.activeExecutions.has.mockImplementation((id) => id === 'exec-binary');
				ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
					id === 'exec-binary' ? await done.promise : undefined,
				);
				const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { ...WAIT, ...MCP_TRIGGERS });
				done.resolve(completedRun());
				return await pending;
			}

			it('returns an in-memory binary body as base64 with its content type', async () => {
				const ctx = setup();
				const result = await runWithResponse(ctx, {
					body: Buffer.from('%PDF'),
					headers: { 'content-type': 'application/pdf' },
				});

				expect(result).toMatchObject({
					status: 'success',
					output: [{ data: Buffer.from('%PDF').toString('base64'), mimeType: 'application/pdf' }],
				});
			});

			it('reads a binary body in external storage instead of returning its storage id', async () => {
				const ctx = setup();
				ctx.binaryDataService.getAsBuffer.mockResolvedValue(Buffer.from('a,b\n1,2'));
				const result = await runWithResponse(ctx, {
					body: {
						binaryData: { id: 'filesystem-v2:abc', mimeType: 'text/csv', data: 'filesystem-v2' },
					},
					headers: {},
				});

				const [checkedId, checkedWorkflowId] =
					ctx.binaryDataAccessService.assertIsAllowed.mock.calls[0];
				expect(checkedId).toBe('filesystem-v2:abc');
				expect(checkedWorkflowId).toEqual(expect.any(String));
				expect(ctx.binaryDataService.getAsBuffer).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'filesystem-v2:abc', mimeType: 'text/csv' }),
				);
				expect(result).toMatchObject({ status: 'success', output: ['a,b\n1,2'] });
			});

			it('does not read a stored binary file that the workflow may not access', async () => {
				const ctx = setup();
				ctx.binaryDataAccessService.assertIsAllowed.mockRejectedValue(
					new Error('This binary data is not available to the current workflow.'),
				);
				const result = await runWithResponse(ctx, {
					body: { binaryData: { id: 'filesystem-v2:other', mimeType: 'text/csv', data: '' } },
					headers: {},
				});

				expect(ctx.binaryDataService.getAsBuffer).not.toHaveBeenCalled();
				expect(result).toMatchObject({
					status: 'error',
					error: { message: 'This binary data is not available to the current workflow.' },
				});
			});

			it('restores an offloaded body and reclaims its storage', async () => {
				const ctx = setup();
				const offloaded: IExecuteResponsePromiseData = {
					body: { offloaded: true },
					headers: {},
				};
				ctx.webhookResponseRelay.restoreOffloadedBody.mockImplementation(async (response) => {
					(response as IExecuteResponsePromiseData).body = { big: 'payload' };
					return response;
				});
				const result = await runWithResponse(ctx, offloaded);

				expect(ctx.webhookResponseRelay.restoreOffloadedBody).toHaveBeenCalledWith(offloaded, {
					reclaim: true,
					context: expect.objectContaining({ workflowId: expect.any(String) }),
				});
				expect(result).toMatchObject({ status: 'success', output: [{ big: 'payload' }] });
			});

			it('reclaims an offloaded body when it arrives, also when the run still runs', async () => {
				const ctx = setup();
				ctx.loader.loadWorkflow.mockResolvedValue(
					makeWorkflow({
						nodes: [respondWebhookTrigger, setNode],
						connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
					}),
				);
				const offloaded: IExecuteResponsePromiseData = { body: { offloaded: true }, headers: {} };
				const never = createDeferredPromise<IRun | undefined>();
				ctx.workflowRunner.run.mockImplementationOnce(
					async (_data, _loadStaticData, _realtime, _existing, responsePromise) => {
						(responsePromise as IDeferredPromise<IExecuteResponsePromiseData>).resolve(offloaded);
						return 'exec-slow';
					},
				);
				ctx.activeExecutions.has.mockImplementation((id) => id === 'exec-slow');
				ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
					id === 'exec-slow' ? await never.promise : undefined,
				);

				const result = await ctx.runner.run(
					PROJECT_ID,
					WORKFLOW_ID,
					{},
					{ waitMs: 10, ...MCP_TRIGGERS },
				);

				expect(result).toMatchObject({ status: 'running' });
				expect(ctx.webhookResponseRelay.restoreOffloadedBody).toHaveBeenCalledWith(offloaded, {
					reclaim: true,
					context: expect.objectContaining({ workflowId: expect.any(String) }),
				});
				never.resolve(undefined);
			});

			it('reports an error when the offloaded body cannot be read', async () => {
				const ctx = setup();
				ctx.webhookResponseRelay.restoreOffloadedBody.mockRejectedValue(
					new Error('The stored webhook response body could not be read'),
				);
				const result = await runWithResponse(ctx, { body: { offloaded: true }, headers: {} });

				expect(result).toMatchObject({
					status: 'error',
					error: { message: 'The stored webhook response body could not be read' },
				});
			});
		});

		it('returns the body that Respond to Webhook sends for a Form Trigger in responseNode mode', async () => {
			const ctx = setup();
			const formResponseNode: INode = {
				...formTrigger,
				parameters: { ...formTrigger.parameters, responseMode: 'responseNode' },
			};
			ctx.loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({
					nodes: [formResponseNode, setNode],
					connections: {
						'On form submission': { main: [[{ node: 'Set', type: 'main', index: 0 }]] },
					},
				}),
			);
			const done = createDeferredPromise<IRun | undefined>();
			ctx.workflowRunner.run.mockImplementationOnce(
				async (_data, _loadStaticData, _realtime, _existing, responsePromise) => {
					expect(responsePromise).toBeDefined();
					(responsePromise as IDeferredPromise<IExecuteResponsePromiseData>).resolve({
						body: { ticket: 'T-1' },
						headers: {},
						statusCode: 200,
					});
					return 'exec-form';
				},
			);
			ctx.activeExecutions.has.mockImplementation((id) => id === 'exec-form');
			ctx.activeExecutions.getPostExecutePromise.mockImplementation(async (id) =>
				id === 'exec-form' ? await done.promise : undefined,
			);

			const pending = ctx.runner.run(
				PROJECT_ID,
				WORKFLOW_ID,
				{ company: 'Acme Corp' },
				{ ...WAIT, ...MCP_TRIGGERS },
			);
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				output: [{ ticket: 'T-1' }],
			});
		});

		it('applies Webhook responseData settings on completion', async () => {
			const ctx = setup();
			const firstEntryWebhook: INode = {
				...webhookTrigger,
				parameters: { responseMode: 'lastNode', responseData: 'firstEntryJson' },
			};
			const workflow = makeWorkflow({
				nodes: [firstEntryWebhook, setNode],
				connections: { Webhook: { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(workflow);

			const done = startExecution(ctx);
			const pending = ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { ...WAIT, ...MCP_TRIGGERS });
			done.resolve(completedRun());

			await expect(pending).resolves.toMatchObject({
				status: 'success',
				output: [{ deals: 3 }],
			});
		});

		it('rejects Chat Trigger calls without chatInput and refuses Chat Trigger reaching Respond to Chat', async () => {
			const ctx = setup();
			const chatWorkflow = makeWorkflow({
				nodes: [chatTrigger, setNode],
				connections: { 'Chat Trigger': { main: [[{ node: 'Set', type: 'main', index: 0 }]] } },
			});
			ctx.loader.loadWorkflow.mockResolvedValue(chatWorkflow);

			await expect(
				ctx.runner.run(PROJECT_ID, WORKFLOW_ID, {}, { ...WAIT, ...MCP_TRIGGERS }),
			).resolves.toMatchObject({ status: 'invalid_input' });

			const respondToChat: INode = {
				id: 'respond-chat',
				name: 'Respond to Chat',
				type: '@n8n/n8n-nodes-langchain.chat',
				typeVersion: 1.3,
				position: [200, 0],
				parameters: {},
			};
			ctx.loader.loadWorkflow.mockResolvedValue(
				makeWorkflow({
					nodes: [chatTrigger, respondToChat],
					connections: {
						'Chat Trigger': { main: [[{ node: 'Respond to Chat', type: 'main', index: 0 }]] },
					},
				}),
			);
			await expect(ctx.runner.check(PROJECT_ID, WORKFLOW_ID, MCP_TRIGGERS)).resolves.toEqual({
				callable: false,
				reason: 'incompatible_nodes',
			});
		});
	});
});
