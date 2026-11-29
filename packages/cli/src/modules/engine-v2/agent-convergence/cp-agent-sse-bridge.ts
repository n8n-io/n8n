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

/**
 * Control-plane bridge translating Engine v2 ephemeral `step:stream-chunk`
 * lifecycle events into SSE frames for connected agent UI clients.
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

		let payload: JsonValue = event.payload;
		if (this.viewerFilter) {
			const decision = this.viewerFilter.beforeStreamChunkPush({
				viewerUserId,
				securityContext,
				chunk: event,
			});
			if (!decision.allow) {
				return null;
			}
			payload = decision.payload;
		}

		return {
			id: `${event.executionId}:${event.stepId}:${event.sequence}`,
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
		return `id: ${frame.id}\nevent: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
	}
}
