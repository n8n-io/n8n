import { readPlanTaskContext } from '../plans/agent-plan-task-context';
import {
	createDelegateSubAgentTool,
	type CreateDelegateSubAgentToolOptions,
	INLINE_SUB_AGENT_ID,
	type InlineSubAgentProviderToolsResolver,
	type ModelConfig,
	readEpisodicScopeDecision,
	type SubAgentTaskDifficulty,
} from '@n8n/agents';
import type { BudgetGuardrailConfig, SubAgentRunPolicy, SubAgentSource } from '@n8n/api-types';

import { ResponseError, OperationalError, UserError } from '@n8n/errors';

import { AgentExecutionRecordingError } from '../agent-execution-recording.error';
import { budgetSessionKey } from '../budget-guardrail';
import { resolveSandboxFileRefs } from '../agent-sandbox-files.service';
import { decodeAgentSandboxHostMetadata } from '../agent-sandbox-principal';
import { hostMetadataExecutionId } from '../types/agent-queued-message';
import { getRunOperationContext } from '../utils/run-operation-context';
import { formatSubAgentToolOutput } from './format-sub-agent-tool-output';
import type { SubAgentRunContext, SubAgentRunner } from './sub-agent-runner';

export interface CreateN8nDelegateSubAgentToolOptions extends SubAgentRunContext {
	runner: SubAgentRunner;
	/** Budget on the agent that owns this delegate tool. Not the root cap once forwarded. */
	parentBudget?: BudgetGuardrailConfig;
	sourcesById: Record<string, SubAgentSource>;
	availableSubAgents?: NonNullable<CreateDelegateSubAgentToolOptions['availableSubAgents']>;
	policy?: SubAgentRunPolicy;
	inlineSubAgentModelsByDifficulty?: Partial<Record<SubAgentTaskDifficulty, ModelConfig>>;
	resolveInlineSubAgentProviderTools?: InlineSubAgentProviderToolsResolver;
	runBackgroundSubAgent?: CreateDelegateSubAgentToolOptions['runBackgroundSubAgent'];
}

export function createN8nDelegateSubAgentTool(options: CreateN8nDelegateSubAgentToolOptions) {
	const {
		runner,
		sourcesById,
		availableSubAgents,
		policy,
		inlineSubAgentModelsByDifficulty,
		resolveInlineSubAgentProviderTools,
		runBackgroundSubAgent,
		parentBudget,
		...runContext
	} = options;

	return createDelegateSubAgentTool({
		...(availableSubAgents !== undefined ? { availableSubAgents } : {}),
		...(policy !== undefined ? { policy } : {}),
		...(inlineSubAgentModelsByDifficulty !== undefined ? { inlineSubAgentModelsByDifficulty } : {}),
		...(resolveInlineSubAgentProviderTools !== undefined
			? { resolveInlineSubAgentProviderTools }
			: {}),
		shouldRetrySubAgentResumeError,
		runBackgroundSubAgent,
		runSubAgent: async (request, helpers) => {
			const isSelfDelegation = request.subAgentId === INLINE_SUB_AGENT_ID;
			const selectedSource = selectSubAgentSource({
				sourcesById,
				subAgentId: request.subAgentId,
				parentAgentId: runContext.parentAgentId,
			});
			if (!selectedSource) {
				return {
					status: 'failed',
					taskPath: request.taskPath,
					answer: '',
					error: `No configured subagent matched "${request.subAgentId}". Use "inline" for an inline sub-agent, or pass one of the configured subagent IDs.`,
				};
			}
			const parentSandboxScope = decodeAgentSandboxHostMetadata(request.parentHostMetadata);
			// A child never inherits a parent's scope, but it must not re-enable memory the parent turned off.
			const parentDecision = readEpisodicScopeDecision(request.parentHostMetadata);
			const parentEpisodicScope =
				parentDecision && 'disabled' in parentDecision ? parentDecision : undefined;
			const parentExecutionId = hostMetadataExecutionId(request.parentHostMetadata);

			const result = await runner.run(
				{
					goal: request.goal,
					source: selectedSource,
					...(request.context !== undefined ? { context: request.context } : {}),
					...(request.expectedOutput !== undefined
						? { expectedOutput: request.expectedOutput }
						: {}),
					...(request.fileIds !== undefined
						? {
								fileIds:
									request.parentThreadId !== undefined
										? await resolveSandboxFileRefs(request.fileIds, {
												projectId: runContext.projectId,
												threadId: request.parentThreadId,
											})
										: request.fileIds,
							}
						: {}),
					...(policy !== undefined ? { policy } : {}),
					...(request.parentThreadId !== undefined
						? { parentThreadId: request.parentThreadId }
						: {}),
					...(parentExecutionId !== undefined ? { parentExecutionId } : {}),
					...(request.parentResourceId !== undefined
						? { parentResourceId: request.parentResourceId }
						: {}),
					...(parentSandboxScope?.projectId === runContext.projectId
						? { parentSandboxPrincipalHash: parentSandboxScope.principalHash }
						: {}),
					taskPath: request.taskPath,
				},
				{
					...runContext,
					ctx: getRunOperationContext(request.parentHostContext),
					...(parentEpisodicScope !== undefined ? { parentEpisodicScope } : {}),
					planTask: readPlanTaskContext(request.parentHostMetadata),
					...rootBudgetSession(runContext, parentBudget, {
						threadId: request.parentThreadId,
						resourceId: request.parentResourceId,
					}),
					...(request.parentExecutionCounter !== undefined
						? { executionCounter: request.parentExecutionCounter }
						: {}),
					...(request.parentAbortSignal !== undefined
						? { abortSignal: request.parentAbortSignal }
						: {}),
					...(request.parentTelemetry !== undefined ? { telemetry: request.parentTelemetry } : {}),
					onChunk: helpers.emitChunk,
					...(isSelfDelegation && request.difficulty !== undefined
						? { selfDelegationDifficulty: request.difficulty }
						: {}),
					...(request.parentOnGuardrailNotice !== undefined
						? { onBudgetNotice: request.parentOnGuardrailNotice }
						: {}),
				},
			);

			return formatSubAgentToolOutput(result);
		},
		resumeSubAgent: async (request, helpers) => {
			if (request.childThreadId === undefined || request.resumeContext === undefined) {
				return {
					status: 'failed',
					taskPath: request.taskPath,
					answer: '',
					error: 'Configured sub-agent checkpoint metadata is missing or invalid.',
				};
			}

			const context = {
				...runContext,
				ctx: getRunOperationContext(request.parentHostContext),
				planTask: readPlanTaskContext(request.parentHostMetadata),
				...rootBudgetSession(runContext, parentBudget, {
					threadId: request.parentThreadId,
					resourceId: request.parentResourceId,
				}),
				...(request.parentExecutionCounter !== undefined
					? { executionCounter: request.parentExecutionCounter }
					: {}),
				...(request.parentAbortSignal !== undefined
					? { abortSignal: request.parentAbortSignal }
					: {}),
				...(request.parentTelemetry !== undefined ? { telemetry: request.parentTelemetry } : {}),
				onChunk: helpers.emitChunk,
				...(request.subAgentId === INLINE_SUB_AGENT_ID && request.difficulty !== undefined
					? { selfDelegationDifficulty: request.difficulty }
					: {}),
				...(request.parentOnGuardrailNotice !== undefined
					? { onBudgetNotice: request.parentOnGuardrailNotice }
					: {}),
			};
			const result =
				request.subAgentId === INLINE_SUB_AGENT_ID
					? await runner.resumeForeground(
							request,
							context,
							resolveExpectedSourceAgentId(request.subAgentId, runContext.parentAgentId),
						)
					: await runner.resumeForeground(request, context);

			return formatSubAgentToolOutput(result);
		},
		cancelSubAgent: async (request) => {
			if (request.resumeContext === undefined) {
				throw new Error('Configured sub-agent checkpoint metadata is missing or invalid.');
			}
			if (request.subAgentId === INLINE_SUB_AGENT_ID) {
				await runner.cancelForeground(
					request,
					resolveExpectedSourceAgentId(request.subAgentId, runContext.parentAgentId),
				);
				return;
			}
			await runner.cancelForeground(request);
		},
	});
}

