import {
	AGENT_DECISION_TRIGGER_NODE_TYPE,
	type AgentHitlConfiguration,
	type AgentIntegrationConfig,
	type AgentToolGuardrailConfig,
	type GuardrailRouteFailureReason,
} from '@n8n/api-types';
import type { GuardrailToolCallContext } from '@n8n/agents';
import { AgentsConfig, isHumanReviewEnabled } from '@n8n/config';
import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import type { INode } from 'n8n-workflow';

import { ActiveExecutions } from '@/active-executions';
import { SubworkflowPolicyChecker } from '@/executions/pre-execution-checks';
import { CallableWorkflowLoader } from '@/workflows/callable/callable-workflow-loader.service';
import { isRecord } from '@n8n/utils/is-record';

import type { SimulatedReview } from './evaluation/agent-evaluation.contracts';
import { buildApprovalArgs } from './execution-recorder';
import { executeWorkflow } from './tools/workflow-tool-factory';

/** Per-run identity the `approval` response routes flagged content with. */
export interface ToolGuardrailApprovalContext {
	agentId: string;
	projectId: string;
	/** Published runs execute the approval workflow's published version, integrated. */
	published: boolean;
	/** The agent's connected channels; a channel destination must be among them. */
	integrations: AgentIntegrationConfig[];
	/** The agent's human-review configurations, resolved by id at trigger time. */
	configurations: AgentHitlConfiguration[];
	/**
	 * The calling workflow redacts its execution data, so the flagged value
	 * must not land in the decision workflow's execution history either.
	 * Mirrors `approvalArgumentsRedacted` on the tool-review path.
	 */
	argumentsRedacted?: boolean;
	/** Set for a test chat: a guardrail starts no review workflow. Budget alerts ignore it. */
	simulatedReview?: SimulatedReview;
}

/** The flagged content a guardrail sends for approval. */
export interface GuardrailApprovalPayload {
	/** The stage the check ran at, for the reviewer's context. */
	stage: 'before' | 'after';
	/** The value the check flagged: the tool input or the tool result. */
	value: unknown;
	/** What the check matched, as the check reported it. */
	matchDetails: Record<string, unknown>;
}

/** Whether a review request reached a reviewer's decision workflow. */
export type GuardrailRouteResult =
	| { routed: true }
	| { routed: false; reason: GuardrailRouteFailureReason };

/** Figures the monthly budget alert sends to a review workflow. */
interface BudgetAlertSummary {
	agentId: string;
	agentName: string;
	monthlyBudgetUsd: number;
	monthSpendUsd: number;
	alertThresholdPercent: number;
}

const ROUTED: GuardrailRouteResult = { routed: true };

function notRouted(reason: GuardrailRouteFailureReason): GuardrailRouteResult {
	return { routed: false, reason };
}

/**
 * Routes an `approval`-response guardrail trigger to the agent's human-review
 * configuration. The routing starts a decision-workflow execution and returns;
 * the tool call continues and never waits for a reviewer.
 */
@Service()
export class ToolGuardrailApprovalService {
	constructor(
		private readonly loader: CallableWorkflowLoader,
		private readonly policyChecker: SubworkflowPolicyChecker,
		private readonly activeExecutions: ActiveExecutions,
		private readonly config: AgentsConfig,
		private readonly logger: Logger,
	) {}

	/**
	 * Never rejects: an approval must not break the call it flagged. The result
	 * tells the caller whether the request started a decision workflow.
	 */
	async route(
		context: ToolGuardrailApprovalContext | undefined,
		guardrail: AgentToolGuardrailConfig,
		ctx: GuardrailToolCallContext,
		payload: GuardrailApprovalPayload,
	): Promise<GuardrailRouteResult> {
		try {
			return await this.startRouting(context, guardrail, ctx, payload);
		} catch (error) {
			this.logger.warn('A guardrail approval request did not route', {
				guardrailKind: guardrail.kind,
				error: error instanceof Error ? error.message : String(error),
			});
			return notRouted('error');
		}
	}

