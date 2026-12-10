import type { McpServerShareDetail, McpServerSharePublic } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { useRoute } from 'vue-router';

import McpServerShareView from './McpServerShareView.vue';

const api = vi.hoisted(() => ({
	getMcpServerShare: vi.fn(),
	getMcpServerPublicShare: vi.fn(),
	trackMcpServerPublicShareClick: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const route = vi.hoisted(() => ({
	params: { slug: 'sales-tools' },
}));

const usersStore = vi.hoisted(() => ({ currentUser: null as { id: string } | null }));
vi.mock('@n8n/stores/users.store', () => ({ useUsersStore: () => usersStore }));

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const copy = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy }) }));

// A reactive route, so the page sees a change of the slug.
vi.mock('vue-router', async (importOriginal) => {
	const { reactive } = await import('vue');
	const live = reactive(route);
	return {
		...(await importOriginal()),
		useRoute: () => live,
	};
});

const SERVER_URL = 'https://acme.n8n.cloud/mcp-servers/sales-tools';

const publicShare: McpServerSharePublic = {
	id: '0190a8d6-4a2e-7000-8000-000000000001',
	slug: 'sales-tools',
	name: 'Sales tools',
	serverUrl: SERVER_URL,
	projectName: 'Marketing',
	projectType: 'team',
	canConnect: false,
};

const detailShare: McpServerShareDetail = {
	...publicShare,
	canConnect: true,
	description: 'Pipeline numbers for the sales team.',
	tools: [{ toolName: 'get_pipeline_summary', description: 'Sums up the pipeline.' }],
};

const renderComponent = createComponentRenderer(McpServerShareView);

async function renderPage() {
	renderComponent();
	await screen.findByTestId('mcp-share-name');
}

beforeEach(() => {
	route.params.slug = 'sales-tools';
	usersStore.currentUser = null;
	api.getMcpServerShare.mockReset();
	api.getMcpServerPublicShare.mockReset();
	api.trackMcpServerPublicShareClick.mockReset().mockResolvedValue(undefined);
	track.mockReset();
});

