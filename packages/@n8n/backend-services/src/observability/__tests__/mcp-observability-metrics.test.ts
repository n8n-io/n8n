import {
	MCP_SERVER_OAUTH_STEPS,
	MCP_SERVER_REQUEST_OUTCOMES,
	MCP_SERVER_TOOL_REFUSAL_REASONS,
} from '@n8n/api-types';
import type { Logger } from '@n8n/backend-common';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { mock } from 'vitest-mock-extended';

import { InternalMetrics, type InternalMetricsSink } from '../internal-metrics.service';
import { McpObservability } from '../mcp-observability.service';

describe('McpObservability metrics', () => {
	function setup() {
		const sink = mock<InternalMetricsSink>();
		const metrics = new InternalMetrics(mock<Logger>());
		metrics.setSink(sink);
		return { observability: new McpObservability(metrics), sink };
	}

	it('keeps the free text of a client out of the metric', () => {
		const { observability, sink } = setup();

		observability.recordClientInitialized({
			serverType: 'custom',
			clientName: 'Claude Code',
			clientVersion: 'maya@example.com',
			protocolVersion: 'my-own-version',
			capabilities: ['sampling', 'maya', 'roots', 'jan'],
			extensions: ['io.modelcontextprotocol/ui', 'com.example/maya'],
		});

		expect(sink.count).toHaveBeenCalledExactlyOnceWith('mcp.client.initialized', {
			attributes: {
				'n8n.mcp.server.type': 'custom',
				'n8n.mcp.client.name': 'Claude Code',
				'mcp.protocol.version': 'other',
				'n8n.mcp.client.capabilities': 'other,roots,sampling',
				'n8n.mcp.client.extensions': 'io.modelcontextprotocol/ui,other',
			},
		});
	});

	it('counts each sign-in step under a name that Sentry does not hide', () => {
		const { observability, sink } = setup();

		for (const step of MCP_SERVER_OAUTH_STEPS) {
			observability.recordOAuthStep('instance', step, 'ok');
		}

		expect(sink.count.mock.calls).toEqual(
			['register', 'sign_in', 'consent', 'token', 'refresh'].map((step) => [
				'mcp.oauth.steps',
				{
					attributes: {
						'n8n.mcp.server.type': 'instance',
						'n8n.mcp.signin.step': step,
						'n8n.mcp.outcome': 'ok',
					},
				},
			]),
		);
	});

	it('sends no request outcome that Sentry hides', () => {
		const { observability, sink } = setup();

		for (const outcome of MCP_SERVER_REQUEST_OUTCOMES) {
			const request = observability.startRequest({
				method: 'tools/list',
				httpMethod: 'POST',
				serverType: 'custom',
				preview: false,
			});
			request.setOutcome(outcome);
			request.end({ httpStatus: 200, clientDisconnected: false });
		}

		const sent = sink.distribution.mock.calls.map(
			([, , { attributes }]) => attributes['n8n.mcp.outcome'],
		);
		expect(sent).toHaveLength(MCP_SERVER_REQUEST_OUTCOMES.length);
		expect(sent).toContain('rejected_credential');
		// The default data scrubbing of Sentry replaces a value that contains this text.
		expect(sent.filter((outcome) => /auth/i.test(String(outcome)))).toEqual([]);
	});

	it('sends no refusal reason of a tool call that Sentry hides', () => {
		const { observability, sink } = setup();
		const request = observability.startRequest({
			method: 'tools/call',
			httpMethod: 'POST',
			serverType: 'custom',
			preview: false,
		});

		for (const refusalReason of MCP_SERVER_TOOL_REFUSAL_REASONS) {
			request
				.startToolCall({
					toolName: 'lookup',
					toolKind: 'workflow',
					toolArguments: {},
					startedAt: new Date(),
				})
				.end({
					status: 'error',
					errorReason: 'refused',
					refusalReason,
					clientName: 'unknown',
					durationMs: 1,
				});
		}

		const sent = sink.distribution.mock.calls.map(
			([, , { attributes }]) => attributes['n8n.mcp.tool.refusal_reason'],
		);
		expect(sent).toHaveLength(MCP_SERVER_TOOL_REFUSAL_REASONS.length);
		expect(sent).toContain('no_permission');
		expect(sent.filter((reason) => /auth/i.test(String(reason)))).toEqual([]);
	});

	it('counts an agent run that n8n stopped, by server', () => {
		const { observability, sink } = setup();

		observability.recordAgentStopped('server-1');

		expect(sink.count).toHaveBeenCalledExactlyOnceWith('mcp.agent.stopped', {
			attributes: { 'n8n.mcp.server.type': 'custom', 'n8n.mcp.server.id': 'server-1' },
		});
	});

	it.each([
		{ clientDisconnected: true, outcome: 'client_disconnected' },
		{ clientDisconnected: false, outcome: 'ok' },
	])('records a request as $outcome', async ({ clientDisconnected, outcome }) => {
		const { observability, sink } = setup();
		const request = observability.startRequest({
			method: 'tools/call',
			httpMethod: 'POST',
			serverType: 'custom',
			preview: false,
		});
		request.setOutcome('ok');

		request.end({ httpStatus: 200, clientDisconnected });

		expect(sink.distribution).toHaveBeenCalledExactlyOnceWith(
			'mcp.request.duration',
			expect.any(Number),
			expect.objectContaining({
				attributes: {
					'n8n.mcp.server.type': 'custom',
					'mcp.method.name': 'tools/call',
					'n8n.mcp.outcome': outcome,
				},
			}),
		);
	});

	it('leaves the tool work after a disconnect out of the request duration', async () => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const { observability, sink } = setup();
		const request = observability.startRequest({
			method: 'tools/call',
			httpMethod: 'POST',
			serverType: 'custom',
			preview: false,
		});
		const toolWork = createDeferredPromise();
		const work = request.holdOpen(async () => await toolWork.promise);

		await vi.advanceTimersByTimeAsync(100);
		request.end({ httpStatus: 200, clientDisconnected: true });
		expect(sink.distribution).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(4900);
		toolWork.resolve();
		await work;

		expect(sink.distribution).toHaveBeenCalledExactlyOnceWith(
			'mcp.request.duration',
			100,
			expect.anything(),
		);
	});
});
