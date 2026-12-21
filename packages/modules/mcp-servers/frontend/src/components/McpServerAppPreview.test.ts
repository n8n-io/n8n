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

const initializeParams = {
	appInfo: { name: 'Orders', version: '1' },
	appCapabilities: {},
	protocolVersion: '2026-01-26',
};

describe('McpServerAppPreview', () => {
	it('focuses the JSON input and describes the error only after Run', async () => {
		renderComponent({ props: { app, server, canUpdate: false } });
		const input = screen.getByRole('textbox', { name: 'Input (JSON)' });
		const run = screen.getByRole('button', { name: 'Run preview' });
		await userEvent.clear(input);
		expect(screen.queryByText('Enter a JSON object for the tool input')).not.toBeInTheDocument();
		expect(run).toBeEnabled();
		await userEvent.click(run);
		expect(input).toHaveFocus();
		expect(input).toHaveAttribute('aria-invalid', 'true');
		expect(input).toHaveAccessibleDescription('Enter a JSON object for the tool input');
		expect(screen.queryAllByRole('alert')).toHaveLength(0);
		await userEvent.type(input, '{{}');
		expect(input).not.toHaveAttribute('aria-invalid', 'true');
		expect(input).not.toHaveAttribute('aria-describedby');
	});

	it('focuses the live call confirmation and cancels it when update access is lost', async () => {
		const { container, rerender } = renderComponent({ props: { app, server, canUpdate: true } });
		await userEvent.click(screen.getByRole('radio', { name: 'Live draft' }));
		await userEvent.click(screen.getByRole('button', { name: 'Run preview' }));
		const frame = container.querySelector('iframe')!;
		const source = frame.contentWindow!;
		const send = vi.spyOn(source, 'postMessage');
		receive(source, 'ui/initialize', initializeParams, 0);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		receive(source, 'ui/notifications/initialized');
		const approve = await screen.findByRole('button', { name: 'Run tool once' });
		expect(screen.getByRole('group', { name: 'Run recent with this input?' })).toHaveFocus();

		await rerender({ canUpdate: false });
		expect(screen.queryByText('Live draft')).not.toBeInTheDocument();
		expect(approve).not.toBeInTheDocument();
		expect(frame).not.toBeInTheDocument();
	});

	it('starts on demand, sends the selected result once, and closes the frame on a new version', async () => {
		const { container, rerender } = renderComponent({ props: { app, server, canUpdate: false } });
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
		receive(source, 'ui/initialize', initializeParams, 0);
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
		expect(screen.getByText(/"limit": 2/)).toBeVisible();
		const [latest, earlier] = screen.getAllByRole('button', { name: 'recent' });
		expect(latest).toHaveAttribute('aria-expanded', 'true');
		expect(earlier).toHaveAttribute('aria-expanded', 'false');
		await userEvent.click(earlier);
		expect(earlier).toHaveAttribute('aria-expanded', 'true');

		await rerender({ server: { ...server, draftVersionId: 'v2' } });
		expect(frame).not.toBeInTheDocument();
		expect(screen.queryByText(/Order 1/)).not.toBeInTheDocument();
	});
});
