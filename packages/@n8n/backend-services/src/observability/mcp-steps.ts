import {
	ROOT_CONTEXT,
	SpanStatusCode,
	trace,
	type Attributes,
	type Span,
} from '@opentelemetry/api';
import { AsyncLocalStorage } from 'node:async_hooks';

import { MCP_ATTR, MCP_TRACER_NAME } from './mcp-attributes';

/** A workflow can loop over a Data Table. Without a limit, one call could fill the trace buffer. */
export const MAX_STEP_SPANS = 200;

const TEXT_ATTRIBUTE_MAX_LENGTH = 255;

interface StepParent {
	span: Span;
	stepCount: number;
}

/**
 * The MCP span that the current code works for. It is not the active span of OpenTelemetry,
 * because the traces of a customer would then continue it.
 */
const stepParent = new AsyncLocalStorage<StepParent>();

export async function runWithStepParent<T>(span: Span, work: () => Promise<T>): Promise<T> {
	if (!span.isRecording()) return await work();
	return await stepParent.run({ span, stepCount: 0 }, work);
}

export interface McpStep<T> {
	/** A fixed text, because Sentry groups spans by name. */
	name: string;
	/** Never the content of a row or a file. */
	attributes: Attributes;
	/** Attributes that are known only after the work. The same rule applies: no content. */
	resultAttributes?: (result: T) => Attributes;
}

/**
 * Records `work` as a span below the current MCP tool call or request. Outside an MCP call, and
 * after the call ended, it only runs `work`.
 */
export async function traceMcpStep<T>(step: McpStep<T>, work: () => Promise<T>): Promise<T> {
	const parent = stepParent.getStore();
	// A span stops recording when it ends, so a workflow that goes on after the call adds no spans.
	if (!parent?.span.isRecording()) return await work();

	parent.stepCount++;
	if (parent.stepCount > MAX_STEP_SPANS) {
		parent.span.setAttribute(MCP_ATTR.OMITTED_STEP_COUNT, parent.stepCount - MAX_STEP_SPANS);
		return await work();
	}

	const span = trace
		.getTracer(MCP_TRACER_NAME)
		.startSpan(
			step.name,
			{ attributes: limitText(step.attributes) },
			trace.setSpan(ROOT_CONTEXT, parent.span),
		);
	try {
		const result = await work();
		if (step.resultAttributes) span.setAttributes(limitText(step.resultAttributes(result)));
		return result;
	} catch (error) {
		// Only the type, because the message can have the value of a row.
		span.setAttribute(
			MCP_ATTR.ERROR_TYPE,
			error instanceof Error ? error.constructor.name : 'error',
		);
		span.setStatus({ code: SpanStatusCode.ERROR });
		throw error;
	} finally {
		span.end();
	}
}

/** An ID can come from the client, so its length has no limit of its own. */
function limitText(attributes: Attributes): Attributes {
	return Object.fromEntries(
		Object.entries(attributes).map(([name, value]) => [
			name,
			typeof value === 'string' ? value.slice(0, TEXT_ATTRIBUTE_MAX_LENGTH) : value,
		]),
	);
}
