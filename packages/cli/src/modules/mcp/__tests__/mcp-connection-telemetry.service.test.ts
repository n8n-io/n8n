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

	let service: McpConnectionTelemetry;
	beforeEach(() => {
		vi.clearAllMocks();
		settings = mock<InstanceSettings>({ isMultiMain: false });
		resource.getResourceUrls.mockReturnValue([url, alias]);
		service = new McpConnectionTelemetry(events, telemetry, resource, settings);
		return service.subscribe();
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

		const event = TELEMETRY_EVENT.MCP.OAUTH_FLOW_STEP;
		expect(telemetry.track.mock.calls).toEqual([
			[event, { step: 'register', outcome: 'ok' }],
			[event, { step: 'authorize', outcome: 'unavailable' }],
			[event, { step: 'authorize', outcome: 'ok' }],
			[event, { step: 'consent', outcome: 'approved' }],
			[event, { step: 'consent', outcome: 'denied' }],
			[event, { step: 'token', outcome: 'invalid_grant' }],
			[event, { step: 'refresh', outcome: 'ok' }],
			[event, { step: 'refresh', outcome: 'invalid_grant' }],
		]);
	});

	it.each([
		['@n8n/agents', '@n8n/agents'],
		['@scope/client/extra', undefined],
		['https://example.com/client', undefined],
		['@scope/192.0.2.1', undefined],
		['@scope/' + 'a'.repeat(122), undefined],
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

	it('links only the first successful handshake for each issued token', () => {
		events.emit('oauth-flow-step', { ...issued, tokenId: 'client-a' });
		events.emit('oauth-flow-step', { ...issued, tokenId: 'client-b' });
		const success = {
			request_category: 'initialize',
			mcp_connection_status: 'success',
			auth_type: 'oauth',
		} as const;
		service.trackConnection({ ...success, mcp_connection_status: 'error' }, 'client-a');
		service.trackConnection(success, 'unknown');
		service.trackConnection(success, 'client-b');
		service.trackConnection(success, 'client-a');
		service.trackConnection(success, 'client-a');

		const payloads = telemetry.track.mock.calls.map(([, payload]) => payload);
		const a = payloads[0]?.attempt_id;
		const b = payloads[1]?.attempt_id;
		expect(a).toEqual(expect.any(String));
		expect(b).toEqual(expect.any(String));
		expect(a).not.toBe(b);
		expect(a).not.toBe('client-a');
		expect(b).not.toBe('client-b');
		expect(payloads).toEqual([
			{ step: 'token', outcome: 'ok', attempt_id: a },
			{ step: 'token', outcome: 'ok', attempt_id: b },
			{ ...success, mcp_connection_status: 'error' },
			success,
			{ ...success, attempt_id: b },
			{ ...success, attempt_id: a },
			success,
		]);
	});

	it('leaves a late handshake unlinked', () => {
		const clock = vi.spyOn(performance, 'now').mockReturnValue(100);
		try {
			events.emit('oauth-flow-step', { ...issued, tokenId: 'local' });
			clock.mockReturnValue(301_000);
			service.trackConnection(
				{ request_category: 'discover', mcp_connection_status: 'success', auth_type: 'oauth' },
				'local',
			);
			expect(telemetry.track.mock.calls[1][1]).not.toHaveProperty('attempt_id');
		} finally {
			clock.mockRestore();
		}
	});

	it('leaves the grant unlinked when another main can serve the first handshake', () => {
		Object.assign(settings, { isMultiMain: true });
		events.emit('oauth-flow-step', { ...issued, tokenId: 'local' });
		expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.MCP.OAUTH_FLOW_STEP, {
			step: 'token',
			outcome: 'ok',
		});
	});

	it('does not interrupt other listeners if telemetry fails', () => {
		telemetry.track.mockImplementationOnce(() => {
			throw new Error('offline');
		});
		const otherListener = vi.fn();
		events.once('oauth-flow-step', otherListener);
		events.emit('oauth-flow-step', { step: 'authorize', outcome: 'ok', surface: 'instance-mcp' });
		expect(otherListener).toHaveBeenCalledTimes(1);
	});
});
