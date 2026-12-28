import type {
	McpServerRequestOutcome,
	McpServerToolCallStatus,
	McpServerToolErrorReason,
	McpServerToolRefusalReason,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import {
	isSpanContextValid,
	ROOT_CONTEXT,
	SpanKind,
	SpanStatusCode,
	trace,
	type Span,
	TraceFlags,
	type SpanContext,
} from '@opentelemetry/api';
import { runWithErrorTrace } from 'n8n-core';

import { InternalMetrics, type MetricAttributes } from './internal-metrics.service';
import { MCP_ATTR, MCP_TOOL_DURATION_METRIC, MCP_TRACER_NAME } from './mcp-attributes';
import { selectNodeRuns, toErrorMessageAttribute, type McpNodeRun } from './mcp-node-runs';
import { runWithStepParent } from './mcp-steps';
import { toToolContent } from './mcp-tool-content';

export interface McpRequestStart {
	/** A normalized method, so that a client cannot create new span names. */
	method: string;
	/** Tells apart a `GET` or `DELETE`, which carries no MCP method. */
	httpMethod: string;
	serverType: 'custom' | 'instance';
	preview: boolean;
}

export interface McpRequestEnd {
	httpStatus: number;
	/** The client closed the connection before it got the full response. */
	clientDisconnected: boolean;
}

export interface McpToolCallStart {
	toolName: string;
	toolKind: string;
	/** The arguments that the client sent. */
	toolArguments: unknown;
	startedAt: Date;
}

export interface McpToolCallEnd {
	status: McpServerToolCallStatus;
	errorReason?: McpServerToolErrorReason;
	refusalReason?: McpServerToolRefusalReason;
	clientName: string;
	durationMs: number;
	/** What the client got back. A call that throws has no result. */
	result?: unknown;
}

export interface McpWorkflowRun {
	executionId: string;
	nodeRuns?: McpNodeRun[];
	/** The trace of the workflow, when the customer traces workflows. */
	spanContext?: SpanContext;
}

export interface McpAgentRun {
	sessionId: string;
	/** The trace of the agent, when agent tracing is on. */
	spanContext?: SpanContext;
}

export interface McpNodeCall {
	nodeType: string;
	resource?: string;
	operation?: string;
}

/**
 * Records MCP requests as spans and metrics for n8n engineers. No span becomes the active span,
 * because a workflow or an agent that starts inside it would then change the traces of the
 * customer.
 */
@Service()
export class McpObservability {
	constructor(private readonly metrics: InternalMetrics) {}

	startRequest({ method, httpMethod, serverType, preview }: McpRequestStart): McpRequestTrace {
		const span = trace.getTracer(MCP_TRACER_NAME).startSpan(
			method,
			{
				kind: SpanKind.SERVER,
				root: true,
				attributes: { [MCP_ATTR.METHOD_NAME]: method, [MCP_ATTR.HTTP_METHOD]: httpMethod },
			},
			ROOT_CONTEXT,
		);
		return new McpRequestTrace(span, method, this.metrics, {
			[MCP_ATTR.SERVER_TYPE]: serverType,
			[MCP_ATTR.SERVER_PREVIEW]: preview,
		});
	}
}

/** One MCP request, from its arrival until its response and the end of its tool calls. */
export class McpRequestTrace {
	private outcome: McpServerRequestOutcome = 'error';

	private rpcErrorCode?: number;

	private openWork = 0;

	private response?: McpRequestEnd;

	private failed = false;

	private readonly finishedToolCalls: FinishedToolCall[] = [];

	constructor(
		private readonly span: Span,
		private readonly method: string,
		private readonly metrics: InternalMetrics,
		private readonly serverAttributes: MetricAttributes,
	) {
		span.setAttributes(serverAttributes);
	}

	/** False while traces and metrics are off. Then a caller can skip work that is only for them. */
	isRecording(): boolean {
		return this.span.isRecording() || this.metrics.hasSink;
	}

	/** The name is not on the metric, because a user can change it. */
	setServer({ id, name }: { id: string; name: string }): void {
		this.serverAttributes[MCP_ATTR.SERVER_ID] = id;
		this.span.setAttributes({ [MCP_ATTR.SERVER_ID]: id, [MCP_ATTR.SERVER_NAME]: name });
	}

	/** The code is the one of the JSON-RPC error that the server sent. It goes out in a 200 response. */
	setOutcome(outcome: McpServerRequestOutcome, rpcErrorCode?: number): void {
		this.outcome = outcome;
		this.rpcErrorCode = rpcErrorCode;
	}

	/** Data Table and file calls inside `work` become spans of this request. */
	async run<T>(work: () => Promise<T>): Promise<T> {
		return await runWithStepParent(this.span, work);
	}

	/**
	 * Keeps the root span open until `work` settles, also after the client disconnects. The end of
	 * the root span decides whether n8n keeps the trace, so it must come after the result of a tool.
	 */
	async holdOpen<T>(work: () => Promise<T>): Promise<T> {
		this.openWork++;
		try {
			return await runInsideSpan(this.span, work);
		} finally {
			this.openWork--;
			this.endSpanWhenDone();
		}
	}

	startToolCall({
		toolName,
		toolKind,
		toolArguments,
		startedAt,
	}: McpToolCallStart): McpToolCallTrace {
		const span = trace.getTracer(MCP_TRACER_NAME).startSpan(
			`execute_tool ${toolName}`,
			{
				startTime: startedAt,
				attributes: {
					[MCP_ATTR.OPERATION_NAME]: 'execute_tool',
					[MCP_ATTR.TOOL_NAME]: toolName,
				},
			},
			trace.setSpan(ROOT_CONTEXT, this.span),
		);
		setToolContent(span, MCP_ATTR.TOOL_ARGUMENTS, toolArguments);
		return {
			isRecording: () => span.isRecording(),
			run: async (work) => await runInsideSpan(span, work),
			addWorkflowRun: ({ executionId, nodeRuns, spanContext }) => {
				span.setAttribute(MCP_ATTR.EXECUTION_ID, executionId);
				addLink(span, spanContext);
				if (!nodeRuns || !span.isRecording()) return;
				span.setAttribute(MCP_ATTR.NODE_RUN_COUNT, nodeRuns.length);
				for (const nodeRun of selectNodeRuns(nodeRuns)) recordNodeRun(span, nodeRun);
			},
			addAgentRun: ({ sessionId, spanContext }) => {
				span.setAttribute(MCP_ATTR.CONVERSATION_ID, sessionId);
				addLink(span, spanContext);
			},
			addNodeCall: ({ nodeType, resource, operation }) => {
				span.setAttributes({
					[MCP_ATTR.NODE_TYPE]: nodeType,
					...(resource && { [MCP_ATTR.NODE_RESOURCE]: resource }),
					...(operation && { [MCP_ATTR.NODE_OPERATION]: operation }),
				});
			},
			end: ({ status, errorReason, refusalReason, clientName, durationMs, result }) => {
				const attributes: MetricAttributes = {
					...this.serverAttributes,
					[MCP_ATTR.CLIENT_NAME]: clientName,
					[MCP_ATTR.TOOL_KIND]: toolKind,
					[MCP_ATTR.TOOL_STATUS]: status,
					...(errorReason && { [MCP_ATTR.TOOL_ERROR_REASON]: errorReason }),
					...(refusalReason && { [MCP_ATTR.TOOL_REFUSAL_REASON]: refusalReason }),
				};
				this.span.setAttribute(MCP_ATTR.CLIENT_NAME, clientName);
				span.setAttributes(attributes);
				setToolContent(span, MCP_ATTR.TOOL_RESULT, result);
				// An unfinished call is a failure for the client, so its trace must not depend on the sample.
				if (status !== 'success') {
					span.setAttribute(MCP_ATTR.ERROR_TYPE, errorReason ?? 'error');
					span.setStatus({ code: SpanStatusCode.ERROR });
				}
				span.end(new Date(startedAt.getTime() + durationMs));
				this.finishedToolCalls.push({ toolName, failed: status !== 'success', attributes });
				this.metrics.distribution(MCP_TOOL_DURATION_METRIC, durationMs, {
					unit: 'millisecond',
					attributes,
					spanContext: span.spanContext(),
				});
			},
		};
	}

	/** A refused token is a normal step of a sign-in, so a 4xx status is not an error. */
	end(response: McpRequestEnd): void {
		this.response = response;
		this.endSpanWhenDone();
	}

	private setResponse(httpStatus: number): void {
		const { outcome, rpcErrorCode } = this;
		this.span.setAttributes({
			[MCP_ATTR.HTTP_STATUS_CODE]: httpStatus,
			[MCP_ATTR.OUTCOME]: outcome,
			...(rpcErrorCode !== undefined && { [MCP_ATTR.RPC_STATUS_CODE]: String(rpcErrorCode) }),
		});
		if (outcome !== 'error' && httpStatus < 500 && rpcErrorCode === undefined) return;

		const httpError = httpStatus >= 500 ? httpStatus : outcome;
		this.fail(String(rpcErrorCode ?? httpError));
	}

	private endSpanWhenDone(): void {
		if (!this.response || this.openWork > 0) return;
		// Read the outcome only now, because open work can still set it after the response.
		if (this.response.clientDisconnected) {
			this.span.setAttribute(MCP_ATTR.OUTCOME, 'client_disconnected');
		} else {
			this.setResponse(this.response.httpStatus);
		}
		this.addToolResult();
		this.span.end();
	}

	/** Puts the tool on the root span too, so that an engineer can search and read requests there. */
	private addToolResult(): void {
		const [call, ...others] = this.finishedToolCalls;
		if (!call) return;

		// A batch can have several calls. Then only the tool spans can name them.
		if (others.length === 0) {
			this.span.updateName(`${this.method} ${call.toolName}`);
			this.span.setAttributes({ ...call.attributes, [MCP_ATTR.TOOL_NAME]: call.toolName });
		}
		// The error of the request is more exact than the one of the tool.
		if (!this.failed && this.finishedToolCalls.some(({ failed }) => failed)) {
			this.fail('tool_error');
		}
	}

	private fail(errorType: string): void {
		this.failed = true;
		this.span.setAttribute(MCP_ATTR.ERROR_TYPE, errorType);
		this.span.setStatus({ code: SpanStatusCode.ERROR });
	}
}

/** Links the errors of `work` to the span, and puts its Data Table and file calls below the span. */
async function runInsideSpan<T>(span: Span, work: () => Promise<T>): Promise<T> {
	return await withErrorsLinkedTo(span, async () => await runWithStepParent(span, work));
}

async function withErrorsLinkedTo<T>(span: Span, work: () => Promise<T>): Promise<T> {
	if (!span.isRecording()) return await work();
	const { traceId, spanId } = span.spanContext();
	const onError = () => {
		span.setAttribute(MCP_ATTR.ERROR_REPORTED, true);
	};
	return await runWithErrorTrace({ traceId, spanId, onError }, work);
}

function addLink(span: Span, spanContext: SpanContext | undefined): void {
	if (!spanContext || !isSpanContextValid(spanContext)) return;
	// A trace that is not sampled is never sent, so a link to it leads nowhere.
	if (spanContext.traceFlags & TraceFlags.SAMPLED) span.addLink({ context: spanContext });
}

function recordNodeRun(toolSpan: Span, nodeRun: McpNodeRun): void {
	const { nodeName, nodeType, runIndex, startedAt, durationMs, error } = nodeRun;
	const span = trace.getTracer(MCP_TRACER_NAME).startSpan(
		`node ${nodeName}`,
		{
			startTime: startedAt,
			attributes: {
				[MCP_ATTR.NODE_NAME]: nodeName,
				[MCP_ATTR.NODE_TYPE]: nodeType,
				[MCP_ATTR.NODE_RUN_INDEX]: runIndex,
			},
		},
		trace.setSpan(ROOT_CONTEXT, toolSpan),
	);
	if (error) {
		span.setAttributes({
			[MCP_ATTR.ERROR_TYPE]: error.type,
			[MCP_ATTR.ERROR_MESSAGE]: toErrorMessageAttribute(error.message),
		});
		span.setStatus({ code: SpanStatusCode.ERROR });
	}
	span.end(startedAt + durationMs);
}

/** Only on the tool span: a metric and the root span never get the content of a call. */
function setToolContent(span: Span, attribute: string, content: unknown): void {
	// While the traces are off, a call must not pay for the work.
	if (content === undefined || !span.isRecording()) return;
	const text = toToolContent(content);
	if (text !== undefined) span.setAttribute(attribute, text);
}

interface FinishedToolCall {
	toolName: string;
	failed: boolean;
	attributes: MetricAttributes;
}

/** One tool call inside a request. The end also records the metric of the call. */
export interface McpToolCallTrace {
	/** False while traces are off. Then a caller can skip the work to collect what ran. */
	isRecording(): boolean;
	/**
	 * Runs the tool, so that each n8n error inside it carries the ID of this trace, and its Data
	 * Table and file calls become spans of this call.
	 */
	run<T>(work: () => Promise<T>): Promise<T>;
	addWorkflowRun(run: McpWorkflowRun): void;
	addAgentRun(run: McpAgentRun): void;
	addNodeCall(call: McpNodeCall): void;
	end(result: McpToolCallEnd): void;
}
