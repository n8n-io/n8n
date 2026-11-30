import type { ExecutionSecurityContext, JsonValue, LifecycleEvent } from '@n8n/engine';

export type StepStreamChunkEvent = Extract<LifecycleEvent, { type: 'step:stream-chunk' }>;

export interface AgentSseFrame {
	readonly id: string;
	readonly event: StepStreamChunkEvent['chunkType'];
	readonly data: {
		readonly executionId: string;
		readonly stepId: string;
		readonly round: number;
		readonly sequence: number;
		readonly payload: JsonValue;
		readonly at: string;
	};
}

/**
 * Viewer-scoped fail-closed filter invoked before relaying an ephemeral
 * `step:stream-chunk` to an SSE subscriber. `viewerUserId` is passed
 * separately from `securityContext` because multiple viewers can watch a
 * single execution.
 */
export interface StreamChunkViewerFilter {
	beforeStreamChunkPush(params: {
		readonly viewerUserId: string;
		readonly securityContext: ExecutionSecurityContext;
		readonly chunk: StepStreamChunkEvent;
	}): { readonly allow: true; readonly payload: JsonValue } | { readonly allow: false };
}

function sanitizeSseFieldValue(value: string): string {
	return value.replace(/[\r\n]+/g, ' ');
}

/**
 * Control-plane bridge translating Engine v2 ephemeral `step:stream-chunk`
 * lifecycle events into SSE frames for connected agent UI clients.
 * Fails closed whenever `viewerFilter` is omitted or throws, and sanitizes
 * CR/LF characters to prevent SSE wire frame injection.
 */
export class ControlPlaneAgentSseBridge {
	constructor(private readonly viewerFilter?: StreamChunkViewerFilter) {}

	toSseFrame(
		event: LifecycleEvent,
		viewerUserId: string,
		securityContext: ExecutionSecurityContext,
	): AgentSseFrame | null {
		if (event.type !== 'step:stream-chunk') {
			return null;
		}

		// Fail closed: never expose ephemeral agent chunks without an explicit viewer filter.
		if (!this.viewerFilter) {
			return null;
		}

		let payload: JsonValue;
		try {
			const decision = this.viewerFilter.beforeStreamChunkPush({
				viewerUserId,
				securityContext,
				chunk: event,
			});
			if (!decision.allow) {
				return null;
			}
			payload = decision.payload;
		} catch {
			return null;
		}

		return {
			id: sanitizeSseFieldValue(`${event.executionId}:${event.stepId}:${event.sequence}`),
			event: event.chunkType,
			data: {
				executionId: event.executionId,
				stepId: event.stepId,
				round: event.round,
				sequence: event.sequence,
				payload,
				at: event.at,
			},
		};
	}

	formatSseWireFrame(frame: AgentSseFrame): string {
		const safeId = sanitizeSseFieldValue(frame.id);
		const safeEvent = sanitizeSseFieldValue(frame.event);
		const safeData = sanitizeSseFieldValue(JSON.stringify(frame.data));
		return `id: ${safeId}\nevent: ${safeEvent}\ndata: ${safeData}\n\n`;
	}
}
