import type { AgentSessionLatestActivity } from '@n8n/api-types';

import type { TimelineEvent } from '../execution-recorder';

/** Prefer running tools, then event time because tools can finish out of timeline order. */
export function latestSessionActivity(
	timeline: TimelineEvent[] | null,
): AgentSessionLatestActivity | null {
	let latest: AgentSessionLatestActivity | null = null;
	let latestTime = -Infinity;

	for (const event of timeline ?? []) {
		if (event.type !== 'tool-call' && event.type !== 'reasoning' && event.type !== 'text') continue;
		let time =
			event.type === 'tool-call'
				? Math.max(event.startTime, event.endTime)
				: (event.endTime ?? event.timestamp);
		// The recorder can close the preceding text block after the tool starts.
		if (event.type === 'tool-call' && event.endTime === 0) time = Infinity;
		if (time < latestTime) continue;
		latestTime = time;
		if (event.type === 'tool-call') {
			latest = {
				type: 'tool-call',
				toolName: event.name,
				displayName: event.nodeDisplayName?.trim() || event.workflowName?.trim() || undefined,
			};
		} else {
			latest = { type: event.type };
		}
	}

	return latest;
}
