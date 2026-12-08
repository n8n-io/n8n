import type { Attributes, Span, Tracer } from '@opentelemetry/api';

/**
 * AI SDK usage details mapped to the OTel GenAI semconv (v0.1.0) usage
 * attributes. The AI SDK legacy spans only carry the `ai.usage.*` names.
 * Source: https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/registry/attributes/gen-ai.md
 */
const GEN_AI_USAGE_ATTRIBUTE_BY_AI_SDK_ATTRIBUTE: Readonly<Record<string, string>> = {
	'ai.usage.inputTokenDetails.cacheReadTokens': 'gen_ai.usage.cache_read.input_tokens',
	'ai.usage.inputTokenDetails.cacheWriteTokens': 'gen_ai.usage.cache_write.input_tokens',
	'ai.usage.outputTokenDetails.reasoningTokens': 'gen_ai.usage.reasoning.output_tokens',
};

/** The spec recommends these attributes only when the value is available and non-zero. */
function getGenAiUsageAttributes(attributes: Attributes): Attributes {
	const result: Attributes = {};
	for (const [aiSdkKey, genAiKey] of Object.entries(GEN_AI_USAGE_ATTRIBUTE_BY_AI_SDK_ATTRIBUTE)) {
		const value = attributes[aiSdkKey];
		if (typeof value === 'number' && value > 0) result[genAiKey] = value;
	}
	return result;
}

/**
 * Read a property of the wrapped object. Methods run on the wrapped object, so
 * that `#private` fields work. Methods that return the wrapped object for
 * chaining return the proxy, so that chained calls also go through it.
 */
function delegate(target: object, property: PropertyKey, receiver: unknown): unknown {
	const value: unknown = Reflect.get(target, property, target);
	if (typeof value !== 'function') return value;

	return (...args: unknown[]): unknown => {
		const result: unknown = Reflect.apply(value, target, args);
		return result === target ? receiver : result;
	};
}

/** The AI SDK sets token usage with `setAttributes` just before it ends the span. */
function withGenAiUsageAttributes(span: Span): Span {
	return new Proxy(span, {
		get(target, property, receiver) {
			if (property === 'setAttributes') {
				return (attributes: Attributes) => {
					// Attributes that the caller sets explicitly win over the derived ones.
					target.setAttributes({ ...getGenAiUsageAttributes(attributes), ...attributes });
					return receiver;
				};
			}

			return delegate(target, property, receiver);
		},
	});
}

/**
 * Wrap a tracer so that the spans it starts also get the OTel GenAI cache and
 * reasoning token attributes when the AI SDK sets its `ai.usage.*` details.
 * The AI SDK OpenTelemetry integration starts all of its spans with `startSpan`.
 * Only give this tracer to the AI SDK: the agent root span must not get usage.
 */
export function createGenAiUsageTracer(tracer: Tracer): Tracer {
	return new Proxy(tracer, {
		get(target, property, receiver) {
			if (property !== 'startSpan') return delegate(target, property, receiver);

			return (...args: Parameters<Tracer['startSpan']>) =>
				withGenAiUsageAttributes(target.startSpan(...args));
		},
	});
}
