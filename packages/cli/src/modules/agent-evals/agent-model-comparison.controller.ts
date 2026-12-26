import {
	DismissModelDto,
	GoldCaseGoalDto,
	GoldCaseStateDto,
	ReplayModelComparisonDto,
	SaveQualityCheckScheduleDto,
	StartModelComparisonDto,
	UndoModelDismissalDto,
	type GoldCaseRecord,
	type GoldCaseState,
	type ModelComparisonEstimate,
	type ModelComparisonReport,
	type ModelComparisonSummary,
	type QualityCheckSchedule,
	type QualityDecisions,
} from '@n8n/api-types';
import type { AuthenticatedRequest } from '@n8n/db';
import {
	Body,
	Delete,
	Get,
	Patch,
	Post,
	Put,
	ProjectScope,
	Query,
	RestController,
} from '@n8n/decorators';
import type { Response } from 'express';

import { ModelComparisonFlagGate } from './model-comparison-flag-gate';
import { GoldCaseService } from './gold-case/gold-case.service';
import { ModelComparisonPlanner } from './model-comparison/comparison-planner.service';
import { ModelComparisonService } from './model-comparison/model-comparison.service';
import { ModelComparisonRunner } from './model-comparison/model-comparison-runner.service';
import { QualityCheckScheduleService } from './quality-check/quality-check-schedule.service';
import { QualityDecisionService } from './quality-decisions/quality-decision.service';

type AgentParam = { projectId: string; agentId: string };
type ThreadParam = AgentParam & { threadId: string };
type ComparisonParam = AgentParam & { comparisonId: string };

/**
 * REST surface for gold cases and model comparisons. Nested under the agent so `@ProjectScope`
 * rejects before the handler runs. It follows the rules of `AgentEvalsController`: every handler
 * checks the `165_agents_model_comparison` flag, and the scopes are `agent:read` for reads, `agent:execute` for
 * starting a comparison, and `agent:update` for the other writes.
 */
@RestController('/projects/:projectId/agents/v2')
export class AgentModelComparisonController {
	constructor(
		private readonly goldCases: GoldCaseService,
		private readonly flagGate: ModelComparisonFlagGate,
		private readonly comparisons: ModelComparisonService,
		private readonly runner: ModelComparisonRunner,
		private readonly planner: ModelComparisonPlanner,
		private readonly checks: QualityCheckScheduleService,
		private readonly decisions: QualityDecisionService,
	) {}

	// ---- gold cases ----