	private async startRouting(
		context: ToolGuardrailApprovalContext | undefined,
		guardrail: AgentToolGuardrailConfig,
		ctx: GuardrailToolCallContext,
		payload: GuardrailApprovalPayload,
	): Promise<GuardrailRouteResult> {
		const resolved = await this.resolveWorkflowReview(
			context,
			guardrail.approvalConfigurationId,
			'A guardrail approval request',
			{ guardrailKind: guardrail.kind },
		);
		if (!resolved.ok) return resolved.result;

		const description = `Guardrail "${guardrail.name ?? guardrail.kind}" flagged a ${
			payload.stage === 'before' ? 'tool input' : 'tool result'
		} for ${ctx.toolName}${this.describeMatches(payload.matchDetails)}`;
		// The flagged value stays out when the calling workflow redacts its
		// execution data, mirroring the argument-hiding rule of the tool-review path.
		const result = await this.runReviewWorkflow(
			resolved.context,
			resolved.configuration,
			{
				requestId: `${ctx.runId}:${ctx.toolCallId}:${guardrail.id}`,
				toolName: ctx.toolName,
				description,
				...(resolved.context.argumentsRedacted
					? { argumentsRedacted: true }
					: { toolInput: payload.value }),
			},
			{ agentId: resolved.context.agentId, guardrailKind: guardrail.kind },
			'A guardrail approval request',
		);
		if (result.routed) resolved.context.simulatedReview?.onSimulated(ctx.toolCallId);
		return result;
	}

	/**
	 * Routes the monthly budget threshold alert to a human-review configuration.
	 * Same never-throws contract as {@link route}: the alert informs only and
	 * must not break the run it alerted on. Workflow destinations only; a
	 * channel destination has no notify-only delivery.
	 */
	async routeBudgetAlert(
		context: ToolGuardrailApprovalContext | undefined,
		configurationId: string | undefined,
		summary: BudgetAlertSummary,
	): Promise<GuardrailRouteResult> {
		try {
			return await this.startBudgetRouting(context, configurationId, summary);
		} catch (error) {
			this.logger.warn('A budget alert review request did not route', {
				agentId: summary.agentId,
				reason: 'error',
				error: error instanceof Error ? error.message : String(error),
			});
			return notRouted('error');
		}
	}

	private async startBudgetRouting(
		context: ToolGuardrailApprovalContext | undefined,
		configurationId: string | undefined,
		summary: BudgetAlertSummary,
	): Promise<GuardrailRouteResult> {
		const resolved = await this.resolveWorkflowReview(
			context,
			configurationId,
			'A budget alert review request',
			{ agentId: summary.agentId },
		);
		if (!resolved.ok) return resolved.result;

		const month = new Date().toISOString().slice(0, 7);
		const description = `Monthly budget alert: ${summary.agentName} spent ${summary.monthSpendUsd.toFixed(2)} USD of ${summary.monthlyBudgetUsd.toFixed(2)} USD (${summary.alertThresholdPercent}% threshold)`;
		return await this.runReviewWorkflow(
			// Also in a test chat: its model spend is real, and the alert comes only once a month.
			{ ...resolved.context, simulatedReview: undefined },
			resolved.configuration,
			{
				requestId: `budget-alert:${summary.agentId}:${month}`,
				toolName: 'budget.alert',
				description,
				toolInput: { ...summary },
			},
			{ agentId: resolved.context.agentId, budgetAlert: true },
			'A budget alert review request',
		);
	}

	/**
	 * Resolves the workflow review configuration both callers share.
	 * A missing run identity, a disabled review feature, a missing configuration,
	 * or a channel destination stops the route. The warn carries the machine reason.
	 */
	private async resolveWorkflowReview(
		context: ToolGuardrailApprovalContext | undefined,
		configurationId: string | undefined,
		logLabel: string,
		logContext: Record<string, unknown>,
	): Promise<
		| {
				ok: true;
				context: ToolGuardrailApprovalContext;
				configuration: Extract<AgentHitlConfiguration, { method: 'workflow' }>;
		  }
		| { ok: false; result: GuardrailRouteResult }
	> {
		const warn = (
			detail: string,
			reason: GuardrailRouteFailureReason,
			extra?: Record<string, unknown>,
		) => {
			this.logger.warn(`${logLabel} did not route: ${detail}`, {
				...logContext,
				...extra,
				reason,
			});
			return { ok: false as const, result: notRouted(reason) };
		};

		if (!context) return warn('the run has no approval identity', 'no_identity');
		if (!(await isHumanReviewEnabled(this.config))) {
			return warn('human approval is not enabled', 'review_disabled', {
				agentId: context.agentId,
			});
		}
		const configuration = context.configurations.find((entry) => entry.id === configurationId);
		if (!configuration) {
			return warn('its configuration is unavailable', 'configuration_unavailable', {
				agentId: context.agentId,
			});
		}
		if (configuration.method === 'channel') {
			// The only channel delivery the HITL surface offers is a
			// send-and-wait approval card, and its buttons only work for real
			// approval jobs this path never creates. A channel approval would
			// deliver a card with dead buttons and leave the child execution
			// waiting until timeout. A notify-only channel destination needs
			// per-platform nodes from the approval owners. Until then, routing
			// skips the channel.
			return warn('channel approval destinations are not supported yet', 'channel_unsupported', {
				agentId: context.agentId,
			});
		}
		return { ok: true, context, configuration };
	}

