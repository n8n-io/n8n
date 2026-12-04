import { EventService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import {
	McpServerRequestMetricsService,
	normalizeMcpMethod,
} from '../services/mcp-server-request-metrics.service';
import { McpServerRequestsSummaryTask } from '../services/mcp-server-requests-summary.task';

describe('normalizeMcpMethod', () => {
	it('keeps known MCP methods, collapses unknown strings to "other", and missing methods to "unknown"', () => {
		expect(normalizeMcpMethod({ method: 'tools/call' })).toBe('tools/call');
		expect(normalizeMcpMethod({ method: 'initialize' })).toBe('initialize');
		expect(normalizeMcpMethod([{ method: 'tools/list' }])).toBe('tools/list');
		expect(normalizeMcpMethod({ method: 'arbitrary/attack' })).toBe('other');
		expect(normalizeMcpMethod({})).toBe('unknown');
		expect(normalizeMcpMethod(null)).toBe('unknown');
	});
});

describe('McpServerRequestMetricsService', () => {
	it('emits nothing on flush when no requests or OAuth steps occurred', () => {
		const events = mock<EventService>();
		const service = new McpServerRequestMetricsService(events);

		service.flush();

		expect(events.emit).not.toHaveBeenCalled();
	});

	it('aggregates runtime requests, duration percentiles, server count, and OAuth steps then resets', () => {
		const events = new EventService();
		const emitSpy = vi.spyOn(events, 'emit');
		const service = new McpServerRequestMetricsService(events);
		service.start();

		service.recordRequest({ method: 'tools/call', outcome: 'ok', durationMs: 100, serverId: 's1' });
		service.recordRequest({ method: 'tools/call', outcome: 'ok', durationMs: 200, serverId: 's1' });
		service.recordRequest({
			method: 'tools/call',
			outcome: 'error',
			durationMs: 500,
			serverId: 's2',
		});
		service.recordRequest({ method: 'initialize', outcome: 'disabled', durationMs: 5 });

		events.emit('mcp-server-oauth-step', { step: 'authorize', outcome: 'ok' });
		events.emit('mcp-server-oauth-step', { step: 'token', outcome: 'invalid_grant' });
		events.emit('mcp-server-oauth-step', { step: 'refresh', outcome: 'ok' });

		emitSpy.mockClear();
		service.flush();

		expect(emitSpy).toHaveBeenCalledExactlyOnceWith('mcp-server-requests-summary', {
			requestsByMethod: {
				'tools/call': { ok: 2, error: 1 },
				initialize: { disabled: 1 },
			},
			durationMsByMethod: {
				'tools/call': { p50: 200, p95: 500, max: 500 },
				initialize: { p50: 5, p95: 5, max: 5 },
			},
			oauthByStep: {
				authorize: { ok: 1 },
				token: { invalid_grant: 1 },
				refresh: { ok: 1 },
			},
			serverCountWithRequests: 2,
		});

		// Second flush with no new activity emits nothing.
		emitSpy.mockClear();
		service.flush();
		expect(emitSpy).not.toHaveBeenCalled();

		// Stop unsubscribes from OAuth step events.
		service.stop();
		events.emit('mcp-server-oauth-step', { step: 'authorize', outcome: 'ok' });
		emitSpy.mockClear();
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
