import type {
	McpServerResponse,
	McpServerToolCallResponse,
	McpServerToolCallsResponse,
} from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';

import McpServerLogsTab from './McpServerLogsTab.vue';

const api = vi.hoisted(() => ({
	listMcpServerToolCalls: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({
		resolve: (location: { params?: { workflowId?: string; executionId?: string } }) => ({
			href: `/workflow/${location.params?.workflowId}/executions/${location.params?.executionId}`,
		}),
	}),
}));

const server: McpServerResponse = {
	id: '0190a8d6-4a2e-7000-8000-000000000001',
	projectId: 'project-1',
	project: { name: 'Support', type: 'team' },
	name: 'Support desk',
	slug: 'support-desk',
	publishedSlug: null,
	description: '',
	draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
	publishState: {
		status: 'unpublished',
		hasPendingChanges: true,
		publishedVersionNumber: null,
		draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
	},
	createdAt: '2026-11-24T10:00:00.000Z',
	updatedAt: '2026-11-24T10:00:00.000Z',
};

const MAYA = {
	userId: '0190a8d6-4a2e-7000-8000-0000000000a1',
	firstName: 'Maya',
	lastName: 'Fischer',
	email: 'maya@acme.com',
};

function makeCall(overrides: Partial<McpServerToolCallResponse> = {}): McpServerToolCallResponse {
	return {
		id: 1,
		toolId: '0190a8d6-4a2e-7000-8000-0000000000b1',
		toolName: 'get_pipeline',
		toolKind: 'workflow',
		targetId: 'wf-1',
		caller: MAYA,
		clientName: 'Claude Code',
		versionNumber: null,
		isPreview: false,
		status: 'success',
		durationMs: 250,
		executionId: 'exec-123',
		errorMessage: null,
		appEvent: null,
		startedAt: '2026-11-24T10:00:00.000Z',
		...overrides,
	};
}

function makeResponse(
	items: McpServerToolCallResponse[],
	overrides: Partial<McpServerToolCallsResponse> = {},
): McpServerToolCallsResponse {
	return {
		items,
		total: items.length,
		filters: {
			tools: ['create_ticket', 'get_pipeline'],
			callers: [MAYA],
		},
		...overrides,
	};
}

const renderComponent = createComponentRenderer(McpServerLogsTab);

beforeEach(() => {
	vi.clearAllMocks();
});

