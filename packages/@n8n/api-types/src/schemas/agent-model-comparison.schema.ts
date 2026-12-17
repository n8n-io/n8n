import { z } from 'zod';

import { Z } from '../zod-class';

// ---------------------------------------------------------------------------
// Gold cases
// ---------------------------------------------------------------------------

/** `empty` is not a stored state: it means that the session has no gold case row. */
export const goldCaseStateSchema = z.enum(['gold', 'rejected']);
export type GoldCaseState = z.infer<typeof goldCaseStateSchema>;

export const goldCaseSourceSchema = z.enum(['manual', 'automatic']);
export type GoldCaseSource = z.infer<typeof goldCaseSourceSchema>;

export interface GoldCaseRecord {
	id: string;
	/** The original session of the gold case. */
	threadId: string;
	state: GoldCaseState;
	/** The first user message of the session, cut to 140 characters. */
	firstUserMessage: string;
	/** What the user wanted. `null` until the first comparison finds it. */
	goal: string | null;
	/** The id of the user that marked the session. `null` when the user is gone. */
	createdBy: string | null;
	/** The name of that user. `null` when the user is gone. */
	createdByName: string | null;
	source: GoldCaseSource;
}

export const GOLD_CASE_GOAL_MAX_LENGTH = 1000;

export class GoldCaseGoalDto extends Z.class({
	goal: z.string().trim().min(1).max(GOLD_CASE_GOAL_MAX_LENGTH),
}) {}

export class GoldCaseStateDto extends Z.class({
	state: z.enum(['gold', 'rejected', 'empty']),
}) {}

// ---------------------------------------------------------------------------
// Model comparisons
// ---------------------------------------------------------------------------

/** The most runs one comparison can have: (the baseline and the candidates) x repeats x cases. */
export const MODEL_COMPARISON_MAX_RUNS = 200;
export const MODEL_COMPARISON_MIN_REPEATS = 1;
export const MODEL_COMPARISON_MAX_REPEATS = 5;
export const MODEL_COMPARISON_MAX_MODELS = 10;

/** A model and the credential that runs it, as the agent settings store them. */
export const modelRefSchema = z.object({
	model: z.string().min(1).max(255),
	credential: z.string().min(1).max(64),
});
export type ModelRef = z.infer<typeof modelRefSchema>;

/**
 * The caps stop a large request before the planner does work for it. The planner checks the same limits
 * and the run limit again, with a reason for the user.
 */
export class StartModelComparisonDto extends Z.class({
	models: z.array(modelRefSchema).max(MODEL_COMPARISON_MAX_MODELS),
	repeats: z
		.number()
		.int()
		.min(MODEL_COMPARISON_MIN_REPEATS)
		.max(MODEL_COMPARISON_MAX_REPEATS)
		.optional(),
	/** Empty or missing: all gold cases of the agent. Each case has at least two runs. */
	goldCaseIds: z.array(z.guid()).max(MODEL_COMPARISON_MAX_RUNS).optional(),
}) {}

/** Runs the tried models of a finished comparison again, on some of its examples. */
export class ReplayModelComparisonDto extends Z.class({
	/** Empty or missing: every example of the comparison. */
	goldCaseIds: z.array(z.guid()).max(MODEL_COMPARISON_MAX_RUNS).optional(),
}) {}

export const modelComparisonStatusSchema = z.enum([
	'queued',
	'running',
	'completed',
	'failed',
	'cancelled',
]);
export type ModelComparisonStatus = z.infer<typeof modelComparisonStatusSchema>;

/** `manual`: a user started the comparison. `schedule`: a scheduled quality check started it. */
export const modelComparisonTriggerSchema = z.enum(['manual', 'schedule']);
export type ModelComparisonTrigger = z.infer<typeof modelComparisonTriggerSchema>;

export const modelComparisonRunStatusSchema = z.enum([
	'queued',
	'running',
	'completed',
	'failed',
	'cancelled',
]);
export type ModelComparisonRunStatus = z.infer<typeof modelComparisonRunStatusSchema>;

export const modelComparisonRunVerdictSchema = z.enum(['achieved', 'not_achieved', 'inconclusive']);
export type ModelComparisonRunVerdict = z.infer<typeof modelComparisonRunVerdictSchema>;

export interface SkippedCase {
	goldCaseId: string;
	threadId: string;
	/** The first user message of the case, cut for display. */
	caseTitle: string;
	reason: string;
}

