import type {
	Agent,
	ExecutionOptions,
	FetchFn,
	McpToolCallSettledEvent,
	MemoryClock,
	RunOptions,
	TokenUsage,
	ToolCallInterceptor,
} from '@n8n/agents';
import type { IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import type { AgentJsonConfig, InstanceAiEvalAgentPinnedClock } from '@n8n/api-types';

import type { AgentBackgroundJobStatus } from '../entities/agent-background-job.entity';
import type { WakeupTimersToolService } from '../scheduling/wakeup-timer-tools';
import type { ReferencedToolKind } from '../tool-registry';

/**
 * The usage of one model call made by a sub-agent: its own run, or one of its
 * side calls (`task` set). Every delegated and background child reports its own.
 */
export interface AgentSubAgentUsageReport {
	subAgentId: string;
	subAgentName: string;
	/** Background when a background job runs the child, else delegated. */
	mode: 'delegated' | 'background';
	/** The side call's task. Absent for the child's own run. */
	task?: string;
	model?: string;
	/** Tokens and cost (`cost`, absent when the model has no price). */
	usage: TokenUsage;
	/** The side call's stable id. */
	reportId?: string;
}

export interface AgentEvaluationSkippedFeature {
	feature: string;
	reason: string;
}

export interface AgentEvaluationToolSummary {
	name: string;
	kind: 'node' | 'workflow' | 'custom' | 'mcp' | 'other';
	description?: string;
	nodeType?: string;
}

/** An eval runtime plus the guardrails reconstruction already built for it. */
export interface AgentEvaluationRuntime {
	agent: Agent;
	/**
	 * Attaches the reconstructed tool and budget guardrails to one turn, the
	 * same way a production run does. `sessionId` is the eval thread.
	 */
	runOptions<T extends RunOptions & ExecutionOptions>(
		options: T,
		scope: { sessionId?: string; agentId: string },
	): T;
}

export interface AgentEvaluationPreparation {
	config: AgentJsonConfig;
	tools: AgentEvaluationToolSummary[];
	skippedFeatures: AgentEvaluationSkippedFeature[];
	buildRuntime(
		instrumentation: Omit<
			AgentRuntimeInstrumentation,
			'transformDelegatedAgentConfig' | 'wakeupTimers'
		>,
		abortSignal?: AbortSignal,
	): Promise<AgentEvaluationRuntime>;
}

export type AgentEvaluationPreparationResult =
	| { preparation: AgentEvaluationPreparation; error?: never }
	| { error: string; preparation?: never };

export interface AgentToolInstrumentationContext {
	/** Sanitized tool name — the same identifier the model calls and `GenerateResult.toolCalls` reports. */
	toolName: string;
	toolKind: ReferencedToolKind;
}

export interface AgentMcpToolCallSettledContext extends McpToolCallSettledEvent {
	serverName: string;
}

/** The guardrail check that a test chat simulates, and the call that it guards. */
export interface GuardrailCheckCall {
	guardrailName: string;
	/** The guarded tool, or `model` for a check of a model call. */
	toolName: string;
	/** Absent for a check of a model call. */
	toolCallId?: string;
	stage: 'before' | 'after';
}

/** Runs the workflow of a guardrail check. Throws when the simulation could not serve it. */
export type SimulateGuardrailCheck = <T>(
	call: GuardrailCheckCall,
	run: () => Promise<T>,
) => Promise<T>;

/**
 * Set on the review paths of a test chat and its sub-agents. The run takes each human review
 * as approved and does not start the review workflow, so no reviewer gets a request.
 */
export interface SimulatedReview {
	/** Called for each tool call whose review was simulated. */
	onSimulated: (toolCallId: string) => void;
}

/**
 * Optional per-run overrides for how an agent runtime reaches the outside
 * world. Set by the Instance AI eval execution path and by test runs (safe
 * testing) — never present for live chat, published, task, or workflow-node runs.
 */
export interface AgentRuntimeInstrumentation {
	/** Replaces the default proxy-aware transport for the agent's model calls. */
	modelFetch?: FetchFn;
	/** Replaces the default SSRF-guarded transport for the traffic of each MCP server. */
	mcpFetch?: (serverName: string) => FetchFn;
	/** Receives exact model-facing names for MCP calls after they settle. */
	onMcpToolCallSettled?: (event: AgentMcpToolCallSettledContext) => void | Promise<void>;
	/**
	 * Replaces the live Brave/SearXNG call behind the fallback `web_search`
	 * tool. When set, the tool attaches even without a search provider or
	 * credential in the config. Provider-native web search is unaffected (it
	 * runs inside the model call). Shape matches `FallbackWebSearchHandler`.
	 */
	webSearch?: (
		args: {
			query: string;
			maxResults?: number;
			includeDomains?: string[];
			excludeDomains?: string[];
		},
		options?: { signal?: AbortSignal },
	) => Promise<unknown>;
	/**
	 * Decorates the `additionalData` used for node-tool executions and
	 * workflow-tool sub-executions (e.g. plants `evalLlmMockHandler` and a
	 * mocked credentials helper). Invoked once per tool invocation.
	 */
	configureToolAdditionalData?: (
		additionalData: IWorkflowExecuteAdditionalData,
		context: AgentToolInstrumentationContext,
	) => void;
	/**
	 * Runs around every tool call of the runtime and of its sub-agents. A test
	 * run uses it to block the tools that the simulation cannot serve.
	 */
	toolCallInterceptor?: ToolCallInterceptor;
	/**
	 * When set, the run and its sub-agents simulate each human review as approved, and call this
	 * with the ID of the tool call. Set by test chats only: an evaluation starts its reviews.
	 */
	onReviewSimulated?: (toolCallId: string) => void;
	/**
	 * Leaves out the model provider's own tools (native web search and any
	 * configured `providerTools`). They run inside the provider's call, where no
	 * seam can see them. Web search uses the fallback `web_search` tool instead.
	 * Also applies to sub-agents. Set by test runs.
	 */
	disableProviderTools?: boolean;
	/**
	 * When set, the check workflows of guardrails run with `configureToolAdditionalData`, and this
	 * runs around each of them. Set by test chats only: an evaluation runs its checks for real.
	 */
	simulateGuardrailCheck?: SimulateGuardrailCheck;
	/**
	 * The time `get_environment` reports instead of the real clock. Set by eval
	 * runs of a case that pins its date. Also applies to sub-agents.
	 */
	pinnedClock?: InstanceAiEvalAgentPinnedClock;
	/**
	 * Dates the Agent's memory instead of the real clock. Set by eval runs of a
	 * case that pins its date. One clock serves every turn of the run.
	 */
	memoryClock?: MemoryClock;
	/**
	 * Replaces the persistent scheduler-backed wakeup timer service during eval
	 * runs so the Agent can schedule, list, and cancel timers against the eval
	 * world and its pinned clock without arming real timers.
	 */
	wakeupTimers?: {
		service: WakeupTimersToolService;
		now?: () => Date;
	};
	/**
	 * Receives the usage of every model call of the sub-agents, delegated and
	 * background, nested ones too. The parent's usage does not include it.
	 */
	onSubAgentUsage?: (report: AgentSubAgentUsageReport) => void;
	/**
	 * Transforms a configured sub-agent's config before its delegated runtime
	 * is reconstructed (the child inherits this instrumentation, so its seams
	 * are already covered). May only REMOVE features — the child's tool
	 * descriptors are resolved from the untransformed source, so added tools
	 * would have no backing descriptors.
	 */
	transformDelegatedAgentConfig?: (
		config: AgentJsonConfig,
		context: { subAgentId: string },
	) => AgentJsonConfig;
}

export type InstrumentToolAdditionalData = NonNullable<
	AgentRuntimeInstrumentation['configureToolAdditionalData']
>;

/**
 * Set by the Instance AI workflow eval when a workflow calls an agent. Returns
 * the config to run (features only removed) and the seams that fake its I/O.
 */
export type PrepareWorkflowAgentForEval = (
	config: AgentJsonConfig,
	context?: { hasChatIntegrations?: boolean },
) => Promise<{ config: AgentJsonConfig; instrumentation: AgentRuntimeInstrumentation }>;

/** The background jobs of an eval thread, as the eval harness waits on them. */
export interface AgentEvaluationBackgroundJobs {
	/** Jobs that still run. */
	running: number;
	/** Jobs that wait for an approval. The eval harness does not resume them. */
	awaitingApproval: number;
	/** Settled jobs whose results the parent did not receive yet, oldest first. */
	unreceived: Array<{ id: string; title: string; status: AgentBackgroundJobStatus }>;
	/** The message that delivers `unreceived`, as a production wake sends it. */
	wakeMessage?: string;
}