describe('McpServerLogsTab', () => {
	it('shows the published version for each call and a dash for older calls', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([
				makeCall({
					id: 2,
					toolName: 'get_pipeline',
					targetId: 'wf-1',
					executionId: 'exec-123',
					versionNumber: 3,
					status: 'success',
					durationMs: 250,
				}),
				makeCall({
					id: 1,
					toolName: 'deleted_tool',
					caller: null,
					clientName: 'Cursor',
					status: 'error',
					durationMs: 1200,
					executionId: null,
					errorMessage: 'The workflow of this tool no longer exists.',
				}),
			]),
		);

		renderComponent({ props: { server } });

		const table = await screen.findByTestId('mcp-server-logs-table');
		const rows = within(table).getAllByRole('row');
		// Header row + 2 data rows
		expect(rows).toHaveLength(3);
		expect(within(rows[0]).getAllByRole('columnheader')[3]).toHaveTextContent('Version');

		const firstRow = within(rows[1]);
		expect(firstRow.getByText('get_pipeline')).toBeInTheDocument();
		expect(firstRow.getByText('Maya Fischer')).toBeInTheDocument();
		expect(firstRow.getByText('maya@acme.com')).toBeInTheDocument();
		expect(firstRow.getByText('Claude Code')).toBeInTheDocument();
		expect(firstRow.getByText('v3')).toBeInTheDocument();
		expect(firstRow.getByText('Succeeded')).toBeInTheDocument();
		const link = firstRow.getByTestId('mcp-server-log-view-execution');
		expect(link).toHaveAttribute('href', '/workflow/wf-1/executions/exec-123');

		const secondRow = within(rows[2]);
		expect(secondRow.getByText('deleted_tool')).toBeInTheDocument();
		expect(secondRow.getByText('Unknown person')).toBeInTheDocument();
		expect(secondRow.getByText('Cursor')).toBeInTheDocument();
		expect(secondRow.getByText('-')).toBeInTheDocument();
		expect(secondRow.getByText('Error')).toBeInTheDocument();
		expect(secondRow.queryByTestId('mcp-server-log-view-execution')).not.toBeInTheDocument();
	});

	it('shows the empty state when no tool calls exist', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([], { filters: { tools: [], callers: [] } }),
		);

		renderComponent({ props: { server } });

		expect(await screen.findByTestId('mcp-server-logs-empty')).toHaveTextContent(
			'No tool calls yet',
		);
	});

	it('offers a retry when loading fails', async () => {
		api.listMcpServerToolCalls.mockRejectedValueOnce(new Error('Network down'));

		renderComponent({ props: { server } });

		const errorState = await screen.findByTestId('mcp-server-logs-load-error');
		expect(errorState).toHaveTextContent('Could not load the tool call log');
		expect(toast.showError).toHaveBeenCalled();

		api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([makeCall()]));
		await userEvent.click(within(errorState).getByRole('button', { name: 'Try again' }));

		expect(await screen.findByTestId('mcp-server-logs-table')).toBeInTheDocument();
	});

	it('sorts when clicking a sortable column header', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByRole('button', { name: 'Run time' }));

		await waitFor(() =>
			expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				expect.objectContaining({ sortBy: 'durationMs', sortDirection: 'desc', offset: 0 }),
			),
		);
	});

	it('requests published, test, or all calls when the version filter changes', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall({ versionNumber: 3 })]));
		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		const versions = within(screen.getByRole('radiogroup', { name: 'Version' }));
		const all = versions.getByRole('radio', { name: 'All' });
		expect(all).toBeChecked();

		await userEvent.click(versions.getByRole('radio', { name: 'Published' }));
		expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
			expect.anything(),
			server.projectId,
			server.id,
			expect.objectContaining({ target: 'published' }),
		);

		api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([]));
		await userEvent.click(versions.getByRole('radio', { name: 'Test' }));
		expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
			expect.anything(),
			server.projectId,
			server.id,
			expect.objectContaining({ target: 'preview' }),
		);
		expect(await screen.findByText('No tool calls match your filters')).toBeInTheDocument();

		await userEvent.click(all);
		expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
			expect.anything(),
			server.projectId,
			server.id,
			expect.objectContaining({ target: undefined }),
		);
		expect(await screen.findByText('v3')).toBeInTheDocument();
	});

	it('filters by date range, shows active filter count, and resets filters from the empty state', async () => {
		api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		const startInput = await screen.findByTestId('mcp-server-logs-filter-start-date');

		api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([]));
		await fireEvent.update(startInput, '2026-11-25T10:00');

		await waitFor(() =>
			expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				expect.objectContaining({
					startedAfter: new Date('2026-11-25T10:00').toISOString(),
					offset: 0,
				}),
			),
		);
		expect(screen.getByTestId('mcp-server-logs-filter-badge')).toHaveTextContent('1');
		const emptyFiltered = await screen.findByTestId('mcp-server-logs-empty-filtered');
		expect(emptyFiltered).toHaveTextContent('No tool calls match your filters');

		api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([makeCall()]));
		await userEvent.click(within(emptyFiltered).getByRole('button', { name: 'Reset filters' }));

		await waitFor(() =>
			expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				expect.objectContaining({ startedAfter: undefined }),
			),
		);
		expect(await screen.findByTestId('mcp-server-logs-table')).toBeInTheDocument();
	});

	it('toggles an already-descending column header to ascending on the first click', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		// Initial sort is `startedAt: desc`. Clicking `Started` switches directly to `asc`.
		const startedButton = screen.getByRole('button', { name: 'Started' });
		expect(startedButton.closest('th')).toHaveAttribute('aria-sort', 'descending');
		await userEvent.click(startedButton);

		await waitFor(() =>
			expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				expect.objectContaining({ sortBy: 'startedAt', sortDirection: 'asc', offset: 0 }),
			),
		);
		expect(startedButton.closest('th')).toHaveAttribute('aria-sort', 'ascending');
	});

	it('excludes Version from the popover count and reset', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		const published = screen.getByRole('radio', { name: 'Published' });
		await userEvent.click(published);
		expect(screen.queryByTestId('mcp-server-logs-filter-badge')).not.toBeInTheDocument();

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		const startInput = await screen.findByTestId('mcp-server-logs-filter-start-date');
		await fireEvent.update(startInput, '2026-11-25T10:00');
		expect(screen.getByTestId('mcp-server-logs-filter-badge')).toHaveTextContent('1');

		const resetButton = await screen.findByTestId('mcp-server-logs-filter-reset');
		expect(resetButton.tagName).toBe('BUTTON');

		await userEvent.click(resetButton);
		expect(published).toBeChecked();
		expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
			expect.anything(),
			server.projectId,
			server.id,
			expect.objectContaining({ target: 'published', startedAfter: undefined }),
		);
	});

	it('sets startedBefore to the end of the selected minute for endDate', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		const endInput = await screen.findByTestId('mcp-server-logs-filter-end-date');

		await fireEvent.update(endInput, '2026-11-25T10:30');

		const expectedEnd = new Date('2026-11-25T10:30');
		expectedEnd.setSeconds(59, 999);
		await waitFor(() =>
			expect(api.listMcpServerToolCalls).toHaveBeenLastCalledWith(
				expect.anything(),
				server.projectId,
				server.id,
				expect.objectContaining({
					startedBefore: expectedEnd.toISOString(),
					offset: 0,
				}),
			),
		);
	});

	it('keeps filters and loaded rows when the server prop updates without changing its id', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		const { rerender } = renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByTestId('mcp-server-logs-filter-trigger'));
		const startInput = await screen.findByTestId('mcp-server-logs-filter-start-date');
		await fireEvent.update(startInput, '2026-11-25T10:00');
		await waitFor(() => expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2));

		await rerender({ server: { ...server, name: 'Renamed desk' } });

		expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2);
		expect(screen.getByTestId('mcp-server-logs-filter-badge')).toHaveTextContent('1');
		expect(screen.getByTestId('mcp-server-logs-table')).toBeInTheDocument();
	});

	it('does not overlap silent auto-refresh requests while a previous poll is still pending', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([makeCall()]));

			renderComponent({ props: { server } });
			await screen.findByTestId('mcp-server-logs-table');

			let resolvePoll!: (value: McpServerToolCallsResponse) => void;
			api.listMcpServerToolCalls.mockImplementationOnce(
				async () =>
					await new Promise<McpServerToolCallsResponse>((resolve) => {
						resolvePoll = resolve;
					}),
			);

			await fireEvent.click(screen.getByTestId('mcp-server-logs-auto-refresh'));

			// First interval starts one silent poll.
			await vi.advanceTimersByTimeAsync(4000);
			expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2);

			// Subsequent ticks skip while that poll is still in flight.
			await vi.advanceTimersByTimeAsync(8000);
			expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2);

			// Once the in-flight poll settles, the next tick starts a new poll.
			resolvePoll(makeResponse([makeCall()]));
			await Promise.resolve();
			api.listMcpServerToolCalls.mockResolvedValueOnce(makeResponse([makeCall()]));
			await vi.advanceTimersByTimeAsync(4000);
			expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it('reloads when clicking the refresh button', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByTestId('mcp-server-logs-refresh'));

		await waitFor(() => expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2));
	});

	it('shows the full tool name in a tooltip when hovering the tool cell', async () => {
		const longToolName = 'get_customer_pipeline_summary_by_owner_and_region';
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([makeCall({ toolName: longToolName })]),
		);

		renderComponent({ props: { server } });
		const toolCell = await screen.findByTestId('mcp-server-log-tool');
		await userEvent.hover(toolCell);

		expect(await screen.findByTestId('tooltip-content')).toHaveTextContent(longToolName);
	});

	it('marks a failed test call and shows its error message as text, not as HTML', async () => {
		const errorMessage = 'Order failed. <a href="https://example.com">Open</a> <b>bold</b>';
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([
				makeCall({ isPreview: true, status: 'error', executionId: null, errorMessage }),
			]),
		);

		renderComponent({ props: { server } });
		const table = await screen.findByTestId('mcp-server-logs-table');
		expect(within(table).getByText('Test')).toBeInTheDocument();
		await userEvent.hover(within(table).getByText('Error'));

		const tooltip = await screen.findByTestId('tooltip-content');
		expect(within(tooltip).getByTestId('mcp-server-log-error-message')).toHaveTextContent(
			errorMessage,
		);
		expect(tooltip.querySelector('a, b')).toBeNull();
	});

	it('shows a call whose run outlived the wait as Unfinished', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([
				makeCall({ status: 'unfinished', errorMessage: 'The workflow is still running.' }),
			]),
		);

		renderComponent({ props: { server } });

		expect(await screen.findByTestId('mcp-server-log-status')).toHaveTextContent('Unfinished');
		expect(screen.getByTestId('mcp-server-log-view-execution')).toBeInTheDocument();
	});
});
