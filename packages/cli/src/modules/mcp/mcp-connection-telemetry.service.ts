import { type EventMap, EventService, TelemetryProxy } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps, redactTelemetryText } from '@n8n/telemetry';
import { LRUCache } from 'lru-cache';
import { InstanceSettings } from 'n8n-core';
import { randomUUID } from 'node:crypto';

import { McpProtectedResource } from './mcp-protected-resource';

type Connection = Omit<
	InferTelemetryProps<typeof TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER>,
	'attempt_id'
>;

const SCOPED_PACKAGE_NAME = /^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/;

// Client labels come from the request. Do not send arbitrary objects, URLs or addresses.
function clientLabel(value: unknown, allowScopedName = false) {
	if (typeof value !== 'string' || value.length > 128 || value.includes(':')) return undefined;
	if (value.includes('/') && !(allowScopedName && SCOPED_PACKAGE_NAME.test(value))) {
		return undefined;
	}
	return redactTelemetryText(value) === value ? value : undefined;
}

@Service()
export class McpConnectionTelemetry {
	// Only the verified token ID can identify the grant. Never match by user or client name.
	private readonly attempts = new LRUCache<string, string>({
		max: 1000,
		ttl: 5 * Time.minutes.toMilliseconds,
	});

	constructor(
		private readonly events: EventService,
		private readonly telemetry: TelemetryProxy,
		private readonly resource: McpProtectedResource,
		private readonly instanceSettings: InstanceSettings,
	) {}

	trackConnection(payload: Connection, tokenId?: string) {
		try {
			let attemptId: string | undefined;
			if (tokenId && payload.mcp_connection_status === 'success') {
				attemptId = this.attempts.get(tokenId);
				this.attempts.delete(tokenId);
			}
			this.telemetry.track(TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER, {
				...payload,
				...(attemptId && { attempt_id: attemptId }),
				client_name: clientLabel(payload.client_name, true),
				client_version: clientLabel(payload.client_version),
				protocol_version: clientLabel(payload.protocol_version),
			});
		} catch {
			// The request must get the same response if telemetry fails.
		}
	}

	subscribe() {
		const listener = (event: EventMap['oauth-flow-step']) => {
			try {
				const { surface, resourceUrl, step, outcome, tokenId } = event;
				// Registration and refresh can have a URL but no resolved surface.
				const isInstanceMcp =
					surface !== undefined
						? surface === this.resource.surface
						: resourceUrl &&
							this.resource.getResourceUrls().includes(resourceUrl.replace(/\/$/, ''));
				if (!isInstanceMcp) return;

				// With multiple mains another process could serve the first handshake.
				let attemptId: string | undefined;
				if (step === 'token' && outcome === 'ok' && tokenId && !this.instanceSettings.isMultiMain) {
					attemptId = randomUUID();
					this.attempts.set(tokenId, attemptId);
				}
				this.telemetry.track(TELEMETRY_EVENT.MCP.OAUTH_FLOW_STEP, {
					step,
					outcome,
					...(attemptId && { attempt_id: attemptId }),
				});
			} catch {
				// Do not interrupt OAuth or other listeners.
			}
		};
		this.events.on('oauth-flow-step', listener);
		return () => {
			this.events.off('oauth-flow-step', listener);
		};
	}
}
