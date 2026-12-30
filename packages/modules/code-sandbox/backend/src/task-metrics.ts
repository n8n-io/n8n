import type { CodeAnalysis } from '@n8n/code-analyzer-js';
import { UserError } from '@n8n/errors';
import type { CodeTaskErrorEvent } from '@n8n/sandbox-client';

import { CodeSandboxesFullError } from './scope-client';
import { CodeTaskOutcomeUnknownError, type CodeTaskOutcome } from './task-outcome';

type Phase = 'prepare' | 'create' | 'send' | 'wait' | 'run' | 'outputs';
type ErrorCode =
	| CodeTaskErrorEvent['code']
	| 'capacity_timeout'
	| 'outcome_unknown'
	| 'output_error'
	| 'other';
type Outcome =
	| { outcome: 'success' | 'cancelled' }
	| { outcome: 'user_error' | 'system_error'; errorCode: ErrorCode };

interface TaskInputMetrics {
	fallbackReason: NonNullable<CodeAnalysis['fallbackReason']> | 'missing_source' | 'none';
	bytes?: number;
	rejected: boolean;
}

export interface CodeSandboxMetricsEventMap {
	'code-sandbox-task-finished': Outcome & {
		input?: TaskInputMetrics;
		durationMs: number;
		phasesMs: Partial<Record<Phase, number>>;
		retries: number;
	};
}

declare module '@n8n/backend-services' {
	interface EventMap extends CodeSandboxMetricsEventMap {}
}

export function taskOutcome(event: CodeTaskOutcome, signal: AbortSignal | undefined): Outcome {
	if (event.type === 'done') {
		return event.result.status === 'success'
			? { outcome: 'success' }
			: { outcome: 'user_error', errorCode: 'user_error' };
	}
	// Do not use arbitrary strings from the service as metric labels.
	switch (event.code) {
		case 'cancelled':
			return signal?.aborted
				? { outcome: 'cancelled' }
				: { outcome: 'system_error', errorCode: event.code };
		case 'user_error':
		case 'timeout':
		case 'output_limit':
			return { outcome: 'user_error', errorCode: event.code };
		case 'invalid':
		case 'crashed':
			return { outcome: 'system_error', errorCode: event.code };
		default:
			return { outcome: 'system_error', errorCode: 'other' };
	}
}

/** One task runs its phases in sequence. A retry can repeat a phase. */
export class TaskMetrics {
	private readonly started = performance.now();
	// No phase is active while the scope client selects the next shard.
	private activePhase?: { name: Phase; started: number } = {
		name: 'prepare',
		started: this.started,
	};
	private readonly phasesMs: Partial<Record<Phase, number>> = {};
	private input?: TaskInputMetrics;
	private retries = 0;
	private retryAfter429Pending = false;

	recordInput(input: TaskInputMetrics) {
		this.input = input;
	}

	stop(now = performance.now()) {
		if (!this.activePhase) return;

		const { name, started } = this.activePhase;
		const elapsedMs = now - started;
		const previousMs = this.phasesMs[name] ?? 0;
		this.phasesMs[name] = previousMs + elapsedMs;
		this.activePhase = undefined;
	}

	start(phase: Phase) {
		const now = performance.now();
		this.stop(now);
		this.activePhase = { name: phase, started: now };

		if (phase === 'send' && this.retryAfter429Pending) {
			this.retries++;
			this.retryAfter429Pending = false;
		}
	}

	/** Count the retry only if we send another request before the deadline. */
	record429() {
		this.stop();
		this.retryAfter429Pending = true;
	}

	failure(error: unknown, signal?: AbortSignal): Outcome {
		if (signal?.aborted) return { outcome: 'cancelled' };
		if (error instanceof UserError) return { outcome: 'user_error', errorCode: 'user_error' };

		let errorCode: ErrorCode = 'other';
		if (error instanceof CodeSandboxesFullError) errorCode = 'capacity_timeout';
		else if (error instanceof CodeTaskOutcomeUnknownError) errorCode = 'outcome_unknown';
		else if (this.activePhase?.name === 'outputs') errorCode = 'output_error';
		return { outcome: 'system_error', errorCode };
	}

	finish(outcome: Outcome) {
		const now = performance.now();
		this.stop(now);
		return {
			...outcome,
			input: this.input,
			durationMs: now - this.started,
			phasesMs: this.phasesMs,
			retries: this.retries,
		};
	}
}
