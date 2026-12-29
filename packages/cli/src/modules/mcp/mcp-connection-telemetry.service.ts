import { getMcpClientBrand } from '@n8n/api-types';
import { type EventMap, EventService, TelemetryProxy } from '@n8n/backend-services';
import {
	isKnownMcpProtocolVersion,
	McpObservability,
	toMcpClientVersion,
} from '@n8n/backend-services/observability';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { TELEMETRY_EVENT, type InferTelemetryProps } from '@n8n/telemetry';
import { LRUCache } from 'lru-cache';
import { InstanceSettings } from 'n8n-core';

import { McpProtectedResource } from './mcp-protected-resource';

type Connection = InferTelemetryProps<typeof TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER>;
type Summary = InferTelemetryProps<typeof TELEMETRY_EVENT.MCP.OAUTH_FLOW_SUMMARY>;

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

@Service()
export class McpConnectionTelemetry {
	private steps: Summary['steps'] = [];
	private matchedHandshakes = 0;
	private refreshedTokensAccepted = 0;
	private matchedRefreshHandshakes = 0;
	// A refresh can resume an existing connection without another handshake.
	private readonly attempts = new LRUCache<
		string,
		{ step: 'token' | 'refresh'; accepted: boolean }
	>({
		max: 1000,
		ttl: 5 * Time.minutes.toMilliseconds,
		ttlAutopurge: true,
	});

	constructor(
		private readonly events: EventService,
		private readonly telemetry: TelemetryProxy,
		private readonly resource: McpProtectedResource,
		private readonly instanceSettings: InstanceSettings,
		private readonly observability: McpObservability,
	) {
		telemetry.addBufferFlusher(() => this.flush());
	}

	trackAuthenticatedPost(tokenId: string) {
		try {
			if (!this.telemetry.isEnabled()) return;
			const attempt = this.attempts.get(tokenId);
			if (attempt?.step !== 'refresh' || attempt.accepted) return;
			attempt.accepted = true;
			this.refreshedTokensAccepted++;
		} catch {
			// Telemetry cannot interrupt authentication.
		}
	}

	trackConnection(
		payload: Omit<Connection, 'client_name'> & { client_name?: string },
		tokenId?: string,
	) {
		try {
			if (!this.telemetry.isEnabled()) return;
			if (tokenId && payload.mcp_connection_status === 'success') {
				const attempt = this.attempts.get(tokenId);
				this.attempts.delete(tokenId);
				if (attempt?.step === 'token') this.matchedHandshakes++;
				if (attempt?.step === 'refresh') this.matchedRefreshHandshakes++;
			}
			const family = clientFamily(payload.client_name);
			this.telemetry.track(TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER, {
				...payload,
				client_name: family,
				client_version:
					family && family !== 'other' ? toMcpClientVersion(payload.client_version) : undefined,
				protocol_version:
					payload.protocol_version && isKnownMcpProtocolVersion(payload.protocol_version)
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
				const { surface, resourceUrl, step, outcome, tokenId } = event;
				// Registration and refresh can have a URL but no resolved surface.
				const isInstanceMcp =
					surface !== undefined
						? surface === this.resource.surface
						: resourceUrl &&
							this.resource.getResourceUrls().includes(resourceUrl.replace(/\/$/, ''));
				if (!isInstanceMcp) return;

				// The metrics have their own switch, so they do not depend on the telemetry.
				this.observability.recordOAuthStep('instance', step, outcome);
				if (!this.telemetry.isEnabled()) return;

				const row = this.steps.find((entry) => entry.step === step && entry.outcome === outcome);
				if (row) row.count++;
				else this.steps.push({ step, outcome, count: 1 });

				// With multiple mains another process could serve the first handshake.
				if (
					(step === 'token' || step === 'refresh') &&
					outcome === 'ok' &&
					tokenId &&
					!this.instanceSettings.isMultiMain
				) {
					this.attempts.set(tokenId, { step, accepted: false });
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
		const { steps, matchedHandshakes, refreshedTokensAccepted, matchedRefreshHandshakes } = this;
		if (
			!steps.length &&
			!matchedHandshakes &&
			!refreshedTokensAccepted &&
			!matchedRefreshHandshakes
		)
			return;
		this.steps = [];
		this.matchedHandshakes = 0;
		this.refreshedTokensAccepted = 0;
		this.matchedRefreshHandshakes = 0;
		try {
			if (!this.telemetry.isEnabled()) return;
			this.telemetry.track(TELEMETRY_EVENT.MCP.OAUTH_FLOW_SUMMARY, {
				steps,
				...(!this.instanceSettings.isMultiMain && {
					matched_handshakes: matchedHandshakes,
					refreshed_tokens_accepted: refreshedTokensAccepted,
					matched_refresh_handshakes: matchedRefreshHandshakes,
				}),
			});
		} catch {
			// Other telemetry buffers still need to flush.
		}
	}
}