	@Put('/:agentId/threads/:threadId/gold-case')
	@ProjectScope('agent:update')
	async setGoldCaseState(
		req: AuthenticatedRequest<ThreadParam>,
		_res: unknown,
		@Body payload: GoldCaseStateDto,
	): Promise<{ state: GoldCaseState | 'empty' }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, threadId } = req.params;
		return await this.goldCases.setState(req.user, projectId, agentId, threadId, payload.state);
	}

	@Patch('/:agentId/threads/:threadId/gold-case/goal')
	@ProjectScope('agent:update')
	async setGoldCaseGoal(
		req: AuthenticatedRequest<ThreadParam>,
		_res: unknown,
		@Body payload: GoldCaseGoalDto,
	): Promise<{ goal: string }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, threadId } = req.params;
		return await this.goldCases.setGoal(req.user, projectId, agentId, threadId, payload.goal);
	}

	/** The editor calls this after a turn of a marked test chat. It never changes the state. */
	@Post('/:agentId/threads/:threadId/gold-case/refresh')
	@ProjectScope('agent:update')
	async refreshGoldCaseMessages(
		req: AuthenticatedRequest<ThreadParam>,
	): Promise<{ refreshed: boolean }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, threadId } = req.params;
		return await this.goldCases.refreshMessages(req.user, projectId, agentId, threadId);
	}

	@Get('/:agentId/gold-cases')
	@ProjectScope('agent:read')
	async listGoldCases(req: AuthenticatedRequest<AgentParam>): Promise<GoldCaseRecord[]> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		return await this.goldCases.list(req.user, projectId, agentId);
	}

	// ---- model comparisons ----

	// A rough size of a comparison. It finds no goals, so it costs no model call.
	@Post('/:agentId/model-comparisons/estimate')
	@ProjectScope('agent:read')
	async estimateModelComparison(
		req: AuthenticatedRequest<AgentParam>,
		_res: unknown,
		@Body payload: StartModelComparisonDto,
	): Promise<ModelComparisonEstimate> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		const plan = await this.planner.plan(req.user, projectId, agentId, payload, {
			resolveGoals: false,
		});
		return {
			cases: plan.cases.length,
			runs: plan.totalRuns,
			estimatedCostUsd: plan.estimatedCostUsd,
			skipped: plan.skipped,
		};
	}

	// Starting spends model credits of the user, so it needs `agent:execute` like starting an eval run.
	@Post('/:agentId/model-comparisons')
	@ProjectScope('agent:execute')
	async startModelComparison(
		req: AuthenticatedRequest<AgentParam>,
		res: Response,
		@Body payload: StartModelComparisonDto,
	): Promise<{ id: string }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		const started = await this.runner.start(req.user, projectId, agentId, payload);
		res.status(202);
		return started;
	}

	@Get('/:agentId/model-comparisons')
	@ProjectScope('agent:read')
	async listModelComparisons(
		req: AuthenticatedRequest<AgentParam>,
	): Promise<ModelComparisonSummary[]> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		return await this.comparisons.list(projectId, agentId);
	}

	@Get('/:agentId/model-comparisons/:comparisonId')
	@ProjectScope('agent:read')
	async getModelComparison(
		req: AuthenticatedRequest<ComparisonParam>,
	): Promise<ModelComparisonReport> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, comparisonId } = req.params;
		return await this.comparisons.get(req.user, projectId, agentId, comparisonId);
	}

	// Replaying spends model credits of the user, like starting a comparison.
	@Post('/:agentId/model-comparisons/:comparisonId/replay')
	@ProjectScope('agent:execute')
	async replayModelComparison(
		req: AuthenticatedRequest<ComparisonParam>,
		res: Response,
		@Body payload: ReplayModelComparisonDto,
	): Promise<{ id: string }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, comparisonId } = req.params;
		const replayed = await this.runner.replay(req.user, projectId, agentId, comparisonId, payload);
		res.status(202);
		return replayed;
	}

	// Acts on a comparison that someone else may have started, so it is not `agent:execute`.
	@Post('/:agentId/model-comparisons/:comparisonId/cancel')
	@ProjectScope('agent:update')
	async cancelModelComparison(
		req: AuthenticatedRequest<ComparisonParam>,
	): Promise<{ cancelled: boolean }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, comparisonId } = req.params;
		return { cancelled: await this.comparisons.cancel(projectId, agentId, comparisonId) };
	}

	@Delete('/:agentId/model-comparisons/:comparisonId')
	@ProjectScope('agent:update')
	async deleteModelComparison(
		req: AuthenticatedRequest<ComparisonParam>,
	): Promise<{ success: true }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId, comparisonId } = req.params;
		await this.comparisons.remove(projectId, agentId, comparisonId);
		return { success: true };
	}

	// ---- scheduled quality checks ----

	@Get('/:agentId/quality-check-schedule')
	@ProjectScope('agent:read')
	async getQualityCheckSchedule(
		req: AuthenticatedRequest<AgentParam>,
	): Promise<QualityCheckSchedule | null> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		return await this.checks.get(projectId, agentId);
	}

	// A schedule changes the agent, like DELETE. The service also checks `agent:execute`, because
	// the checks spend model credits as the user who saves the schedule.
	@Put('/:agentId/quality-check-schedule')
	@ProjectScope('agent:update')
	async saveQualityCheckSchedule(
		req: AuthenticatedRequest<AgentParam>,
		_res: unknown,
		@Body payload: SaveQualityCheckScheduleDto,
	): Promise<QualityCheckSchedule> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		return await this.checks.save(req.user, projectId, agentId, payload);
	}

	@Delete('/:agentId/quality-check-schedule')
	@ProjectScope('agent:update')
	async deleteQualityCheckSchedule(
		req: AuthenticatedRequest<AgentParam>,
	): Promise<{ success: true }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		await this.checks.remove(projectId, agentId);
		return { success: true };
	}

	// ---- quality decisions ----

	@Get('/:agentId/quality-decisions')
	@ProjectScope('agent:read')
	async listQualityDecisions(req: AuthenticatedRequest<AgentParam>): Promise<QualityDecisions> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		return await this.decisions.list(projectId, agentId);
	}

	@Put('/:agentId/quality-decisions/dismissals')
	@ProjectScope('agent:update')
	async dismissModel(
		req: AuthenticatedRequest<AgentParam>,
		_res: unknown,
		@Body payload: DismissModelDto,
	): Promise<{ success: true }> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		await this.decisions.dismiss(req.user, projectId, agentId, payload);
		return { success: true };
	}

	// The keys are in the query: a model key has `/` and `@`, and a DELETE has no body.
	@Delete('/:agentId/quality-decisions/dismissals')
	@ProjectScope('agent:update')
	async undoModelDismissal(
		req: AuthenticatedRequest<AgentParam>,
		res: Response,
		@Query query: UndoModelDismissalDto,
	): Promise<void> {
		await this.flagGate.assertEnabled(req.user);
		const { projectId, agentId } = req.params;
		await this.decisions.undoDismissal(projectId, agentId, query);
		// `end` sends the response, so the response helper adds no body.
		res.status(204).end();
	}
}
