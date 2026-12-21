import type { TimelineEvent } from '../execution-recorder';

/**
 * The time that a turn spent inside tool calls, in milliseconds. Tool calls can overlap, so the
 * result is the length of the union of their intervals. Time outside the tool calls is the time of
 * the model, plus a little of the runtime.
 */
export function toolCallTimeMs(timeline: TimelineEvent[] | null): number {
	if (!timeline) return 0;
	const spans = timeline
		.flatMap((event) =>
			event.type === 'tool-call' && event.endTime > event.startTime
				? [[event.startTime, event.endTime] as const]
				: [],
		)
		.sort((a, b) => a[0] - b[0]);
	let total = 0;
	let end = -Infinity;
	for (const [from, to] of spans) {
		total += Math.max(0, to - Math.max(from, end));
		end = Math.max(end, to);
	}
	return total;
}
