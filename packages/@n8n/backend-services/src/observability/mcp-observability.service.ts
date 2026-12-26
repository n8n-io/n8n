import type {
	McpServerRequestOutcome,
	McpServerToolCallStatus,
	McpServerToolErrorReason,
	McpServerToolRefusalReason,
} from '@n8n/api-types';
import { Service } from '@n8n/di';
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, trace, type Span } from '@opentelemetry/api';

import { InternalMetrics, type MetricAttributes } from './internal-metrics.service';
import { MCP_ATTR, MCP_TOOL_DURATION_METRIC, MCP_TRACER_NAME } from './mcp-attributes';

export interface McpRequestStart {
	/** A normalized method, so that a client cannot create new span names. */
	method: string;
	serverType: 'custom';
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
	startedAt: Date;
}

export interface McpToolCallEnd {
	status: McpServerToolCallStatus;
	errorReason?: McpServerToolErrorReason;
	refusalReason?: McpServerToolRefusalReason;
	clientName: string;
	durationMs: number;
}

/**
 * Records MCP requests as spans and metrics for n8n engineers. No span becomes the active span,
 * because a workflow or an agent that starts inside it would then change the traces of the
 * customer.
 */
@Service()
export class McpObservability {
	constructor(private readonly metrics: InternalMetrics) {}

	startRequest({ method, serverType, preview }: McpRequestStart): McpRequestTrace {
		const span = trace.getTracer(MCP_TRACER_NAME).startSpan(
			method,
			{
				kind: SpanKind.SERVER,
				root: true,
				attributes: { [MCP_ATTR.METHOD_NAME]: method },
			},
			ROOT_CONTEXT,
		);
		return new McpRequestTrace(span, this.metrics, {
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

	private requestEnded = false;

	constructor(
		private readonly span: Span,
		private readonly metrics: InternalMetrics,
		private readonly serverAttributes: MetricAttributes,
	) {
		span.setAttributes(serverAttributes);
	}

	setServerId(serverId: string): void {
		this.serverAttributes[MCP_ATTR.SERVER_ID] = serverId;
		this.span.setAttribute(MCP_ATTR.SERVER_ID, serverId);
	}

	/** The code is the one of the JSON-RPC error that the server sent. It goes out in a 200 response. */
	setOutcome(outcome: McpServerRequestOutcome, rpcErrorCode?: number): void {
		this.outcome = outcome;
		this.rpcErrorCode = rpcErrorCode;
	}

	/**
	 * Keeps the root span open until `work` settles, also after the client disconnects. The end of
	 * the root span decides whether n8n keeps the trace, so it must come after the result of a tool.
	 */
	async holdOpen<T>(work: () => Promise<T>): Promise<T> {
		this.openWork++;
		try {
			return await work();
		} finally {
			this.openWork--;
			this.endSpanWhenDone();
		}
	}

	startToolCall({ toolName, toolKind, startedAt }: McpToolCallStart): McpToolCallTrace {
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
		return {
			end: ({ status, errorReason, refusalReason, clientName, durationMs }) => {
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
				// An unfinished call is a failure for the client, so its trace must not depend on the sample.
				if (status !== 'success') {
					span.setAttribute(MCP_ATTR.ERROR_TYPE, errorReason ?? 'error');
					span.setStatus({ code: SpanStatusCode.ERROR });
				}
				span.end(new Date(startedAt.getTime() + durationMs));
				this.metrics.distribution(MCP_TOOL_DURATION_METRIC, durationMs, {
					unit: 'millisecond',
					attributes,
				});
			},
		};
	}

	/** A refused token is a normal step of a sign-in, so a 4xx status is not an error. */
	end({ httpStatus, clientDisconnected }: McpRequestEnd): void {
		if (clientDisconnected) {
			this.span.setAttribute(MCP_ATTR.OUTCOME, 'client_disconnected');
		} else {
			this.setResponse(httpStatus);
		}
		this.requestEnded = true;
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
		this.span.setAttribute(MCP_ATTR.ERROR_TYPE, String(rpcErrorCode ?? httpError));
		this.span.setStatus({ code: SpanStatusCode.ERROR });
	}

	private endSpanWhenDone(): void {
		if (this.requestEnded && this.openWork === 0) this.span.end();
	}
}

/** One tool call inside a request. The end also records the metric of the call. */
export interface McpToolCallTrace {
	end(result: McpToolCallEnd): void;
}