	/**
	 * Loads the decision workflow, finds its `Request from agent` trigger, and
	 * starts an execution that informs the reviewer and never gates the call.
	 * Shared by tool-guardrail approvals and the budget alert. The flagged
	 * value stays out when the calling workflow redacts its execution data.
	 */
	private async runReviewWorkflow(
		context: ToolGuardrailApprovalContext,
		configuration: Extract<AgentHitlConfiguration, { method: 'workflow' }>,
		request: {
			requestId: string;
			toolName: string;
			description: string;
			toolInput?: unknown;
			argumentsRedacted?: boolean;
		},
		logContext: Record<string, unknown>,
		logLabel: string,
	): Promise<GuardrailRouteResult> {
		const workflow = await this.loader.loadWorkflow(
			context.projectId,
			{ workflowId: configuration.workflowId, workflowName: configuration.name },
			{ usePublishedVersion: context.published },
		);
		if (!workflow) {
			this.logger.warn(`${logLabel} did not route: the approval workflow is unavailable`, {
				...logContext,
				reason: 'workflow_unavailable',
			});
			return notRouted('workflow_unavailable');
		}
		const trigger = workflow.nodes.find(
			(node: INode) => node.type === AGENT_DECISION_TRIGGER_NODE_TYPE && !node.disabled,
		);
		if (!trigger) {
			this.logger.warn(
				`${logLabel} did not route: the approval workflow has no Request from agent trigger`,
				{ ...logContext, reason: 'no_trigger' },
			);
			return notRouted('no_trigger');
		}
		// After the checks above, so a test chat still reports a review that is not set up.
		if (context.simulatedReview) {
			this.logger.info(`${logLabel} was simulated, so no review workflow started`, logContext);
			return ROUTED;
		}
		const { WorkflowRunner } = await import('@/workflow-runner.js');
		void executeWorkflow(
			workflow,
			trigger,
			{
				requestId: request.requestId,
				agentId: context.agentId,
				toolName: request.toolName,
				description: request.description,
				requestedAt: new Date().toISOString(),
				...(request.argumentsRedacted
					? { argumentsRedacted: true }
					: { toolInput: buildApprovalArgs(request.toolInput) }),
			},
			{
				workflowRunner: Container.get(WorkflowRunner),
				subworkflowPolicyChecker: this.policyChecker,
				activeExecutions: this.activeExecutions,
				projectId: context.projectId,
				executionMode: context.published ? 'integrated' : 'manual',
				// Nothing waits for the run, so an agent turn in it is not nested in this turn.
				detached: true,
			},
		).catch((error) =>
			this.logger.warn('A review workflow failed', {
				...logContext,
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		return ROUTED;
	}

	/**
	 * Counts what a check matched, without echoing the matched values
	 */
	private describeMatches(matchDetails: Record<string, unknown>): string {
		const parts: string[] = [];
		for (const [key, value] of Object.entries(matchDetails)) {
			if (key === 'matchedKeywords' && Array.isArray(value)) {
				parts.push(`${value.length} keyword match${value.length === 1 ? '' : 'es'}`);
				continue;
			}
			if (key === 'maskEntities' && isRecord(value)) {
				for (const [entityType, entities] of Object.entries(value)) {
					if (Array.isArray(entities) && entities.length > 0) {
						parts.push(
							`${entities.length} ${entityType} match${entities.length === 1 ? '' : 'es'}`,
						);
					}
				}
			}
		}
		return parts.length > 0 ? `: ${parts.join(', ')}` : '';
	}
}
