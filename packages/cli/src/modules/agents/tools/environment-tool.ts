import { Tool } from '@n8n/agents/tool';
import type { InstanceAiEvalAgentPinnedClock } from '@n8n/api-types';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { DateTime } from 'luxon';
import { z } from 'zod/v3';

import { GET_ENVIRONMENT_TOOL_NAME } from './built-in-tool-names';

// some models don't see difference between {} and null and try to pass null as input.
const DESCRIPTION =
	'Returns runtime info that the LLM cannot know on its own: ' +
	'current ISO date/time, instance timezone (IANA), and day of week. ' +
	'Call when reasoning about "today", deadlines, or scheduling. Tool always requires an empty object as input.';

/** The zone the Agent sees: the pinned one, else the instance's. */
export function environmentTimeZone(pinnedClock?: InstanceAiEvalAgentPinnedClock): string {
	return pinnedClock?.timezone ?? Container.get(GlobalConfig).generic.timezone;
}

/** `pinnedClock`: set by eval runs only, so a case sees the same date on any day. */
export function createGetEnvironmentTool(pinnedClock?: InstanceAiEvalAgentPinnedClock) {
	return (
		new Tool(GET_ENVIRONMENT_TOOL_NAME)
			.description(DESCRIPTION)
			.input(z.object({}))
			// eslint-disable-next-line @typescript-eslint/require-await -- Tool.handler() expects an async callback
			.handler(async () => {
				const timezone = environmentTimeZone(pinnedClock);
				const instant = pinnedClock ? DateTime.fromISO(pinnedClock.now) : DateTime.now();
				const now = instant.setZone(timezone);
				return {
					now: now.toISO(),
					timezone,
					dayOfWeek: now.weekdayLong,
				};
			})
	);
}
