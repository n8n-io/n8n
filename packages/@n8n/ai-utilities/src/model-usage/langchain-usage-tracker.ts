import { AIMessage, AIMessageChunk } from '@langchain/core/messages';
import type { LLMResult } from '@langchain/core/outputs';
import { isRecord } from '@n8n/utils/is-record';
import type { ModelUsageNodeRecord, ModelUsageNodeSink } from 'n8n-workflow';

import { createModelUsageRecord } from './report';
import type { ModelCallContext, ModelUsage, ModelUsageCredential } from './types';

/** Where a LangChain run reports its usage, and what n8n knows better than LangChain. */
export interface LangChainUsageTarget {
	sink: ModelUsageNodeSink;
	context: ModelCallContext;
	/** Wins over the provider that LangChain reports, for example from the node's credential. */
	provider?: string;
	credential?: ModelUsageCredential;
}

interface RunStart {
	startedAt: Date;
	provider?: string;
	model?: string;
}

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);
const asCount = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * The cached input tokens of a Bedrock Converse call. LangChain's Bedrock adapter leaves them out
 * of the input tokens, but not out of the total, and sets no input token details. A plain response
 * has the Bedrock usage in `usage`, and a stream has it in its last `metadata` event.
 */
function bedrockCacheTokens(metadata: Record<string, unknown>) {
	if (metadata.model_provider !== 'bedrock-converse') return undefined;
	const usage = isRecord(metadata.usage)
		? metadata.usage
		: isRecord(metadata.metadata) && isRecord(metadata.metadata.usage)
			? metadata.metadata.usage
			: undefined;
	if (!usage) return undefined;
	return {
		read: asCount(usage.cacheReadInputTokens) ?? 0,
		write: asCount(usage.cacheWriteInputTokens) ?? 0,
	};
}

/**
 * The cache writes with the 1-hour lifetime of an Anthropic call. LangChain's Anthropic adapter
 * keeps this count only in the raw usage of a response. A stream loses it, so its writes are
 * priced at the 5-minute rate.
 */
function longTtlCacheWrites(metadata: Record<string, unknown>) {
	const usage = metadata.usage;
	if (!isRecord(usage) || !isRecord(usage.cache_creation)) return undefined;
	return asCount(usage.cache_creation.ephemeral_1h_input_tokens);
}

/**
 * Keeps the start of each LangChain LLM run and reports its usage when it ends. One callback
 * handler owns it, so the run map is freed with the handler and cannot grow across executions.
 */
export class LangChainUsageTracker {
	private readonly runs = new Map<string, RunStart>();

	start(runId: string, metadata?: Record<string, unknown>): void {
		this.runs.set(runId, {
			startedAt: new Date(),
			provider: asString(metadata?.ls_provider),
			model: asString(metadata?.ls_model_name),
		});
	}

	discard(runId: string): void {
		this.runs.delete(runId);
	}

	/** Reports one record for each prompt of the run that carries usage. Never throws. */
	end(output: LLMResult, runId: string, target: LangChainUsageTarget): void {
		const run = this.runs.get(runId);
		this.runs.delete(runId);
		try {
			for (const usage of this.readUsage(output, run, target)) {
				const record = createModelUsageRecord(usage, target.context);
				if (record) write(target.sink, record);
			}
		} catch {
			// Capture must never break the node, also with an output shape that LangChain changed.
		}
	}

	private readUsage(output: LLMResult, run: RunStart | undefined, target: LangChainUsageTarget) {
		const finishedAt = new Date();
		const base = {
			startedAt: run?.startedAt,
			finishedAt,
			capturedBy: 'langchain',
			credential: target.credential,
		} satisfies Partial<ModelUsage>;
		const usages: ModelUsage[] = [];

		// One entry for each prompt. Read only the first choice: LangChain copies the usage of the
		// whole call onto every choice, so reading all of them would count a call `n` times.
		for (const [generation] of output.generations) {
			const message = generation && 'message' in generation ? generation.message : undefined;
			if (!AIMessage.isInstance(message) && !AIMessageChunk.isInstance(message)) continue;
			const usage = message.usage_metadata;
			if (!usage) continue;

			const metadata = message.response_metadata;
			const bedrockCache = bedrockCacheTokens(metadata);
			const cacheReadTokens = usage.input_token_details?.cache_read ?? bedrockCache?.read;
			const cacheWriteTokens = usage.input_token_details?.cache_creation ?? bedrockCache?.write;
			// Input tokens include the cached ones, also for Bedrock, which reports them apart.
			const inputTokens =
				usage.input_tokens + (bedrockCache ? bedrockCache.read + bedrockCache.write : 0);
			usages.push({
				...base,
				// The AI node SDK adapter puts its provider into the response metadata, while
				// LangChain names the adapter class in `ls_provider`.
				provider: target.provider ?? asString(metadata.provider) ?? run?.provider ?? 'unknown',
				model: asString(metadata.model_name) ?? asString(metadata.model) ?? run?.model ?? 'unknown',
				providerResponseId: message.id,
				inputTokens,
				// Some integrations (Gemini) leave reasoning tokens out of the output, but not out of
				// the total. They are billed as output.
				outputTokens: Math.max(
					usage.output_tokens,
					(asCount(usage.total_tokens) ?? 0) - inputTokens,
				),
				reasoningTokens: usage.output_token_details?.reasoning,
				cacheReadTokens,
				cacheWriteTokens,
				cacheWriteLongTtlTokens: longTtlCacheWrites(metadata),
			});
		}
		if (usages.length > 0) return usages;

		// Text completion models have no chat message: their usage is in the run output.
		const tokenUsage: unknown = output.llmOutput?.tokenUsage;
		if (typeof tokenUsage !== 'object' || tokenUsage === null) return usages;
		const inputTokens = asCount(Reflect.get(tokenUsage, 'promptTokens'));
		const outputTokens = asCount(Reflect.get(tokenUsage, 'completionTokens'));
		if (inputTokens === undefined && outputTokens === undefined) return usages;
		usages.push({
			...base,
			provider: target.provider ?? run?.provider ?? 'unknown',
			model: run?.model ?? 'unknown',
			inputTokens: inputTokens ?? 0,
			outputTokens: outputTokens ?? 0,
		});
		return usages;
	}
}

function write(sink: ModelUsageNodeSink, record: ModelUsageNodeRecord) {
	try {
		// Typed as void, but an async sink returns a promise (or thenable) that can reject. Not
		// awaited: the node never waits for the sink.
		void Promise.resolve(sink.write(record)).catch(() => {});
	} catch {
		// The sink must not throw. If it does, the node still goes on.
	}
}
