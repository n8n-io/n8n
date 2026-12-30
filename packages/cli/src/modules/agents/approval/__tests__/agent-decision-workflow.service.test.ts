import { z } from 'zod/v3';
import { getAgentRuntimeDefinitionHash } from '../../utils/agent-config-hash';
import type { AgentsConfig } from '@n8n/config';
import { AgentChannelHitlService } from '../agent-channel-hitl.service';
import { AgentEvent, type BuiltTool, type InterruptibleToolContext } from '@n8n/agents';
import type { AgentJsonConfig } from '@n8n/api-types';
import { Container } from '@n8n/di';
import type { IExecutionResponse, WorkflowEntity } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { WorkflowRunner } from '@/workflow-runner';
import { ExecutionService } from '@/executions/execution.service';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../../agent-sandbox-principal';
import * as workflowTools from '../../tools/workflow-tool-factory';
import type { ActiveExecutions } from '@/active-executions';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import type { AgentBackgroundJobService } from '../../background/agent-background-job.service';
import type { AgentBackgroundJob } from '../../entities/agent-background-job.entity';
import type { AgentBackgroundJobRepository } from '../../repositories/agent-background-job.repository';
import type { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';
import { AgentDecisionWorkflowService } from '../agent-decision-workflow.service';
import { encodeReviewRequester } from '../review-requester';

const configuration: AgentJsonConfig = {
	name: 'Reviewer',
	model: 'anthropic/test',
	instructions: 'Review tools',
	hitlConfigurations: [
		{ id: 'review', name: 'Review', method: 'workflow', workflowId: 'workflow' },
	],
};

let definitionHash: string;
beforeAll(() => {
	definitionHash = getAgentRuntimeDefinitionHash(configuration);
});

afterEach(() => {
	vi.restoreAllMocks();
	Container.reset();
});

function workflowPersistence(approvalArgumentsRedacted?: boolean) {
	return {
		threadId: 'thread',
		resourceId: 'resource',
		hostMetadata: {
			...encodeAgentSandboxHostMetadata({
				projectId: 'project',
				principalHash: hashAgentSandboxPrincipal({
					type: 'workflow-execution',
					workflowId: 'caller',
					executionId: 'parent',
				}),
			}),
			workflowCaller: JSON.stringify({ workflowId: 'caller', executionId: 'parent' }),
			...(approvalArgumentsRedacted === undefined ? {} : { approvalArgumentsRedacted }),
		},
	};
}

function setup(
	agentConfiguration: AgentJsonConfig = configuration,
	reviewIds = ['review'],
	metadata?: BuiltTool['metadata'],
) {
	const jobs = mock<AgentBackgroundJobRepository>();
	const executions = mock<ExecutionPersistence>();
	const loader = mock<CallableWorkflowLoader>();
	const jobService = mock<AgentBackgroundJobService>();
	const runtimeConfig = mock<AgentsConfig>({ humanReviewEnabled: true });
	const service = new AgentDecisionWorkflowService(
		loader,
		mock<SubworkflowPolicyChecker>(),
		mock<ActiveExecutions>(),
		jobService,
		jobs,
		executions,
		runtimeConfig,
	);
	const handler = vi.fn().mockResolvedValue('executed');
	const tool: BuiltTool = { name: 'write', description: 'Write a record', handler, metadata };
	const wrapped = service.wrap(
		tool,
		{ type: 'configuration', configurationIds: reviewIds },
		agentConfiguration,
		{
			agentId: 'agent',
			projectId: 'project',
			published: false,
			userId: 'workflow-executor',
		},
	);
	const suspend = vi.fn().mockResolvedValue('waiting');
	const context: InterruptibleToolContext = {
		suspend,
		resumeData: undefined,
		emitEvent: vi.fn(),
		toolCallId: 'call',
		continuation: {
			__agentDecisionWorkflow: true,
			executionId: 'child',
			definitionHash,
			reviewIndex: 0,
		},
		suspendPayload: { type: 'workflow_wait' },
	};
	return {
		runtimeConfig,
		jobs,
		jobService,
		loader,
		executions,
		service,
		tool,
		wrapped,
		handler,
		suspend,
		context,
	};
}

describe('Request from agent workflow approval', () => {
	it('stops the child when request registration fails', async () => {
		const { loader, jobService, wrapped, handler, context } = setup();
		Container.set(WorkflowRunner, mock<WorkflowRunner>());
		const stopping = mock<ExecutionService>();
		Container.set(ExecutionService, stopping);
		vi.spyOn(workflowTools, 'executeWorkflow').mockResolvedValue({
			executionId: 'child',
			status: 'waiting',
		});
		loader.loadWorkflow.mockResolvedValue({
			id: 'decision',
			nodes: [{ name: 'Decision', type: 'n8n-nodes-base.agentDecisionTrigger' }],
			settings: {},
		} as WorkflowEntity);
		jobService.registerWorkflowJob.mockRejectedValue(new Error('Receipt write failed'));
		await expect(
			wrapped.handler?.(
				{},
				{
					...context,
					continuation: undefined,
					suspendPayload: undefined,
					runId: 'run',
					persistence: workflowPersistence(),
				},
			),
		).rejects.toThrow('Receipt write failed');
		expect(stopping.stop).toHaveBeenCalledWith('child', ['decision']);
		expect(handler).not.toHaveBeenCalled();
		expect(context.suspend).not.toHaveBeenCalled();
	});

	it('rejects a decision workflow that is also the calling workflow', async () => {
		const { loader, jobService, wrapped, handler, context } = setup();
		Container.set(WorkflowRunner, mock<WorkflowRunner>());
		const execute = vi.spyOn(workflowTools, 'executeWorkflow');
		loader.loadWorkflow.mockResolvedValue({
			id: 'caller',
			nodes: [{ name: 'Decision', type: 'n8n-nodes-base.agentDecisionTrigger' }],
			settings: {},
		} as WorkflowEntity);
		await expect(
			wrapped.handler?.(
				{},
				{
					...context,
					continuation: undefined,
					suspendPayload: undefined,
					runId: 'run',
					persistence: workflowPersistence(),
				},
			),
		).rejects.toThrow('A decision workflow cannot call itself');
		expect(execute).not.toHaveBeenCalled();
		expect(jobService.registerWorkflowJob).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
		expect(context.suspend).not.toHaveBeenCalled();
	});

	it.each([
		[false, undefined, false, false],
		[true, 3600, false, false],
		[false, 86400, false, false],
		[false, 604800, false, false],
		[false, undefined, true, false],
		[false, undefined, false, true],
		[true, undefined, false, true],
	] as const)(
		'dispatches a decision workflow with redaction=%s, expiry=%s, immediate=%s, and node=%s',
		async (redacted, expirySeconds, immediate, node) => {
			const { loader, jobs, jobService, executions, wrapped, handler, context } = setup(
				{
					...configuration,
					hitlConfigurations: configuration.hitlConfigurations?.map((entry) => ({
						...entry,
						expirySeconds,
					})),
				},
				undefined,
				node
					? {
							kind: 'node',
							nodeType: 'example',
							nodeParameters: {
								destination: "={{ $fromAI('value') }}",
								nodeCredentialType: 'configured-private-value',
							},
						}
					: undefined,
			);
			Container.set(WorkflowRunner, mock<WorkflowRunner>());
			const execute = vi.spyOn(workflowTools, 'executeWorkflow').mockResolvedValue({
				executionId: 'child',
				status: immediate ? 'success' : 'waiting',
			});
			loader.loadWorkflow.mockResolvedValue({
				id: 'decision-workflow',
				nodes: [{ name: 'Request from agent', type: 'n8n-nodes-base.agentDecisionTrigger' }],
				settings: {},
			} as WorkflowEntity);
			jobs.findWorkflowJobByExecutionId.mockResolvedValue({
				id: 'job',
				status: immediate ? 'completed' : 'running',
				result: immediate ? JSON.stringify({ approved: true }) : null,
			} as AgentBackgroundJob);
			executions.findSingleExecution.mockResolvedValue({ status: 'waiting' } as IExecutionResponse);
			const input = {
				value: 'review me',
				recipients: ['reviewer@example.com', 'owner@example.com'],
				changes: {
					count: 4,
					enabled: false,
					details: { note: 'Review this change', password: 'private-value' },
				},
			};
			const safeInput = {
				...input,
				changes: {
					...input.changes,
					details: { ...input.changes.details, password: '[REDACTED]' },
				},
			};
			const result = await wrapped.handler?.(input, {
				...context,
				continuation: undefined,
				suspendPayload: undefined,
				runId: 'run',
				toolCallId: 'call',
				persistence: workflowPersistence(redacted),
				approvalDescription: 'Update the destination.',
			});
			const args = node
				? {
						parameters: { destination: input.value, nodeCredentialType: '[REDACTED]' },
						input: safeInput,
					}
				: safeInput;
			expect(context.emitEvent).toHaveBeenCalledWith({
				type: AgentEvent.ToolApproval,
				phase: 'requested',
				toolCallId: 'call',
				toolName: 'write',
				request: expect.objectContaining({
					type: 'approval',
					workflowId: 'decision-workflow',
					workflowExecutionId: 'child',
					...(redacted
						? { argumentsRedacted: true }
						: { args, description: 'Update the destination.' }),
				}),
			});
			if (redacted) {
				const event = vi.mocked(context.emitEvent!).mock.calls[0][0];
				expect(event).not.toHaveProperty('request.args');
				expect(event).not.toHaveProperty('request.description');
			}
			expect(result).toBe(immediate ? 'executed' : 'waiting');
			expect(handler).toHaveBeenCalledTimes(immediate ? 1 : 0);
			if (immediate) {
				expect(handler).toHaveBeenCalledWith(input, expect.anything());
				expect(context.suspend).not.toHaveBeenCalled();
				expect(context.emitEvent).toHaveBeenLastCalledWith(
					expect.objectContaining({ phase: 'resolved', response: { approved: true } }),
				);
			}
			expect(loader.loadWorkflow).toHaveBeenCalledWith(
				'project',
				expect.objectContaining({ workflowId: 'workflow' }),
				{ usePublishedVersion: false },
			);
			expect(execute).toHaveBeenCalledWith(
				expect.objectContaining({
					settings: expect.objectContaining({ saveDataSuccessExecution: 'all' }),
				}),
				expect.anything(),
				expect.objectContaining({
					requestId: 'run:call',
					toolName: 'write',
					...(redacted
						? { argumentsRedacted: true }
						: { toolInput: safeInput, description: 'Update the destination.' }),
				}),
				expect.objectContaining({
					agentRun: expect.objectContaining({
						workflowCaller: { workflowId: 'caller', executionId: 'parent' },
					}),
				}),
			);
			const request = execute.mock.calls[0][2];
			if (redacted) {
				expect(request).not.toHaveProperty('toolInput');
				expect(request).not.toHaveProperty('description');
			}
			expect(request).not.toHaveProperty('requester');
			const registered = jobService.registerWorkflowJob.mock.calls[0][0];
			if (expirySeconds) {
				const expected = new Date(
					new Date(request.requestedAt as string).getTime() + expirySeconds * 1000,
				);
				expect(registered.timeoutAt).toEqual(expected);
				expect(request.expiresAt).toBe(expected.toISOString());
			} else {
				expect(registered).not.toHaveProperty('timeoutAt');
				expect(request).not.toHaveProperty('expiresAt');
			}

			expect(jobService.registerWorkflowJob).toHaveBeenCalledWith(
				expect.objectContaining({
					kind: 'approval',
					parentRunId: 'run',
					parentAgentId: 'agent',
					executionId: 'child',
				}),
			);
		},
	);

	it.each([true, false])('dispatches a channel request with redaction=%s', async (redacted) => {
		const { service, tool, jobs, executions, context, handler, loader } = setup();
		const channels = mock<AgentChannelHitlService>();
		Container.set(AgentChannelHitlService, channels);
		Container.set(WorkflowRunner, mock<WorkflowRunner>());
		channels.prepareWorkflow.mockResolvedValue({
			id: 'caller',
			name: 'Channel approval',
			nodes: [{ name: 'Request from agent', type: 'n8n-nodes-base.agentDecisionTrigger' }],
			connections: {},
			settings: {},
		} as never);
		const execute = vi
			.spyOn(workflowTools, 'executeWorkflow')
			.mockResolvedValue({ executionId: 'child', status: 'waiting' });
		jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			id: 'job',
			status: 'running',
		} as AgentBackgroundJob);
		executions.findSingleExecution.mockResolvedValue({ status: 'waiting' } as IExecutionResponse);
		const integration = { type: 'slack', credentialId: 'credential' } as const;
		const config = {
			...configuration,
			hitlConfigurations: [
				{
					id: 'review',
					name: 'Channel approval',
					method: 'channel',
					channel: 'slack',
					credentialId: 'credential',
					recipient: { kind: 'user', id: 'U1' },
				},
			],
		} as AgentJsonConfig;
		const wrapped = service.wrap(
			tool,
			{ type: 'configuration', configurationIds: ['review'] },
			config,
			{
				agentId: 'agent',
				projectId: 'project',
				published: false,
				integrations: [integration],
			},
		);
		expect(
			await wrapped.handler?.(
				{ secret: 'hidden' },
				{
					...context,
					continuation: undefined,
					suspendPayload: undefined,
					runId: 'run',
					toolCallId: 'call',
					approvalDescription: 'Update the selected record.',
					persistence: {
						...workflowPersistence(redacted),
						hostMetadata: {
							...workflowPersistence(redacted).hostMetadata,
							...encodeReviewRequester({ id: 'U2', name: 'Alex Example', source: 'slack' }),
						},
					},
				},
			),
		).toBe('waiting');
		expect(channels.prepareWorkflow).toHaveBeenCalledWith(
			config.hitlConfigurations?.[0],
			[integration],
			'project',
			'agent',
		);
		expect(execute.mock.calls[0][2]).toMatchObject({
			...(redacted ? { argumentsRedacted: true } : { description: 'Update the selected record.' }),
			message: expect.stringContaining(
				redacted ? 'hidden by the caller settings' : 'Update the selected record.',
			),
		});
		const request = execute.mock.calls[0][2];
		expect(request.requester).toEqual({ id: 'U2', name: 'Alex Example', source: 'slack' });
		expect(request.message).toContain('Requested by: Alex Example (U2) via slack');
		if (redacted) {
			expect(request).not.toHaveProperty('toolInput');
			expect(request).not.toHaveProperty('description');
			expect(request.message).not.toContain('Update the selected record.');
		}
		expect(context.emitEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				phase: 'requested',
				request: expect.objectContaining({ type: 'approval' }),
			}),
		);
		expect(request.message).toContain('The agent wants to run this tool: write');
		expect(request.message).not.toContain('secret');
		expect(loader.loadWorkflow).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'uses the durable approved=%s result before running the tool',
		async (approved) => {
			const { jobs, wrapped, context, handler } = setup();
			jobs.findWorkflowJobByExecutionId.mockResolvedValue({
				status: 'completed',
				result: JSON.stringify({ approved }),
			} as AgentBackgroundJob);
			const result = await wrapped.handler?.(
				{ value: 1 },
				{ ...context, resumeData: { approved: !approved } },
			);
			expect(context.emitEvent).toHaveBeenCalledWith({
				type: AgentEvent.ToolApproval,
				phase: 'resolved',
				toolCallId: 'call',
				toolName: 'write',
				response: { approved },
			});
			expect(handler).toHaveBeenCalledTimes(approved ? 1 : 0);
			if (approved) expect(result).toBe('executed');
			else expect(result).toMatchObject({ declined: true });
		},
	);

	it('keeps waiting when the persisted request has no decision', async () => {
		const { jobs, executions, wrapped, context, handler, suspend } = setup();
		jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'running',
		} as AgentBackgroundJob);
		executions.findSingleExecution.mockResolvedValue({ status: 'waiting' } as never);
		expect(await wrapped.handler?.({}, { ...context, resumeData: { approved: true } })).toBe(
			'waiting',
		);
		expect(suspend).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				continuation: {
					__agentDecisionWorkflow: true,
					executionId: 'child',
					definitionHash,
					reviewIndex: 0,
				},
			}),
		);
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(['failed', 'cancelled'])(
		'does not execute after the decision workflow is %s',
		async (status) => {
			const { jobs, wrapped, context, handler } = setup();
			jobs.findWorkflowJobByExecutionId.mockResolvedValue({
				status,
				error: 'Review ended',
			} as AgentBackgroundJob);
			await expect(wrapped.handler?.({}, context)).rejects.toThrow('Review ended');
			expect(handler).not.toHaveBeenCalled();
		},
	);

	it('resumes a persisted decision without dispatching another workflow', async () => {
		const { jobs, loader, wrapped, context, handler } = setup();
		jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'completed',
			result: '{"approved":true}',
		} as AgentBackgroundJob);
		await wrapped.handler?.({}, context);
		expect(handler).toHaveBeenCalledOnce();
		expect(loader.loadWorkflow).not.toHaveBeenCalled();
	});

	it('keeps the current approval behavior when no configuration is selected', async () => {
		const { service, tool, handler, suspend, context, loader } = setup();
		const wrapped = service.wrap(tool, undefined, configuration, {
			agentId: 'agent',
			projectId: 'project',
			published: false,
		});
		await wrapped.handler?.({}, { ...context, continuation: undefined, suspendPayload: undefined });
		expect(suspend).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'approval', toolName: 'write' }),
			expect.anything(),
		);
		expect(loader.loadWorkflow).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(['n8n_chat', 'slack', 'telegram', 'discord'])(
		'asks the requester in %s when no interaction is configured',
		async (integrationType) => {
			const { service, tool, handler, suspend, context, loader } = setup();
			const wrapped = service.wrap(tool, undefined, configuration, {
				agentId: 'agent',
				projectId: 'project',
				published: false,
				integrationType,
			});
			await wrapped.handler?.(
				{},
				{ ...context, continuation: undefined, suspendPayload: undefined },
			);
			expect(suspend).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'approval', toolName: 'write' }),
				expect.anything(),
			);
			expect(loader.loadWorkflow).not.toHaveBeenCalled();
			expect(handler).not.toHaveBeenCalled();
			await wrapped.handler?.(
				{},
				{
					...context,
					continuation: suspend.mock.calls[0][1].continuation,
					suspendPayload: suspend.mock.calls[0][0],
					resumeData: { approved: true },
				},
			);
			expect(handler).toHaveBeenCalledOnce();
		},
	);

	it('does not contact external reviewers when the requester declines', async () => {
		const { service, tool, context, suspend, handler, loader, jobService } = setup();
		const wrapped = service.wrap(
			tool,
			{ type: 'configuration', configurationIds: ['review'] },
			configuration,
			{ agentId: 'agent', projectId: 'project', published: false, previewChat: true },
		);
		const initial = {
			...context,
			continuation: undefined,
			suspendPayload: undefined,
			resumeData: undefined,
		};
		await wrapped.handler?.({}, initial);
		const result = await wrapped.handler?.(
			{},
			{
				...initial,
				continuation: suspend.mock.calls[0][1].continuation,
				suspendPayload: suspend.mock.calls[0][0],
				resumeData: { approved: false },
			},
		);
		expect(result).toMatchObject({ declined: true });
		expect(loader.loadWorkflow).not.toHaveBeenCalled();
		expect(jobService.registerWorkflowJob).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it.each([
		['n8n_chat', true, false, 'workflow', true, true, false],
		['n8n_chat', false, true, 'channel', true, true, false],
		['slack', false, false, 'workflow', false, false, false],
		['slack', false, false, 'workflow', true, true, false],
		['slack', false, false, 'workflow', true, false, true],
		['slack', false, false, 'channel', true, true, false],
		['telegram', false, false, 'workflow', true, true, false],
		['discord', false, false, 'channel', true, true, false],
		['webhook', false, false, 'workflow', true, false, false],
	] as const)(
		'asks the requester before review in %s (preview=%s, publishedChat=%s, method=%s, enabled=%s, background=%s, tool can suspend=%s)',
		async (
			integrationType,
			previewChat,
			publishedN8nChat,
			method,
			enabled,
			background,
			toolCanSuspend,
		) => {
			const { service, tool, jobs, executions, loader, context, suspend, handler, runtimeConfig } =
				setup();
			runtimeConfig.backgroundTasksEnabled = enabled;
			Container.set(WorkflowRunner, mock<WorkflowRunner>());
			const execute = vi
				.spyOn(workflowTools, 'executeWorkflow')
				.mockResolvedValue({ executionId: 'child', status: 'waiting' });
			const decisionWorkflow = mock<WorkflowEntity>({
				id: 'decision',
				nodes: [
					{
						id: 'trigger',
						disabled: false,
						name: 'Request from agent',
						type: 'n8n-nodes-base.agentDecisionTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				settings: {},
			});
			loader.loadWorkflow.mockResolvedValue(decisionWorkflow);
			const channels = mock<AgentChannelHitlService>();
			channels.prepareWorkflow.mockResolvedValue(decisionWorkflow);
			Container.set(AgentChannelHitlService, channels);
			const agentConfig: AgentJsonConfig =
				method === 'workflow'
					? configuration
					: {
							...configuration,
							hitlConfigurations: [
								{
									id: 'review',
									name: 'Channel approval',
									method: 'channel',
									channel: 'slack',
									credentialId: 'credential',
									recipient: { kind: 'user', id: 'U1' },
								},
							],
						};
			jobs.findWorkflowJobByExecutionId.mockResolvedValue(
				mock<AgentBackgroundJob>({ id: 'job', status: 'running', workflowId: 'decision' }),
			);
			executions.findSingleExecution.mockResolvedValue(
				mock<IExecutionResponse>({ status: 'waiting' }),
			);
			const wrapped = service.wrap(
				toolCanSuspend ? { ...tool, suspendSchema: z.unknown() } : tool,
				{ type: 'configuration', configurationIds: ['review'] },
				agentConfig,
				{
					agentId: 'agent',
					projectId: 'project',
					published: !previewChat,
					integrationType,
					previewChat,
					publishedN8nChat,
					userId: 'requester',
				},
			);
			const initial: InterruptibleToolContext = {
				...context,
				continuation: undefined,
				suspendPayload: undefined,
				resumeData: undefined,
				runId: 'run',
				toolCallId: 'call',
				approvalDescription: 'Update the selected record.',
				persistence: {
					threadId: 'thread',
					resourceId: 'resource',
					hostMetadata: {
						...encodeAgentSandboxHostMetadata({
							projectId: 'project',
							principalHash: hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'requester' }),
						}),
						...encodeReviewRequester({
							id: 'original-author',
							name: 'Alex Example',
							source: integrationType,
						}),
					},
				},
			};
			await wrapped.handler?.({}, initial);
			expect(execute).not.toHaveBeenCalled();
			expect(suspend.mock.calls[0][1].continuation).not.toHaveProperty('backgroundApproval');
			expect(handler).not.toHaveBeenCalled();
			expect(suspend.mock.calls[0][0]).toMatchObject({
				type: 'approval',
				description: expect.stringContaining('configured reviewers before running this tool'),
			});
			await wrapped.handler?.(
				{},
				{
					...initial,
					continuation: suspend.mock.calls[0][1].continuation,
					suspendPayload: suspend.mock.calls[0][0],
					resumeData: { approved: true },
				},
			);
			const [waiting, options] = suspend.mock.calls[1];
			expect(options.continuation.backgroundApproval).toBe(background ? true : undefined);
			expect(execute.mock.calls[0][2].requester).toEqual({
				id: 'original-author',
				name: 'Alex Example',
				source: integrationType,
			});
			expect(execute.mock.calls[0][3].agentRun).toMatchObject({
				integrationType,
				previewChat,
				publishedN8nChat,
				userId: 'requester',
				threadId: 'thread',
				runId: 'run',
				toolCallId: 'call',
			});
			expect(execute.mock.calls[0][3].agentRun?.workflowCaller).toBeUndefined();
			expect(waiting).toEqual({
				type: 'workflow_wait',
				approval: true,
				...(background ? { backgroundApproval: true } : {}),
				displayName: undefined,
				...(method === 'workflow' ? { workflowId: 'decision', workflowExecutionId: 'child' } : {}),
				title: 'Waiting for approval to run write.',
				components: [
					{ type: 'section', text: 'Update the selected record.' },
					{
						type: 'section',
						text: 'The Agent will continue when the approval request is resolved.',
					},
				],
			});
			// A requester resume cannot turn an unfinished review into an approval.
			await wrapped.handler?.(
				{},
				{
					...initial,
					continuation: options.continuation,
					suspendPayload: waiting,
					resumeData: { approved: true },
				},
			);
			expect(handler).not.toHaveBeenCalled();
			expect(execute).toHaveBeenCalledOnce();
			jobs.findWorkflowJobByExecutionId.mockResolvedValue(
				mock<AgentBackgroundJob>({ status: 'completed', result: '{"approved":true}' }),
			);
			await wrapped.handler?.(
				{},
				{
					...initial,
					continuation: options.continuation,
					suspendPayload: waiting,
					resumeData: { type: 'workflow_finished' },
				},
			);
			expect(handler).toHaveBeenCalledOnce();
		},
	);

	it('rejects a missing review configuration', async () => {
		const { service, tool, context, suspend, handler } = setup();
		const wrapped = service.wrap(
			tool,
			{ type: 'configuration', configurationIds: ['missing'] },
			configuration,
			{ agentId: 'agent', projectId: 'project', published: false, integrationType: 'slack' },
		);
		await expect(
			wrapped.handler?.({}, { ...context, continuation: undefined, suspendPayload: undefined }),
		).rejects.toThrow('A selected human review is unavailable');
		expect(suspend).not.toHaveBeenCalled();
		expect(handler).not.toHaveBeenCalled();
	});

	it('uses an explicit conversation override', () => {
		const { service, tool } = setup();
		const wrapped = service.wrap(tool, { type: 'conversation' }, configuration, {
			agentId: 'agent',
			projectId: 'project',
			published: false,
		});
		expect(wrapped.approval).toMatchObject({ required: true });
		expect(wrapped.resumeSchema).toBeDefined();
	});

	it('continues an approved tool that later parks at its own wait', async () => {
		const { wrapped, handler, context, jobs } = setup();
		await wrapped.handler?.(
			{},
			{
				...context,
				continuation: {
					__agentDecisionWorkflow: true,
					executionId: 'tool-child',
					definitionHash,
					toolSuspended: true,
					toolContinuation: JSON.stringify({ executionId: 'tool-child' }),
				},
			},
		);
		expect(handler).toHaveBeenCalledOnce();
		expect(jobs.findWorkflowJobByExecutionId).not.toHaveBeenCalled();
	});

	it('checks cancellation before it runs an approved tool', async () => {
		const { jobs, wrapped, context, handler } = setup();
		jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'completed',
			result: '{"approved":true}',
		} as AgentBackgroundJob);
		const controller = new AbortController();
		controller.abort(new Error('Caller cancelled'));
		await expect(
			wrapped.handler?.({}, { ...context, abortSignal: controller.signal }),
		).rejects.toThrow('Caller cancelled');
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(['running', 'completed'] as const)(
		'rejects a %s approval after its saved deadline',
		async (status) => {
			const { jobs, jobService, wrapped, context, handler } = setup();
			const timeoutAt = new Date(Date.now() - 1000);
			const job = mock<AgentBackgroundJob>({
				id: 'job',
				kind: 'approval',
				status,
				timeoutAt,
				settledAt: status === 'completed' ? new Date() : null,
				result: '{"approved":true}',
			});
			jobs.findWorkflowJobByExecutionId.mockResolvedValue(job);
			await expect(wrapped.handler?.({}, context)).rejects.toThrow('approval request expired');
			if (status === 'running')
				expect(jobService.expireApprovalJob).toHaveBeenCalledWith(job, { resumeAgent: false });
			else expect(jobService.expireApprovalJob).not.toHaveBeenCalled();
			expect(handler).not.toHaveBeenCalled();
		},
	);

	it('accepts a decision completed before expiry even when the Agent resumes later', async () => {
		const { jobs, wrapped, context, handler } = setup();
		const timeoutAt = new Date(Date.now() - 1000);
		jobs.findWorkflowJobByExecutionId.mockResolvedValue(
			mock<AgentBackgroundJob>({
				kind: 'approval',
				status: 'completed',
				timeoutAt,
				settledAt: new Date(timeoutAt.getTime() - 1000),
				result: '{"approved":true}',
			}),
		);
		await wrapped.handler?.({}, context);
		expect(handler).toHaveBeenCalledOnce();
	});

	it('uses a decision that the expiry sweep settles as on time', async () => {
		const { jobs, jobService, wrapped, context, handler } = setup();
		const timeoutAt = new Date(Date.now() - 1000);
		const running = mock<AgentBackgroundJob>({
			id: 'job',
			kind: 'approval',
			status: 'running',
			timeoutAt,
			settledAt: null,
		});
		jobs.findWorkflowJobByExecutionId.mockResolvedValueOnce(running).mockResolvedValue(
			mock<AgentBackgroundJob>({
				kind: 'approval',
				status: 'completed',
				timeoutAt,
				settledAt: new Date(timeoutAt.getTime() - 1000),
				result: '{"approved":true}',
			}),
		);
		await wrapped.handler?.({}, context);
		expect(jobService.expireApprovalJob).toHaveBeenCalledWith(running, { resumeAgent: false });
		expect(handler).toHaveBeenCalledOnce();
	});

	it('settles a finished decision at the time its workflow stopped', async () => {
		const { jobs, jobService, executions, wrapped, context, handler } = setup();
		const stoppedAt = new Date(Date.now() - 5000);
		jobs.findWorkflowJobByExecutionId
			.mockResolvedValueOnce(
				mock<AgentBackgroundJob>({
					id: 'job',
					kind: 'approval',
					status: 'running',
					timeoutAt: new Date(Date.now() + 60_000),
					settledAt: null,
				}),
			)
			.mockResolvedValue(
				mock<AgentBackgroundJob>({ kind: 'approval', status: 'failed', timeoutAt: null }),
			);
		executions.findSingleExecution.mockResolvedValue({
			status: 'error',
			stoppedAt,
		} as IExecutionResponse);
		await expect(wrapped.handler?.({}, context)).rejects.toThrow();
		expect(jobService.settle).toHaveBeenCalledWith('job', {
			status: 'failed',
			error: 'Decision workflow ended with status error',
			settledAt: stoppedAt,
		});
		expect(handler).not.toHaveBeenCalled();
	});
});

