import { Container } from '@n8n/di';
import type { AgentsConfig } from '@n8n/config';
import { Logger } from '@n8n/backend-common';
import type { AgentHitlConfiguration, AgentToolGuardrailConfig } from '@n8n/api-types';
import { mock } from 'vitest-mock-extended';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';
import type { ActiveExecutions } from '@/active-executions';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';

import { ToolGuardrailApprovalService } from '../guardrail-approval';

vi.mock('@/workflow-runner', () => ({
	WorkflowRunner: class {},
}));

vi.mock('../tools/workflow-tool-factory', () => ({
	executeWorkflow: vi.fn(),
}));

vi.mock('../execution-recorder', () => ({
	buildApprovalArgs: vi.fn((value: unknown) => value),
}));

import { WorkflowRunner } from '@/workflow-runner';
import { executeWorkflow as executeWorkflowFn } from '../tools/workflow-tool-factory';

/** The module mock's typed view: the real signature carries no vitest members. */
const executeWorkflow = vi.mocked(executeWorkflowFn);

const workflowWithTrigger = {
	id: 'wf-9',
	name: 'Security approval',
	nodes: [
		{
			id: 't',
			name: 'Request from agent',
			type: 'n8n-nodes-base.agentDecisionTrigger',
			disabled: false,
		},
	],
	connections: {},
};

const approvalGuardrail = {
	kind: 'keywords',
	id: 'g1',
	response: 'approval',
	approvalConfigurationId: 'config-1',
	keywords: ['secret'],
} satisfies AgentToolGuardrailConfig;

const context = {
	agentId: 'agent-1',
	projectId: 'project-1',
	published: false,
	integrations: [],
	configurations: [
		{ id: 'config-1', name: 'Security approval', method: 'workflow', workflowId: 'wf-9' },
	] as AgentHitlConfiguration[],
};

const toolCtx = { toolCallId: 'tc-1', toolName: 'echo', input: {}, runId: 'run-1' };

function makeService(overrides: Partial<AgentsConfig> = {}) {
	const loader = mock<CallableWorkflowLoader>();
	const logger = mock<Logger>();
	const service = new ToolGuardrailApprovalService(
		loader,
		mock<SubworkflowPolicyChecker>(),
		mock<ActiveExecutions>(),
		{ humanReviewEnabled: true, ...overrides } as AgentsConfig,
		logger,
	);
	return { service, loader, logger };
}

beforeEach(() => {
	vi.clearAllMocks();
	// The routing attaches a catch handler to the fired execution.
	executeWorkflow.mockResolvedValue(undefined as never);
	// The routing resolves the runner through the DI container.
	Container.set(WorkflowRunner, mock<WorkflowRunner>());
});

