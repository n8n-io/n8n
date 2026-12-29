import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';

import McpServerClientSetup from './McpServerClientSetup.vue';

const track = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const copy = vi.hoisted(() => vi.fn());
vi.mock('@n8n/composables/useClipboard', () => ({ useClipboard: () => ({ copy }) }));

const CONNECT_MODAL_CLICKED =
	TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_IN_CUSTOM_MCP_SERVER_CONNECT_MODAL;
const SHARE_PAGE_CLICKED =
	TELEMETRY_EVENT.CUSTOM_MCP_SERVERS.USER_CLICKED_CLIENT_ON_MCP_SERVER_SHARE_PAGE;
const SERVER_URL = 'https://acme.n8n.cloud/mcp-servers/sales-tools';
const server = {
	id: '0190a8d6-4a2e-7000-8000-000000000001',
	name: 'Sales tools',
	slug: 'sales-tools',
	serverUrl: SERVER_URL,
};

const renderComponent = createComponentRenderer(McpServerClientSetup);

function render(
	serverUrl = SERVER_URL,
	surface: 'connect_modal' | 'share_page' = 'connect_modal',
	signedIn = true,
) {
	return renderComponent({
		props: { server: { ...server, serverUrl }, surface, signedIn },
	});
}

async function selectClient(name: string) {
	await userEvent.click(screen.getByTestId('mcp-client-setup-picker-trigger'));
	await userEvent.click(await screen.findByText(name));
}

function expectTracked(client: string, method: string) {
	expect(track).toHaveBeenCalledWith(CONNECT_MODAL_CLICKED, {
		server_id: server.id,
		client,
		method,
	});
}

beforeEach(() => {
	track.mockReset();
});

afterEach(() => {
	Reflect.deleteProperty(document, 'execCommand');
});

