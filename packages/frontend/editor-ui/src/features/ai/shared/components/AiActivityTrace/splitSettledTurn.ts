/** The place of a turn part in the collapse after the turn ends. */
export type AiTurnPartRole =
	/** Thinking, tool calls and notices. They collapse. */
	| 'work'
	/** Text of the agent. It collapses between steps, and stays as the response. */
	| 'text'
	/** A card, a question or a task list. It stays, and it ends the work before it. */
	| 'stop';

/** A run of adjacent parts of a turn. `start` and `end` are indexes in the turn, `end` is exclusive. */
export interface AiTurnSection<T> {
	/** `work` collapses into one step. `shown` stays. */
	kind: 'work' | 'shown';
	parts: T[];
	start: number;
	end: number;
}

/**
 * Splits the parts of a settled turn into the work to collapse and the parts
 * that stay. The work is all parts before a response or a stop. The response
 * is the text after the last work part, before a stop or at the end of the
 * turn. Text before a work part is narration, so it collapses with the work.
 */
export function splitSettledTurn<T>(
	parts: readonly T[],
	roleOf: (part: T) => AiTurnPartRole,
): Array<AiTurnSection<T>> {
	const sections: Array<AiTurnSection<T>> = [];

	function push(kind: AiTurnSection<T>['kind'], start: number, end: number) {
		if (start >= end) return;
		const previous = sections.at(-1);
		if (kind === 'shown' && previous?.kind === 'shown') {
			previous.parts.push(...parts.slice(start, end));
			previous.end = end;
			return;
		}
		sections.push({ kind, parts: parts.slice(start, end), start, end });
	}

	let chunkStart = 0;
	let lastWork = -1;

	function flush(chunkEnd: number) {
		if (lastWork < chunkStart) {
			push('shown', chunkStart, chunkEnd);
		} else {
			push('work', chunkStart, lastWork + 1);
			push('shown', lastWork + 1, chunkEnd);
		}
	}

	parts.forEach((part, index) => {
		const role = roleOf(part);
		if (role === 'work') {
			lastWork = index;
		} else if (role === 'stop') {
			flush(index);
			push('shown', index, index + 1);
			chunkStart = index + 1;
		}
	});
	flush(parts.length);

	return sections;
}

/** Whole seconds between two epoch times, at least 1. Undefined when a time is missing or the order is wrong. */
export function elapsedSec(
	startMs: number | undefined,
	endMs: number | undefined,
): number | undefined {
	if (startMs === undefined || endMs === undefined) return undefined;
	if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) return undefined;
	return Math.max(1, Math.round((endMs - startMs) / 1000));
}
