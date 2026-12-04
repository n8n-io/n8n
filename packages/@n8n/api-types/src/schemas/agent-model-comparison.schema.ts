import { z } from 'zod';

import { Z } from '../zod-class';

// ---------------------------------------------------------------------------
// Gold cases
// ---------------------------------------------------------------------------

/** `empty` is not a stored state: it means that the session has no gold case row. */
export const goldCaseStateSchema = z.enum(['gold', 'rejected']);
export type GoldCaseState = z.infer<typeof goldCaseStateSchema>;

export interface GoldCaseRecord {
	id: string;
	/** The original session of the gold case. */
	threadId: string;
	state: GoldCaseState;
	/** The first user message of the session, cut to 140 characters. */
	firstUserMessage: string;
}

export class GoldCaseStateDto extends Z.class({
	state: z.enum(['gold', 'rejected', 'empty']),
}) {}

// ---------------------------------------------------------------------------
// Model comparisons
// ---------------------------------------------------------------------------

/** A model and the credential that runs it, as the agent settings store them. */
export const modelRefSchema = z.object({
	model: z.string().min(1),
	credential: z.string().min(1),
});
export type ModelRef = z.infer<typeof modelRefSchema>;

/**
 * The limits of `models` and `repeats` are checked by the planner, so the user gets a reason and not a
 * schema error.
 */
export class StartModelComparisonDto extends Z.class({
	models: z.array(modelRefSchema),
	repeats: z.number().int().optional(),
	/** Empty or missing: all gold cases of the agent. */
	goldCaseIds: z.array(z.string()).optional(),
}) {}

export const modelComparisonStatusSchema = z.enum([
	'queued',
	'running',
	'completed',
	'failed',
	'cancelled',
]);
export type ModelComparisonStatus = z.infer<typeof modelComparisonStatusSchema>;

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
	reason: string;
}

export interface ModelComparisonEstimate {
	cases: number;
	runs: number;
	/** `null` when the cost of an original session is unknown. A rough number, not a price. */
	estimatedCostUsd: number | null;
	skipped: SkippedCase[];
}