it('does not use a decision after the Agent definition changes', async () => {
	const { wrapped, context, handler, jobs } = setup();
	await expect(
		wrapped.handler?.(
			{},
			{
				...context,
				continuation: {
					__agentDecisionWorkflow: true,
					executionId: 'child',
					definitionHash: 'changed',
				},
			},
		),
	).rejects.toThrow('configuration changed');
	expect(handler).not.toHaveBeenCalled();
	expect(jobs.findWorkflowJobByExecutionId).not.toHaveBeenCalled();
});

it('blocks new configured requests when the feature is disabled', async () => {
	const { wrapped, context, runtimeConfig, loader, handler } = setup();
	Object.defineProperty(runtimeConfig, 'humanReviewEnabled', { value: false });
	await expect(
		wrapped.handler?.({}, { ...context, continuation: undefined, suspendPayload: undefined }),
	).rejects.toThrow('not enabled');
	expect(loader.loadWorkflow).not.toHaveBeenCalled();
	expect(handler).not.toHaveBeenCalled();
});
it('allows a pending request to finish after the feature is disabled', async () => {
	const { wrapped, context, runtimeConfig, jobs, handler } = setup();
	Object.defineProperty(runtimeConfig, 'humanReviewEnabled', { value: false });
	jobs.findWorkflowJobByExecutionId.mockResolvedValue(
		mock<AgentBackgroundJob>({ status: 'completed', result: '{"approved":true}' }),
	);
	await expect(wrapped.handler?.({}, context)).resolves.toBe('executed');
	expect(handler).toHaveBeenCalledOnce();
});
it('does not use a decision for changed custom tool code', async () => {
	const { service, tool, context, handler } = setup();
	const changed = service.wrap(
		tool,
		{ type: 'configuration', configurationIds: ['review'] },
		configuration,
		{ agentId: 'agent', projectId: 'project', published: false },
		{ write: 'changed implementation' },
	);
	await expect(changed.handler?.({}, context)).rejects.toThrow('configuration changed');
	expect(handler).not.toHaveBeenCalled();
});

