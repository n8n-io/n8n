import type { CodeTaskResult } from '@n8n/code-task-contract';
import { OperationalError } from '@n8n/errors';
import type { CodeTaskDoneEvent, CodeTaskErrorEvent, CodeTaskEvent } from '@n8n/sandbox-client';

import type { TaskMetrics } from './task-metrics';

export type CodeTaskTerminalEvent = CodeTaskDoneEvent | CodeTaskErrorEvent;

/** A finished task with the valid content of its result file. */
export interface CodeTaskDone {
	type: 'done';
	result: CodeTaskResult;
}

export type CodeTaskOutcome = CodeTaskDone | CodeTaskErrorEvent;

/** The task stream ended before a `done` or `error` event, so the task may or may not have run! */
export class CodeTaskOutcomeUnknownError extends OperationalError {
	constructor(cause?: unknown) {
		super('The code sandbox stopped sending events before the task ended', { cause });
	}
}

export async function readTaskOutcome(
	events: AsyncIterable<CodeTaskEvent>,
	metrics: TaskMetrics,
	signal?: AbortSignal,
): Promise<CodeTaskTerminalEvent> {
	try {
		for await (const event of events) {
			if (event.type === 'accepted') metrics.start('run');
			if (event.type === 'error') {
				metrics.stop();
				return event;
			}
			if (event.type === 'done') {
				metrics.start('outputs');
				return event;
			}
		}
	} catch (error) {
		if (signal?.aborted) throw error; // n8n cancelled, so outcome does not matter
		throw new CodeTaskOutcomeUnknownError(error);
	}

	throw new CodeTaskOutcomeUnknownError();
}
