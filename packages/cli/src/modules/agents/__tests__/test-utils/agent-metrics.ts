import type { MessageRecord, TimelineEvent } from '../../execution-recorder';

export function makeRecord(overrides: Partial<MessageRecord> = {}): MessageRecord {
	return {
		assistantResponse: '',
		model: null,
		finishReason: 'stop',
		usage: null,
		totalCost: null,
		cacheReadTokens: null,
		cacheWriteTokens: null,
		timeline: [],
		startTime: 0,
		duration: 2_000,
		error: null,
		guardrailCode: null,
		...overrides,
	};
}

export function toolCall(
	toolCallId: string,
	overrides: Partial<TimelineEvent & { type: 'tool-call' }> = {},
): TimelineEvent {
	return {
		type: 'tool-call',
		kind: 'tool',
		name: 'search',
		toolCallId,
		input: {},
		output: {},
		startTime: 1,
		endTime: 2,
		success: true,
		...overrides,
	};
}