it('passes the reviewed workflow version to the protected tool', async () => {
	const { wrapped, context, jobs, handler } = setup();
	jobs.findWorkflowJobByExecutionId.mockResolvedValue(
		mock<AgentBackgroundJob>({ status: 'completed', result: '{"approved":true}' }),
	);
	await wrapped.handler?.(
		{},
		{
			...context,
			continuation: {
				__agentDecisionWorkflow: true,
				executionId: 'child',
				definitionHash,
				workflowVersionId: 'reviewed-version',
			},
		},
	);
	expect(handler).toHaveBeenCalledWith(
		{},
		expect.objectContaining({
			continuation: { __agentApprovalWorkflowVersion: 'reviewed-version' },
		}),
	);
});

function crossProjectToolFixture() {
	const fixture = setup(configuration, ['review'], {
		kind: 'workflow',
		workflowId: 'cross-project-tool',
		workflowName: 'Cross Project Tool',
	});
	Container.set(WorkflowRunner, mock<WorkflowRunner>());
	vi.spyOn(workflowTools, 'executeWorkflow').mockResolvedValue({
		executionId: 'child',
		status: 'waiting',
	});
	fixture.loader.loadWorkflow.mockImplementation(
		async (_project, reference) =>
			({
				id: reference.workflowId,
				versionId:
					reference.workflowId === 'cross-project-tool' ? 'tool-version' : 'decision-version',
				nodes: [{ name: 'Decision', type: 'n8n-nodes-base.agentDecisionTrigger' }],
				settings: {},
			}) as WorkflowEntity,
	);
	fixture.jobs.findWorkflowJobByExecutionId.mockResolvedValue(
		mock<AgentBackgroundJob>({ id: 'job', status: 'running' }),
	);
	fixture.executions.findSingleExecution.mockResolvedValue({
		status: 'waiting',
	} as IExecutionResponse);
	const context: InterruptibleToolContext = {
		...fixture.context,
		continuation: undefined,
		suspendPayload: undefined,
		runId: 'run',
		persistence: workflowPersistence(),
	};
	return { ...fixture, context };
}

