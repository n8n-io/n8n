import { AGENTS_GOAL_BASED_RUNS_FLAG } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';

import { AgentGoalBasedFlagService } from './agent-goal-based-flag.service';
import type { AgentRunTelemetryType } from './agent-telemetry.types';
import { isFinal, planLeaves, resolveAgentPlan } from './plans/agent-plan-state';
import { parseStoredAgentPlan } from './plans/agent-plan.schema';
import { AgentExecutionRepository } from './repositories/agent-execution.repository';
import { AgentPlanRepository } from './repositories/agent-plan.repository';
import { N8N_CHAT_PRODUCTION_SOURCE } from './utils/agent-thread-access';

const GOAL_BASED_FEATURE_PROPERTY = `$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}` as const;

type StopProps = InferTelemetryProps<typeof TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN>;

export interface AgentPlanStopSnapshot {
	hasPlan: boolean;
	hasActivePlan: boolean;
	planId?: string;
}

/**
 * Emits goal-based agent telemetry events (session starts, plan creation, and user stops)
 * with consistent rollout-flag attribution. Best-effort: failures log a warning and never
 * interrupt user-facing flows.
 */
@Service()
export class AgentGoalBasedTelemetryService {
	constructor(
		private readonly telemetry: TelemetryProxy,
		private readonly goalBasedFlags: AgentGoalBasedFlagService,
		private readonly plans: AgentPlanRepository,
		private readonly executions: AgentExecutionRepository,
		private readonly logger: Logger,
	) {
		this.logger = this.logger.scoped('agents');
	}

	private async resolveThreadSource(threadId: string): Promise<string> {
		try {
			const sources = await this.executions.findFirstSourceByThreadIds([threadId]);
			return sources.get(threadId) || 'unknown';
		} catch {
			return 'unknown';
		}
	}

	async trackSessionStarted(params: {
		agentId: string;
		threadId: string;
		userId?: string;
		runType: AgentRunTelemetryType;
		source?: string;
	}): Promise<void> {
		if (!this.telemetry.isEnabled()) return;

		try {
			const goalBasedEnabled = await this.goalBasedFlags.isPlanToolsEnabled();

			this.telemetry.track(TELEMETRY_EVENT.AGENTS.AGENT_SESSION_STARTED, {
				agent_id: params.agentId,
				thread_id: params.threadId,
				...(params.userId ? { user_id: params.userId } : {}),
				run_type: params.runType,
				source: params.source || 'unknown',
				goal_based_enabled: goalBasedEnabled,
				[GOAL_BASED_FEATURE_PROPERTY]: goalBasedEnabled,
			});
		} catch (error) {
			this.logger.warn('Failed to track agent session started telemetry', {
				agentId: params.agentId,
				threadId: params.threadId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async trackPlanCreated(params: {
		agentId: string;
		threadId: string;
		planId: string;
		userId?: string;
		source?: string;
		isFirstPlan: boolean;
		taskCount: number;
	}): Promise<void> {
		if (!this.telemetry.isEnabled()) return;

		try {
			const [goalBasedEnabled, source] = await Promise.all([
				this.goalBasedFlags.isPlanToolsEnabled(),
				params.source ? Promise.resolve(params.source) : this.resolveThreadSource(params.threadId),
			]);

			this.telemetry.track(TELEMETRY_EVENT.AGENTS.AGENT_CREATED_PLAN, {
				agent_id: params.agentId,
				thread_id: params.threadId,
				plan_id: params.planId,
				...(params.userId ? { user_id: params.userId } : {}),
				source,
				is_first_plan: params.isFirstPlan,
				task_count: params.taskCount,
				goal_based_enabled: goalBasedEnabled,
				[GOAL_BASED_FEATURE_PROPERTY]: goalBasedEnabled,
			});
		} catch (error) {
			this.logger.warn('Failed to track agent plan created telemetry', {
				agentId: params.agentId,
				threadId: params.threadId,
				planId: params.planId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/**
	 * Captures plan state before cancellation mutates background job rows, so a stop
	 * that cancels the last running workflow task still records `hasActivePlan: true`.
	 */
	async capturePlanStopSnapshot(threadId: string): Promise<AgentPlanStopSnapshot | undefined> {
		if (!this.telemetry.isEnabled()) return undefined;

		try {
			const latestPlan = await this.plans.findLatestPlan(threadId, {});
			if (!latestPlan) return { hasPlan: false, hasActivePlan: false };

			let hasActivePlan = false;
			if (latestPlan.closedAt === null) {
				const jobStates = await this.plans.jobStatesForPlan(latestPlan.id);
				const resolved = resolveAgentPlan(
					parseStoredAgentPlan(latestPlan.data, latestPlan.formatVersion),
					jobStates,
				);
				hasActivePlan = planLeaves(resolved).some((task) => !isFinal(task.status));
			}

			return {
				hasPlan: true,
				hasActivePlan,
				planId: latestPlan.id,
			};
		} catch (error) {
			this.logger.warn('Failed to capture plan snapshot for stop telemetry', {
				threadId,
				error: error instanceof Error ? error.message : String(error),
			});
			return undefined;
		}
	}

	async trackUserStoppedRun(params: {
		agentId: string;
		threadId: string;
		userId: string;
		surface: StopProps['surface'];
		source?: string;
		stopKind: StopProps['stop_kind'];
		planSnapshot?: AgentPlanStopSnapshot;
	}): Promise<void> {
		if (!this.telemetry.isEnabled()) return;

		try {
			const defaultSource =
				params.surface === 'preview'
					? 'chat'
					: params.surface === 'n8n_chat'
						? N8N_CHAT_PRODUCTION_SOURCE
						: undefined;
			const explicitSource = params.source || defaultSource;

			const [goalBasedEnabled, planState, source] = await Promise.all([
				this.goalBasedFlags.isPlanToolsEnabled(),
				params.planSnapshot
					? Promise.resolve(params.planSnapshot)
					: this.capturePlanStopSnapshot(params.threadId),
				explicitSource
					? Promise.resolve(explicitSource)
					: this.resolveThreadSource(params.threadId),
			]);

			const resolvedPlan = planState ?? { hasPlan: false, hasActivePlan: false };

			this.telemetry.track(TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN, {
				agent_id: params.agentId,
				thread_id: params.threadId,
				user_id: params.userId,
				surface: params.surface,
				source,
				stop_kind: params.stopKind,
				has_plan: resolvedPlan.hasPlan,
				has_active_plan: resolvedPlan.hasActivePlan,
				...(resolvedPlan.planId ? { plan_id: resolvedPlan.planId } : {}),
				goal_based_enabled: goalBasedEnabled,
				[GOAL_BASED_FEATURE_PROPERTY]: goalBasedEnabled,
			});
		} catch (error) {
			this.logger.warn('Failed to track user stopped agent run telemetry', {
				agentId: params.agentId,
				threadId: params.threadId,
				stopKind: params.stopKind,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