describe('ToolGuardrailApprovalService.route', () => {
	it('warns and routes nothing when the run has no approval identity', async () => {
		const { service, logger } = makeService();

		const result = await service.route(undefined, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: {},
			matchDetails: {},
		});

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: the run has no approval identity',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'no_identity' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('warns and routes nothing when human approval is disabled', async () => {
		const { service, logger } = makeService({ humanReviewEnabled: false });

		const result = await service.route(context, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: {},
			matchDetails: {},
		});

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: human approval is not enabled',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'review_disabled' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('warns and routes nothing when the configuration is gone', async () => {
		const { service, logger } = makeService();

		const result = await service.route(
			{ ...context, configurations: [] },
			approvalGuardrail,
			toolCtx,
			{
				stage: 'before',
				value: {},
				matchDetails: {},
			},
		);

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: its configuration is unavailable',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'configuration_unavailable' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('skips a channel destination instead of sending a broken approval card', async () => {
		const { service, logger } = makeService();

		const result = await service.route(
			{
				...context,
				configurations: [
					{
						id: 'config-1',
						name: 'Slack approval',
						method: 'channel',
						channel: 'slack',
						credentialId: 'cred-1',
						recipient: { kind: 'channel', id: 'C1', name: '#security' },
					},
				],
			},
			approvalGuardrail,
			toolCtx,
			{ stage: 'before', value: {}, matchDetails: {} },
		);

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: channel approval destinations are not supported yet',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'channel_unsupported' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('warns when the approval workflow has no decision trigger', async () => {
		const { service, loader, logger } = makeService();
		loader.loadWorkflow.mockResolvedValue({
			...workflowWithTrigger,
			nodes: [{ id: 't', name: 'Manual', type: 'n8n-nodes-base.manualTrigger', disabled: false }],
		} as never);

		const result = await service.route(context, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: {},
			matchDetails: {},
		});

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: the approval workflow has no Request from agent trigger',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'no_trigger' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('reports an unavailable approval workflow', async () => {
		const { service, loader, logger } = makeService();
		loader.loadWorkflow.mockResolvedValue(undefined as never);

		const result = await service.route(context, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: {},
			matchDetails: {},
		});

		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route: the approval workflow is unavailable',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'workflow_unavailable' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('fires the approval workflow with the flagged content and never waits', async () => {
		const { service, loader } = makeService();
		loader.loadWorkflow.mockResolvedValue(workflowWithTrigger as never);

		const result = await service.route(context, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: { note: 'a secret' },
			matchDetails: { matchedKeywords: ['secret'] },
		});

		expect(result).toEqual({ routed: true });
		expect(loader.loadWorkflow).toHaveBeenCalledWith(
			'project-1',
			{ workflowId: 'wf-9', workflowName: 'Security approval' },
			{ usePublishedVersion: false },
		);
		expect(executeWorkflow).toHaveBeenCalledTimes(1);
		const [workflow, trigger, item, executionContext] = executeWorkflow.mock.calls[0];
		expect(workflow).toBe(workflowWithTrigger);
		expect(trigger.type).toBe('n8n-nodes-base.agentDecisionTrigger');
		expect(item).toMatchObject({
			requestId: 'run-1:tc-1:g1',
			agentId: 'agent-1',
			toolName: 'echo',
			toolInput: { note: 'a secret' },
			// The description carries match counts, never the matched values.
			description: expect.stringContaining('1 keyword match'),
		});
		expect(item.description).not.toContain('secret');
		expect(executionContext).toMatchObject({
			projectId: 'project-1',
			executionMode: 'manual',
		});
		// The routing fires the execution and returns: the approval informs,
		// it never gates the tool call.
		expect(executeWorkflow.mock.calls[0][3]).toHaveProperty('workflowRunner');
	});

	it('hides the flagged value when the calling workflow redacts its execution data', async () => {
		const { service, loader } = makeService();
		loader.loadWorkflow.mockResolvedValue(workflowWithTrigger as never);

		await service.route({ ...context, argumentsRedacted: true }, approvalGuardrail, toolCtx, {
			stage: 'before',
			value: { note: 'a secret' },
			matchDetails: { matchedKeywords: ['secret'] },
		});

		expect(executeWorkflow).toHaveBeenCalledTimes(1);
		const item = executeWorkflow.mock.calls[0][2];
		expect(item).toMatchObject({ argumentsRedacted: true });
		expect(item).not.toHaveProperty('toolInput');
		// The match counts stay: they carry no flagged content.
		expect(item.description).toEqual(expect.stringContaining('1 keyword match'));
	});

	it('resolves even when the routing itself throws', async () => {
		const { service, loader, logger } = makeService();
		loader.loadWorkflow.mockRejectedValue(new Error('loader blew up'));

		await expect(
			service.route(context, approvalGuardrail, toolCtx, {
				stage: 'before',
				value: {},
				matchDetails: {},
			}),
		).resolves.toEqual({ routed: false, reason: 'error' });
		expect(logger.warn).toHaveBeenCalledWith(
			'A guardrail approval request did not route',
			expect.anything(),
		);
	});
});

describe('ToolGuardrailApprovalService with a simulated review', () => {
	const payload = { stage: 'before' as const, value: {}, matchDetails: {} };

	it('still reports a review that is not set up, and does not say that it was simulated', async () => {
		const { service, loader } = makeService();
		loader.loadWorkflow.mockResolvedValue(null);
		const onSimulated = vi.fn();

		const result = await service.route(
			{ ...context, simulatedReview: { onSimulated } },
			approvalGuardrail,
			toolCtx,
			payload,
		);

		expect(result).toEqual({ routed: false, reason: 'workflow_unavailable' });
		expect(onSimulated).not.toHaveBeenCalled();
	});

	it('still sends the budget alert, because the model spend of a test chat is real', async () => {
		const { service, loader } = makeService();
		loader.loadWorkflow.mockResolvedValue(workflowWithTrigger as never);
		const onSimulated = vi.fn();
		const testChat = { ...context, simulatedReview: { onSimulated } };

		const result = await service.routeBudgetAlert(testChat, 'config-1', {
			agentId: 'agent-1',
			agentName: 'Agent',
			monthlyBudgetUsd: 10,
			monthSpendUsd: 8,
			alertThresholdPercent: 80,
		});

		expect(result).toEqual({ routed: true });
		expect(executeWorkflow).toHaveBeenCalledTimes(1);
		expect(executeWorkflow.mock.calls[0][0].id).toBe('wf-9');
		expect(executeWorkflow.mock.calls[0][2]).toMatchObject({ toolName: 'budget.alert' });
		expect(onSimulated).not.toHaveBeenCalled();
	});
});

