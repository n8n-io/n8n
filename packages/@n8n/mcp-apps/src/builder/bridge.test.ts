import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/ext-apps';
import { afterEach, describe, expect, it, vi } from 'vitest';

function send(message: object) {
	window.dispatchEvent(
		new MessageEvent('message', { source: window.parent, data: { jsonrpc: '2.0', ...message } }),
	);
}

describe('MCP App bridge', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('connects before the first call and delivers full results and host context updates', async () => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
			},
		);
		const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {});
		await import('./bridge');
		const render = vi.fn();
		window.mcpApp.onResult(render);
		const result = window.mcpApp.callTool('filter_tasks', { status: 'open' });
		document.dispatchEvent(new Event('DOMContentLoaded'));
		await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
		const [initialize] = post.mock.calls[0];
		expect(initialize.method).toBe('ui/initialize');
		send({
			id: initialize.id,
			result: {
				protocolVersion: LATEST_PROTOCOL_VERSION,
				hostCapabilities: { serverTools: {} },
				hostInfo: { name: 'test', version: '1' },
				hostContext: { theme: 'dark' },
			},
		});
		await vi.waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
		const call = post.mock.calls.find(([request]) => request.method === 'tools/call')?.[0];
		expect(call.params).toMatchObject({ name: 'filter_tasks', arguments: { status: 'open' } });
		const initial = { content: [{ type: 'text', text: 'Tasks' }], structuredContent: { data: [] } };
		send({ method: 'ui/notifications/tool-result', params: initial });
		send({ method: 'ui/notifications/host-context-changed', params: { theme: 'light' } });
		const filtered = { content: [{ type: 'text', text: 'Unavailable' }], isError: true };
		send({ id: call.id, result: filtered });
		await expect(result).resolves.toEqual(filtered);
		expect(render).toHaveBeenCalledWith(initial);
		expect(document.documentElement.dataset.theme).toBe('light');
		const lateRender = vi.fn();
		window.mcpApp.onResult(lateRender);
		expect(lateRender).toHaveBeenCalledWith(initial);
		await vi.waitFor(() => {
			expect(post).toHaveBeenCalledWith(
				expect.objectContaining({ method: 'ui/notifications/size-changed' }),
				'*',
			);
		});
	});
});