describe('McpServerShareView', () => {
	describe('for a person who is not signed in', () => {
		beforeEach(() => {
			api.getMcpServerPublicShare.mockResolvedValue(publicShare);
		});

		it('shows the name, the host, the URL, who can connect, and the client setup, but no tools', async () => {
			await renderPage();

			expect(api.getMcpServerPublicShare).toHaveBeenCalledWith(expect.anything(), 'sales-tools');
			expect(api.getMcpServerShare).not.toHaveBeenCalled();
			expect(screen.getByTestId('mcp-share-name')).toHaveTextContent(
				'Connect your AI client to Sales tools',
			);
			expect(screen.getByTestId('mcp-share-host')).toHaveTextContent('acme.n8n.cloud');
			expect(screen.getByTestId('mcp-share-host-lock')).toBeInTheDocument();
			expect(screen.getAllByDisplayValue(SERVER_URL)).toHaveLength(1);
			expect(screen.getByTestId('mcp-share-who')).toHaveTextContent(
				'An MCP server on n8n. Only members of the Marketing project can connect.',
			);
			expect(screen.getByTestId('mcp-share-who').querySelector('strong')).toHaveTextContent(
				'Marketing',
			);
			expect(screen.getByTestId('mcp-client-setup')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-share-tools')).not.toBeInTheDocument();
			expect(screen.queryByText('Pipeline numbers for the sales team.')).not.toBeInTheDocument();
		});

		it('shows no lock next to the host when the server URL is not HTTPS', async () => {
			api.getMcpServerPublicShare.mockResolvedValue({
				...publicShare,
				serverUrl: 'http://n8n.internal:5678/mcp-servers/sales-tools',
			});

			await renderPage();

			expect(screen.getByTestId('mcp-share-host')).toHaveTextContent('n8n.internal:5678');
			expect(screen.queryByTestId('mcp-share-host-lock')).not.toBeInTheDocument();
		});

		it('shows no sign-in prompt for the tools', async () => {
			await renderPage();

			expect(screen.queryByRole('link', { name: /sign in/i })).not.toBeInTheDocument();
			expect(screen.queryByRole('button', { name: /sign in/i })).not.toBeInTheDocument();
		});
	});

	describe('for a signed-in person', () => {
		beforeEach(() => {
			usersStore.currentUser = { id: 'user-1' };
		});

		it('shows the description and the tools when the person can connect', async () => {
			api.getMcpServerShare.mockResolvedValue(detailShare);

			await renderPage();

			expect(api.getMcpServerPublicShare).not.toHaveBeenCalled();
			expect(screen.getByText('Pipeline numbers for the sales team.')).toBeInTheDocument();
			expect(screen.getByTestId('mcp-share-tools')).toHaveTextContent('get_pipeline_summary');
		});

		it('groups the tools of each connector under its title, after the tools of the server', async () => {
			api.getMcpServerShare.mockResolvedValue({
				...detailShare,
				tools: [
					...detailShare.tools,
					{
						toolName: 'notion_search',
						description: 'Search pages.',
						connector: 'notion',
						connectorTitle: 'Team wiki',
					},
					{ toolName: 'linear_list_issues', description: 'List issues.', connector: 'linear' },
				],
			});

			await renderPage();

			expect(screen.getByTestId('mcp-share-tools-server')).toHaveTextContent(
				'get_pipeline_summary',
			);
			expect(screen.getByTestId('mcp-share-tools-notion')).toHaveTextContent(
				/^Team wiki\s*· notion_\s*notion_search/,
			);
			expect(screen.getByTestId('mcp-share-tools-linear')).toHaveTextContent(
				/^linear\s*linear_list_issues/,
			);
		});

		it('shows the public page with no tools when the person cannot connect', async () => {
			api.getMcpServerShare.mockResolvedValue(publicShare);

			await renderPage();

			expect(screen.getByTestId('mcp-share-who')).toBeInTheDocument();
			expect(screen.queryByTestId('mcp-share-tools')).not.toBeInTheDocument();
		});
	});

	it('names the owner of a personal project', async () => {
		api.getMcpServerPublicShare.mockResolvedValue({
			...publicShare,
			projectType: 'personal',
			projectName: 'Maya Lind',
		});

		await renderPage();

		expect(screen.getByTestId('mcp-share-who')).toHaveTextContent('Only Maya Lind can connect.');
	});

	it('names no one when the owner of a personal project has no name', async () => {
		api.getMcpServerPublicShare.mockResolvedValue({
			...publicShare,
			projectType: 'personal',
			projectName: null,
		});

		await renderPage();

		const who = screen.getByTestId('mcp-share-who');
		expect(who).toHaveTextContent('Only the owner of this personal project can connect.');
		expect(who.querySelector('strong')).toBeNull();
	});

	it('loads the other server when the slug changes on the same page', async () => {
		api.getMcpServerPublicShare.mockResolvedValueOnce(publicShare).mockResolvedValueOnce({
			...publicShare,
			id: '0190a8d6-4a2e-7000-8000-000000000002',
			slug: 'support-tools',
			name: 'Support tools',
			serverUrl: 'https://acme.n8n.cloud/mcp-servers/support-tools',
		});
		await renderPage();

		useRoute().params.slug = 'support-tools';

		await waitFor(() =>
			expect(screen.getByTestId('mcp-share-name')).toHaveTextContent('Support tools'),
		);
		expect(api.getMcpServerPublicShare).toHaveBeenLastCalledWith(
			expect.anything(),
			'support-tools',
		);
	});

	it('shows "not found" for an unknown server', async () => {
		api.getMcpServerPublicShare.mockRejectedValue(
			new ResponseError('Not found', { httpStatusCode: 404 }),
		);

		renderComponent();

		expect(await screen.findByTestId('mcp-share-not-found')).toBeInTheDocument();
	});

	it('shows "not found" and sends no request for a slug that is not a server slug', async () => {
		route.params.slug = '../../some-route';

		renderComponent();

		expect(await screen.findByTestId('mcp-share-not-found')).toBeInTheDocument();
		expect(api.getMcpServerPublicShare).not.toHaveBeenCalled();
		expect(api.getMcpServerShare).not.toHaveBeenCalled();
	});

	describe('client setup', () => {
		it('posts signed-out share page clicks to the public click endpoint instead of editor telemetry', async () => {
			api.getMcpServerPublicShare.mockResolvedValue(publicShare);
			const user = userEvent.setup();
			await renderPage();

			await user.click(
				within(screen.getByTestId('mcp-client-setup-steps')).getByTestId(
					'mcp-server-copy-field-button',
				),
			);

			expect(api.trackMcpServerPublicShareClick).toHaveBeenCalledWith(
				expect.anything(),
				publicShare.slug,
				{
					client: 'claude-ai',
					method: 'copy_url',
				},
			);
			expect(track).not.toHaveBeenCalled();
		});

		it('records signed-in share page clicks with editor telemetry and does not call the public click endpoint', async () => {
			usersStore.currentUser = { id: 'user-1' };
			api.getMcpServerShare.mockResolvedValue(detailShare);
			const user = userEvent.setup();
			await renderPage();

			await user.click(
				within(screen.getByTestId('mcp-client-setup-steps')).getByTestId(
					'mcp-server-copy-field-button',
				),
			);

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE,
				{
					server_id: detailShare.id,
					client: 'claude-ai',
					method: 'copy_url',
					signed_in: true,
				},
			);
			expect(api.trackMcpServerPublicShareClick).not.toHaveBeenCalled();
		});
	});
});
