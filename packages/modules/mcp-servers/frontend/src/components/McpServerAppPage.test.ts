import type { McpServerApp, McpServerDetailResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { defineComponent, h } from 'vue';

import McpServerAppPage from './McpServerAppPage.vue';

const api = vi.hoisted(() => ({ getMcpServer: vi.fn(), updateMcpServer: vi.fn() }));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';

const app: McpServerApp = {
	id: 'report',
	name: 'Sales report',
	html: '<h1>Sales report</h1>',
	entryToolIds: ['tool-report'],
	appOnlyToolIds: ['tool-refresh'],
	sharedToolIds: [],
	samples: { get_report: { data: [{ month: 'May', total: 7 }] } },
};
const other: McpServerApp = {
	...app,
	id: 'leads',
	name: 'Lead board',
	appOnlyToolIds: [],
};
const server = {
	id: SERVER_ID,
	projectId: PROJECT_ID,
	name: 'Sales tools',
	draftVersionId: 'draft-1',
	tools: [
		{ id: 'tool-report', toolName: 'get_report' },
		{ id: 'tool-refresh', toolName: 'refresh' },
		{ id: 'tool-other', toolName: 'send_mail' },
	],
	apps: [app, other],
} as McpServerDetailResponse;

// The preview runs the app in a frame. Its own test covers it. Here it shows the data it gets.
const PreviewStub = defineComponent({
	props: ['app', 'samples'],
	emits: ['edit-sample'],
	setup: (props) => () =>
		h('div', { 'data-test-id': 'preview' }, JSON.stringify(props.samples ?? props.app.samples)),
});

const renderComponent = createComponentRenderer(McpServerAppPage, {
	global: { stubs: { McpServerAppPreview: PreviewStub } },
});

async function render(props: Record<string, unknown> = {}) {
	const result = renderComponent({
		props: {
			projectId: PROJECT_ID,
			serverId: SERVER_ID,
			appId: app.id,
			serverName: server.name,
			canUpdate: true,
			assistantAvailable: true,
			artifactMode: false,
			refreshKey: 0,
			...props,
		},
	});
	await waitFor(() => expect(api.getMcpServer).toHaveBeenCalled());
	return result;
}

const sample = (tool: string) => screen.getByRole('textbox', { name: `Sample data for ${tool}` });

async function editSample(tool: string, text: string) {
	await userEvent.clear(sample(tool));
	await userEvent.click(sample(tool));
	await userEvent.paste(text);
}

describe('McpServerAppPage', () => {
	beforeEach(() => {
		api.getMcpServer.mockResolvedValue(server);
		api.updateMcpServer.mockImplementation(async (_ctx, _project, _server, body) => ({
			...server,
			...body,
			draftVersionId: 'draft-2',
		}));
	});

	afterEach(() => vi.clearAllMocks());

	it('shows how the app looks, with the tool that opens it, and no source or tool settings', async () => {
		await render();
		expect(await screen.findByTestId('mcp-server-app-name')).toHaveTextContent('Sales report');
		expect(screen.getByText('Opens when an AI client calls get_report')).toBeVisible();
		expect(screen.getByTestId('preview')).toHaveTextContent('"month":"May"');
		// Only the tools of the app have sample data.
		expect(sample('get_report')).toBeVisible();
		expect(sample('refresh')).toBeVisible();
		expect(screen.queryByRole('textbox', { name: /send_mail/ })).not.toBeInTheDocument();
		// The Assistant changes the app. The page has no editor for its code or its tools.
		expect(screen.queryByDisplayValue(app.html)).not.toBeInTheDocument();
		expect(screen.queryByRole('tab')).not.toBeInTheDocument();
	});

	it('shows edited sample data in the preview before the save', async () => {
		await render();
		await screen.findByTestId('mcp-server-app-name');
		await editSample('get_report', '{"data":[{"month":"June","total":9}]}');
		expect(screen.getByTestId('preview')).toHaveTextContent('"month":"June"');
		expect(api.updateMcpServer).not.toHaveBeenCalled();
	});

	it('saves sample data against the open draft, with the other apps of the server', async () => {
		const { emitted } = await render();
		await screen.findByTestId('mcp-server-app-name');
		await editSample('refresh', '{"data":[{"month":"June"}]}');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));

		const samples = { ...app.samples, refresh: { data: [{ month: 'June' }] } };
		expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
			draftVersionId: 'draft-1',
			apps: [{ ...app, samples }, other],
		});
		await waitFor(() => expect(emitted('server-updated')).toHaveLength(1));
		expect(toast.showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', title: 'Sample data saved' }),
		);
		// The next save uses the draft of the answer.
		await editSample('refresh', '{"data":[]}');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(api.updateMcpServer).toHaveBeenLastCalledWith(
			expect.anything(),
			PROJECT_ID,
			SERVER_ID,
			expect.objectContaining({ draftVersionId: 'draft-2' }),
		);
	});

	it('keeps the edits of the user when the server changed in the meantime', async () => {
		api.updateMcpServer.mockRejectedValueOnce(
			new ResponseError('Conflict', { httpStatusCode: 409 }),
		);
		await render();
		await screen.findByTestId('mcp-server-app-name');
		await editSample('refresh', '{"data":[1]}');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'The server changed. Check your edits and try again.',
			),
		);
		// The page reads the new draft for the next save.
		await waitFor(() => expect(api.getMcpServer).toHaveBeenCalledTimes(2));
		expect(sample('refresh')).toHaveValue('{"data":[1]}');
	});

	it('removes the app after a confirmation, keeps the other apps, and goes back', async () => {
		const { emitted } = await render();
		await screen.findByTestId('mcp-server-app-name');
		await userEvent.click(screen.getByRole('button', { name: 'App actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove app' }));
		const confirm = await screen.findByRole('dialog', { name: 'Remove Sales report?' });
		expect(confirm).toHaveTextContent('The tools of the app stay on the server');
		expect(api.updateMcpServer).not.toHaveBeenCalled();

		await userEvent.click(within(confirm).getByRole('button', { name: 'Remove app' }));
		expect(api.updateMcpServer).toHaveBeenCalledWith(expect.anything(), PROJECT_ID, SERVER_ID, {
			draftVersionId: 'draft-1',
			apps: [other],
		});
		await waitFor(() => expect(emitted('back')).toHaveLength(1));
	});

	it('hands the app to the Assistant, and goes back to the server', async () => {
		const { emitted } = await render();
		await userEvent.click(await screen.findByRole('button', { name: 'Edit with Assistant' }));
		expect(emitted('edit-with-assistant')).toEqual([[app]]);
		await userEvent.click(screen.getByRole('button', { name: 'Back to Sales tools' }));
		expect(emitted('back')).toHaveLength(1);
	});

	it('shows the app again after a change by the Assistant', async () => {
		const { rerender } = await render({ artifactMode: true, assistantAvailable: false });
		await screen.findByTestId('mcp-server-app-name');
		expect(screen.getByTestId('mcp-server-app-assistant-hint')).toBeVisible();
		expect(screen.queryByRole('button', { name: 'Edit with Assistant' })).not.toBeInTheDocument();

		const changed = { ...app, name: 'Sales by month', samples: { get_report: { data: [] } } };
		api.getMcpServer.mockResolvedValue({ ...server, apps: [changed, other] });
		await rerender({ refreshKey: 1 });
		await waitFor(() =>
			expect(screen.getByTestId('mcp-server-app-name')).toHaveTextContent('Sales by month'),
		);
		expect(screen.getByTestId('preview')).toHaveTextContent('{"get_report":{"data":[]}}');
	});

	it('lets a person without update access look at the app only', async () => {
		await render({ canUpdate: false, assistantAvailable: false });
		await screen.findByTestId('mcp-server-app-name');
		expect(sample('get_report')).toHaveAttribute('readonly');
		expect(screen.queryByTestId('mcp-server-app-menu')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Edit with Assistant' })).not.toBeInTheDocument();
	});

	it('says that the app is not on the server, with a way back', async () => {
		const { emitted } = await render({ appId: 'gone' });
		expect(await screen.findByTestId('mcp-server-app-not-found')).toHaveTextContent(
			'App not found',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Back to server' }));
		expect(emitted('back')).toHaveLength(1);
	});
});
