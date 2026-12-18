import type { ModelRef, SkippedCase, StartModelComparisonDto } from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError } from '@n8n/errors';
import { truncate } from '@n8n/utils/string/truncate';
import pLimit from 'p-limit';

import { CredentialsService } from '@/credentials/credentials.service';
import { AgentConfigService } from '@/modules/agents/agent-config.service';
import { AgentExecutionService } from '@/modules/agents/agent-execution.service';
import { toAgentSessionDetail } from '@/modules/agents/agent-session-read';
import { AgentExecutionRepository } from '@/modules/agents/repositories/agent-execution.repository';
import { SafeTestingFlagGate } from '@/modules/agents/simulation/safe-testing-flag-gate';
import { createAgentCredentialProvider } from '@/modules/agents/utils/agent-credential-provider';

import {
	MAX_MODELS,
	MAX_REPEATS,
	MAX_RUNS_PER_COMPARISON,
	MIN_REPEATS,
	DEFAULT_REPEATS,
} from './constants';
import { BUDGET_USED_UP, ComparisonBudget } from './comparison-budget';
import { modelKeyOf } from './model-key';
import { DbGoldCaseSource } from '../gold-case/gold-case-source';
import { ReadableSessions } from '../gold-case/readable-sessions';
import { GoldCaseRepository, type GoldCaseRow } from '../repositories/gold-case.repository';
import { SessionGoalChecker } from '../session-goal/session-goal-checker.service';

const TITLE_LENGTH = 140;
const GOAL_LOOKUP_PARALLELISM = 5;
const MAX_SKIP_REASONS = 3;

export const UNREADABLE_SESSION_REASON =
	'You cannot open the original session of this gold case, or it was deleted.';

export interface PlannedCase {
	goldCaseId: string;
	threadId: string;
	caseTitle: string;
	goal: string;
	userMessages: string[];
	/** What the original session cost. `null` when it has no usage or a usage row has no price. */
	originalCostUsd?: number | null;
}

export interface ComparisonPlan {
	baseline: ModelRef;
	candidates: ModelRef[];
	repeats: number;
	cases: PlannedCase[];
	skipped: SkippedCase[];
	totalRuns: number;
	estimatedCostUsd: number | null;
	/**
	 * The safe testing flag of the user, read one time when the plan is made. Every replay runs with
	 * this value, so a later change of the flag cannot turn the MCP guard off.
	 */
	safeTestingEnabled: boolean;
}

type GoalOutcome = { goal: string } | { reason: string };

/** The error when every gold case is skipped. It names up to three of the reasons. */
export function noCaseToReplay(skipped: SkippedCase[]): BadRequestError {
	const reasons = [...new Set(skipped.map(({ reason }) => reason))].slice(0, MAX_SKIP_REASONS);
	return new BadRequestError(
		`No gold case to replay: every gold case was skipped. ${reasons.join(' ')}`.trim(),
	);
}

/**
 * Checks a request for a model comparison and turns it into a plan: the baseline, the candidates, the
 * cases to replay and the number of runs. It throws a `BadRequestError` with a reason for a request
 * that cannot run. The estimate (and the planning without goals) costs no model call.
 */
@Service()
export class ModelComparisonPlanner {
	constructor(
		private readonly agentConfig: AgentConfigService,
		private readonly goldCaseSource: DbGoldCaseSource,
		private readonly goldCases: GoldCaseRepository,
		private readonly executionService: AgentExecutionService,
		private readonly executionRepository: AgentExecutionRepository,
		private readonly goalChecker: SessionGoalChecker,
		private readonly credentialsService: CredentialsService,
		private readonly globalConfig: GlobalConfig,
		private readonly readableSessions: ReadableSessions,
		private readonly budget: ComparisonBudget,
		private readonly safeTestingFlagGate: SafeTestingFlagGate,
	) {}

