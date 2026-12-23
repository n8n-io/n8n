import type { WorkflowEntity } from '@n8n/db';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';

import type { AgentToolGuardrailConfig } from '@n8n/api-types';

import { createWorkflowGuardrailCheck } from '../workflow-guardrail-check';
import { executeWorkflow, type WorkflowToolContext } from '../workflow-tool-factory';

vi.mock('../workflow-tool-factory', () => ({
	executeWorkflow: vi.fn(),
}));

const guardrail = {
	kind: 'workflow',
	id: 'wg1',
	name: 'My check',
	workflowId: 'wf-check',
} as const satisfies Extract<AgentToolGuardrailConfig, { kind: 'workflow' }>;

const triggerNode: INode = {
	id: 't1',
	name: 'When Executed by Another Workflow',
	type: 'n8n-nodes-base.executeWorkflowTrigger',
	typeVersion: 1.1,
	position: [0, 0],
	parameters: { inputSource: 'passthrough' },
};

const decisionTriggerNode: INode = {
	id: 'dt1',
	name: 'Request from agent',
	type: 'n8n-nodes-base.agentDecisionTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const decisionWorkflow = {
	id: 'wf-decision',
	name: 'Decision check workflow',
	nodes: [decisionTriggerNode],
	connections: {},
} as unknown as WorkflowEntity;

const workflow = {
	id: 'wf-check',
	name: 'Check workflow',
	nodes: [triggerNode],
	connections: {},
} as unknown as WorkflowEntity;

function contextWith(
	loader: CallableWorkflowLoader,
	extras: Partial<WorkflowToolContext> = {},
): WorkflowToolContext {
	return {
		workflowLoader: loader,
		projectId: 'p1',
		executionMode: 'manual',
		...extras,
	} as unknown as WorkflowToolContext;
}

function loaderWith(workflowToLoad: WorkflowEntity | null) {
	const loader = mock<CallableWorkflowLoader>();
	loader.loadWorkflow.mockResolvedValue(workflowToLoad);
	return loader;
}

function executeResult(result: Partial<Awaited<ReturnType<typeof executeWorkflow>>>) {
	vi.mocked(executeWorkflow).mockResolvedValueOnce({
		executionId: 'e1',
		status: 'success',
		...result,
	} as Awaited<ReturnType<typeof executeWorkflow>>);
}

const toolCall = { toolName: 'read_file', input: { note: 'check me' } };