describe('McpServerClientSetup', () => {
	it('shows the one-click deep link and ~/.n8n-werk/mcp.json config when selecting Werk', async () => {
		const user = userEvent.setup();
		render();
		await selectClient('Werk');

		expect(screen.getByTestId('mcp-client-setup-picker-trigger')).toHaveTextContent('Werk');
		const link = screen.getByTestId('mcp-client-setup-one-click');
		expect(link).toHaveAttribute(
			'href',
			'werk://mcp/install?name=sales-tools&url=https%3A%2F%2Facme.n8n.cloud%2Fmcp-servers%2Fsales-tools',
		);
		expect(link).not.toHaveAttribute('target');
		expect(screen.getByText(/~\/\.n8n-werk\/mcp\.json/)).toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-config')).toHaveTextContent(SERVER_URL);

		link.addEventListener('click', (event) => event.preventDefault());
		await user.click(link);
		expectTracked('n8n-werk', 'deep_link');
	});

	it('defaults to Claude.ai and shows its prefilled link, setup steps, and plan note', () => {
		render();

		expect(screen.getByTestId('mcp-client-setup-picker-trigger')).toHaveTextContent('Claude.ai');
		const link = screen.getByTestId('mcp-client-setup-one-click');
		const url = new URL(link.getAttribute('href')!);
		expect(url.origin + url.pathname).toBe('https://claude.ai/customize/connectors');
		expect(url.searchParams.get('connectorName')).toBe('Sales tools');
		expect(url.searchParams.get('connectorUrl')).toBe(SERVER_URL);
		expect(link).toHaveAttribute('target', '_blank');
		expect(screen.getByTestId('mcp-client-setup-steps')).toHaveTextContent('Add custom connector');
		expect(screen.getByDisplayValue(SERVER_URL)).toBeInTheDocument();
		expect(
			screen.getByText(
				'On Claude Team and Enterprise plans, ask an owner to add the server for the organization. Then connect to it with your own account.',
			),
		).toBeInTheDocument();
	});

	it('hides the Claude link when the server URL is not https', () => {
		render('http://localhost:5678/mcp-servers/sales-tools');

		expect(screen.queryByTestId('mcp-client-setup-one-click')).not.toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-steps')).toHaveTextContent('Add custom connector');
	});

	it('groups all clients by n8n, CLI, Web and IDE', async () => {
		render();

		await userEvent.click(screen.getByTestId('mcp-client-setup-picker-trigger'));

		const menu = await screen.findByRole('menu');
		for (const label of [
			'n8n',
			'Werk',
			'Nod',
			'CLI',
			'Web',
			'IDE',
			'Claude Code',
			'ChatGPT',
			'Mistral Vibe',
			'Antigravity',
			'Cursor',
			'Devin',
			'VS Code',
		]) {
			expect(within(menu).getByText(label)).toBeInTheDocument();
		}
	});

	it('gives Codex the install command, the config, and the sign-in command', async () => {
		render();
		await selectClient('Codex');

		expect(
			within(screen.getByTestId('mcp-client-setup-install')).getByDisplayValue(
				`codex mcp add sales-tools --url "${SERVER_URL}"`,
			),
		).toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-config')).toHaveTextContent(
			'[mcp_servers.sales-tools]',
		);
		expect(
			within(screen.getByTestId('mcp-client-setup-sign-in')).getByDisplayValue(
				'codex mcp login sales-tools',
			),
		).toBeInTheDocument();
	});

	it.each([
		['Claude Code', '/mcp'],
		['Gemini CLI', '/mcp auth sales-tools'],
	])('gives %s the sign-in command %s', async (name, command) => {
		render();
		await selectClient(name);

		expect(
			within(screen.getByTestId('mcp-client-setup-sign-in')).getByDisplayValue(command),
		).toBeInTheDocument();
	});

	it('records each copy of a CLI client with its method', async () => {
		const user = userEvent.setup();
		render();
		await selectClient('Codex');

		const copyIn = (testId: string) =>
			within(screen.getByTestId(testId)).getByTestId('mcp-server-copy-field-button');
		await user.click(copyIn('mcp-client-setup-install'));
		await user.click(copyIn('mcp-client-setup-sign-in'));

		expectTracked('codex', 'copy_command');
		expectTracked('codex', 'copy_sign_in_command');
	});

	it('gives Cursor its install link with the slug as the name, and records the click', async () => {
		render();
		await selectClient('Cursor');

		const link = screen.getByTestId('mcp-client-setup-one-click');
		expect(link.getAttribute('href')).toMatch(
			/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=sales-tools&/,
		);
		link.addEventListener('click', (event) => event.preventDefault());
		await userEvent.click(link);

		expectTracked('cursor', 'deep_link');
		expect(screen.getByTestId('mcp-client-setup-config')).toHaveTextContent('sales-tools');
	});

	it.each([
		['Codex', 'codex'],
		['Cursor', 'cursor'],
		['Devin', 'devin'],
	])('records a copy of the %s config', async (name, client) => {
		document.execCommand = vi.fn(() => true);
		render();
		await selectClient(name);

		await userEvent.click(
			within(screen.getByTestId('mcp-client-setup-config')).getByRole('button', {
				name: 'Copy code',
			}),
		);

		await waitFor(() => expectTracked(client, 'copy_config'));
	});

	it('tells Claude Code users to select the server before they sign in', async () => {
		render();
		await selectClient('Claude Code');

		expect(screen.getByTestId('mcp-client-setup-sign-in')).toHaveTextContent(
			'Run this command in Claude Code and select the server.',
		);
	});

	it('gives ChatGPT its steps and the server URL, without a link', async () => {
		const user = userEvent.setup();
		render();
		await selectClient('ChatGPT');

		expect(screen.queryByTestId('mcp-client-setup-one-click')).not.toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-steps')).toHaveTextContent('Add custom MCP server');
		await user.click(
			within(screen.getByTestId('mcp-client-setup-steps')).getByTestId(
				'mcp-server-copy-field-button',
			),
		);
		expectTracked('chatgpt', 'copy_url');
	});

	it('gives Mistral Vibe its custom connector steps, without the n8n template link', async () => {
		render();
		await selectClient('Mistral Vibe');

		expect(screen.queryByTestId('mcp-client-setup-one-click')).not.toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-steps')).toHaveTextContent(
			'Open the Custom MCP Connector tab',
		);
		expect(document.body.innerHTML).not.toContain('template=n8n');
		expect(
			screen.getByText(
				'Only an administrator can add a custom connector. On Free, Pro, and Student plans, the account owner is the administrator.',
			),
		).toBeInTheDocument();
	});

	it('gives Nod a one-click deep link and Apps steps without a config block', async () => {
		const user = userEvent.setup();
		render();
		await selectClient('Nod');

		const link = screen.getByTestId('mcp-client-setup-one-click');
		expect(link).toHaveAttribute(
			'href',
			'nod://mcp/install?name=sales-tools&url=https%3A%2F%2Facme.n8n.cloud%2Fmcp-servers%2Fsales-tools',
		);
		expect(link).not.toHaveAttribute('target');
		expect(screen.getByTestId('mcp-client-setup-steps')).toHaveTextContent(
			'In Nod, go to Apps, click Connect an MCP server, and paste this URL.',
		);
		expect(screen.queryByTestId('mcp-client-setup-config')).not.toBeInTheDocument();

		link.addEventListener('click', (event) => event.preventDefault());
		await user.click(link);
		expectTracked('nod', 'deep_link');
	});

	it('tells Antigravity users which config file to change', async () => {
		render();
		await selectClient('Antigravity');

		expect(screen.getByText(/~\/\.gemini\/config\/mcp_config\.json/)).toBeInTheDocument();
		expect(screen.getByTestId('mcp-client-setup-config')).toHaveTextContent(SERVER_URL);
	});

	it('sends share page event for signed-in share page clicks and emits publicClick for signed-out clicks', async () => {
		const user = userEvent.setup();
		render(SERVER_URL, 'share_page', true);

		await user.click(
			within(screen.getByTestId('mcp-client-setup-steps')).getByTestId(
				'mcp-server-copy-field-button',
			),
		);

		expect(track).toHaveBeenCalledWith(SHARE_PAGE_CLICKED, {
			server_id: server.id,
			client: 'claude-ai',
			method: 'copy_url',
			signed_in: true,
		});

		track.mockReset();
		const { emitted } = render(SERVER_URL, 'share_page', false);
		const buttons = screen.getAllByTestId('mcp-server-copy-field-button');
		await user.click(buttons[buttons.length - 1]);

		expect(track).not.toHaveBeenCalled();
		expect(emitted('publicClick')).toEqual([[{ client: 'claude-ai', method: 'copy_url' }]]);
	});
});