	async plan(
		user: User,
		projectId: string,
		agentId: string,
		input: StartModelComparisonDto,
		options: { resolveGoals: boolean; onlyCandidates?: boolean },
	): Promise<ComparisonPlan> {
		// A replay must never write to a real service. The MCP guard stops it, and the safe testing
		// flag of the user turns the guard on in the replays.
		const safeTestingEnabled = await this.safeTestingFlagGate.isEnabled(user);
		if (!safeTestingEnabled) {
			throw new BadRequestError(
				'Model comparisons need safe testing, which keeps replays away from real services. Safe testing is not on for you.',
			);
		}
		if (this.globalConfig.executions.mode === 'queue') {
			throw new BadRequestError(
				'Model comparisons run in the main process. They do not run in queue mode.',
			);
		}

		const candidates = input.models;
		if (candidates.length === 0) {
			throw new BadRequestError('Pick at least one model to compare with.');
		}
		if (candidates.length > MAX_MODELS) {
			throw new BadRequestError(`Pick at most ${MAX_MODELS} models to compare with.`);
		}
		const repeats = input.repeats ?? DEFAULT_REPEATS;
		if (!Number.isInteger(repeats) || repeats < MIN_REPEATS || repeats > MAX_REPEATS) {
			throw new BadRequestError(
				`The number of repeats must be a whole number from ${MIN_REPEATS} to ${MAX_REPEATS}.`,
			);
		}
		const seen = new Set<string>();
		for (const candidate of candidates) {
			const key = modelKeyOf(candidate);
			if (seen.has(key)) {
				throw new BadRequestError(`The model "${candidate.model}" is in the list more than once.`);
			}
			seen.add(key);
		}

		const baseline = await this.baselineOf(agentId, projectId);
		if (seen.has(modelKeyOf(baseline))) {
			throw new BadRequestError(
				`The model "${baseline.model}" is the model of the agent. Pick another model.`,
			);
		}

		const selected = await this.selectCases(agentId, input.goldCaseIds);
		if (selected.length === 0) {
			throw new BadRequestError('No gold case to replay. Mark a session as a gold case first.');
		}
		// A replay sends the stored messages again, so a case is only for a user who can open its session.
		const readable = await this.readableSessions.of(
			user.id,
			projectId,
			agentId,
			selected.map(({ threadId }) => threadId),
		);
		const rows = selected.filter(({ threadId }) => readable.has(threadId));
		const unreadable: SkippedCase[] = selected
			.filter(({ threadId }) => !readable.has(threadId))
			// No title: it is text of a session that the user cannot open.
			.map(({ id, threadId }) => ({
				goldCaseId: id,
				threadId,
				caseTitle: '',
				reason: UNREADABLE_SESSION_REASON,
			}));
		if (rows.length === 0) throw noCaseToReplay(unreadable);
		// A replay runs the candidates again and keeps the baseline runs.
		const modelsPerCase = options.onlyCandidates ? candidates.length : 1 + candidates.length;
		const runsPerCase = modelsPerCase * repeats;
		if (rows.length * runsPerCase > MAX_RUNS_PER_COMPARISON) {
			throw new BadRequestError(
				`This comparison needs ${rows.length * runsPerCase} runs. The limit is ${MAX_RUNS_PER_COMPARISON}. Pick fewer cases, models or repeats.`,
			);
		}
		await this.assertCredentials(user, projectId, agentId, candidates);

		const planned = rows.map((row) => this.toPlannedCase(row));
		const resolved = options.resolveGoals
			? await this.resolveGoals(user, projectId, agentId, planned)
			: { cases: planned, skipped: [] };
		const { cases } = resolved;
		const skipped = [...unreadable, ...resolved.skipped];
		if (cases.length === 0) throw noCaseToReplay(skipped);
		const costed = await this.withOriginalCosts(cases);
		const estimatedCostUsd = estimateCost(costed, runsPerCase);
		await this.assertWithinBudget(agentId, projectId, estimatedCostUsd);

		return {
			baseline,
			candidates,
			repeats,
			cases: costed,
			skipped,
			totalRuns: cases.length * runsPerCase,
			estimatedCostUsd,
			safeTestingEnabled,
		};
	}

	/**
	 * Replays count against the monthly budget of the agent. A comparison that the budget stops halfway
	 * gives no result, so it does not start when the estimate is more than what is left.
	 */
	private async assertWithinBudget(
		agentId: string,
		projectId: string,
		estimatedCostUsd: number | null,
	): Promise<void> {
		const remaining = await this.budget.remainingUsd(agentId, projectId);
		if (remaining === null) return;
		if (remaining <= 0) throw new BadRequestError(BUDGET_USED_UP);
		if (estimatedCostUsd !== null && estimatedCostUsd > remaining) {
			throw new BadRequestError(
				`This comparison costs about $${estimatedCostUsd.toFixed(2)}. The agent has $${remaining.toFixed(2)} left of its monthly budget. Pick fewer cases, models or repeats, or raise the budget.`,
			);
		}
	}

	/** The model and credential that the agent runs now. A comparison replays them as the baseline. */
	async baselineOf(agentId: string, projectId: string): Promise<ModelRef> {
		const { model, credential } = await this.agentConfig.getConfig(agentId, projectId);
		if (!model || !credential) {
			throw new BadRequestError('The agent has no model and credential to compare against.');
		}
		return { model, credential };
	}

	/**
	 * How many gold cases of the agent the user can replay. A check uses it to fit the run limit
	 * before it plans, so it counts the same cases as `plan`.
	 */
	async countCases(user: User, projectId: string, agentId: string): Promise<number> {
		const cases = await this.goldCaseSource.listForAgent(agentId);
		const readable = await this.readableSessions.of(
			user.id,
			projectId,
			agentId,
			cases.map(({ threadId }) => threadId),
		);
		return cases.filter(({ threadId }) => readable.has(threadId)).length;
	}