describe('createWorkflowGuardrailCheck', () => {
	beforeEach(() => {
		vi.mocked(executeWorkflow).mockReset();
	});

	it('loads the check workflow by id and runs it with the structured tool call', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: { 'Decision Node': [{ tripwireTriggered: false }] } });

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(loader.loadWorkflow).toHaveBeenCalledWith(
			'p1',
			{ workflowId: 'wf-check', workflowName: 'wf-check' },
			{ usePublishedVersion: false },
		);
		const [workflowArg, triggerArg, inputArg, runContext] =
			vi.mocked(executeWorkflow).mock.calls[0];
		expect(workflowArg.id).toBe('wf-check');
		expect(triggerArg.name).toBe('When Executed by Another Workflow');
		expect(inputArg).toEqual({
			toolName: 'read_file',
			input: { note: 'check me' },
			guardrailName: 'My check',
			stage: 'before',
		});
		expect(runContext.timeoutMs).toBe(30_000);
		expect(result.tripwireTriggered).toBe(false);
		expect(result.executionFailed).toBeUndefined();
	});

	it('sends the tool result and the after stage when the check runs after the call', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: { 'Decision Node': [{ tripwireTriggered: false }] } });

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		await check(toolCall.toolName, { text: 'tool result' }, 'after');

		const inputArg = vi.mocked(executeWorkflow).mock.calls[0][2];
		expect(inputArg).toEqual({
			toolName: 'read_file',
			input: { text: 'tool result' },
			guardrailName: 'My check',
			stage: 'after',
		});
	});

	it('marks the check execution with the guarded agent, for the re-entry guard', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: {} });

		const check = createWorkflowGuardrailCheck(
			guardrail,
			contextWith(loader, { agentId: 'agent-1' }),
		);
		await check(toolCall.toolName, toolCall.input);

		const runContext = vi.mocked(executeWorkflow).mock.calls[0][3];
		expect(runContext.executionMetadata).toEqual({ guardrailCheckFor: 'agent-1' });
	});

	it('does not run the check workflow when the user cannot execute it', async () => {
		const loader = loaderWith(workflow);
		const canExecuteWorkflow = vi.fn().mockResolvedValue(false);

		const check = createWorkflowGuardrailCheck(
			guardrail,
			contextWith(loader, { canExecuteWorkflow }),
		);
		const result = await check(toolCall.toolName, toolCall.input);

		expect(canExecuteWorkflow).toHaveBeenCalledWith('wf-check');
		expect(executeWorkflow).not.toHaveBeenCalled();
		expect(result.executionFailed).toBe(true);
		expect(result.tripwireTriggered).toBe(false);
	});

	it('runs the check workflow when the user can execute it', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: {} });
		const canExecuteWorkflow = vi.fn().mockResolvedValue(true);

		const check = createWorkflowGuardrailCheck(
			guardrail,
			contextWith(loader, { canExecuteWorkflow }),
		);
		const result = await check(toolCall.toolName, toolCall.input);

		expect(executeWorkflow).toHaveBeenCalledOnce();
		expect(result.executionFailed).toBeUndefined();
	});

	it('resolves the published version for production runtimes', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: {} });

		const check = createWorkflowGuardrailCheck(
			guardrail,
			contextWith(loader, { usePublishedWorkflowVersion: true }),
		);
		await check(toolCall.toolName, toolCall.input);

		expect(loader.loadWorkflow).toHaveBeenCalledWith(
			'p1',
			{ workflowId: 'wf-check', workflowName: 'wf-check' },
			{ usePublishedVersion: true },
		);
	});

	it.each(['allowToolCall', 'allowtoolcall'])(
		'stops the call when any output item sets %s to false',
		async (field) => {
			const loader = loaderWith(workflow);
			executeResult({ data: { 'Decision Node': [{ ok: true }, { [field]: false }] } });

			const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
			const result = await check(toolCall.toolName, toolCall.input);

			expect(result.tripwireTriggered).toBe(true);
			expect(result.executionFailed).toBeUndefined();
		},
	);

	it('lets the call through when allowToolCall is not false', async () => {
		const loader = loaderWith(workflow);
		executeResult({
			data: {
				'Decision Node': [
					{ allowToolCall: true },
					{ allowToolCall: 'false' },
					{ blockToolCall: true },
					{ reason: 'ok' },
				],
			},
		});

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(false);
		expect(result.executionFailed).toBeUndefined();
	});

	it('reports a tripwire when any output item sets tripwireTriggered', async () => {
		const loader = loaderWith(workflow);
		executeResult({ data: { 'Decision Node': [{ ok: true }, { tripwireTriggered: true }] } });

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.executionFailed).toBeUndefined();
	});

	it('fails closed when the check workflow is missing', async () => {
		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loaderWith(null)));

		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(false);
		expect(result.executionFailed).toBe(true);
		expect(result.originalException?.message).toContain('not accessible');
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('fails closed when the run reports an error or a non-success status', async () => {
		const loader = loaderWith(workflow);

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		executeResult({ status: 'error', error: 'the workflow crashed' });
		const errored = await check(toolCall.toolName, toolCall.input);

		expect(errored.executionFailed).toBe(true);
		expect(errored.originalException?.message).toBe('the workflow crashed');

		executeResult({ status: 'waiting' });
		const waiting = await check(toolCall.toolName, toolCall.input);

		expect(waiting.executionFailed).toBe(true);
		expect(waiting.originalException?.message).toContain('waiting');
	});

	it('fails closed when the run throws, e.g. on the timeout', async () => {
		const loader = loaderWith(workflow);
		vi.mocked(executeWorkflow).mockRejectedValueOnce(
			new Error('Execution timed out after 30000ms and was cancelled'),
		);

		const check = createWorkflowGuardrailCheck(guardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.executionFailed).toBe(true);
		expect(result.originalException?.message).toContain('timed out');
	});

	it('runs a decision-trigger workflow with the decision request contract', async () => {
		const loader = loaderWith(decisionWorkflow);
		executeResult({ data: { 'Respond to agent': [{ tripwireTriggered: false }] } });

		const decisionGuardrail = { ...guardrail, workflowId: 'wf-decision' };
		const check = createWorkflowGuardrailCheck(decisionGuardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		const [workflowArg, triggerArg, inputArg] = vi.mocked(executeWorkflow).mock.calls[0];
		expect(workflowArg.id).toBe('wf-decision');
		expect(triggerArg.type).toBe('n8n-nodes-base.agentDecisionTrigger');
		// The trigger documents `$json.toolInput`; the guardrail name rides
		// along as the request description.
		expect(inputArg).toEqual({
			toolName: 'read_file',
			description: 'My check',
			toolInput: { note: 'check me' },
			stage: 'before',
			requestedAt: expect.any(String),
		});
		expect(result.tripwireTriggered).toBe(false);
		expect(result.executionFailed).toBeUndefined();
	});

	it('takes a decision-trigger workflow as approved in a test chat and does not start it', async () => {
		const onSimulated = vi.fn();
		const check = createWorkflowGuardrailCheck(
			{ ...guardrail, workflowId: 'wf-decision' },
			contextWith(loaderWith(decisionWorkflow), { simulatedReview: { onSimulated } }),
		);

		const result = await check(toolCall.toolName, toolCall.input, 'before', 'tc-1');

		expect(result).toEqual({ guardrailName: 'My check', tripwireTriggered: false, info: {} });
		expect(executeWorkflow).not.toHaveBeenCalled();
		expect(onSimulated).toHaveBeenCalledWith('tc-1');
	});

	it('still runs a check workflow without a decision trigger in a test chat', async () => {
		executeResult({ data: { 'Decision Node': [{ allowToolCall: false }] } });
		const check = createWorkflowGuardrailCheck(
			guardrail,
			contextWith(loaderWith(workflow), { simulatedReview: { onSimulated: vi.fn() } }),
		);

		const result = await check(toolCall.toolName, toolCall.input, 'before', 'tc-1');

		expect(result.tripwireTriggered).toBe(true);
	});

	it('reports a tripwire from a decision-trigger workflow', async () => {
		const loader = loaderWith(decisionWorkflow);
		executeResult({ data: { 'Respond to agent': [{ tripwireTriggered: true }] } });

		const decisionGuardrail = { ...guardrail, workflowId: 'wf-decision' };
		const check = createWorkflowGuardrailCheck(decisionGuardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.executionFailed).toBeUndefined();
	});

	it('reads {approved: false} from a decision-trigger workflow as a refusal', async () => {
		const loader = loaderWith(decisionWorkflow);
		executeResult({ data: { 'Respond to agent': [{ approved: false }] } });

		const decisionGuardrail = { ...guardrail, workflowId: 'wf-decision' };
		const check = createWorkflowGuardrailCheck(decisionGuardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.executionFailed).toBeUndefined();
	});

	it('reads {approved: true} from a decision-trigger workflow as a pass', async () => {
		const loader = loaderWith(decisionWorkflow);
		executeResult({ data: { 'Respond to agent': [{ approved: true }] } });

		const decisionGuardrail = { ...guardrail, workflowId: 'wf-decision' };
		const check = createWorkflowGuardrailCheck(decisionGuardrail, contextWith(loader));
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.tripwireTriggered).toBe(false);
		expect(result.executionFailed).toBeUndefined();
	});

	it('still fails closed on a workflow without a supported check trigger', async () => {
		const cronWorkflow = {
			id: 'wf-cron',
			name: 'Scheduled workflow',
			nodes: [
				{
					id: 'c1',
					name: 'Cron',
					type: 'n8n-nodes-base.cronTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
			],
			connections: {},
		} as unknown as WorkflowEntity;

		const check = createWorkflowGuardrailCheck(
			{ ...guardrail, workflowId: 'wf-cron' },
			contextWith(loaderWith(cronWorkflow)),
		);
		const result = await check(toolCall.toolName, toolCall.input);

		expect(result.executionFailed).toBe(true);
		expect(result.originalException?.message).toContain('Request from agent');
		expect(executeWorkflow).not.toHaveBeenCalled();
	});
});
