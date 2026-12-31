import type { McpObservability } from '@n8n/backend-services/observability';
import { EventService, type TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { McpConnectionTelemetry } from '../mcp-connection-telemetry.service';
import type { McpProtectedResource } from '../mcp-protected-resource';

describe('McpConnectionTelemetry', () => {
	const url = 'https://instance.example/mcp-server/http';
	const alias = 'https://mcp.example/mcp-server/http';
	const resource = mock<McpProtectedResource>({ surface: 'instance-mcp' });
	const telemetry = mock<TelemetryProxy>();
	let settings: InstanceSettings;
	const events = new EventService();
	const issued = { step: 'token', outcome: 'ok', surface: 'instance-mcp' } as const;

	const success = {
		request_category: 'initialize',
		mcp_connection_status: 'success',
		auth_type: 'oauth',
	} as const;
	const summary = TELEMETRY_EVENT.MCP.OAUTH_FLOW_SUMMARY;
	let service: McpConnectionTelemetry;
	let flush: () => void;
	beforeEach(() => {
		vi.clearAllMocks();
		telemetry.isEnabled.mockReturnValue(true);
		settings = mock<InstanceSettings>({ isMultiMain: false });
		resource.getResourceUrls.mockReturnValue([url, alias]);
		service = new McpConnectionTelemetry(
			events,
			telemetry,
			resource,
			settings,
			mock<McpObservability>(),
		);
		flush = telemetry.addBufferFlusher.mock.calls[0][0];
		return service.subscribe();
	});

	it('counts grants and first handshakes locally without sending a link between events', () => {
		events.emit('oauth-flow-step', { ...issued, tokenId: 'local' });
		expect(telemetry.track).not.toHaveBeenCalled();
		service.trackConnection(success, 'local');
		flush();
		flush();
		expect(telemetry.track.mock.calls).toEqual([
			[TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER, success],
			[
				summary,
				{
					steps: [{ step: 'token', outcome: 'ok', count: 1 }],
					refreshed_tokens_accepted: 0,
					matched_refresh_handshakes: 0,
					matched_handshakes: 1,
				},
			],
		]);
	});

	it('reports only the OAuth steps that belong to the instance server', () => {
		events.emit('oauth-flow-step', { step: 'register', outcome: 'ok' });
		events.emit('oauth-flow-step', {
			step: 'authorize',
			outcome: 'ok',
			resourceUrl: url + '/unknown',
		});
		events.emit('oauth-flow-step', {
			step: 'authorize',
			outcome: 'unavailable',
			surface: 'mcp-servers',
			resourceUrl: url,
		});
		events.emit('oauth-flow-step', { step: 'register', outcome: 'ok', resourceUrl: alias + '/' });
		events.emit('oauth-flow-step', {
			step: 'authorize',
			outcome: 'unavailable',
			surface: 'instance-mcp',
			resourceUrl: url,
		});
		events.emit('oauth-flow-step', { step: 'authorize', outcome: 'ok', surface: 'instance-mcp' });
		events.emit('oauth-flow-step', {
			step: 'consent',
			outcome: 'approved',
			surface: 'instance-mcp',
		});
		events.emit('oauth-flow-step', { step: 'consent', outcome: 'denied', resourceUrl: url });
		events.emit('oauth-flow-step', { step: 'token', outcome: 'invalid_grant', resourceUrl: url });
		events.emit('oauth-flow-step', { step: 'refresh', outcome: 'ok', resourceUrl: url });
		events.emit('oauth-flow-step', { step: 'refresh', outcome: 'invalid_grant', resourceUrl: url });

		flush();
		expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(summary, {
			steps: [
				{ step: 'register', outcome: 'ok', count: 1 },
				{ step: 'authorize', outcome: 'unavailable', count: 1 },
				{ step: 'authorize', outcome: 'ok', count: 1 },
				{ step: 'consent', outcome: 'approved', count: 1 },
				{ step: 'consent', outcome: 'denied', count: 1 },
				{ step: 'token', outcome: 'invalid_grant', count: 1 },
				{ step: 'refresh', outcome: 'ok', count: 1 },
				{ step: 'refresh', outcome: 'invalid_grant', count: 1 },
			],
			refreshed_tokens_accepted: 0,
			matched_refresh_handshakes: 0,
			matched_handshakes: 0,
		});
	});

	it.each([
		['Anthropic/ClaudeAI', 'claude'],
		['Anthropic/Toolbox', 'claude'],
		['Codex Desktop', 'codex'],
		['Antigravity', 'antigravity'],
		['Cursor', 'cursor'],
		['Private Company Laptop', 'other'],
		['@n8n/agents', 'n8n'],
		['@scope/client/extra', 'other'],
		['https://example.com/client', 'other'],
		['@scope/192.0.2.1', 'other'],
		['@scope/' + 'a'.repeat(122), 'other'],
	])('filters the client name %s without relaxing version checks', (name, expected) => {
		service.trackConnection({
			request_category: 'initialize',
			mcp_connection_status: 'success',
			auth_type: 'oauth',
			client_name: name,
			client_version: '@n8n/agents',
		});

		expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER,
			expect.objectContaining({ client_name: expected, client_version: undefined }),
		);
	});

	it.each(['192.0.2.1', '2.1.3-private', '1.2.3.4', 'private', ''])(
		'omits unrecognized versions %s',
		(version) => {
			service.trackConnection({
				...success,
				client_name: 'Claude',
				client_version: version,
				protocol_version: version,
			});
			expect(telemetry.track.mock.calls[0][1]).toEqual({ ...success, client_name: 'claude' });
		},
	);

	it('matches each grant once across flushes and ignores other clients and failed handshakes', () => {
		events.emit('oauth-flow-step', { ...issued, tokenId: 'client-a' });
		events.emit('oauth-flow-step', { ...issued, tokenId: 'client-b' });
		service.trackConnection({ ...success, mcp_connection_status: 'error' }, 'client-a');
		service.trackConnection(success, 'unknown');
		service.trackConnection(success, 'client-b');
		flush();
		expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
			steps: [{ step: 'token', outcome: 'ok', count: 2 }],
			refreshed_tokens_accepted: 0,
			matched_refresh_handshakes: 0,
			matched_handshakes: 1,
		});
		service.trackConnection(success, 'client-b');
		service.trackConnection(success, 'client-a');
		service.trackConnection(success, 'client-a');
		flush();
		expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
			steps: [],
			refreshed_tokens_accepted: 0,
			matched_refresh_handshakes: 0,
			matched_handshakes: 1,
		});
	});

	it('counts the first authenticated post and the first successful handshake after a refresh separately', () => {
		events.emit('oauth-flow-step', {
			step: 'refresh',
			outcome: 'ok',
			resourceUrl: alias,
			tokenId: 'rotated',
		});
		service.trackAuthenticatedPost('another');
		service.trackAuthenticatedPost('rotated');
		service.trackAuthenticatedPost('rotated');
		service.trackConnection({ ...success, mcp_connection_status: 'error' }, 'rotated');
		flush();
		expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
			steps: [{ step: 'refresh', outcome: 'ok', count: 1 }],
			matched_handshakes: 0,
			refreshed_tokens_accepted: 1,
			matched_refresh_handshakes: 0,
		});
		service.trackAuthenticatedPost('rotated');
		service.trackConnection(success, 'rotated');
		service.trackConnection(success, 'rotated');
		flush();
		expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
			steps: [],
			matched_handshakes: 0,
			refreshed_tokens_accepted: 0,
			matched_refresh_handshakes: 1,
		});
	});

	it('ignores failed refreshes and tokens from a different resource', () => {
		events.emit('oauth-flow-step', {
			step: 'refresh',
			outcome: 'invalid_grant',
			resourceUrl: url,
			tokenId: 'failed',
		});
		events.emit('oauth-flow-step', {
			step: 'refresh',
			outcome: 'ok',
			surface: 'mcp-servers',
			resourceUrl: url,
			tokenId: 'other',
		});
		for (const id of ['failed', 'other']) {
			service.trackAuthenticatedPost(id);
			service.trackConnection(success, id);
		}
		flush();
		expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
			steps: [{ step: 'refresh', outcome: 'invalid_grant', count: 1 }],
			matched_handshakes: 0,
			refreshed_tokens_accepted: 0,
			matched_refresh_handshakes: 0,
		});
	});

	it.each(['token', 'refresh'] as const)(
		'does not collect grants or connections while diagnostics are disabled (%s)',
		(step) => {
			telemetry.isEnabled.mockReturnValue(false);
			events.emit('oauth-flow-step', { ...issued, step, tokenId: 'local' });
			service.trackConnection(success);
			telemetry.isEnabled.mockReturnValue(true);
			service.trackAuthenticatedPost('local');
			service.trackConnection(success, 'local');
			flush();
			expect(telemetry.track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.MCP.USER_CONNECTED_TO_MCP_SERVER,
				success,
			);
		},
	);

	it.each(['token', 'refresh'] as const)('leaves a late handshake unlinked (%s)', (step) => {
		const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
		try {
			events.emit('oauth-flow-step', { ...issued, step, tokenId: 'local' });
			clock.mockReturnValue(301_000);
			service.trackAuthenticatedPost('local');
			service.trackConnection(
				{ request_category: 'discover', mcp_connection_status: 'success', auth_type: 'oauth' },
				'local',
			);
			flush();
			expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
				steps: [{ step, outcome: 'ok', count: 1 }],
				refreshed_tokens_accepted: 0,
				matched_refresh_handshakes: 0,
				matched_handshakes: 0,
			});
		} finally {
			clock.mockRestore();
		}
	});

	it.each(['token', 'refresh'] as const)(
		'leaves the grant unlinked when another main can serve the first handshake (%s)',
		(step) => {
			Object.assign(settings, { isMultiMain: true });
			events.emit('oauth-flow-step', { ...issued, step, tokenId: 'local' });
			service.trackAuthenticatedPost('local');
			service.trackConnection(success, 'local');
			flush();
			expect(telemetry.track).toHaveBeenLastCalledWith(summary, {
				steps: [{ step, outcome: 'ok', count: 1 }],
			});
		},
	);

	it('lets other buffers flush when the summary fails', () => {
		events.emit('oauth-flow-step', issued);
		telemetry.track.mockImplementationOnce(() => {
			throw new Error('offline');
		});
		expect(flush).not.toThrow();
	});

	it('does not interrupt other listeners if telemetry fails', () => {
		telemetry.isEnabled.mockImplementationOnce(() => {
			throw new Error('offline');
		});
		const otherListener = vi.fn();
		events.once('oauth-flow-step', otherListener);
		events.emit('oauth-flow-step', { step: 'authorize', outcome: 'ok', surface: 'instance-mcp' });
		expect(otherListener).toHaveBeenCalledTimes(1);
	});
});
