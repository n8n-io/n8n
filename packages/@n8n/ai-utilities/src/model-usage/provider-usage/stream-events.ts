import { isRecord } from '@n8n/utils/is-record';

import type { StreamEstimate } from './estimate';
import { asRecord, usageOfBody } from './formats';
import type { ParsedUsage } from './types';

export interface StreamUsage {
	add(event: Record<string, unknown>): void;
	/** Adds a response body that was read from an event too large to parse. */
	addBody(body: Record<string, unknown>): void;
	/** The reported usage, else an estimate of it. */
	result(): ParsedUsage | undefined;
}

/**
 * Keeps the usage of a stream of events, one event at a time. A later event can carry the totals
 * without the response ID and model that an earlier one named (AWS Bedrock streams), so these are
 * kept: the call identity needs the response ID.
 */
/** The usage with each count raised to the other usage's count where that one is higher. */
const withHigherCounts = (usage: ParsedUsage, other: ParsedUsage): ParsedUsage => ({
	...usage,
	inputTokens: Math.max(usage.inputTokens, other.inputTokens),
	outputTokens: Math.max(usage.outputTokens, other.outputTokens),
	cacheReadTokens: Math.max(usage.cacheReadTokens, other.cacheReadTokens),
	cacheWriteTokens: Math.max(usage.cacheWriteTokens, other.cacheWriteTokens),
});

export function createStreamUsage(estimate?: StreamEstimate): StreamUsage {
	let usage: ParsedUsage | undefined;
	// Anthropic sends the message with its usage first, then running totals. A total can also
	// raise the input and cache counts, for example after a server tool.
	let anthropicMessage: Record<string, unknown> | undefined;
	// Cohere names the message at its start and sends the usage with its end.
	let cohereMessageId: unknown;

	const keep = (next: ParsedUsage | undefined) => {
		if (!next) return;
		usage = {
			...next,
			model: next.model ?? usage?.model,
			providerResponseId: next.providerResponseId ?? usage?.providerResponseId,
		};
	};

	const addAnthropicTotals = (totals: Record<string, unknown>) => {
		if (!anthropicMessage) return;
		const numbers = Object.entries(totals).filter(([, value]) => typeof value === 'number');
		const merged = { ...asRecord(anthropicMessage.usage), ...Object.fromEntries(numbers) };
		anthropicMessage = { ...anthropicMessage, usage: merged };
		keep(usageOfBody(anthropicMessage));
	};

	return {
		add(event) {
			estimate?.add(event);
			if (event.type === 'message_start' && isRecord(event.message)) {
				anthropicMessage = { ...event.message, type: 'message' };
				keep(usageOfBody(anthropicMessage));
			} else if (event.type === 'message_delta' && isRecord(event.usage)) {
				addAnthropicTotals(event.usage);
			} else if (event.type === 'message_stop' && anthropicMessage) {
				// Claude on AWS Bedrock closes with the invocation metrics. Claude's own events give the
				// cache details that the metrics leave out, so the metrics only raise a count.
				const metrics = usageOfBody(event);
				if (metrics && usage) usage = withHigherCounts(usage, metrics);
			} else if (event.type === 'message-start') {
				cohereMessageId = event.id;
			} else if (event.type === 'message-end' && isRecord(event.delta)) {
				keep(usageOfBody({ ...event.delta, id: cohereMessageId }));
			} else if (typeof event.type === 'string' && event.type.startsWith('response.')) {
				// OpenAI Responses ends with `response.completed`, `.incomplete` or `.failed`, and
				// each carries the usage that is billed.
				if (isRecord(event.response)) keep(usageOfBody(event.response));
			} else {
				keep(usageOfBody(event));
			}
		},
		addBody: (body) => keep(usageOfBody(body)),
		result: () => usage ?? estimate?.result(),
	};
}
