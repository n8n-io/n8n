import { getMcpClientBrand } from '@n8n/api-types';
import { type EventMap, EventService, TelemetryProxy } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { LRUCache } from 'lru-cache';
import { InstanceSettings } from 'n8n-core';

import { McpProtectedResource } from './mcp-protected-resource';

type Connection = InferTelemetryProps<typeof TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER>;
type Summary = InferTelemetryProps<typeof TELEMETRY_EVENT.MCP.OAUTH_FLOW_SUMMARY>;

const PROTOCOL_VERSIONS = new Set([
	'2024-11-05',
	'2025-03-26',
	'2025-06-18',
	'2025-11-25',
	'2026-07-28',
]);

// Client names are free text. Only report known families, never the supplied label.
function clientFamily(name: unknown): Connection['client_name'] {
	if (typeof name !== 'string' || !name) return undefined;
	if (name.length > 128) return 'other';
	if (name === '@n8n/agents') return 'n8n';
	if (/^anthropic\/toolbox$/i.test(name)) return 'claude';
	if (/codex/i.test(name)) return 'codex';
	if (/antigravity/i.test(name)) return 'antigravity';
	return getMcpClientBrand(name) ?? 'other';
}

function clientVersion(version: unknown) {
	if (typeof version !== 'string') return undefined;
	return /^v?(\d{1,3}\.\d{1,3})(?:\.\d{1,6})?$/.exec(version)?.[1];
}

@Service()
export class McpConnectionTelemetry {
	private steps: Summary['steps'] = [];
	private matchedHandshakes = 0;
	// Only the verified token ID can identify a grant. Keep it local and use it once.
	private readonly attempts = new LRUCache<string, true>({
		max: 1000,
		ttl: 5 * Time.minutes.toMilliseconds,
		ttlAutopurge: true,
	});

	constructor(
		private readonly events: EventService,
		private readonly telemetry: TelemetryProxy,
		private readonly resource: McpProtectedResource,
		private readonly instanceSettings: InstanceSettings,
	) {
		telemetry.addBufferFlusher(() => this.flush());
	}

	trackConnection(
		payload: Omit<Connection, 'client_name'> & { client_name?: string },
		tokenId?: string,
	) {
		try {
			if (!this.telemetry.isEnabled()) return;
			if (tokenId && payload.mcp_connection_status === 'success' && this.attempts.has(tokenId)) {
				this.attempts.delete(tokenId);
				this.matchedHandshakes++;
			}
			const family = clientFamily(payload.client_name);
			this.telemetry.track(TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER, {
				...payload,
				client_name: family,
				client_version:
					family && family !== 'other' ? clientVersion(payload.client_version) : undefined,
				protocol_version:
					payload.protocol_version && PROTOCOL_VERSIONS.has(payload.protocol_version)
						? payload.protocol_version
						: undefined,
			});
		} catch {
			// The request must get the same response if telemetry fails.
		}
	}

	subscribe() {
		const listener = (event: EventMap['oauth-flow-step']) => {
			try {
				if (!this.telemetry.isEnabled()) return;
				const { surface, resourceUrl, step, outcome, tokenId } = event;
				// Registration and refresh can have a URL but no resolved surface.
				const isInstanceMcp =
					surface !== undefined
						? surface === this.resource.surface
						: resourceUrl &&
							this.resource.getResourceUrls().includes(resourceUrl.replace(/\/$/, ''));
				if (!isInstanceMcp) return;

				const row = this.steps.find((entry) => entry.step === step && entry.outcome === outcome);
				if (row) row.count++;
				else this.steps.push({ step, outcome, count: 1 });

				// With multiple mains another process could serve the first handshake.
				if (step === 'token' && outcome === 'ok' && tokenId && !this.instanceSettings.isMultiMain) {
					this.attempts.set(tokenId, true);
				}
			} catch {
				// Do not interrupt OAuth or other listeners.
			}
		};
		this.events.on('oauth-flow-step', listener);
		return () => {
			this.events.off('oauth-flow-step', listener);
		};
	}

	private flush() {
		if (!this.steps.length && !this.matchedHandshakes) return;
		const { steps, matchedHandshakes } = this;
		this.steps = [];
		this.matchedHandshakes = 0;
		try {
			if (!this.telemetry.isEnabled()) return;
			this.telemetry.track(TELEMETRY_EVENT.MCP.OAUTH_FLOW_SUMMARY, {
				steps,
				...(!this.instanceSettings.isMultiMain && { matched_handshakes: matchedHandshakes }),
			});
		} catch {
			// Other telemetry buffers still need to flush.
		}
	}
}
