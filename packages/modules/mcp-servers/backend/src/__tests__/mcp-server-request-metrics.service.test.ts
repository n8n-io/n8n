import type { McpObservability } from '@n8n/backend-services/observability';
import { normalizeMcpMethod } from '@n8n/backend-services/observability';
import { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { OAuthFlowStepSignal, OAuthFlowStepsPort } from '../ports/oauth-flow-steps.port';
import type { McpServerProtectedResource } from '../services/mcp-server-protected-resource.service';

import { McpServerRequestMetricsService } from '../services/mcp-server-request-metrics.service';
import { McpServerRequestsSummaryTask } from '../services/mcp-server-requests-summary.task';

describe('normalizeMcpMethod', () => {
	it('keeps known MCP methods, collapses unknown strings to "other", and missing methods to "unknown"', () => {
		expect(normalizeMcpMethod({ method: 'tools/call' })).toBe('tools/call');
		expect(normalizeMcpMethod({ method: 'initialize' })).toBe('initialize');
		expect(normalizeMcpMethod([{ method: 'tools/list' }])).toBe('tools/list');
		expect(normalizeMcpMethod({ method: 'subscriptions/listen' })).toBe('subscriptions/listen');
		expect(normalizeMcpMethod({ method: 'arbitrary/attack' })).toBe('other');
		expect(normalizeMcpMethod({})).toBe('unknown');
		expect(normalizeMcpMethod(null)).toBe('unknown');
	});
});

describe('McpServerRequestMetricsService', () => {
	const BASE_URL = 'https://n8n.example.com';

	function setup() {
		const events = new EventService();
		const emitSpy = vi.spyOn(events, 'emit');
		const resources = mock<McpServerProtectedResource>();
		resources.ownsResourceUrl.mockImplementation((url) =>
			url.startsWith(`${BASE_URL}/mcp-servers/`),
		);
		let listener: ((signal: OAuthFlowStepSignal) => void) | undefined;
		const unsubscribe = vi.fn(() => {
			listener = undefined;
		});
		const oauthSteps = mock<OAuthFlowStepsPort>();
		oauthSteps.subscribe.mockImplementation((next) => {
			listener = next;
			return unsubscribe;
		});
		const service = new McpServerRequestMetricsService(events, resources, mock<McpObservability>());
		const sendStep = (signal: OAuthFlowStepSignal) => listener?.(signal);
		return { service, emitSpy, oauthSteps, sendStep, unsubscribe };
	}

	it('emits nothing on flush when no requests or OAuth steps occurred', () => {
		const { service, emitSpy } = setup();

		service.flush();

		expect(emitSpy).not.toHaveBeenCalled();
	});

	it('aggregates runtime requests, duration percentiles, server count, and OAuth steps then resets', () => {
		const { service, emitSpy, oauthSteps, sendStep, unsubscribe } = setup();
		service.start(oauthSteps);

		service.recordRequest({ method: 'tools/call', outcome: 'ok', durationMs: 100, serverId: 's1' });
		service.recordRequest({ method: 'tools/call', outcome: 'ok', durationMs: 200, serverId: 's1' });
		service.recordRequest({
			method: 'tools/call',
			outcome: 'error',
			durationMs: 500,
			serverId: 's2',
		});
		service.recordRequest({ method: 'initialize', outcome: 'disabled', durationMs: 5 });

		sendStep({ step: 'authorize', outcome: 'ok', surface: 'mcp-servers' });
		sendStep({
			step: 'token',
			outcome: 'invalid_grant',
			resourceUrl: `${BASE_URL}/mcp-servers/sales`,
		});
		sendStep({ step: 'consent', outcome: 'denied', resourceUrl: `${BASE_URL}/mcp-servers/sales` });

		service.flush();

		expect(emitSpy).toHaveBeenCalledExactlyOnceWith('mcp-server-requests-summary', {
			requests: [
				{ method: 'tools/call', outcome: 'ok', count: 2 },
				{ method: 'tools/call', outcome: 'error', count: 1 },
				{ method: 'initialize', outcome: 'disabled', count: 1 },
			],
			durations: [
				{ method: 'tools/call', count: 3, p50: 200, p95: 500, max: 500 },
				{ method: 'initialize', count: 1, p50: 5, p95: 5, max: 5 },
			],
			oauthSteps: [
				{ step: 'authorize', outcome: 'ok', count: 1 },
				{ step: 'token', outcome: 'invalid_grant', count: 1 },
				{ step: 'consent', outcome: 'denied', count: 1 },
			],
			serverCountWithRequests: 2,
		});

		// Second flush with no new activity emits nothing.
		emitSpy.mockClear();
		service.flush();
		expect(emitSpy).not.toHaveBeenCalled();

		service.stop();
		expect(unsubscribe).toHaveBeenCalledTimes(1);
	});

	it('keeps one row for each JSON-RPC error code', () => {
		const { service, emitSpy } = setup();
		const call = (outcome: 'rpc_error' | 'unknown_tool', rpcCode: number) =>
			service.recordRequest({ method: 'tools/call', outcome, durationMs: 1, rpcCode });

		call('rpc_error', -32602);
		call('rpc_error', -32602);
		call('rpc_error', -32603);
		call('unknown_tool', -32602);
		service.flush();

		expect(emitSpy.mock.calls[0][1]).toMatchObject({
			requests: [
				{ method: 'tools/call', outcome: 'rpc_error', code: -32602, count: 2 },
				{ method: 'tools/call', outcome: 'rpc_error', code: -32603, count: 1 },
				{ method: 'tools/call', outcome: 'unknown_tool', code: -32602, count: 1 },
			],
		});
	});

	it('counts only the OAuth steps of custom MCP server resources', () => {
		const { service, emitSpy, oauthSteps, sendStep } = setup();
		service.start(oauthSteps);

		sendStep({ step: 'authorize', outcome: 'ok', surface: 'instance-mcp' });
		sendStep({ step: 'token', outcome: 'ok', resourceUrl: `${BASE_URL}/mcp-server/http` });
		sendStep({ step: 'register', outcome: 'ok' });
		// A known surface wins over a URL that looks like a custom server.
		sendStep({
			step: 'refresh',
			outcome: 'ok',
			surface: 'form-trigger',
			resourceUrl: `${BASE_URL}/mcp-servers/sales`,
		});

		service.flush();

		expect(emitSpy).not.toHaveBeenCalled();
	});
});

describe('McpServerRequestsSummaryTask', () => {
	it('runs hourly on each main process and flushes the metrics service', async () => {
		const metrics = mock<McpServerRequestMetricsService>();
		const task = new McpServerRequestsSummaryTask(metrics);

		expect(task.name).toBe('mcp-server-requests-summary');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: 3600 });
		expect(task.target).toEqual({ scope: 'instance', instanceTypes: ['main'] });

		await task.run();
		expect(metrics.flush).toHaveBeenCalledTimes(1);
	});
});