it('resolves a cross-project workflow tool target and records its version', async () => {
	const { wrapped, context, loader, suspend } = crossProjectToolFixture();
	expect(await wrapped.handler?.({}, context)).toBe('waiting');
	expect(loader.loadWorkflow).toHaveBeenCalledWith(
		'project',
		{ workflowId: 'cross-project-tool', workflowName: 'Cross Project Tool' },
		{ usePublishedVersion: false, includeCrossProjectCallable: true },
	);
	expect(suspend).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({
			continuation: expect.objectContaining({ workflowVersionId: 'tool-version' }),
		}),
	);
});

it('keeps the decision workflow lookup project-scoped for a workflow tool', async () => {
	const { wrapped, context, loader } = crossProjectToolFixture();
	await wrapped.handler?.({}, context);
	// The exact options object fails if a cross-project flag leaks into this lookup.
	expect(loader.loadWorkflow).toHaveBeenCalledWith(
		'project',
		{ workflowId: 'workflow', workflowName: 'Review' },
		{ usePublishedVersion: false },
	);
});
it('does not treat an unknown continuation as a prior approval', async () => {
	const { wrapped, context, handler } = setup();
	await expect(
		wrapped.handler?.({}, { ...context, continuation: { executionId: 'unrecognized-child' } }),
	).rejects.toThrow('continuation is invalid');
	expect(handler).not.toHaveBeenCalled();
});

