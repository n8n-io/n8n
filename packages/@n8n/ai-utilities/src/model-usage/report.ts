import { createHash } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

import { normalizeProvider } from './providers';
import { callContextStorage, getModelUsageSink } from './state';
import type { ModelCallContext, ModelUsage, ModelUsageRecord } from './types';
import { MODEL_USAGE_UNITS, type ModelUsageUnits } from './units';

/** IDs that LangChain (`run-`) and the AI SDK (`aitxt-`) invent when the provider sends none. */
const LIBRARY_GENERATED_ID = /^(run-|aitxt-)/;

/**
 * The call identity. A provider response ID gives the same ID in every capture point that sees
 * the call. The model, the token counts and the execution are part of it, because some local
 * servers (Ollama) reuse a small set of response IDs, also for the same prompt in every run of a
 * workflow. Without a response ID, a time-ordered UUID.
 */
function callId(
	provider: string,
	providerResponseId: string | undefined,
	usage: ModelUsage,
	executionId: string | undefined,
): string {
	if (!providerResponseId) return uuidv7();
	// JSON, not a separator: model IDs and response IDs can hold any character.
	const parts = [
		provider,
		providerResponseId,
		usage.model,
		usage.inputTokens,
		usage.outputTokens,
		executionId ?? null,
	];
	return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * A token count as the storage accepts it: a non-negative integer. A library can report a
 * malformed count, and one such record would fail its whole batch, so it counts as 0.
 */
const tokenCount = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

/** A date the storage accepts. An invalid date would fail the whole batch of its record. */
const validDate = (value: unknown) =>
	value instanceof Date && !Number.isNaN(value.getTime()) ? value : undefined;

/** Like a token count, but not rounded: a unit such as a second can be a fraction. */
const unitQuantity = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** Keeps the known units only, so a record never carries a name the storage does not know. */
function unitQuantities(units: ModelUsageUnits): ModelUsageUnits {
	const quantities: ModelUsageUnits = {};
	for (const unit of MODEL_USAGE_UNITS) {
		if (units[unit] !== undefined) quantities[unit] = unitQuantity(units[unit]);
	}
	return quantities;
}

/**
 * Builds the record of one model call: one provider name, no library-made IDs, valid counts, and
 * the call ID. Pure, so a host that delivers records itself builds the same record as
 * `reportModelUsage`. Returns `undefined` for usage it cannot read. Never throws.
 */
export function createModelUsageRecord(
	usage: ModelUsage,
	context: ModelCallContext,
): ModelUsageRecord | undefined {
	try {
		const provider = normalizeProvider(usage.provider);
		const providerResponseId =
			usage.providerResponseId && !LIBRARY_GENERATED_ID.test(usage.providerResponseId)
				? usage.providerResponseId
				: undefined;
		const counted: ModelUsage = {
			...usage,
			provider,
			providerResponseId,
			inputTokens: tokenCount(usage.inputTokens),
			outputTokens: tokenCount(usage.outputTokens),
			reasoningTokens:
				usage.reasoningTokens === undefined ? undefined : tokenCount(usage.reasoningTokens),
			cacheReadTokens:
				usage.cacheReadTokens === undefined ? undefined : tokenCount(usage.cacheReadTokens),
			cacheWriteTokens:
				usage.cacheWriteTokens === undefined ? undefined : tokenCount(usage.cacheWriteTokens),
			cacheWriteLongTtlTokens:
				usage.cacheWriteLongTtlTokens === undefined
					? undefined
					: tokenCount(usage.cacheWriteLongTtlTokens),
			// A value that is not a boolean would fail the write of the whole batch.
			usageEstimated: usage.usageEstimated === true ? true : undefined,
			...(usage.units && { units: unitQuantities(usage.units) }),
			startedAt: validDate(usage.startedAt),
			// The call has finished by the time it is reported, so the report time stands in.
			finishedAt: validDate(usage.finishedAt) ?? new Date(),
			credential: usage.credential ?? context.credential,
		};
		// A copy, so a later change to the scope does not change a record already written.
		return {
			...counted,
			id: callId(provider, providerResponseId, counted, context.executionId),
			context: { ...context },
		};
	} catch {
		// Capture must never break the caller, also with malformed usage from a library.
		return undefined;
	}
}

/** Sends one model call to the sink. `context` overrides the scope context. Never throws. */
export function reportModelUsage(usage: ModelUsage, context?: ModelCallContext): void {
	const sink = getModelUsageSink();
	if (!sink) return;

	const scope = context ?? callContextStorage.getStore() ?? { callerType: 'unknown' };
	const record = createModelUsageRecord(usage, scope);
	if (!record) return;

	try {
		// Typed as void, but an async sink returns a promise (or thenable) that can reject. Not
		// awaited: the caller never waits for the sink.
		void Promise.resolve(sink.write(record)).catch(() => {});
	} catch {
		// The sink must not throw. If it does, the call still goes on.
	}
}