	private async selectCases(agentId: string, ids: string[] | undefined): Promise<GoldCaseRow[]> {
		return ids && ids.length > 0
			? await this.goldCaseSource.load(agentId, ids)
			: await this.goldCaseSource.listForAgent(agentId);
	}

	private async assertCredentials(
		user: User,
		projectId: string,
		agentId: string,
		candidates: ModelRef[],
	): Promise<void> {
		const usable = await this.usableCandidates(user, projectId, agentId, candidates);
		const refused = candidates.find((candidate) => !usable.includes(candidate));
		if (refused) {
			throw new BadRequestError(`You cannot use the credential of the model "${refused.model}".`);
		}
	}

	/** The candidates whose credential the user can use in this agent. */
	async usableCandidates(
		user: User,
		projectId: string,
		agentId: string,
		candidates: ModelRef[],
	): Promise<ModelRef[]> {
		const provider = createAgentCredentialProvider(
			this.credentialsService,
			projectId,
			user,
			agentId,
		);
		const accessible = new Set((await provider.list()).map(({ id }) => id));
		return candidates.filter(({ credential }) => accessible.has(credential));
	}

	/** The goal is the stored one, or empty until `resolveGoals` finds it. */
	private toPlannedCase(row: GoldCaseRow): PlannedCase {
		return {
			goldCaseId: row.id,
			threadId: row.threadId,
			caseTitle: truncate(row.userMessages[0] ?? '', TITLE_LENGTH),
			goal: row.goal ?? '',
			userMessages: row.userMessages,
		};
	}

	/**
	 * Finds the missing goals of the cases. A case whose goal stays unknown is skipped with a reason. It
	 * can call a model for each case, so a comparison does it in its job, not in the request. No case
	 * can be left: see `noCaseToReplay`.
	 */
	async resolveGoals(
		user: User,
		projectId: string,
		agentId: string,
		planned: PlannedCase[],
	): Promise<{ cases: PlannedCase[]; skipped: SkippedCase[] }> {
		const limit = pLimit(GOAL_LOOKUP_PARALLELISM);
		const outcomes = await Promise.all(
			planned.map(
				async (item) => await limit(async () => await this.goalOf(item, user, projectId, agentId)),
			),
		);
		const cases: PlannedCase[] = [];
		const skipped: SkippedCase[] = [];
		planned.forEach((item, index) => {
			const outcome = outcomes[index];
			if ('goal' in outcome) cases.push({ ...item, goal: outcome.goal });
			else {
				skipped.push({
					goldCaseId: item.goldCaseId,
					threadId: item.threadId,
					caseTitle: item.caseTitle,
					reason: outcome.reason,
				});
			}
		});
		return { cases, skipped };
	}

	/** The stored goal, or the goal that the check finds in the original session (and stores). */
	private async goalOf(
		item: PlannedCase,
		user: User,
		projectId: string,
		agentId: string,
	): Promise<GoalOutcome> {
		if (item.goal.trim()) return { goal: item.goal };
		const detail = await this.executionService.getThreadDetail(
			item.threadId,
			projectId,
			agentId,
			user.id,
		);
		if (!detail) return { reason: 'The original session no longer exists.' };
		const result = await this.goalChecker.check(toAgentSessionDetail(detail), {
			agentId,
			projectId,
			user,
		});
		const goal = result.goal?.trim();
		if (!goal) return { reason: result.reason ?? 'No goal was found for this session.' };
		if (await this.goldCases.setGoalIfEmpty(item.goldCaseId, goal)) return { goal };
		// A user saved a goal while the check ran. The goal of the user wins.
		const stored = await this.goldCases.findGoalsByThreads(agentId, [item.threadId]);
		return { goal: stored.get(item.threadId) ?? goal };
	}

	/** Adds the cost of the original session to each case. */
	private async withOriginalCosts(cases: PlannedCase[]): Promise<PlannedCase[]> {
		const costed: PlannedCase[] = [];
		for (const item of cases) {
			const usage = await this.executionRepository.findUsageByThreadId(item.threadId);
			const originalCostUsd =
				usage.length === 0 || usage.some(({ cost }) => cost === null)
					? null
					: usage.reduce((sum, { cost }) => sum + (cost ?? 0), 0);
			costed.push({ ...item, originalCostUsd });
		}
		return costed;
	}
}

/**
 * The cost of the original sessions times the runs of each case. A rough number: other models cost
 * other prices. `null` when a session has no usage or a usage row has no price.
 */
function estimateCost(cases: PlannedCase[], runsPerCase: number): number | null {
	let total = 0;
	for (const { originalCostUsd } of cases) {
		if (originalCostUsd === null || originalCostUsd === undefined) return null;
		total += originalCostUsd;
	}
	return total * runsPerCase;
}
