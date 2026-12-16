import type {
	McpServerEventOccurrenceResponse,
	McpServerEventSubscriptionResponse,
	McpServerResponse,
} from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';

import McpServerEventsTab from './McpServerEventsTab.vue';

const api = vi.hoisted(() => ({
	listMcpServerEvents: vi.fn(),
	listMcpServerEventOccurrences: vi.fn(),
	listMcpServerEventSubscriptions: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const copy = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useClipboard', async () => {
	const { ref } = await import('vue');
	return { useClipboard: () => ({ copy, copied: ref(false) }) };
});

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

const OMAR = {
	userId: '0190a8d6-4a2e-7000-8000-0000000000a2',
	firstName: 'Omar',
	lastName: 'Haddad',
	email: 'omar@acme.com',
};

function subscription(
	overrides: Partial<McpServerEventSubscriptionResponse> = {},
): McpServerEventSubscriptionResponse {
	return {
		id: 'sub-1',
		eventName: 'incident.opened',
		arguments: { severity: 'critical' },
		mode: 'push',
		person: MAYA,
		clientName: 'Claude Code',
		since: '2026-12-16T09:00:00.000Z',
		lastActivityAt: '2026-12-16T10:00:00.000Z',
		deliveredCount: 3,
		...overrides,
	};
}

function occurrence(
	overrides: Partial<McpServerEventOccurrenceResponse> = {},
): McpServerEventOccurrenceResponse {
	return {
		id: 1,
		eventTypeId: '0190a8d6-4a2e-7000-8000-0000000000e1',
		name: 'incident.opened',
		eventId: 'evt_1',
		data: { severity: 'critical', title: 'Checkout is down' },
		recipients: null,
		source: 'workflow',
		workflowId: 'wf-1',
		workflowName: 'Incident intake',
		executionId: '1042',
		deliveryCount: 2,
		createdAt: '2026-12-16T10:00:00.000Z',
		...overrides,
	};
}

const renderComponent = createComponentRenderer(McpServerEventsTab, { props: { server } });

beforeEach(() => {
	vi.clearAllMocks();
	api.listMcpServerEvents.mockResolvedValue([{ name: 'incident.opened' }]);
	api.listMcpServerEventSubscriptions.mockResolvedValue([]);
	api.listMcpServerEventOccurrences.mockResolvedValue({ items: [], total: 0 });
});

describe('McpServerEventsTab', () => {
	describe('live subscriptions', () => {
		it('tells that no client is subscribed', async () => {
			renderComponent();

			const empty = await screen.findByTestId('mcp-server-event-subscriptions-empty');
			expect(empty).toHaveTextContent('No client is subscribed right now.');
		});

		it('shows the person, the client, the event, the arguments, the mode, and the delivered count', async () => {
			api.listMcpServerEventSubscriptions.mockResolvedValue([
				subscription({ clientName: 'Claude Code (acme-ops)' }),
				subscription({ id: 'sub-2', mode: 'poll', arguments: {}, person: null }),
			]);
			renderComponent();

			const table = await screen.findByTestId('mcp-server-event-subscriptions-table');
			const [streaming, polling] = within(table).getAllByRole('row').slice(1);

			expect(streaming).toHaveTextContent('Maya Fischer');
			expect(streaming).toHaveTextContent('maya@acme.com');
			expect(
				within(streaming).getByTestId('mcp-server-event-subscription-client'),
			).toHaveTextContent('Claude Code (acme-ops)');
			expect(streaming).toHaveTextContent('incident.opened');
			expect(
				within(streaming).getByTestId('mcp-server-event-subscription-argument'),
			).toHaveTextContent('severity = critical');
			expect(within(streaming).getByTestId('mcp-server-event-subscription-mode')).toHaveTextContent(
				'Streaming',
			);
			expect(
				within(streaming).getByTestId('mcp-server-event-subscription-delivered'),
			).toHaveTextContent('3');

			expect(polling).toHaveTextContent('Unknown person');
			expect(within(polling).getByTestId('mcp-server-event-subscription-mode')).toHaveTextContent(
				'Polling',
			);
			expect(
				within(polling).queryByTestId('mcp-server-event-subscription-argument'),
			).not.toBeInTheDocument();
			expect(screen.getByTestId('mcp-server-event-subscriptions-count')).toHaveTextContent('2');
		});
	});

	describe('event log', () => {
		it('shows the empty state when no event occurred', async () => {
			renderComponent();

			expect(await screen.findByTestId('mcp-server-event-log-empty')).toHaveTextContent(
				'No events yet',
			);
		});

		it('offers a retry when the log does not load', async () => {
			api.listMcpServerEventOccurrences.mockRejectedValueOnce(new Error('Not available'));
			renderComponent();

			const error = await screen.findByTestId('mcp-server-event-log-load-error');
			api.listMcpServerEventOccurrences.mockResolvedValue({ items: [occurrence()], total: 1 });
			await userEvent.click(within(error).getByRole('button'));

			expect(await screen.findByTestId('mcp-server-event-log-row')).toBeInTheDocument();
		});

		it('shows the source and the recipients of each occurrence', async () => {
			api.listMcpServerEventOccurrences.mockResolvedValue({
				items: [
					occurrence(),
					occurrence({ id: 2, source: 'builtin', workflowId: null, executionId: null }),
					occurrence({
						id: 3,
						source: 'test',
						workflowId: null,
						executionId: null,
						recipients: [MAYA, OMAR],
						deliveryCount: 0,
					}),
				],
				total: 3,
			});
			renderComponent();

			const [fromWorkflow, builtin, test] = await screen.findAllByTestId(
				'mcp-server-event-log-row',
			);

			expect(within(fromWorkflow).getByTestId('mcp-server-event-log-name')).toHaveTextContent(
				'incident.opened',
			);
			const link = within(fromWorkflow).getByTestId('mcp-server-event-log-execution');
			expect(link).toHaveTextContent('Incident intake');
			expect(link).toHaveAttribute('href', '/workflow/wf-1/executions/1042');
			expect(within(fromWorkflow).getByTestId('mcp-server-event-log-recipients')).toHaveTextContent(
				'Everyone',
			);
			expect(within(fromWorkflow).getByTestId('mcp-server-event-log-deliveries')).toHaveTextContent(
				'2',
			);

			expect(within(builtin).getByTestId('mcp-server-event-log-source')).toHaveTextContent('n8n');
			expect(
				within(builtin).queryByTestId('mcp-server-event-log-execution'),
			).not.toBeInTheDocument();
			expect(within(test).getByTestId('mcp-server-event-log-source')).toHaveTextContent('Test');
			expect(within(test).getByTestId('mcp-server-event-log-recipients')).toHaveTextContent(
				'Maya Fischer +1',
			);
			expect(screen.getByTestId('mcp-server-event-log-count')).toHaveTextContent('3');
		});

		it('links a built-in event that has an execution to it, with "n8n" before the workflow name', async () => {
			api.listMcpServerEventOccurrences.mockResolvedValue({
				items: [occurrence({ name: 'workflow.failed', source: 'builtin' })],
				total: 1,
			});
			renderComponent();

			const link = await screen.findByTestId('mcp-server-event-log-execution');
			expect(link).toHaveTextContent('n8n · Incident intake');
			expect(link).toHaveAttribute('href', '/workflow/wf-1/executions/1042');
			expect(link).toHaveAccessibleName('View execution: n8n · Incident intake');
		});

		it('makes the URLs in the full data links that open in a new tab, and not in the preview', async () => {
			const data = {
				approveUrl: 'https://acme.n8n.cloud/form-waiting/1042?signature=abc',
				note: 'See https://acme.com for more',
				script: 'javascript:alert(1)',
			};
			api.listMcpServerEventOccurrences.mockResolvedValue({
				items: [occurrence({ name: 'approval.requested', data })],
				total: 1,
			});
			renderComponent();

			const toggle = await screen.findByTestId('mcp-server-event-log-toggle');
			expect(within(toggle).queryByRole('link')).not.toBeInTheDocument();
			await userEvent.click(toggle);

			const full = screen.getByTestId('mcp-server-event-log-data');
			const links = within(full).getAllByTestId('mcp-event-json-link');
			expect(links).toHaveLength(1);
			expect(links[0]).toHaveTextContent(data.approveUrl);
			expect(links[0]).toHaveAttribute('href', data.approveUrl);
			expect(links[0]).toHaveAttribute('target', '_blank');
			expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');
			// The links add no text: the block still reads as the JSON of the data.
			expect(full.querySelector('pre')?.textContent).toBe(JSON.stringify(data, null, 2));

			// A click on a link does not close the data.
			links[0].addEventListener('click', (event) => event.preventDefault());
			await userEvent.click(links[0]);
			expect(screen.getByTestId('mcp-server-event-log-data')).toBeInTheDocument();
		});

		it('shows the data on one line, and the full data after a click', async () => {
			api.listMcpServerEventOccurrences.mockResolvedValue({ items: [occurrence()], total: 1 });
			renderComponent();

			const toggle = await screen.findByTestId('mcp-server-event-log-toggle');
			expect(toggle).toHaveTextContent('{"severity":"critical","title":"Checkout is down"}');
			expect(toggle).toHaveAttribute('aria-expanded', 'false');
			expect(screen.queryByTestId('mcp-server-event-log-data')).not.toBeInTheDocument();

			await userEvent.click(toggle);

			expect(toggle).toHaveAttribute('aria-expanded', 'true');
			const data = screen.getByTestId('mcp-server-event-log-data');
			expect(data).toHaveTextContent('Event ID: evt_1');
			expect(data.querySelector('pre')?.textContent).toBe(
				JSON.stringify(occurrence().data, null, 2),
			);

			await userEvent.click(within(data).getByTestId('mcp-server-event-log-copy'));
			expect(copy).toHaveBeenCalledWith(JSON.stringify(occurrence().data, null, 2));
		});

		it('asks for the occurrences of one event when the builder filters by its name', async () => {
			api.listMcpServerEventOccurrences.mockResolvedValue({ items: [occurrence()], total: 1 });
			renderComponent();
			await screen.findByTestId('mcp-server-event-log-row');

			await userEvent.click(screen.getByTestId('mcp-server-event-log-filter'));
			await userEvent.click(await screen.findByRole('option', { name: 'incident.opened' }));

			await waitFor(() =>
				expect(api.listMcpServerEventOccurrences).toHaveBeenLastCalledWith(
					expect.anything(),
					server.projectId,
					server.id,
					expect.objectContaining({ name: 'incident.opened', offset: 0 }),
				),
			);
		});
	});
});
