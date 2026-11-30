import { AGENTS_GOAL_BASED_RUNS_FLAG } from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { randomUUID } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import type { AgentGoalBasedFlagGate } from '../agent-goal-based-flag-gate';
import { AgentGoalBasedTelemetryService } from '../agent-goal-based-telemetry.service';
import type { AgentPlan } from '../entities/agent-plan.entity';
import type { AgentPlanDocument } from '../plans/agent-plan.schema';
import type { AgentExecutionRepository } from '../repositories/agent-execution.repository';
import type { AgentPlanRecord, AgentPlanRepository } from '../repositories/agent-plan.repository';

function makePlanRecord(overrides: Partial<AgentPlanRecord> = {}): AgentPlan {
	const data: AgentPlanDocument = {
		title: 'Research plan',
		description: 'Compare vendors',
		items: [
			{
				id: randomUUID(),
				kind: 'task',
				title: 'Check pricing',
				description: 'Collect pricing data',
				status: 'pending',
				jobId: 'job-1',
				dependsOn: [],
				startedAt: null,
				endedAt: null,
			},
		],
	};

	return {
		id: randomUUID(),
		threadId: 'thread-1',
		revision: 1,
		formatVersion: 2,
		data,
		closedAt: null,
		createdAt: new Date('2026-11-26T10:00:00.000Z'),
		updatedAt: new Date('2026-11-26T10:00:00.000Z'),
		...overrides,
	} as AgentPlan;
}

function setup(
	options: {
		telemetryEnabled?: boolean;
		goalBasedEnabled?: boolean;
		postHogFlagEnabled?: boolean;
	} = {},
) {
	const telemetry = mock<TelemetryProxy>();
	telemetry.isEnabled.mockReturnValue(options.telemetryEnabled ?? true);

	const goalBasedEnabled = options.goalBasedEnabled ?? false;
	const postHogFlagEnabled = options.postHogFlagEnabled ?? goalBasedEnabled;

	const goalBasedFlags = mock<AgentGoalBasedFlagGate>();
	goalBasedFlags.resolveTelemetryState.mockResolvedValue({
		goalBasedEnabled,
		postHogFlagEnabled,
	});

	const plans = mock<AgentPlanRepository>();
	plans.findLatestPlan.mockResolvedValue(null);
	plans.resolvePlan.mockImplementation(async (plan) => plan.data as AgentPlanDocument);

	const executions = mock<AgentExecutionRepository>();
	executions.findFirstSourceByThreadIds.mockResolvedValue(new Map([['thread-1', 'chat']]));

	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);

	const service = new AgentGoalBasedTelemetryService(
		telemetry,
		goalBasedFlags,
		plans,
		executions,
		logger,
	);

	return { service, telemetry, goalBasedFlags, plans, executions, logger };
}

