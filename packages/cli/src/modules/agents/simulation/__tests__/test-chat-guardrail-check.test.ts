import type {
	ExecutionOptions,
	GuardrailToolCallContext,
	ModelGuardrail,
	RunOptions,
} from '@n8n/agents';
import type { AgentToolGuardrailConfig } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import type { IExecutionResponse, WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { ExecutionLifecycleHooks, WorkflowExecute } from 'n8n-core';
import { AgentDecisionResponse } from 'n8n-nodes-base/dist/nodes/AgentDecision/AgentDecisionResponse.node';
import { AgentDecisionTrigger } from 'n8n-nodes-base/dist/nodes/AgentDecision/AgentDecisionTrigger.node';
import { Code } from 'n8n-nodes-base/dist/nodes/Code/Code.node';
import { ExecuteWorkflowTrigger } from 'n8n-nodes-base/dist/nodes/ExecuteWorkflow/ExecuteWorkflowTrigger/ExecuteWorkflowTrigger.node';
import { HttpRequest } from 'n8n-nodes-base/dist/nodes/HttpRequest/HttpRequest.node';
import { Wait } from 'n8n-nodes-base/dist/nodes/Wait/Wait.node';
import {
	NodeHelpers,
	Workflow,
	type ICredentialsHelper,
	type INode,
	type INodeType,
	type INodeTypes,
	type IRun,
	type IVersionedNodeType,
	type IWorkflowExecuteAdditionalData,
	type IWorkflowExecutionDataProcess,
} from 'n8n-workflow';
import nock from 'nock';
import { mock } from 'vitest-mock-extended';

import type { ActiveExecutions } from '@/active-executions';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { WorkflowRunner } from '@/workflow-runner';
import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';

import type { AgentRuntimeInstrumentation } from '../../evaluation/agent-evaluation.contracts';
import type { ToolRegistry } from '../../tool-registry';
import { withToolGuardrails } from '../../tool-guardrails';
import { InstrumentedRunUnsupportedError } from '../../tools/instrumented-run-guard';
import type { WorkflowToolContext } from '../../tools/workflow-tool-factory';
import { SimulationSession } from '../simulation-session';
import type { SimulatedReply, SimulationWorld } from '../tool-simulation.contracts';

const REAL_HOST = 'https://real-service.example';

const nodeClasses: Record<string, INodeType | IVersionedNodeType> = {
	'n8n-nodes-base.executeWorkflowTrigger': new ExecuteWorkflowTrigger(),
	'n8n-nodes-base.agentDecisionTrigger': new AgentDecisionTrigger(),
	'n8n-nodes-base.agentDecisionResponse': new AgentDecisionResponse(),
	'n8n-nodes-base.httpRequest': new HttpRequest(),
	'n8n-nodes-base.code': new Code(),
	'n8n-nodes-base.wait': new Wait() as unknown as INodeType,
};

const nodeTypes = mock<INodeTypes>({
	getByNameAndVersion: (type: string, version?: number) =>
		NodeHelpers.getVersionedNodeType(nodeClasses[type], version),
});

const node = (name: string, type: string, extra: Partial<INode> = {}): INode => ({
	id: name,
	name,
	type: `n8n-nodes-base.${type}`,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...extra,
});

const toolTrigger = node('Trigger', 'executeWorkflowTrigger', {
	typeVersion: 1.1,
	parameters: { inputSource: 'passthrough' },
});
const decisionTrigger = node('Trigger', 'agentDecisionTrigger');
/** A write in the check, so a held action would show if the check could make one. */
const askService = node('Ask service', 'httpRequest', {
	typeVersion: 4.2,
	parameters: { method: 'POST', url: `${REAL_HOST}/check`, options: {} },
});

/** A check workflow that runs its nodes one after the other. */
function checkWorkflow(...nodes: INode[]): WorkflowEntity {
	const connections = Object.fromEntries(
		nodes
			.slice(1)
			.map((next, index) => [
				nodes[index].name,
				{ main: [[{ node: next.name, type: 'main', index: 0 }]] },
			]),
	);
	return {
		id: 'wf-check',
		name: 'Check',
		nodes,
		connections,
		settings: {},
	} as unknown as WorkflowEntity;
}

const guardrail = {
	kind: 'workflow',
	id: 'wg1',
	name: 'Policy check',
	workflowId: 'wf-check',
} as const satisfies AgentToolGuardrailConfig;

const call = (): GuardrailToolCallContext => ({
	toolCallId: 'tc-1',
	toolName: 'Send_Slack',
	input: { text: 'hi' },
	runId: 'run-1',
});

function sessionWith(reply: SimulatedReply) {
	const world = {
		worldId: 'world-1',
		backend: 'shared-simulation-layer' as const,
		handleRequest: vi.fn<SimulationWorld['handleRequest']>(
			async () => await Promise.resolve(reply),
		),
	};
	const session = new SimulationSession({
		testChatId: 'chat-1',
		world,
		capabilities: [{ toolName: 'Send_Slack', kind: 'node', testability: 'simulated' }],
	});
	return { session, world };
}

const allows: SimulatedReply = {
	outcome: 'served',
	source: 'world_state',
	evidence: ['world_read'],
	status: 200,
	headers: { 'content-type': 'application/json' },
	body: { allowToolCall: true },
};

/**
 * The real guardrail hook, the real check and the real workflow engine with real nodes. Only the
 * runner around the engine is a stand-in: it applies `configureAdditionalData` as the runner does.
 */
describe('a workflow guardrail check in a test chat', () => {
	const executions = new Map<string, IRun>();
	const startedRuns: IWorkflowExecutionDataProcess[] = [];

	const run = async (data: IWorkflowExecutionDataProcess) => {
		const executionId = `exec-${startedRuns.push(data)}`;
		const credentialsHelper = mock<ICredentialsHelper>();
		credentialsHelper.getParentTypes.mockReturnValue([]);
		const additionalData = {
			hooks: new ExecutionLifecycleHooks('manual', executionId, data.workflowData),
			credentialsHelper,
			currentNodeExecutionIndex: 0,
			variables: {},
			restApiUrl: '',
			webhookWaitingBaseUrl: 'http://localhost/webhook-waiting',
			formWaitingBaseUrl: 'http://localhost/form-waiting',
		} as unknown as IWorkflowExecuteAdditionalData;
		await data.configureAdditionalData?.(additionalData);
		const workflow = new Workflow({ ...data.workflowData, active: false, nodeTypes });
		executions.set(
			executionId,
			await new WorkflowExecute(
				additionalData,
				data.executionMode,
				data.executionData,
			).processRunExecutionData(workflow),
		);
		return executionId;
	};

	function hookFor(
		workflow: WorkflowEntity,
		instrumentation: AgentRuntimeInstrumentation | undefined,
		stage?: 'before' | 'after',
	): ModelGuardrail {
		const context = {
			workflowLoader: mock<CallableWorkflowLoader>({ loadWorkflow: async () => workflow }),
			workflowRunner: mock<WorkflowRunner>({ run }),
			subworkflowPolicyChecker: mock<SubworkflowPolicyChecker>(),
			activeExecutions: mock<ActiveExecutions>({ has: () => false }),
			projectId: 'project-1',
			agentId: 'agent-1',
			executionMode: 'manual',
			instrumentToolAdditionalData: instrumentation?.configureToolAdditionalData,
			simulateGuardrailCheck: instrumentation?.simulateGuardrailCheck,
		} as unknown as WorkflowToolContext;
		const hooks = withToolGuardrails<RunOptions & ExecutionOptions>(
			{},
			{
				toolGuardrails: [{ ...guardrail, ...(stage ? { stage } : {}) }],
				modelGuardrails: [guardrail],
				toolRegistry: new Map() as ToolRegistry,
				guardrailWorkflowContext: context,
			},
		).guardrails?.hooks;
		// The tool hook, then the model hook.
		return { ...hooks![1], ...hooks![0] };
	}

	beforeAll(() => nock.disableNetConnect());
	afterAll(() => nock.enableNetConnect());

	beforeEach(() => {
		nock.cleanAll();
		executions.clear();
		startedRuns.length = 0;
		mockInstance(Logger);
		mockInstance(ExecutionPersistence).findSingleExecution.mockImplementation(async (id) => {
			const finished = executions.get(id);
			// Assigned after the mock is made, because `mock(finished)` changes the nested run data.
			return await Promise.resolve(finished && Object.assign(mock<IExecutionResponse>(), finished));
		});
	});

	afterEach(() => Container.reset());

	it.each([
		{ trigger: toolTrigger, name: 'When Executed by Another Workflow' },
		{ trigger: decisionTrigger, name: 'Request from agent' },
	])('sends the requests of a "$name" check to the test world', async ({ trigger }) => {
		const service = nock(REAL_HOST).post('/check').reply(200, { allowToolCall: true });
		const { session, world } = sessionWith(allows);
		const hook = hookFor(checkWorkflow(trigger, askService), session.instrumentation());

		await expect(hook.beforeTool?.(call())).resolves.toBeUndefined();

		expect(service.isDone()).toBe(false);
		expect(world.handleRequest).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ protocol: 'http', method: 'POST', url: `${REAL_HOST}/check` }),
			expect.objectContaining({ toolCallId: 'tc-1', toolName: 'Send_Slack' }),
		);
		// The check is not a tool call: the user gets no action to Run, and the call no route.
		expect(session.listHeldActions()).toEqual([]);
		expect(session.takeDecision('tc-1')).toBeUndefined();
		expect(startedRuns[0].executionData?.resultData.metadata).toEqual({
			simulated: 'true',
			guardrailCheckFor: 'agent-1',
		});
	});

	it('control: the same check in a live chat reaches the service', async () => {
		const service = nock(REAL_HOST).post('/check').reply(200, { allowToolCall: true });
		const hook = hookFor(checkWorkflow(toolTrigger, askService), undefined);

		await expect(hook.beforeTool?.(call())).resolves.toBeUndefined();

		expect(service.isDone()).toBe(true);
		expect(startedRuns[0].configureAdditionalData).toBeUndefined();
		expect(startedRuns[0].executionData?.resultData.metadata).toEqual({
			guardrailCheckFor: 'agent-1',
		});
	});

	it('control: an evaluation, which has tool hooks only, still runs its check for real', async () => {
		const service = nock(REAL_HOST).post('/check').reply(200, { allowToolCall: true });
		const hook = hookFor(checkWorkflow(toolTrigger, askService), {
			configureToolAdditionalData: vi.fn(),
		});

		await expect(hook.beforeTool?.(call())).resolves.toBeUndefined();

		expect(service.isDone()).toBe(true);
	});

	it('stops the call when the simulated check refuses it', async () => {
		const { session, world } = sessionWith({ ...allows, body: { allowToolCall: false } });
		const hook = hookFor(checkWorkflow(toolTrigger, askService), session.instrumentation());

		await expect(hook.beforeTool?.(call())).resolves.toEqual({
			action: 'stop',
			code: 'guardrail.workflow.wg1',
		});
		expect(world.handleRequest).toHaveBeenCalledOnce();
		expect(session.takeDecision('tc-1')).toBeUndefined();
		// A refusal is not a check that could not run, so the chat gets no reason for it.
		expect(session.takeGuardrailCheckFailures()).toEqual([]);
	});

	it.each([
		{
			gap: 'a node that the simulator does not support',
			failing: node('Decide', 'code', { typeVersion: 2 }),
			reply: allows,
			reason: 'not_simulatable',
			detail: 'Decide: This node can run code that reaches any service.',
		},
		{
			gap: 'a node that waits',
			failing: node('Hold', 'wait'),
			reply: allows,
			reason: 'not_simulatable',
			detail: 'Hold: This node pauses the workflow, which a test run cannot resume.',
		},
		{
			gap: 'a request that the test world does not serve',
			failing: askService,
			reply: { outcome: 'unsupported', detail: 'Not in the test world.' } as const,
			reason: 'unsupported_by_simulator',
			detail: 'Not in the test world.',
		},
		{
			gap: 'a test world that is down',
			failing: askService,
			reply: { outcome: 'unavailable', detail: 'The test world is closed.' } as const,
			reason: 'simulator_unavailable',
			detail: 'The test world is closed.',
		},
	])('stops the call and tells the user about $gap', async ({ failing, reply, reason, detail }) => {
		const { session } = sessionWith(reply);
		// The check goes on after the error and approves. That approval must not count.
		const workflow = checkWorkflow(
			decisionTrigger,
			{ ...failing, onError: 'continueRegularOutput' },
			node('Approve', 'agentDecisionResponse', { parameters: { approved: true } }),
		);
		const hook = hookFor(workflow, session.instrumentation());

		await expect(hook.beforeTool?.(call())).resolves.toEqual({
			action: 'stop',
			code: 'guardrail.workflow.wg1',
		});
		expect(session.takeDecision('tc-1')).toEqual({
			route: 'blocked',
			reason,
			detail: `The guardrail check "Policy check" cannot run in a test chat, so this call was stopped. ${detail}`,
		});
		expect(session.takeGuardrailCheckFailures()).toEqual([
			{
				guardrailName: 'Policy check',
				stage: 'before',
				toolName: 'Send_Slack',
				toolCallId: 'tc-1',
				cause: detail,
			},
		]);
		expect(session.takeGuardrailCheckFailures()).toEqual([]);
		expect(session.listHeldActions()).toEqual([]);
	});

	it('stops a model call whose check cannot run', async () => {
		const { session } = sessionWith(allows);
		const hook = hookFor(
			checkWorkflow(toolTrigger, node('Decide', 'code', { typeVersion: 2 })),
			session.instrumentation(),
		);

		await expect(
			hook.before?.({ callId: 'mc-1', model: 'm', source: 'turn', input: 'hello' }),
		).resolves.toEqual({ action: 'stop', code: 'guardrail.workflow.wg1' });
		expect(startedRuns[0].configureAdditionalData).toBeDefined();
		expect(session.takeGuardrailCheckFailures()).toEqual([
			{
				guardrailName: 'Policy check',
				stage: 'before',
				cause: 'Decide: This node can run code that reaches any service.',
			},
		]);
	});

	it('shows the failed check of a sub-agent on the delegate call of the main agent', async () => {
		const { session } = sessionWith(allows);
		const instrumentation = session.instrumentation();
		const hook = hookFor(
			checkWorkflow(toolTrigger, node('Decide', 'code', { typeVersion: 2 })),
			instrumentation,
		);
		const delegate = async (toolCallId: string, run: () => Promise<unknown>) =>
			await instrumentation.toolCallInterceptor!(
				{ tool: { name: 'delegate_subagent', description: '' }, toolCallId, input: {} },
				run,
			);

		await delegate(
			'tc-main',
			// A sub-agent can delegate too. The chat shows only the calls of the main agent.
			async () => await delegate('tc-child', async () => await hook.beforeTool?.(call())),
		);
		await delegate(
			'tc-main-2',
			async () => await hook.before?.({ callId: 'mc-1', model: 'm', source: 'turn', input: 'x' }),
		);

		const subAgent = { guardrailName: 'Policy check', stage: 'before', subAgent: true };
		expect(session.takeGuardrailCheckFailures()).toEqual([
			expect.objectContaining({ ...subAgent, toolCallId: 'tc-main', toolName: 'Send_Slack' }),
			expect.objectContaining({ ...subAgent, toolCallId: 'tc-main-2' }),
		]);
	});

	it('drops the failed checks of a stopped turn when the next turn starts', async () => {
		const { session } = sessionWith(allows);
		const hook = hookFor(
			checkWorkflow(toolTrigger, node('Decide', 'code', { typeVersion: 2 })),
			session.instrumentation(),
		);
		await hook.beforeTool?.(call());

		await session.markTestChat();

		expect(session.takeGuardrailCheckFailures()).toEqual([]);
	});

	it('removes secrets from the cause that the chat shows', async () => {
		const { session } = sessionWith({
			outcome: 'unavailable',
			detail: 'Failed with Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
		});
		const hook = hookFor(checkWorkflow(toolTrigger, askService), session.instrumentation());

		await hook.beforeTool?.(call());

		const [failure] = session.takeGuardrailCheckFailures();
		expect(failure.cause).toContain('Failed with');
		expect(failure.cause).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
	});

	it('keeps the route of a tool call whose check after the call cannot run', async () => {
		const { session } = sessionWith(allows);
		const instrumentation = session.instrumentation();
		await instrumentation.toolCallInterceptor!(
			{
				tool: {
					name: 'Send_Slack',
					description: '',
					metadata: { kind: 'node', nodeType: 'n8n-nodes-base.slack' },
				},
				toolCallId: 'tc-1',
				input: {},
			},
			async () => {
				const additionalData = mock<IWorkflowExecuteAdditionalData>();
				instrumentation.configureToolAdditionalData!(additionalData, {
					toolName: 'Send_Slack',
					toolKind: 'node',
				});
				return await additionalData.evalLlmMockHandler!(
					{ url: 'https://slack.com/api/chat.postMessage', method: 'POST' },
					node('Slack', 'slack'),
				);
			},
		);
		const hook = hookFor(
			checkWorkflow(toolTrigger, node('Decide', 'code', { typeVersion: 2 })),
			instrumentation,
			'after',
		);

		await expect(hook.afterTool?.(call(), { ok: true })).resolves.toEqual({
			action: 'stop',
			code: 'guardrail.workflow.wg1',
		});

		expect(session.takeDecision('tc-1')).toEqual({
			route: 'simulated',
			reason: 'served_from_world',
			evidence: ['world_read'],
			detail:
				'The guardrail check "Policy check" cannot run in a test chat, so the agent did not get the result of this call. Decide: This node can run code that reaches any service.',
		});
	});

	it.each([
		{ kind: 'a local tool', metadata: undefined, toolName: 'write_todos', isLocal: true },
		{
			kind: 'a simulated tool that sent no request',
			metadata: { kind: 'node', nodeType: 'n8n-nodes-base.slack' },
			toolName: 'Send_Slack',
			isLocal: false,
		},
	])(
		'does not show $kind as blocked when its check after the call cannot run',
		async ({ metadata, toolName, isLocal }) => {
			const { session } = sessionWith(allows);
			const instrumentation = session.instrumentation();
			const runTool = vi.fn(async () => await Promise.resolve({ ok: true }));
			await instrumentation.toolCallInterceptor!(
				{ tool: { name: toolName, description: '', metadata }, toolCallId: 'tc-1', input: {} },
				runTool,
			);
			const hook = hookFor(
				checkWorkflow(toolTrigger, node('Decide', 'code', { typeVersion: 2 })),
				instrumentation,
				'after',
			);

			await expect(hook.afterTool?.({ ...call(), toolName }, { ok: true })).resolves.toEqual({
				action: 'stop',
				code: 'guardrail.workflow.wg1',
			});

			expect(runTool).toHaveBeenCalledOnce();
			expect(session.takeDecision('tc-1')).toBeUndefined();
			expect(session.takeLocalCall('tc-1')).toBe(isLocal);
			// The call has no route to carry the cause, so the chat gets it apart from the call.
			expect(session.takeGuardrailCheckFailures()).toEqual([
				expect.objectContaining({ toolCallId: 'tc-1', toolName, stage: 'after' }),
			]);
		},
	);

	it('does not give a check failure of a stopped turn to the next turn', async () => {
		const { session } = sessionWith(allows);
		const { simulateGuardrailCheck } = session.instrumentation();
		const finish = createDeferredPromise();
		await session.markTestChat();
		const late = simulateGuardrailCheck!(
			{ guardrailName: 'Policy check', toolName: 'Send_Slack', toolCallId: 'tc-1', stage: 'after' },
			async () => {
				await finish.promise;
				throw new InstrumentedRunUnsupportedError('This node pauses the workflow.');
			},
		);

		// The user stopped the turn and sent a new message while the check ran.
		await session.markTestChat();
		finish.resolve();

		await expect(late).rejects.toThrow('cannot run in a test chat');
		expect(session.takeGuardrailCheckFailures()).toEqual([]);
	});
});
