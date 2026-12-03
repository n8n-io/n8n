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
	description: '',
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
		status: 'success',
		durationMs: 250,
		executionId: 'exec-123',
		errorMessage: null,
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
	it('renders tool call rows with tool, person, client, status, duration, and View execution link', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(
			makeResponse([
				makeCall({
					id: 2,
					toolName: 'get_pipeline',
					targetId: 'wf-1',
					executionId: 'exec-123',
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

		const firstRow = within(rows[1]);
		expect(firstRow.getByText('get_pipeline')).toBeInTheDocument();
		expect(firstRow.getByText('Maya Fischer')).toBeInTheDocument();
		expect(firstRow.getByText('maya@acme.com')).toBeInTheDocument();
		expect(firstRow.getByText('Claude Code')).toBeInTheDocument();
		expect(firstRow.getByText('Succeeded')).toBeInTheDocument();
		const link = firstRow.getByTestId('mcp-server-log-view-execution');
		expect(link).toHaveAttribute('href', '/workflow/wf-1/executions/exec-123');

		const secondRow = within(rows[2]);
		expect(secondRow.getByText('deleted_tool')).toBeInTheDocument();
		expect(secondRow.getByText('Unknown person')).toBeInTheDocument();
		expect(secondRow.getByText('Cursor')).toBeInTheDocument();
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

	it('reloads when clicking the refresh button', async () => {
		api.listMcpServerToolCalls.mockResolvedValue(makeResponse([makeCall()]));

		renderComponent({ props: { server } });
		await screen.findByTestId('mcp-server-logs-table');

		await userEvent.click(screen.getByTestId('mcp-server-logs-refresh'));

		await waitFor(() => expect(api.listMcpServerToolCalls).toHaveBeenCalledTimes(2));
	});
});