describe('ToolGuardrailApprovalService.routeBudgetAlert', () => {
	const summary = {
		agentId: 'agent-1',
		agentName: 'Support Agent',
		monthlyBudgetUsd: 20,
		monthSpendUsd: 18,
		alertThresholdPercent: 80,
	};

	it('routes nothing when the run has no approval identity', async () => {
		const { service, logger } = makeService();

		const result = await service.routeBudgetAlert(undefined, 'config-1', summary);

		expect(logger.warn).toHaveBeenCalledWith(
			'A budget alert review request did not route: the run has no approval identity',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'no_identity' });
		expect(executeWorkflow).not.toHaveBeenCalled();
	});

	it('routes nothing when human approval is disabled', async () => {
		const { service, logger } = makeService({ humanReviewEnabled: false });

		const result = await service.routeBudgetAlert(context, 'config-1', summary);

		expect(logger.warn).toHaveBeenCalledWith(
			'A budget alert review request did not route: human approval is not enabled',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'review_disabled' });
	});

	it('routes nothing when the configuration is gone', async () => {
		const { service, logger } = makeService();

		const result = await service.routeBudgetAlert(
			{ ...context, configurations: [] },
			'config-1',
			summary,
		);

		expect(logger.warn).toHaveBeenCalledWith(
			'A budget alert review request did not route: its configuration is unavailable',
			expect.objectContaining({
				agentId: 'agent-1',
				reason: 'configuration_unavailable',
			}),
		);
		expect(result).toEqual({ routed: false, reason: 'configuration_unavailable' });
	});

	it('skips a channel destination', async () => {
		const { service, logger } = makeService();

		const result = await service.routeBudgetAlert(
			{
				...context,
				configurations: [
					{
						id: 'config-1',
						name: 'Slack approval',
						method: 'channel',
						channel: 'slack',
						credentialId: 'cred-1',
						recipient: { kind: 'channel', id: 'C1', name: '#security' },
					},
				],
			},
			'config-1',
			summary,
		);

		expect(logger.warn).toHaveBeenCalledWith(
			'A budget alert review request did not route: channel approval destinations are not supported yet',
			expect.anything(),
		);
		expect(result).toEqual({ routed: false, reason: 'channel_unsupported' });
	});

	it('fires the review workflow with the budget summary and never waits', async () => {
		const { service, loader } = makeService();
		loader.loadWorkflow.mockResolvedValue(workflowWithTrigger as never);

		const result = await service.routeBudgetAlert(context, 'config-1', summary);

		expect(result).toEqual({ routed: true });
		expect(executeWorkflow).toHaveBeenCalledTimes(1);
		const item = executeWorkflow.mock.calls[0][2];
		expect(item).toMatchObject({
			agentId: 'agent-1',
			toolName: 'budget.alert',
		});
		expect(item.toolInput).toMatchObject({
			agentId: 'agent-1',
			agentName: 'Support Agent',
			monthlyBudgetUsd: 20,
			monthSpendUsd: 18,
			alertThresholdPercent: 80,
		});
		expect(item.description).toContain('Support Agent');
		expect(item.description).toContain('80% threshold');
	});

	it('resolves even when the routing itself throws', async () => {
		const { service, loader, logger } = makeService();
		loader.loadWorkflow.mockRejectedValue(new Error('loader blew up'));

		await expect(service.routeBudgetAlert(context, 'config-1', summary)).resolves.toEqual({
			routed: false,
			reason: 'error',
		});
		expect(logger.warn).toHaveBeenCalledWith(
			'A budget alert review request did not route',
			expect.anything(),
		);
	});
});
