import {
	AgentEvent,
	encodeEpisodicScopeMetadata,
	getInlineDelegateSubAgentToolOptions,
	INLINE_SUB_AGENT_ID,
	type CredentialProvider,
	type GenerateResult,
} from '@n8n/agents';
import type { SubAgentSource } from '@n8n/api-types';
import type { Mocked } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { NotFoundError, OperationalError, UserError } from '@n8n/errors';

import { AgentExecutionRecordingError } from '../../agent-execution-recording.error';
import {
	encodeAgentSandboxHostMetadata,
	hashAgentSandboxPrincipal,
} from '../../agent-sandbox-principal';
import { createN8nDelegateSubAgentTool } from '../delegate-sub-agent-tool';
import { formatSubAgentToolOutput } from '../format-sub-agent-tool-output';
import type { SubAgentRunResult, SubAgentRunner } from '../sub-agent-runner';

const planTask = {
	planId: '00000000-0000-4000-a000-000000000001',
	planTaskId: '00000000-0000-4000-a000-000000000002',
};
const projectId = 'project-1';
const parentAgentId = 'parent-agent-1';

const source: SubAgentSource = {
	agentId: 'agent-2',
};

const generateResult: GenerateResult = {
	runId: 'child-run-1',
	finishReason: 'stop',
	usage: {
		promptTokens: 10,
		completionTokens: 5,
		totalTokens: 15,
		cost: 0.01,
	},
	messages: [
		{
			role: 'assistant',
			type: 'llm',
			content: [
				{ type: 'text', text: 'Preamble' },
				{ type: 'text', text: 'Child answer' },
			],
		},
	],
	getState: () => {
		throw new Error('not implemented');
	},
};

const foregroundResult: SubAgentRunResult = {
	taskPath: '/root/research_api_0',
	threadId: 'child-thread-1',
	status: 'completed',
	result: generateResult,
};