describe('AgentGoalBasedTelemetryService', () => {
	describe('trackSessionStarted', () => {
		it('tracks session start with control/variant flag attribution', async () => {
			const { service, telemetry } = setup({ goalBasedEnabled: true, postHogFlagEnabled: true });

			await service.trackSessionStarted({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				runType: 'test',
				source: 'chat',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_SESSION_STARTED,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					user_id: 'user-1',
					run_type: 'test',
					source: 'chat',
					goal_based_enabled: true,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: true,
				},
			);
		});

		it('keeps $feature property false when goal-based is enabled only via env override', async () => {
			const { service, telemetry } = setup({ goalBasedEnabled: true, postHogFlagEnabled: false });

			await service.trackSessionStarted({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				runType: 'test',
				source: 'chat',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_SESSION_STARTED,
				expect.objectContaining({
					goal_based_enabled: true,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: false,
				}),
			);
		});

		it('omits user_id when absent and defaults source to unknown', async () => {
			const { service, telemetry } = setup({ goalBasedEnabled: false });

			await service.trackSessionStarted({
				agentId: 'agent-1',
				threadId: 'thread-1',
				runType: 'production',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_SESSION_STARTED,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					run_type: 'production',
					source: 'unknown',
					goal_based_enabled: false,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: false,
				},
			);
		});

		it('skips tracking when telemetry is disabled', async () => {
			const { service, telemetry, goalBasedFlags } = setup({ telemetryEnabled: false });

			await service.trackSessionStarted({
				agentId: 'agent-1',
				threadId: 'thread-1',
				runType: 'test',
				source: 'chat',
			});

			expect(goalBasedFlags.resolveTelemetryState).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});
	});

	describe('trackPlanCreated', () => {
		it('tracks plan creation with resolved thread source, is_first_plan, and leaf task count', async () => {
			const { service, telemetry, executions } = setup({ goalBasedEnabled: true });
			executions.findFirstSourceByThreadIds.mockResolvedValueOnce(new Map([['thread-1', 'chat']]));

			await service.trackPlanCreated({
				agentId: 'agent-1',
				threadId: 'thread-1',
				planId: 'plan-1',
				userId: 'user-1',
				isFirstPlan: true,
				taskCount: 3,
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.AGENT_CREATED_PLAN,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					plan_id: 'plan-1',
					user_id: 'user-1',
					source: 'chat',
					is_first_plan: true,
					task_count: 3,
					goal_based_enabled: true,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: true,
				},
			);
		});
	});

	describe('trackUserStoppedRun', () => {
		it('derives active plan status from resolved job-backed tasks', async () => {
			const { service, telemetry, plans } = setup({ goalBasedEnabled: true });
			const plan = makePlanRecord();
			const rawDoc = plan.data as AgentPlanDocument;
			plans.findLatestPlan.mockResolvedValue(plan);
			plans.resolvePlan.mockResolvedValueOnce({
				...rawDoc,
				items: [{ ...rawDoc.items[0], status: 'in_progress' }],
			});

			await service.trackUserStoppedRun({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				surface: 'preview',
				stopKind: 'stop_all_tasks',
			});

			expect(plans.resolvePlan).toHaveBeenCalledWith(plan);
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					user_id: 'user-1',
					surface: 'preview',
					source: 'chat',
					stop_kind: 'stop_all_tasks',
					has_plan: true,
					has_active_plan: true,
					plan_id: plan.id,
					goal_based_enabled: true,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: true,
				},
			);
		});

		it('distinguishes a closed plan (has_plan=true, has_active_plan=false)', async () => {
			const { service, telemetry, plans } = setup({ goalBasedEnabled: true });
			const closedPlan = makePlanRecord({ closedAt: new Date('2026-11-26T10:05:00.000Z') });
			plans.findLatestPlan.mockResolvedValue(closedPlan);

			await service.trackUserStoppedRun({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				surface: 'n8n_chat',
				stopKind: 'foreground',
			});

			expect(plans.resolvePlan).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					user_id: 'user-1',
					surface: 'n8n_chat',
					source: 'n8n_chat_production',
					stop_kind: 'foreground',
					has_plan: true,
					has_active_plan: false,
					plan_id: closedPlan.id,
					goal_based_enabled: true,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: true,
				},
			);
		});

		it('uses a pre-captured plan snapshot and resolves thread source for sessions-tab stops', async () => {
			const { service, telemetry, plans, executions } = setup({ goalBasedEnabled: true });
			executions.findFirstSourceByThreadIds.mockResolvedValueOnce(new Map([['thread-1', 'slack']]));

			await service.trackUserStoppedRun({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				surface: 'sessions',
				stopKind: 'session',
				planSnapshot: {
					status: 'ok',
					snapshot: { hasPlan: true, hasActivePlan: true, planId: 'plan-before-cancel' },
				},
			});

			expect(plans.findLatestPlan).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN,
				expect.objectContaining({
					has_plan: true,
					has_active_plan: true,
					plan_id: 'plan-before-cancel',
					stop_kind: 'session',
					surface: 'sessions',
					source: 'slack',
				}),
			);
		});

		it('skips tracking without recapturing when the pre-stop plan snapshot failed', async () => {
			const { service, telemetry, plans } = setup({ goalBasedEnabled: true });

			await service.trackUserStoppedRun({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				surface: 'preview',
				stopKind: 'stop_all_tasks',
				planSnapshot: { status: 'failed' },
			});

			expect(plans.findLatestPlan).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('tracks control-group stops without a plan', async () => {
			const { service, telemetry } = setup({ goalBasedEnabled: false });

			await service.trackUserStoppedRun({
				agentId: 'agent-1',
				threadId: 'thread-1',
				userId: 'user-1',
				surface: 'preview',
				stopKind: 'foreground',
			});

			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_STOPPED_AGENT_RUN,
				{
					agent_id: 'agent-1',
					thread_id: 'thread-1',
					user_id: 'user-1',
					surface: 'preview',
					source: 'chat',
					stop_kind: 'foreground',
					has_plan: false,
					has_active_plan: false,
					goal_based_enabled: false,
					[`$feature/${AGENTS_GOAL_BASED_RUNS_FLAG}`]: false,
				},
			);
		});

		it('swallows errors and logs a warning', async () => {
			const { service, telemetry, goalBasedFlags, logger } = setup();
			goalBasedFlags.resolveTelemetryState.mockRejectedValue(new Error('boom'));

			await expect(
				service.trackUserStoppedRun({
					agentId: 'agent-1',
					threadId: 'thread-1',
					userId: 'user-1',
					surface: 'preview',
					stopKind: 'foreground',
				}),
			).resolves.toBeUndefined();

			expect(telemetry.track).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalled();
		});
	});
});
