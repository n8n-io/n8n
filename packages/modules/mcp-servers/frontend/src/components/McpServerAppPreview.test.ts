import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';

import McpServerAppPreview from './McpServerAppPreview.vue';

const renderComponent = createComponentRenderer(McpServerAppPreview);

const app: McpServerApp = {
	id: 'orders',
	name: 'Orders',
	html: '<main>Order list</main>',
	entryToolIds: ['a'],
	appOnlyToolIds: [],
	sharedToolIds: [],
	samples: { recent: { data: ['Order 1'] } },
};
const server = {
	id: 'server',
	projectId: 'project',
	draftVersionId: 'v1',
	tools: [{ id: 'a', toolName: 'recent' }],
} as McpServerDetailResponse;

function receive(source: Window, method: string, params: unknown = {}, id?: number) {
	const data = { jsonrpc: '2.0', method, params, ...(id !== undefined ? { id } : {}) };
	window.dispatchEvent(new MessageEvent('message', { source, origin: 'null', data }));
}

describe('McpServerAppPreview', () => {
	it('starts on demand, sends the selected result once, and closes the frame on a new version', async () => {
		const { container, rerender } = renderComponent({ props: { app, server } });
		expect(container.querySelector('iframe')).toBeNull();
		await userEvent.click(screen.getByTestId('mcp-app-preview-run'));
		const frame = container.querySelector('iframe')!;
		expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
		expect(frame).not.toHaveAttribute('srcdoc');
		expect(frame.src).toContain('/projects/project/mcp-servers/server/apps/sandbox');
		const source = frame.contentWindow!;
		const send = vi.spyOn(source, 'postMessage');
		receive(window, 'ui/notifications/sandbox-proxy-ready');
		receive(source, 'ui/notifications/sandbox-proxy-ready');
		await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		expect(send.mock.calls[0][0]).toMatchObject({
			method: 'ui/notifications/sandbox-resource-ready',
			params: { html: expect.stringContaining('Order list') },
		});
		receive(
			source,
			'ui/initialize',
			{
				appInfo: { name: 'Orders', version: '1' },
				appCapabilities: {},
				protocolVersion: '2026-01-26',
			},
			0,
		);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
		receive(source, 'ui/notifications/initialized');
		receive(source, 'ui/notifications/initialized');
		await screen.findByText(/Order 1/);
		expect(send.mock.calls.slice(2).map(([message]) => message)).toMatchObject([
			{ method: 'ui/notifications/tool-input', params: { arguments: {} } },
			{
				method: 'ui/notifications/tool-result',
				params: { structuredContent: { data: ['Order 1'] } },
			},
		]);

		receive(source, 'tools/call', { name: 'recent', arguments: { limit: 2 } }, 1);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
		expect(send.mock.calls[4][0]).toMatchObject({
			id: 1,
			result: { structuredContent: { data: ['Order 1'] } },
		});
		expect(screen.getByText(/"limit": 2/)).toBeInTheDocument();

		await rerender({ server: { ...server, draftVersionId: 'v2' } });
		expect(frame).not.toBeInTheDocument();
		expect(screen.queryByText(/Order 1/)).not.toBeInTheDocument();
	});
});
