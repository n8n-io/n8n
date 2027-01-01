import type { FetchFn, ModelConfig } from '@n8n/agents';
import { extractJsonCandidate } from '@n8n/ai-utilities/llm-output';
import type { Logger } from '@n8n/backend-common';
import {
	createEvalAgent,
	evalErrorSummary,
	extractText,
	isRetryableEvalError,
} from '@n8n/instance-ai';
import { jsonParse } from 'n8n-workflow';

import type { MockModel } from './mock-handler';

// ---------------------------------------------------------------------------
// Shared plumbing for the eval mocks (MCP, web search): steered LLM-to-JSON
// generation with retry, and fetch-input helpers.
// ---------------------------------------------------------------------------

const GENERATOR_TIMEOUT_MS = 120_000;
const MAX_GENERATOR_ATTEMPTS = 2;

/** A failure of the mock itself. `summary` holds no text of a provider, so a log can show it. */
export class MockModelError extends Error {
	constructor(
		readonly summary: string,
		message = summary,
		options?: ErrorOptions,
	) {
		super(message, options);
	}
}

/** The `createEvalAgent` options of a host model. They skip the model and the key of the environment. */
export async function hostModelOptions(model: MockModel) {
	let resolvedModel: ModelConfig;
	try {
		resolvedModel = await model.resolve();
	} catch (error) {
		throw new MockModelError('no access to the model or its credential', undefined, {
			cause: error,
		});
	}
	return {
		resolvedModel,
		...(model.fetch && { modelFetch: model.fetch }),
		...(model.plain && { plain: true }),
	};
}

/** The text of a model error for the log. A host model holds the key of a user, so it gets a summary. */
export function modelErrorText(error: unknown, model: MockModel | undefined): string {
	if (!model) return error instanceof Error ? error.message : String(error);
	return error instanceof MockModelError ? error.summary : evalErrorSummary(error);
}

/**
 * Generate JSON with the eval agent and validate its shape, retrying once on
 * unusable output. Returns undefined when both attempts fail — callers supply
 * their own degraded fallback. An aborted `signal` cancels the model call and
 * stops the retries.
 */
export async function generateJson<T>(
	agentName: string,
	instructions: string,
	userPrompt: string,
	validate: (parsed: unknown) => T | undefined,
	logger: Logger,
	signal?: AbortSignal,
	model?: MockModel,
): Promise<T | undefined> {
	for (let attempt = 1; attempt <= MAX_GENERATOR_ATTEMPTS; attempt++) {
		if (signal?.aborted) break;
		try {
			const timeout = AbortSignal.timeout(GENERATOR_TIMEOUT_MS);
			const agent = createEvalAgent(agentName, {
				instructions,
				...(model && (await hostModelOptions(model))),
			});
			const result = await agent.generate(userPrompt, {
				providerOptions: { anthropic: { maxTokens: 4096 } },
				...(model?.guardrails && { guardrails: await model.guardrails() }),
				abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
			});
			const parsed = jsonParse<unknown>(extractJsonCandidate(extractText(result)), {
				fallbackValue: undefined,
			});
			const validated = validate(parsed);
			if (validated !== undefined) return validated;
			logger.warn(`[EvalMock] ${agentName} attempt ${attempt} returned an unusable shape`);
		} catch (error) {
			logger.warn(
				`[EvalMock] ${agentName} attempt ${attempt} failed: ${modelErrorText(error, model)}`,
			);
			if (!isRetryableEvalError(error)) break;
		}
	}
	return undefined;
}

export function resolveUrl(input: Parameters<FetchFn>[0]): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}