function shouldRetrySubAgentResumeError(error: unknown): boolean {
	if (error instanceof AgentExecutionRecordingError && error.phase === 'finalize') return false;
	if (error instanceof OperationalError) return true;
	if (!(error instanceof ResponseError)) return false;
	return [408, 425, 429, 502, 503, 504].includes(error.httpStatusCode);
}

function positiveSessionCap(budget: BudgetGuardrailConfig | undefined): number | undefined {
	const cap = budget?.enabled ? budget.sessionCostCapUsd : undefined;
	if (cap === undefined || !(cap > 0)) return undefined;
	return cap;
}

/** A child of the root run spends from the root's session bucket, so its spend counts against the same cap. */
function rootBudgetSession(
	runContext: SubAgentRunContext,
	parentBudget: BudgetGuardrailConfig | undefined,
	parent: { threadId?: string; resourceId?: string },
): Pick<SubAgentRunContext, 'rootSessionId' | 'rootSessionCapUsd' | 'budgetForwarded'> {
	if (runContext.budgetForwarded) {
		const cap = runContext.rootSessionCapUsd;
		return {
			rootSessionId: runContext.rootSessionId,
			rootSessionCapUsd: cap !== undefined && cap > 0 ? cap : undefined,
			budgetForwarded: true,
		};
	}
	return {
		rootSessionId:
			parent.threadId === undefined
				? undefined
				: budgetSessionKey({
						agentId: runContext.parentAgentId,
						threadId: parent.threadId,
						resourceId: parent.resourceId,
					}),
		rootSessionCapUsd: positiveSessionCap(parentBudget),
		budgetForwarded: true,
	};
}

function selectSubAgentSource(options: {
	sourcesById: Record<string, SubAgentSource>;
	subAgentId: string;
	parentAgentId?: string;
}): SubAgentSource | undefined {
	const { sourcesById, subAgentId, parentAgentId } = options;
	if (subAgentId === INLINE_SUB_AGENT_ID) {
		return { agentId: resolveExpectedSourceAgentId(subAgentId, parentAgentId) };
	}
	return sourcesById?.[subAgentId];
}

function resolveExpectedSourceAgentId(subAgentId: string, parentAgentId?: string): string {
	if (subAgentId !== INLINE_SUB_AGENT_ID) return subAgentId;
	if (!parentAgentId) {
		throw new UserError('Inline sub-agent parent Agent identity is missing');
	}
	return parentAgentId;
}
