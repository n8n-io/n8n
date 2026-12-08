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
		// Stryker disable next-line ConditionalExpression: the type check only narrows for TS; `> 0` already rejects other values
		if (typeof value === 'number' && value > 0) result[genAiKey] = value;
	}
	return result;
}

function bindToTarget(target: object, property: PropertyKey): unknown {
	const value: unknown = Reflect.get(target, property, target);
	// Binding keeps methods working on tracers and spans with `#private` fields. The OTel SDK has none, so tests cannot see the difference.
	// Stryker disable next-line ConditionalExpression,StringLiteral: see the comment above
	return typeof value === 'function' ? value.bind(target) : value;
}

/** The AI SDK sets token usage with `setAttributes` just before it ends the span. */
function withGenAiUsageAttributes(span: Span): Span {
	return new Proxy(span, {
		get(target, property, receiver) {
			if (property !== 'setAttributes') return bindToTarget(target, property);

			return (attributes: Attributes) => {
				// Attributes that the caller sets explicitly win over the derived ones.
				target.setAttributes({ ...getGenAiUsageAttributes(attributes), ...attributes });
				return receiver;
			};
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
		get(target, property) {
			if (property !== 'startSpan') return bindToTarget(target, property);

			return (...args: Parameters<Tracer['startSpan']>) =>
				withGenAiUsageAttributes(target.startSpan(...args));
		},
	});
}