function sequenceFixture(metadata?: BuiltTool['metadata']) {
	const config: AgentJsonConfig = {
		...configuration,
		hitlConfigurations: [
			{ id: 'first', name: 'First', method: 'workflow', workflowId: 'workflow-first' },
			{ id: 'second', name: 'Second', method: 'workflow', workflowId: 'workflow-second' },
		],
	};
	const fixture = setup(config, ['second', 'first'], metadata);
	Container.set(WorkflowRunner, mock<WorkflowRunner>());
	fixture.loader.loadWorkflow.mockImplementation(
		async (_project, reference) =>
			({
				id: reference.workflowId,
				nodes: [{ name: 'Decision', type: 'n8n-nodes-base.agentDecisionTrigger' }],
				settings: {},
			}) as WorkflowEntity,
	);
	const execute = vi
		.spyOn(workflowTools, 'executeWorkflow')
		.mockImplementation(async (workflow) => ({
			executionId: `child-${workflow.id}`,
			status: 'waiting',
		}));
	const context: InterruptibleToolContext = {
		...fixture.context,
		continuation: undefined,
		suspendPayload: undefined,
		runId: 'run',
		persistence: workflowPersistence(),
	};
	return { ...fixture, config, context, execute };
}

describe('ordered human reviews', () => {
	it.each([true, false])(
		'runs in assignment order and stops when the last review approves=%s',
		async (approved) => {
			const fixture = sequenceFixture();
			fixture.jobs.findWorkflowJobByExecutionId.mockImplementation(
				async (id) =>
					({
						status: 'completed',
						result: JSON.stringify({ approved: id === 'child-workflow-second' || approved }),
					}) as AgentBackgroundJob,
			);
			expect(await fixture.wrapped.handler?.({ value: 'original' }, fixture.context)).toEqual(
				approved ? 'executed' : { declined: true, message: 'Tool "write" was not approved' },
			);
			expect(fixture.execute.mock.calls.map(([workflow]) => workflow.id)).toEqual([
				'workflow-second',
				'workflow-first',
			]);
			expect(fixture.handler).toHaveBeenCalledTimes(approved ? 1 : 0);
			if (approved)
				expect(fixture.handler).toHaveBeenCalledWith({ value: 'original' }, expect.anything());
		},
	);
	it('keeps every review bound to the same workflow tool version', async () => {
		const fixture = sequenceFixture({ kind: 'workflow', workflowId: 'protected' });
		let version = 0;
		fixture.loader.loadWorkflow.mockImplementation(
			async (_project, reference) =>
				({
					id: reference.workflowId,
					versionId:
						reference.workflowId === 'protected' ? `version-${++version}` : 'decision-version',
					nodes: [{ name: 'Decision', type: 'n8n-nodes-base.agentDecisionTrigger' }],
					settings: {},
				}) as WorkflowEntity,
		);
		fixture.jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'completed',
			result: '{"approved":true}',
		} as AgentBackgroundJob);
		await expect(fixture.wrapped.handler?.({}, fixture.context)).rejects.toThrow(
			'tool workflow changed',
		);
		expect(fixture.execute).toHaveBeenCalledOnce();
		expect(fixture.handler).not.toHaveBeenCalled();
	});
	it('resumes a suspended protected tool without repeating its reviews', async () => {
		const fixture = sequenceFixture();
		fixture.jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'completed',
			result: '{"approved":true}',
		} as AgentBackgroundJob);
		fixture.handler.mockImplementationOnce(async (_input, context) =>
			context.suspend(
				{ type: 'workflow_wait' },
				{ continuation: { executionId: 'protected-child' } },
			),
		);
		expect(await fixture.wrapped.handler?.({}, fixture.context)).toBe('waiting');
		const continuation = fixture.suspend.mock.calls[0][1]?.continuation;
		expect(continuation).toMatchObject({
			reviewIndex: 1,
			toolSuspended: true,
			executionId: 'protected-child',
		});
		expect(await fixture.wrapped.handler?.({}, { ...fixture.context, continuation })).toBe(
			'executed',
		);
		expect(fixture.execute).toHaveBeenCalledTimes(2);
		expect(fixture.handler).toHaveBeenLastCalledWith(
			{},
			expect.objectContaining({ continuation: { executionId: 'protected-child' } }),
		);
	});

	it('rejects a suspended tool continuation that does not point at the last review', async () => {
		const fixture = sequenceFixture();
		const continuation = {
			__agentDecisionWorkflow: true,
			executionId: 'protected-child',
			definitionHash: getAgentRuntimeDefinitionHash(fixture.config),
			reviewIndex: 0,
			toolSuspended: true,
		};
		await expect(
			fixture.wrapped.handler?.({}, { ...fixture.context, continuation }),
		).rejects.toThrow('The human review continuation is invalid');
		expect(fixture.handler).not.toHaveBeenCalled();
		expect(fixture.execute).not.toHaveBeenCalled();

		// The same continuation at the last review resumes the tool.
		await expect(
			fixture.wrapped.handler?.(
				{},
				{ ...fixture.context, continuation: { ...continuation, reviewIndex: 1 } },
			),
		).resolves.toBe('executed');
		expect(fixture.handler).toHaveBeenCalledOnce();
	});

	it('simulates every review in a test chat after the requester confirms', async () => {
		const fixture = sequenceFixture();
		const onSimulated = vi.fn();
		const wrapped = fixture.service.wrap(
			fixture.tool,
			{ type: 'configuration', configurationIds: ['second', 'first'] },
			fixture.config,
			{
				agentId: 'agent',
				projectId: 'project',
				published: false,
				previewChat: true,
				simulatedReview: { onSimulated },
			},
		);

		// The requester still confirms in the chat, and the card says that no reviewer gets a request.
		expect(await wrapped.handler?.({ value: 'original' }, fixture.context)).toBe('waiting');
		expect(fixture.suspend.mock.calls[0][0]).toMatchObject({
			type: 'approval',
			description: expect.stringContaining('No reviewer gets a request.'),
		});
		expect(fixture.handler).not.toHaveBeenCalled();

		const result = await wrapped.handler?.(
			{ value: 'original' },
			{
				...fixture.context,
				continuation: fixture.suspend.mock.calls[0][1].continuation,
				suspendPayload: fixture.suspend.mock.calls[0][0],
				resumeData: { approved: true },
			},
		);

		expect(result).toBe('executed');
		expect(fixture.handler).toHaveBeenCalledExactlyOnceWith(
			{ value: 'original' },
			expect.anything(),
		);
		expect(onSimulated).toHaveBeenCalledWith('call');
		expect(fixture.execute).not.toHaveBeenCalled();
		expect(fixture.jobService.registerWorkflowJob).not.toHaveBeenCalled();
	});

	it('does not run the tool in a replay of a held action, which cannot wait for a review', async () => {
		const fixture = sequenceFixture();

		await expect(fixture.wrapped.handler?.({}, { toolCallId: 'call' })).rejects.toThrow(
			'Approval requires a resumable tool',
		);

		expect(fixture.handler).not.toHaveBeenCalled();
		expect(fixture.execute).not.toHaveBeenCalled();
	});

	it('does not send a later request after rejection', async () => {
		const fixture = sequenceFixture();
		fixture.jobs.findWorkflowJobByExecutionId.mockResolvedValue({
			status: 'completed',
			result: '{"approved":false}',
		} as AgentBackgroundJob);
		expect(await fixture.wrapped.handler?.({}, fixture.context)).toMatchObject({ declined: true });
		expect(fixture.execute).toHaveBeenCalledOnce();
		expect(fixture.handler).not.toHaveBeenCalled();
	});
	it('resumes the second review from its continuation without repeating the first', async () => {
		const fixture = sequenceFixture();
		let secondResolved = false;
		fixture.jobs.findWorkflowJobByExecutionId.mockImplementation(async (id) =>
			id === 'child-workflow-second' || secondResolved
				? ({ status: 'completed', result: '{"approved":true}' } as AgentBackgroundJob)
				: ({ status: 'running' } as AgentBackgroundJob),
		);
		fixture.executions.findSingleExecution.mockResolvedValue({
			status: 'waiting',
		} as IExecutionResponse);
		expect(await fixture.wrapped.handler?.({}, fixture.context)).toBe('waiting');
		expect(fixture.handler).not.toHaveBeenCalled();
		const continuation = fixture.suspend.mock.calls[0][1]?.continuation;
		expect(continuation).toMatchObject({ executionId: 'child-workflow-first', reviewIndex: 1 });
		secondResolved = true;
		const restored = fixture.service.wrap(
			fixture.tool,
			{ type: 'configuration', configurationIds: ['second', 'first'] },
			fixture.config,
			{ agentId: 'agent', projectId: 'project', published: false },
		);
		expect(
			await restored.handler?.(
				{},
				{ ...fixture.context, continuation, suspendPayload: fixture.suspend.mock.calls[0][0] },
			),
		).toBe('executed');
		expect(fixture.execute).toHaveBeenCalledTimes(2);
		expect(fixture.handler).toHaveBeenCalledOnce();
	});
});