export interface ModelComparisonEstimate {
	cases: number;
	runs: number;
	/** `null` when the cost of an original session is unknown. A rough number, not a price. */
	estimatedCostUsd: number | null;
	skipped: SkippedCase[];
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/** A candidate minus the baseline. `null` when one side is unknown. */
export interface ModelAggregateDelta {
	achievedRate: number | null;
	meanCostUsd: number | null;
	/** Of the baseline mean. `null` when the baseline mean is unknown or zero. */
	meanCostPercent: number | null;
	meanLatencyMs: number | null;
	meanLatencyPercent: number | null;
}

export interface ModelAggregate {
	modelKey: string;
	model: string;
	isBaseline: boolean;
	/** Finished runs: completed or failed. Every rate and mean below says which runs it uses. */
	runs: number;
	achieved: number;
	notAchieved: number;
	/** Completed runs that the goal check could not grade, and runs where it did not run. */
	inconclusive: number;
	failed: number;
	/**
	 * Achieved runs divided by achieved, not achieved and agent error runs. Inconclusive runs and the
	 * other failed runs (the simulated user or the replay failed) are not in it.
	 */
	achievedRate: number | null;
	/** Completed runs with a known cost. The mean of the cost uses only these. */
	costRuns: number;
	meanCostUsd: number | null;
	/** Completed runs, without the first baseline run of each case: it reads from the real services. */
	meanLatencyMs: number | null;
	meanTotalTokens: number | null;
	/** Reads that the run asked for and the recording did not hold. Completed runs only. */
	meanDeviations: number | null;
	totalDeviations: number;
	/** Cost of the goal check and the simulated user. Not part of the cost of the model. */
	meanJudgeCostUsd: number | null;
	/** `null` for the baseline. */
	delta: ModelAggregateDelta | null;
}

export interface ModelComparisonCaseRun {
	runId: string;
	repeatIndex: number;
	status: ModelComparisonRunStatus;
	verdict: ModelComparisonRunVerdict | null;
	/**
	 * The replayed session, for the link to its transcript. It is set when the run starts, so the
	 * editor can read the session while the run goes on.
	 */
	sessionId: string | null;
	/** Why the goal check gave the verdict. Empty when the user cannot read the original session. */
	verdictReason: string | null;
	/** What the replay cost. `null` when a model of the session has no price, or the run has no usage. */
	costUsd: number | null;
	/** The time of the model in the replay, without the time inside tool calls. `null` when unknown. */
	latencyMs: number | null;
}

export interface ModelComparisonCaseRow {
	/** The gold case, to replay the example. `null` when the session is no longer a gold case. */
	goldCaseId: string | null;
	originalThreadId: string;
	caseTitle: string;
	/** What the user wanted in the original session. `null` when unknown or not readable by the user. */
	goal: string | null;
	byModel: Record<string, ModelComparisonCaseRun[]>;
}

export interface ModelComparisonReport {
	id: string;
	agentId: string;
	status: ModelComparisonStatus;
	trigger: ModelComparisonTrigger;
	baselineModelKey: string;
	repeats: number;
	totalRuns: number;
	/** Completed, failed and cancelled runs. */
	finishedRuns: number;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	error: string | null;
	/** The gold cases that the comparison left out, with the reason. */
	skipped: SkippedCase[];
	/** The baseline first, then the candidates in the order of the request. */
	models: ModelAggregate[];
	cases: ModelComparisonCaseRow[];
}

/** One row of the list of comparisons. The report has the numbers. */
export interface ModelComparisonSummary {
	id: string;
	status: ModelComparisonStatus;
	trigger: ModelComparisonTrigger;
	createdAt: string;
	baselineModelKey: string;
	/** The candidate models, in the order of the request. */
	modelKeys: string[];
	/** The candidate models with at least one completed or failed run, in the order of the request. */
	modelKeysWithRuns: string[];
	/** A user replays the comparison now. A replay of a scheduled check is not a new check. */
	replaying: boolean;
	repeats: number;
	totalRuns: number;
	/** Completed, failed and cancelled runs. */
	finishedRuns: number;
}

// ---------------------------------------------------------------------------
// Scheduled quality checks
// ---------------------------------------------------------------------------

/** Unattended checks spend credits, so every schedule has a cap. This is the highest cap. */
export const QUALITY_CHECK_MAX_SPEND_CAP_USD = 100;

/** `disabled` keeps the settings of the schedule and runs no check. */
export const qualityCheckCadenceSchema = z.enum(['disabled', 'weekly', 'monthly']);
export type QualityCheckCadence = z.infer<typeof qualityCheckCadenceSchema>;

export class SaveQualityCheckScheduleDto extends Z.class({
	cadence: qualityCheckCadenceSchema,
	spendCapUsd: z.number().positive().max(QUALITY_CHECK_MAX_SPEND_CAP_USD),
}) {}

/** What the last due check did: it started, or why it did not start. */
export type QualityCheckOutcome =
	| 'started'
	| 'skipped-unpublished'
	| 'skipped-no-user'
	| 'skipped-flag'
	| 'skipped-no-models'
	| 'skipped-over-cap'
	| 'skipped-busy'
	| 'skipped-unavailable';

export interface QualityCheckSchedule {
	agentId: string;
	cadence: QualityCheckCadence;
	spendCapUsd: number;
	/** The user who saved the schedule. The checks run as this user. */
	runAsUserId: string | null;
	/** `null` when the schedule is disabled or the scheduler is off. */
	nextRunAt: string | null;
	lastRunAt: string | null;
	lastOutcome: QualityCheckOutcome | null;
	lastError: string | null;
	lastComparisonId: string | null;
}

// ---------------------------------------------------------------------------
// Quality decisions
// ---------------------------------------------------------------------------

/** A model that a user published from a comparison, or a publish that a later publish undid. */
export interface PublishDecision {
	modelKey: string;
	decision: 'published' | 'undone';
	/** `null` when the user is gone. */
	userId: string | null;
	userName: string;
	/** ISO time of the decision. */
	at: string;
	comparisonId: string;
}

/** A candidate that a user dismissed for one baseline. */
export interface ModelDismissal {
	baselineKey: string;
	modelKey: string;
	userId: string | null;
	/** `null` when the user is gone. */
	userName: string | null;
	/** ISO time of the dismissal. */
	at: string;
	comparisonId: string;
}

export interface QualityDecisions {
	published: PublishDecision[];
	dismissals: ModelDismissal[];
}

export class DismissModelDto extends Z.class({
	comparisonId: z.string().uuid(),
	modelKey: z.string().min(1).max(512),
}) {}

export class UndoModelDismissalDto extends Z.class({
	baselineKey: z.string().min(1).max(512),
	modelKey: z.string().min(1).max(512),
}) {}
