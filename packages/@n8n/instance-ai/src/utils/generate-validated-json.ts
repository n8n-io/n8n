/**
 * One-shot "LLM returns a JSON object" helper for in-product helper calls: create the
 * agent, send the user text, strip markdown fences, parse, validate against a
 * zod schema. Never throws — callers own their fallback (and the schema-issue
 * details when they want to log them).
 *
 * Lives outside `eval-agents.ts` so tests can mock this module while the
 * helper's own tests mock `eval-agents`.
 */

import { randomUUID } from 'node:crypto';

import { createAbortError, getCatalogModelId, isAbortError, throwIfAborted } from '@n8n/agents';
import type { AnthropicThinkingEffort, FetchFn, ModelConfig } from '@n8n/agents';
import { extractJsonCandidate } from '@n8n/ai-utilities/llm-output';
import type { z } from 'zod';

import { createEvalAgent, extractText } from './eval-agents';
import type { HelperModelUsageReport, HelperUsageHook } from '../types';

export type ValidatedJsonResult<T> =
	| { ok: true; data: T }
	| {
			ok: false;
			reason: 'generation_failed' | 'invalid_json' | 'schema_mismatch';
			/** The model or agent error, for `generation_failed`. */
			message?: string;
			issues?: z.ZodIssue[];
	  };

export interface GenerateValidatedJsonOptions<T> {
	/** Host-resolved model for the call. Without one, the call fails as `generation_failed`. */
	model: ModelConfig | undefined;
	/** Thinking effort, applied when the model supports it. */
	effort?: AnthropicThinkingEffort;
	instructions: string;
	userText: string;
	schema: z.ZodType<T>;
	/** Transport for the helper's model call. */
	modelFetch?: FetchFn;
	/** Receives the call's token usage so the host can bill it. */
	onHelperUsage?: HelperUsageHook;
	/** Cancels the helper model call when the parent run stops. */
	abortSignal?: AbortSignal;
}

/** Tracing must never block a model call: when it fails, the call runs without spans. */
async function helperTelemetry(agentName: string) {
	try {
		const { getCurrentHelperTelemetry } = await import('../tracing/langsmith-tracing.js');
		return getCurrentHelperTelemetry(agentName);
	} catch {
		return undefined;
	}
}

/** Billing must never fail the helper call. */
async function reportUsage<T>(
	agentName: string,
	options: GenerateValidatedJsonOptions<T>,
	usage: HelperModelUsageReport['usage'],
): Promise<void> {
	if (!options.onHelperUsage || options.model === undefined) return;
	try {
		await options.onHelperUsage({
			helper: agentName,
			model: getCatalogModelId(options.model),
			usage,
			reportId: randomUUID(),
		});
	} catch {
		// The host logs its own billing failures.
	}
}

export async function generateValidatedJson<T>(
	agentName: string,
	options: GenerateValidatedJsonOptions<T>,
): Promise<ValidatedJsonResult<T>> {
	throwIfAborted(options.abortSignal);
	if (options.model === undefined) {
		return { ok: false, reason: 'generation_failed', message: 'No model is available' };
	}
	const telemetry = await helperTelemetry(agentName);
	throwIfAborted(options.abortSignal);
	let text: string;
	try {
		const llm = createEvalAgent(agentName, {
			telemetry,
			resolvedModel: options.model,
			effort: options.effort,
			instructions: options.instructions,
			modelFetch: options.modelFetch,
		});
		const messages = [
			{ role: 'user' as const, content: [{ type: 'text' as const, text: options.userText }] },
		];
		const result = options.abortSignal
			? await llm.generate(messages, { abortSignal: options.abortSignal })
			: await llm.generate(messages);
		throwIfAborted(options.abortSignal);
		// Not awaited: billing must not delay the helper result.
		if (result.usage) void reportUsage(agentName, options, result.usage);
		text = extractText(result);
	} catch (error) {
		if (isAbortError(error)) throw error;
		if (options.abortSignal?.aborted) throw createAbortError(options.abortSignal.reason);
		const message = error instanceof Error ? error.message : String(error);
		return { ok: false, reason: 'generation_failed', message };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(extractJsonCandidate(text));
	} catch {
		return { ok: false, reason: 'invalid_json' };
	}

	const validated = options.schema.safeParse(parsed);
	if (!validated.success) {
		return { ok: false, reason: 'schema_mismatch', issues: validated.error.issues };
	}
	return { ok: true, data: validated.data };
}
