import type {
	AttributeValue,
	Attributes,
	Context,
	Exception,
	Link,
	Span,
	SpanContext,
	SpanOptions,
	SpanStatus,
	TimeInput,
	Tracer,
} from '@opentelemetry/api';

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

class GenAiUsageSpan implements Span {
	constructor(private readonly delegate: Span) {}

	spanContext(): SpanContext {
		return this.delegate.spanContext();
	}

	setAttribute(key: string, value: AttributeValue): this {
		this.setAttributes({ [key]: value });
		return this;
	}

	setAttributes(attributes: Attributes): this {
		// Attributes that the caller sets explicitly win over the derived ones.
		this.delegate.setAttributes({ ...getGenAiUsageAttributes(attributes), ...attributes });
		return this;
	}

	addEvent(
		name: string,
		attributesOrStartTime?: Attributes | TimeInput,
		startTime?: TimeInput,
	): this {
		this.delegate.addEvent(name, attributesOrStartTime, startTime);
		return this;
	}

	addLink(link: Link): this {
		this.delegate.addLink(link);
		return this;
	}

	addLinks(links: Link[]): this {
		this.delegate.addLinks(links);
		return this;
	}

	setStatus(status: SpanStatus): this {
		this.delegate.setStatus(status);
		return this;
	}

	updateName(name: string): this {
		this.delegate.updateName(name);
		return this;
	}

	end(endTime?: TimeInput): void {
		this.delegate.end(endTime);
	}

	isRecording(): boolean {
		return this.delegate.isRecording();
	}

	recordException(exception: Exception, time?: TimeInput): void {
		this.delegate.recordException(exception, time);
	}
}

class GenAiUsageTracer implements Tracer {
	constructor(private readonly delegate: Tracer) {}

	startSpan(name: string, options?: SpanOptions, context?: Context): Span {
		return new GenAiUsageSpan(this.delegate.startSpan(name, options, context));
	}

	startActiveSpan<F extends (span: Span) => unknown>(name: string, fn: F): ReturnType<F>;
	startActiveSpan<F extends (span: Span) => unknown>(
		name: string,
		options: SpanOptions,
		fn: F,
	): ReturnType<F>;
	startActiveSpan<F extends (span: Span) => unknown>(
		name: string,
		options: SpanOptions,
		context: Context,
		fn: F,
	): ReturnType<F>;
	startActiveSpan<F extends (span: Span) => unknown>(
		name: string,
		optionsOrFn: SpanOptions | F,
		contextOrFn?: Context | F,
		fn?: F,
	): ReturnType<F> {
		const wrap =
			(activeSpanFn: F) =>
			(span: Span): ReturnType<F> =>
				// TS widens a call on a generic `F` to `unknown`; the value is `F`'s own return.
				activeSpanFn(new GenAiUsageSpan(span)) as ReturnType<F>;

		if (typeof optionsOrFn === 'function') {
			return this.delegate.startActiveSpan(name, wrap(optionsOrFn));
		}
		if (typeof contextOrFn === 'function') {
			return this.delegate.startActiveSpan(name, optionsOrFn, wrap(contextOrFn));
		}
		if (contextOrFn === undefined || fn === undefined) {
			throw new Error('OpenTelemetry active span callback is required.');
		}

		return this.delegate.startActiveSpan(name, optionsOrFn, contextOrFn, wrap(fn));
	}
}

/**
 * Wrap a tracer so that the spans it starts also get the OTel GenAI cache and
 * reasoning token attributes when the AI SDK sets its `ai.usage.*` details.
 * Only give this tracer to the AI SDK: the agent root span must not get usage.
 */
export function createGenAiUsageTracer(tracer: Tracer): Tracer {
	return new GenAiUsageTracer(tracer);
}
