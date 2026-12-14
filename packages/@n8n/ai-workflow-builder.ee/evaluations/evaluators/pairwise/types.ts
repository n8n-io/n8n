import type pLimit from 'p-limit';

import type { SimpleWorkflow } from '../../../src/types/workflow';

export type LlmCallLimiter = ReturnType<typeof pLimit>;

export interface EvaluationContext {
	/** The original user prompt for this example */
	prompt: string;
	/** Pairwise criteria: required behaviors */
	dos?: string;
	/** Pairwise criteria: forbidden behaviors */
	donts?: string;
	/** Optional limiter for LLM-bound work */
	llmCallLimiter?: LlmCallLimiter;
	/** Optional timeout used for LLM-bound work */
	timeoutMs?: number;
}

export interface DisplayLine {
	text: string;
	color?: 'yellow' | 'red' | 'dim';
}

export interface Feedback {
	evaluator: string;
	metric: string;
	score: number;
	comment?: string;
	kind: 'score' | 'metric' | 'detail';
	details?: { displayLines?: DisplayLine[] } & Record<string, unknown>;
}

export interface Evaluator<TContext = EvaluationContext> {
	name: string;
	evaluate(workflow: SimpleWorkflow, ctx: TContext): Promise<Feedback[]>;
}
