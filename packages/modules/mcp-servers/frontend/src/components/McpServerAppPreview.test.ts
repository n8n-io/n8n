import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import { nextTick } from 'vue';

import McpServerAppPreview from './McpServerAppPreview.vue';

const renderComponent = createComponentRenderer(McpServerAppPreview);

const app: McpServerApp = {
	id: 'orders',
	name: 'Orders',
	html: '<main>Order list</main>',
	entryToolIds: ['a'],
	appOnlyToolIds: ['b'],
	sharedToolIds: [],
	samples: { recent: { data: ['Order 1'] } },
};
const server = {
	id: 'server',
	projectId: 'project',
	tools: [
		{ id: 'a', toolName: 'recent' },
		{ id: 'b', toolName: 'details' },
	],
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

/** Does the start of an app in the frame, as the sandbox page and the app do. */
async function startApp(container: Element) {
	// The preview connects to the frame one tick after the mount.
	await nextTick();
	const frame = container.querySelector('iframe')!;
	const source = frame.contentWindow!;
	const send = vi.spyOn(source, 'postMessage');
	receive(source, 'ui/notifications/sandbox-proxy-ready');
	await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	receive(source, 'ui/initialize', initializeParams, 0);
	await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
	receive(source, 'ui/notifications/initialized');
	await waitFor(() => expect(send).toHaveBeenCalledTimes(4));
	return { frame, source, send, messages: () => send.mock.calls.map(([message]) => message) };
}

describe('McpServerAppPreview', () => {
	afterEach(() => vi.useRealTimers());

	it('runs the app at once in an isolated frame and gives it the sample of the tool that opens it', async () => {
		const { container } = renderComponent({ props: { app, server } });
		// No "Run" step and no choice between sample data and live calls.
		expect(screen.queryByRole('button', { name: /run/i })).not.toBeInTheDocument();
		expect(screen.queryByText('Live draft')).not.toBeInTheDocument();

		const { frame, messages } = await startApp(container);
		expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
		expect(frame).not.toHaveAttribute('srcdoc');
		expect(frame.src).toContain('/projects/project/mcp-servers/server/apps/sandbox');
		expect(frame).toHaveAccessibleName('Preview of Orders');
		expect(messages()).toMatchObject([
			{
				method: 'ui/notifications/sandbox-resource-ready',
				params: { html: expect.stringContaining('Order list') },
			},
			{ id: 0 },
			{ method: 'ui/notifications/tool-input', params: { arguments: {} } },
			{
				method: 'ui/notifications/tool-result',
				params: { structuredContent: { data: ['Order 1'] } },
			},
		]);
	});

	it('accepts a selection only from the active preview and clears it with the chat attachment', async () => {
		const { container, emitted, rerender } = renderComponent({
			props: { app, server, inspectable: true },
		});
		const select = screen.getByRole('button', { name: 'Select' });
		expect(select).toBeDisabled();
		const { source, send, messages } = await startApp(container);
		expect(messages()[0].params.html).toContain('inspect:enable');
		const channel = 'n8n-app-inspector';
		const data = {
			source: channel,
			type: 'inspect:selected',
			element: { tagName: 'button', text: 'Order', appId: 'other', route: 'srcdoc' },
		};
		const pick = (from: Window, origin: string) =>
			window.dispatchEvent(new MessageEvent('message', { source: from, origin, data }));
		pick(source, 'null');
		await userEvent.click(select);
		expect(screen.getByRole('region', { name: 'Preview' })).toHaveTextContent(
			'Click an element to add it to the chat',
		);
		expect(send).toHaveBeenLastCalledWith({ source: channel, type: 'inspect:enable' }, '*');
		pick(window, 'null');
		pick(source, 'https://example.com');
		expect(emitted('element-selected')).toBeUndefined();
		pick(source, 'null');
		await nextTick();
		expect(emitted('element-selected')).toEqual([[{ tagName: 'button', text: 'Order' }]]);
		expect(select).toHaveAttribute('aria-pressed', 'false');
		await rerender({ elementSelected: true });
		await rerender({ elementSelected: false });
		expect(send).toHaveBeenLastCalledWith({ source: channel, type: 'inspect:clear' }, '*');
	});

	it('answers a call of the app with sample data and shows no log of the calls', async () => {
		const { container } = renderComponent({ props: { app, server } });
		const { source, send, messages } = await startApp(container);

		receive(source, 'tools/call', { name: 'recent', arguments: { limit: 2 } }, 1);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
		expect(messages()[4]).toMatchObject({
			id: 1,
			result: { structuredContent: { data: ['Order 1'] } },
		});
		expect(screen.queryByText(/limit/)).not.toBeInTheDocument();
		expect(screen.queryByText(/Order 1/)).not.toBeInTheDocument();
		expect(screen.queryByTestId('mcp-app-preview-missing-sample')).not.toBeInTheDocument();
	});

	it.each([
		[
			'ui/message',
			{ role: 'user', content: [{ type: 'text', text: 'Summarize order 1' }] },
			'the app sends this message to the chat:Summarize order 1',
		],
		[
			'ui/update-model-context',
			{ content: [{ type: 'text', text: 'Order 1 is selected' }] },
			'the app tells the model:Order 1 is selected',
		],
		['ui/open-link', { url: 'https://example.com/1' }, 'opens this link:https://example.com/1'],
	])('shows what %s does in a client', async (method, params, text) => {
		const { container } = renderComponent({ props: { app, server } });
		const { source, send, messages } = await startApp(container);
		expect(messages()[1].result.hostCapabilities).toMatchObject({ message: {}, openLinks: {} });

		receive(source, method, params, 1);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
		expect(messages()[4]).toMatchObject({ id: 1, result: {} });
		expect(await screen.findByTestId('mcp-app-preview-client-request')).toHaveTextContent(text);
	});

	it('names a tool that the app called without sample data, and leads the user to add it', async () => {
		const { container, emitted } = renderComponent({
			props: { app, server, canEditSamples: true },
		});
		const { source, send, messages } = await startApp(container);

		receive(source, 'tools/call', { name: 'details', arguments: {} }, 1);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
		expect(messages()[4]).toMatchObject({ id: 1, result: { isError: true } });
		expect(await screen.findByTestId('mcp-app-preview-missing-sample')).toHaveTextContent(
			'No sample data for: details',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Add sample data' }));
		expect(emitted('edit-sample')).toEqual([['details']]);
	});

	it('shows the sample data that the page gives in place of the saved data', async () => {
		const { container } = renderComponent({
			props: { app, server, samples: { recent: { data: ['Edited order'] } } },
		});
		const { messages } = await startApp(container);
		expect(messages()[3]).toMatchObject({
			params: { structuredContent: { data: ['Edited order'] } },
		});
	});

	it('sends edited sample data to the running app and does not load the app again', async () => {
		const { container, rerender } = renderComponent({ props: { app, server } });
		const { frame, send, messages } = await startApp(container);

		await rerender({ samples: { recent: { data: ['Edited order'] } } });

		await waitFor(() => expect(send).toHaveBeenCalledTimes(5));
		expect(messages()[4]).toMatchObject({
			method: 'ui/notifications/tool-result',
			params: { structuredContent: { data: ['Edited order'] } },
		});
		expect(container.querySelector('iframe')).toBe(frame);
		expect(screen.queryByTestId('mcp-app-preview-loading')).not.toBeInTheDocument();
	});

	it('says that the app did not load, and loads it again on request', async () => {
		vi.useFakeTimers();
		const { container } = renderComponent({ props: { app, server } });
		const first = container.querySelector('iframe');
		expect(first).not.toBeNull();
		expect(screen.getByTestId('mcp-app-preview-loading')).toHaveTextContent('Loading preview');

		await vi.advanceTimersByTimeAsync(15_000);
		const alert = screen.getByRole('alert');
		expect(alert).toHaveTextContent("The app didn't load");
		expect(container.querySelector('iframe')).toBeNull();

		await fireEvent.click(within(alert).getByRole('button', { name: 'Reload preview' }));
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
		expect(container.querySelector('iframe')).not.toBeNull();
	});

	it('explains why there is no preview when no tool on the server opens the app', () => {
		const { container } = renderComponent({
			props: { app, server: { ...server, tools: [] } },
		});
		expect(screen.getByTestId('mcp-app-preview-no-entry')).toHaveTextContent(
			'No tool opens this app',
		);
		expect(container.querySelector('iframe')).toBeNull();
	});
});
