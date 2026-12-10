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

import { buildApprovalArgs } from './execution-recorder';
import { noAgentAccess } from './access/agent-access-clearance';
import { AgentConnectionService } from './agent-connection.service';
import { executeWorkflow } from './tools/workflow-tool-factory';
import { hitlUsageKey } from './utils/extract-agent-resource-usages';

/** Per-run identity the `approval` response routes flagged content with. */
export interface ToolGuardrailApprovalContext {
	agentId: string;
	projectId: string;
	/** Published runs execute the approval workflow's published version, integrated. */
	published: boolean;
	/** The account a published run acts as. Its connections decide the approval workflow. */
	agentServiceAccountId?: string;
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
		if (!context) {
			this.logger.warn(
				'A guardrail approval request did not route: the run has no approval identity',
				{
					guardrailKind: guardrail.kind,
				},
			);
			return notRouted('no_identity');
		}
		if (!(await isHumanReviewEnabled(this.config))) {
			this.logger.warn(
				'A guardrail approval request did not route: human approval is not enabled',
				{
					agentId: context.agentId,
					guardrailKind: guardrail.kind,
				},
			);
			return notRouted('review_disabled');
		}
		const configuration = context.configurations.find(
			(entry) => entry.id === guardrail.approvalConfigurationId,
		);
		if (!configuration) {
			this.logger.warn(
				'A guardrail approval request did not route: its configuration is unavailable',
				{
					agentId: context.agentId,
					guardrailKind: guardrail.kind,
				},
			);
			return notRouted('configuration_unavailable');
		}
		if (configuration.method === 'channel') {
			// The only channel delivery the HITL surface offers is a
			// send-and-wait approval card, and its buttons only work for real
			// approval jobs this path never creates — so a channel approval would
			// deliver a card with dead buttons and leave the child execution
			// waiting until timeout. A notify-only channel destination needs
			// per-platform nodes from the approval owners; until then, routing
			// skips the channel rather than sending a broken card.
			this.logger.warn(
				'A guardrail approval request did not route: channel approval destinations are not supported yet',
				{ agentId: context.agentId, guardrailKind: guardrail.kind },
			);
			return notRouted('channel_unsupported');
		}
		const workflow = await this.loader.loadWorkflow(
			context.projectId,
			{ workflowId: configuration.workflowId, workflowName: configuration.name },
			{ usePublishedVersion: context.published },
		);
		if (!workflow) {
			this.logger.warn(
				'A guardrail approval request did not route: the approval workflow is unavailable',
				{
					agentId: context.agentId,
					guardrailKind: guardrail.kind,
				},
			);
			return notRouted('workflow_unavailable');
		}
		// A published run acts as the agent's account: the approval workflow
		// needs a connection of that account.
		const accountId = context.published ? context.agentServiceAccountId : undefined;
		let access = noAgentAccess();
		if (accountId) {
			try {
				access = await Container.get(AgentConnectionService).clear(accountId, {
					resourceType: 'workflow',
					resourceIds: [workflow.id],
					usageKey: hitlUsageKey(configuration.id),
				});
			} catch {
				return notRouted('workflow_unavailable');
			}
		}
		const trigger = workflow.nodes.find(
			(node: INode) => node.type === AGENT_DECISION_TRIGGER_NODE_TYPE && !node.disabled,
		);
		if (!trigger) {
			this.logger.warn(
				'A guardrail approval request did not route: the approval workflow has no Request from agent trigger',
				{ agentId: context.agentId, guardrailKind: guardrail.kind },
			);
			return notRouted('no_trigger');
		}

		const description = `Guardrail "${guardrail.name ?? guardrail.kind}" flagged a ${
			payload.stage === 'before' ? 'tool input' : 'tool result'
		} for ${ctx.toolName}${this.describeMatches(payload.matchDetails)}`;
		// The execution runs on its own: nothing resumes the tool call on its
		// completion, so the approval informs and never gates. The flagged
		// value stays out when the calling workflow redacts its execution
		// data, mirroring the argument-hiding rule of the tool-review path.
		const { WorkflowRunner } = await import('@/workflow-runner.js');
		void executeWorkflow(
			workflow,
			trigger,
			{
				requestId: `${ctx.runId}:${ctx.toolCallId}:${guardrail.id}`,
				agentId: context.agentId,
				toolName: ctx.toolName,
				description,
				requestedAt: new Date().toISOString(),
				...(context.argumentsRedacted
					? { argumentsRedacted: true }
					: { toolInput: buildApprovalArgs(payload.value) }),
			},
			{
				workflowRunner: Container.get(WorkflowRunner),
				subworkflowPolicyChecker: this.policyChecker,
				activeExecutions: this.activeExecutions,
				projectId: context.projectId,
				executionMode: context.published ? 'integrated' : 'manual',
				runAccountId: accountId,
				access,
			},
		).catch((error) =>
			this.logger.warn('A guardrail approval workflow failed', {
				agentId: context.agentId,
				guardrailKind: guardrail.kind,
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