describe('createN8nDelegateSubAgentTool', () => {
	let runner: Mocked<SubAgentRunner>;
	let credentialProvider: Mocked<CredentialProvider>;

	beforeEach(() => {
		vi.clearAllMocks();
		runner = mock<SubAgentRunner>();
		runner.run.mockResolvedValue(foregroundResult);
		credentialProvider = mock<CredentialProvider>();
	});

	it('forwards inline sub-agent runtime options into delegate tool metadata', () => {
		const resolveInlineSubAgentProviderTools = vi.fn().mockReturnValue([]);
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
			resolveInlineSubAgentProviderTools,
		});

		const inlineOptions = getInlineDelegateSubAgentToolOptions(tool);
		expect(inlineOptions?.resolveInlineSubAgentProviderTools).toBe(
			resolveInlineSubAgentProviderTools,
		);
		expect(inlineOptions?.shouldRetrySubAgentResumeError?.(new OperationalError('temporary'))).toBe(
			true,
		);
		expect(inlineOptions?.shouldRetrySubAgentResumeError?.(new UserError('terminal'))).toBe(false);
		expect(
			inlineOptions?.shouldRetrySubAgentResumeError?.(
				new AgentExecutionRecordingError({
					phase: 'create',
					cause: new Error('database unavailable'),
				}),
			),
		).toBe(true);
		for (const executionStarted of [false, true]) {
			expect(
				inlineOptions?.shouldRetrySubAgentResumeError?.(
					new AgentExecutionRecordingError({
						phase: 'finalize',
						executionId: 'execution-1',
						executionStarted,
						cause: new Error('database unavailable'),
					}),
				),
			).toBe(false);
		}
	});

	it('builds a delegate tool that calls the foreground runner with a configured source', async () => {
		const executionCounter = {
			incrementMessageCount: vi.fn(),
			incrementToolCallCount: vi.fn(),
			incrementTokenCount: vi.fn(),
		};
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
			policy: { maxChildren: 2 },
		});

		await expect(
			tool.handler?.(
				{
					subAgentId: 'agent-2',
					taskName: 'Research API',
					goal: 'Find the API behavior.',
					context: 'Focus on auth endpoints.',
					expectedOutput: 'A short summary.',
				},
				{
					runId: 'parent-run-1',
					toolCallId: 'tool-call-1',
					executionCounter,
					persistence: {
						threadId: 'parent',
						resourceId: 'resource',
						hostMetadata: { n8nPlanTask: planTask },
					},
				},
			),
		).resolves.toMatchObject({
			status: 'completed',
			taskPath: '/root/research_api_0',
			runId: 'child-run-1',
			threadId: 'child-thread-1',
			answer: 'Preamble\nChild answer',
		});

		expect(runner.run).toHaveBeenCalledWith(
			{
				goal: 'Find the API behavior.',
				context: 'Focus on auth endpoints.',
				expectedOutput: 'A short summary.',
				source,
				parentThreadId: 'parent',
				parentResourceId: 'resource',
				policy: { maxChildren: 2 },
				taskPath: '/root/research_api_0',
			},
			expect.objectContaining({
				planTask,
				projectId,
				credentialProvider,
				executionCounter: expect.any(Object),
			}),
		);
	});

	it('forwards the parent persistence scope to the runner', async () => {
		const principalHash = hashAgentSandboxPrincipal({ type: 'n8n-user', userId: 'user-1' });
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{
				runId: 'parent-run-1',
				persistence: {
					threadId: 'parent-thread-1',
					resourceId: 'resource-1',
					hostMetadata: {
						...encodeAgentSandboxHostMetadata({ projectId, principalHash }),
						n8nExecutionId: 'parent-execution-1',
					},
				},
			},
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.objectContaining({
				parentThreadId: 'parent-thread-1',
				parentExecutionId: 'parent-execution-1',
				parentResourceId: 'resource-1',
				parentSandboxPrincipalHash: principalHash,
			}),
			expect.any(Object),
		);
	});

	it.each([
		[
			'every thread of an app visitor',
			'app:app-1:user:user-1',
			expect.stringMatching(/^parent-agent-1:app-visitor:[\w-]{43}:\d{4}-\d{2}-\d{2}$/),
		],
		['the parent thread', 'resource-1', 'parent-thread-1'],
	])('charges the child to the root session bucket of %s', async (_, resourceId, expectedKey) => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
			parentBudget: { enabled: true, sessionCostCapUsd: 2 },
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-1', persistence: { threadId: 'parent-thread-1', resourceId } },
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.any(Object),
			expect.objectContaining({
				rootSessionId: expectedKey,
				rootSessionCapUsd: 2,
				budgetForwarded: true,
			}),
		);
	});

	it('forwards the parent episodic scope decision to the runner context', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{
				runId: 'parent-run-1',
				persistence: {
					threadId: 'parent-thread-1',
					resourceId: 'task:task-1',
					hostMetadata: encodeEpisodicScopeMetadata({ disabled: true }),
				},
			},
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.any(Object),
			expect.objectContaining({ parentEpisodicScope: { disabled: true } }),
		);
	});

	it('does not hand a resolved parent scope to the child', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{
				runId: 'parent-run-1',
				persistence: {
					threadId: 'parent-thread-1',
					resourceId: 'task:task-1',
					hostMetadata: encodeEpisodicScopeMetadata({
						writeScopeId: 'slack:T1:C1',
						readScopeIds: ['slack:T1:C1'],
					}),
				},
			},
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.any(Object),
			expect.not.objectContaining({ parentEpisodicScope: expect.anything() }),
		);
	});

	it('forwards the parent telemetry from the tool context to the foreground runner', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});
		const parentTelemetry = {
			enabled: true,
			recordInputs: true,
			recordOutputs: true,
			integrations: [],
			functionId: 'parent-agent',
		};

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-1', parentTelemetry },
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.any(Object),
			expect.objectContaining({ telemetry: parentTelemetry }),
		);
	});

	it('passes the ctx of the parent run to the runner context', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});
		const hostContext = { requester: { id: 'user-1', type: 'person' } };

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-1', hostContext },
		);
		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-2' },
		);

		expect(runner.run).toHaveBeenNthCalledWith(
			1,
			expect.any(Object),
			expect.objectContaining({ ctx: hostContext }),
		);
		expect(runner.run).toHaveBeenNthCalledWith(
			2,
			expect.any(Object),
			expect.objectContaining({ ctx: {} }),
		);
	});

	it('omits telemetry from the runner context when the parent run has none', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-1' },
		);

		expect(runner.run.mock.calls[0]?.[1]).not.toHaveProperty('telemetry');
	});

	it('selects a configured n8n agent source by subAgentId', async () => {
		const selectedSource: SubAgentSource = { agentId: 'agent-2' };
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: {
				'agent-2': selectedSource,
			},
			availableSubAgents: [
				{
					id: 'agent-2',
					name: 'Research Agent',
					useWhen: 'Use for research tasks.',
				},
			],
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{ runId: 'parent-run-1' },
		);

		expect(runner.run).toHaveBeenCalledWith(
			expect.objectContaining({
				source: selectedSource,
			}),
			expect.any(Object),
		);
	});

	it('returns a failed tool output when the foreground runner throws', async () => {
		runner.run.mockRejectedValue(new Error('child failed'));
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});

		await expect(
			tool.handler?.(
				{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
				{ runId: 'parent-run-1' },
			),
		).resolves.toMatchObject({
			status: 'failed',
			taskPath: '/root/research_api_0',
			answer: '',
			error: 'child failed',
		});
	});

	it('routes self-delegation through the foreground runner with the parent source', async () => {
		const tool = createN8nDelegateSubAgentTool({
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			parentAgentId: 'parent-agent-1',
			credentialProvider,
			runType: 'production',
		});

		await expect(
			tool.handler?.(
				{
					subAgentId: INLINE_SUB_AGENT_ID,
					taskName: 'Research API',
					goal: 'Find behavior.',
					difficulty: 'high',
				},
				{ runId: 'parent-run-1' },
			),
		).resolves.toMatchObject({
			status: 'completed',
			taskPath: '/root/research_api_0',
			answer: 'Preamble\nChild answer',
		});

		expect(runner.run).toHaveBeenCalledWith(
			{
				goal: 'Find behavior.',
				source: { agentId: 'parent-agent-1' },
				taskPath: '/root/research_api_0',
			},
			expect.objectContaining({
				parentAgentId: 'parent-agent-1',
				selfDelegationDifficulty: 'high',
			}),
		);
	});

	it('fails loudly when an inline sub-agent has no parent identity', async () => {
		const tool = createN8nDelegateSubAgentTool({
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		} as unknown as Parameters<typeof createN8nDelegateSubAgentTool>[0]);

		await expect(
			tool.handler?.(
				{
					subAgentId: INLINE_SUB_AGENT_ID,
					taskName: 'Research API',
					goal: 'Find behavior.',
				},
				{ runId: 'parent-run-1' },
			),
		).resolves.toMatchObject({
			status: 'failed',
			answer: '',
			error: 'Inline sub-agent parent Agent identity is missing',
		});
		expect(runner.run).not.toHaveBeenCalled();
	});

	it('routes a configured child resume to the exact persisted checkpoint', async () => {
		runner.resumeForeground.mockResolvedValue(foregroundResult);
		const parentExecutionCounter = {
			incrementMessageCount: vi.fn(),
			incrementToolCallCount: vi.fn(),
			incrementTokenCount: vi.fn(),
		};
		const tool = createN8nDelegateSubAgentTool({
			runBackgroundSubAgent: async () => ({ status: 'started', jobId: 'background-job-1' }),
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});
		const resumeSubAgent = getInlineDelegateSubAgentToolOptions(tool)?.resumeSubAgent;
		expect(resumeSubAgent).toBeDefined();

		const request = {
			subAgentId: 'agent-2',
			taskName: 'Research API',
			goal: 'Find behavior.',
			taskPath: '/root/research_api_0' as const,
			childCount: 0,
			childRunId: 'child-run-1',
			childToolCallId: 'child-tool-call-1',
			childThreadId: 'child-thread-1',
			resumeData: { approved: true },
			resumeContext: { agentId: 'agent-2', versionId: 'version-7' },
			parentThreadId: 'parent-thread-1',
			parentExecutionCounter,
			parentHostMetadata: { n8nPlanTask: planTask },
		};

		await expect(
			resumeSubAgent?.(request, { runInlineSubAgent: vi.fn(), emitChunk: vi.fn() }),
		).resolves.toMatchObject({
			status: 'completed',
			taskPath: '/root/research_api_0',
			runId: 'child-run-1',
		});
		expect(runner.resumeForeground).toHaveBeenCalledWith(
			request,
			expect.objectContaining({ executionCounter: parentExecutionCounter, planTask }),
		);
	});

	it('routes self-delegation resume and cancellation through the parent source', async () => {
		runner.resumeForeground.mockResolvedValue(foregroundResult);
		const tool = createN8nDelegateSubAgentTool({
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			parentAgentId: 'parent-agent-1',
			credentialProvider,
			runType: 'production',
		});
		const { resumeSubAgent, cancelSubAgent } = getInlineDelegateSubAgentToolOptions(tool) ?? {};
		const request = {
			subAgentId: INLINE_SUB_AGENT_ID,
			taskName: 'Research API',
			goal: 'Find behavior.',
			difficulty: 'high' as const,
			taskPath: '/root/research_api_0' as const,
			childCount: 0,
			childRunId: 'child-run-1',
			childToolCallId: 'child-tool-call-1',
			childThreadId: 'child-thread-1',
			resumeData: { approved: true },
			resumeContext: { agentId: 'parent-agent-1' },
			reason: 'take another approach',
		};

		await resumeSubAgent?.(request, { runInlineSubAgent: vi.fn(), emitChunk: vi.fn() });
		await cancelSubAgent?.(request, { runInlineSubAgent: vi.fn(), emitChunk: vi.fn() });

		expect(runner.resumeForeground).toHaveBeenCalledWith(
			request,
			expect.objectContaining({ selfDelegationDifficulty: 'high' }),
			'parent-agent-1',
		);
		expect(runner.cancelForeground).toHaveBeenCalledWith(request, 'parent-agent-1');
	});

	it.each([
		{
			name: 'expired checkpoint',
			error: new UserError('This action has expired and cannot be resumed'),
		},
		{
			name: 'missing pinned version',
			error: new NotFoundError('Version "version-7" not found for agent "agent-2"'),
		},
	])('finishes a configured child resume when the $name error is terminal', async ({ error }) => {
		runner.resumeForeground.mockRejectedValue(error);
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});
		const suspend = vi.fn().mockResolvedValue(undefined);
		const emitEvent = vi.fn();

		const result = await tool.handler?.(
			{ subAgentId: 'agent-2', taskName: 'Research API', goal: 'Find behavior.' },
			{
				runId: 'parent-run-1',
				toolCallId: 'parent-tool-call-1',
				resumeData: { approved: true },
				suspendPayload: { type: 'approval', toolName: 'http_request', args: {} },
				continuation: {
					runId: 'child-run-1',
					toolCallId: 'child-tool-call-1',
					taskPath: '/root/research_api_0',
					subAgentId: 'agent-2',
					childCount: 0,
					threadId: 'child-thread-1',
					resumeContext: { agentId: 'agent-2', versionId: 'version-7' },
				},
				suspend,
				emitEvent,
			},
		);

		expect(result).toMatchObject({
			status: 'failed',
			taskPath: '/root/research_api_0',
			answer: '',
			error: error.message,
		});
		expect(suspend).not.toHaveBeenCalled();
		expect(emitEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				type: AgentEvent.SubAgentCompleted,
				status: 'failed',
				taskPath: '/root/research_api_0',
				error: error.message,
			}),
		);
	});

	it('routes configured child cancellation without resuming the child', async () => {
		const tool = createN8nDelegateSubAgentTool({
			parentAgentId,
			runner,
			sourcesById: { 'agent-2': source },
			projectId,
			credentialProvider,
			runType: 'production',
		});
		const cancelSubAgent = getInlineDelegateSubAgentToolOptions(tool)?.cancelSubAgent;
		expect(cancelSubAgent).toBeDefined();
		const request = {
			subAgentId: 'agent-2',
			taskName: 'Research API',
			goal: 'Find behavior.',
			taskPath: '/root/research_api_0' as const,
			childCount: 0,
			childRunId: 'child-run-1',
			childToolCallId: 'child-tool-call-1',
			resumeContext: { agentId: 'agent-2', versionId: 'version-7' },
			reason: 'take another approach',
		};

		await cancelSubAgent?.(request, { runInlineSubAgent: vi.fn(), emitChunk: vi.fn() });

		expect(runner.cancelForeground).toHaveBeenCalledWith(request);
		expect(runner.resumeForeground).not.toHaveBeenCalled();
	});
});

describe('formatSubAgentToolOutput', () => {
	it('keeps child metadata compact for the parent model', () => {
		expect(formatSubAgentToolOutput(foregroundResult)).toEqual({
			status: 'completed',
			taskPath: '/root/research_api_0',
			runId: 'child-run-1',
			threadId: 'child-thread-1',
			answer: 'Preamble\nChild answer',
			usage: {
				promptTokens: 10,
				completionTokens: 5,
				totalTokens: 15,
				cost: 0.01,
			},
			finishReason: 'stop',
		});
	});

	it('tells the parent model when the child files could not be listed', () => {
		const filesError = 'The files of the sub-agent could not be listed';

		expect(formatSubAgentToolOutput({ ...foregroundResult, filesError })).toMatchObject({
			status: 'completed',
			filesError,
		});
	});
});
