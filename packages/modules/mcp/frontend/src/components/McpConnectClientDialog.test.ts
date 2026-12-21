import { createTestingPinia } from '@pinia/testing';
import { within, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer, mockedStore, type MockedStore } from '@n8n/frontend-test-utils';
import McpConnectClientDialog from './McpConnectClientDialog.vue';
import { useMCPStore } from '../mcp.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import type { McpPreferencesEntryPoints } from '@n8n/frontend-module-sdk';
import { mock } from 'vitest-mock-extended';
import { ref } from 'vue';

const { copySpy, trackSpy } = vi.hoisted(() => ({ copySpy: vi.fn(), trackSpy: vi.fn() }));

vi.mock('@n8n/composables/useClipboard', () => ({
	useClipboard: () => ({ copy: copySpy, copied: ref(false), isSupported: ref(true) }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackSpy }),
}));

let pinia: ReturnType<typeof createTestingPinia>;
let mcpStore: MockedStore<typeof useMCPStore>;

const renderComponent = createComponentRenderer(McpConnectClientDialog, {
	global: {
		stubs: {
			McpAccessTokenTab: {
				template: '<div data-test-id="token-tab-stub" />',
			},
			// The real menu mounts a teleported Reka menu with a tooltip and floating
			// positioning for each client. Opening it and picking a client took most of
			// each test and timed out on busy CI runners. This stub keeps the contract
			// the dialog uses: the trigger and item slots, and `select` with the item id.
			// `DropdownMenu` is the name Vue infers for `N8nDropdownMenu` from its file.
			DropdownMenu: {
				props: ['items'],
				emits: ['select'],
				data: () => ({ open: false }),
				template: `
					<div>
						<div @click="open = !open"><slot name="trigger" /></div>
						<div v-if="open" role="menu">
							<div
								v-for="item in items"
								:key="item.id"
								role="menuitem"
								@click="if (!item.disabled) { open = false; $emit('select', item.id); }"
							>
								<slot name="item-leading" :item="item" />
								<slot name="item-label" :item="item" />
							</div>
						</div>
					</div>
				`,
			},
			RouterLink: {
				props: ['to'],
				template: '<a :data-to="JSON.stringify(to)"><slot /></a>',
			},
		},
	},
});

// The dialog teleports to document.body.
const body = () => within(document.body);

const pickClient = async (name: string) => {
	await waitFor(() => {
		expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
	});
	await userEvent.click(body().getByTestId('mcp-connect-client-picker-trigger'));
	await userEvent.click(await body().findByText(name));
};

describe('McpConnectClientDialog', () => {
	beforeEach(() => {
		pinia = createTestingPinia();
		const rootStore = mockedStore(useRootStore);
		rootStore.urlBaseEditor = 'https://acme.app.n8n.cloud/';
		mcpStore = mockedStore(useMCPStore);
		mcpStore.connectPopoverOpen = true;
	});

	it('should default to Werk and show one-click deep link and ~/.n8n-werk/mcp.json config', async () => {
		renderComponent({ pinia });

		// The dialog root is renderless; wait for its content instead.
		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		expect(body().getByTestId('mcp-connect-client-picker-trigger')).toHaveTextContent('Werk');
		expect(body().getByTestId('mcp-connect-one-click')).toHaveAttribute(
			'href',
			'werk://mcp/install?name=n8n&url=https%3A%2F%2Facme.app.n8n.cloud%2Fmcp-server%2Fhttp',
		);
		expect(body().getByText('Server URL')).toBeInTheDocument();
		expect(body().getByText(/~\/\.n8n-werk\/mcp\.json/)).toBeInTheDocument();
	});

	it('should show the web setup steps when picking Claude.ai', async () => {
		renderComponent({ pinia });
		await pickClient('Claude.ai');

		// Web client: one-click connector + mandatory server URL, no CLI/auth steps.
		expect(body().getByTestId('mcp-connect-one-click')).toHaveAttribute(
			'href',
			'https://claude.ai/directory/connectors/n8n',
		);
		expect(body().getByText('Server URL')).toBeInTheDocument();
		expect(body().queryByText('Or configure manually')).not.toBeInTheDocument();
		expect(body().queryByText('Authenticate')).not.toBeInTheDocument();
	});

	it('should show one-click deep link and Nod steps without a config snippet when picking Nod', async () => {
		renderComponent({ pinia });
		await pickClient('Nod');

		expect(body().getByTestId('mcp-connect-one-click')).toHaveAttribute(
			'href',
			'nod://mcp/install?name=n8n&url=https%3A%2F%2Facme.app.n8n.cloud%2Fmcp-server%2Fhttp',
		);
		expect(
			body().getByText('In Nod, go to Apps, click Connect an MCP server, and paste this URL.'),
		).toBeInTheDocument();
		expect(body().queryByText('Configure')).not.toBeInTheDocument();
	});

	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	describe('MCP trial', () => {
		const active = ref(true);

		beforeEach(() => {
			active.value = true;
			capabilityRegistry.provide(capabilities.mcpTrial, { isActive: () => active.value });
		});

		afterEach(() => {
			capabilityRegistry.clear();
		});

		it('waits for a choice on each open and keeps the selected client guide', async () => {
			const preferences = mock<McpPreferencesEntryPoints>();
			preferences.entryPoint.mockReturnValue('banner');
			capabilityRegistry.provide(capabilities.mcpPreferencesEntryPoints, preferences);
			renderComponent({ pinia });

			const picker = await body().findByTestId('mcp-connect-client-picker-trigger');
			expect(picker).toHaveTextContent('Choose a client');
			expect(picker).toHaveAccessibleName('Choose a client');
			expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
			expect(body().queryByText('Server URL')).not.toBeInTheDocument();

			await pickClient('Claude.ai');
			expect(body().getByTestId('mcp-connect-one-click')).toHaveAttribute(
				'href',
				'https://claude.ai/directory/connectors/n8n',
			);
			expect(body().queryByTestId('mcp-connect-preferences-prompt')).not.toBeInTheDocument();
			await pickClient('ChatGPT');
			expect(body().getByTestId('mcp-chatgpt-steps')).toBeInTheDocument();

			mcpStore.connectPopoverOpen = false;
			await waitFor(() => expect(picker).not.toBeInTheDocument());
			mcpStore.connectPopoverOpen = true;
			expect(await body().findByTestId('mcp-connect-client-picker-trigger')).toHaveTextContent(
				'Choose a client',
			);
			expect(body().queryByTestId('mcp-chatgpt-steps')).not.toBeInTheDocument();
		});

		it('lets the owner connect a client outside the catalog with the instance URL', async () => {
			renderComponent({ pinia });
			await pickClient('Other client');
			expect(body().getByRole('textbox')).toHaveValue('https://acme.app.n8n.cloud/mcp-server/http');
			expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
			expect(body().queryByTestId('mcp-config-snippet')).not.toBeInTheDocument();
			await userEvent.click(body().getByText('API key'));
			expect(body().getByTestId('token-tab-stub')).toBeInTheDocument();
			await userEvent.click(body().getByText('OAuth (recommended)'));
			active.value = false;
			await waitFor(() =>
				expect(body().getByTestId('mcp-connect-client-picker-trigger')).toHaveTextContent('Werk'),
			);
		});

		it('uses a neutral picker when enrollment arrives after the dialog opens', async () => {
			active.value = false;
			renderComponent({ pinia });
			const picker = await body().findByTestId('mcp-connect-client-picker-trigger');
			expect(picker).toHaveTextContent('Werk');

			active.value = true;
			await waitFor(() => expect(picker).toHaveTextContent('Choose a client'));
			expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
		});

		it.each([
			{ treatment: true, open: true, closes: 1 },
			{ treatment: true, open: false, closes: 0 },
			{ treatment: false, open: true, closes: 0 },
		])(
			'on exit clears the key only for an open trial dialog ($treatment, $open)',
			({ treatment, open, closes }) => {
				active.value = treatment;
				mcpStore.connectPopoverOpen = open;
				const { unmount } = renderComponent({ pinia });

				unmount();
				expect(mcpStore.closeConnectPopover).toHaveBeenCalledTimes(closes);
				expect(mcpStore.resetCurrentUserMCPKey).toHaveBeenCalledTimes(closes);
			},
		);
	});
	// EOF Experiment cleanup

	it('should switch to IDE setup steps when picking Cursor', async () => {
		renderComponent({ pinia });

		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		await userEvent.click(body().getByTestId('mcp-connect-client-picker-trigger'));
		await waitFor(() => {
			expect(body().getByText('Cursor')).toBeInTheDocument();
		});
		await userEvent.click(body().getByText('Cursor'));

		await waitFor(() => {
			expect(body().getByText('One-click setup')).toBeInTheDocument();
		});
		expect(body().getByText('Server URL')).toBeInTheDocument();
		expect(body().queryByText('Add n8n to Cursor')).not.toBeInTheDocument();
		expect(body().queryByText('Authenticate')).not.toBeInTheDocument();
	});

	it('should show the shared Antigravity config file and entry', async () => {
		renderComponent({ pinia });

		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		await userEvent.click(body().getByTestId('mcp-connect-client-picker-trigger'));
		const menuLabel = await body().findByText('Antigravity');
		expect(
			menuLabel.closest('[role="menuitem"]')?.querySelector('svg.brand-icon'),
		).toBeInTheDocument();
		await userEvent.click(menuLabel);

		expect(
			body().getByTestId('mcp-connect-client-picker-trigger').querySelector('svg.brand-icon'),
		).toBeInTheDocument();
		expect(body().getByText(/~\/\.gemini\/config\/mcp_config\.json/)).toHaveTextContent(
			'IDE, desktop app, and CLI (agy) share this file',
		);
		expect(body().getByTestId('mcp-config-snippet')).toHaveTextContent('mcpServers');
		expect(body().getByTestId('mcp-config-snippet')).toHaveTextContent('serverUrl');
		expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
	});

	it('should show the shared Devin config file and entry', async () => {
		renderComponent({ pinia });

		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		await userEvent.click(body().getByTestId('mcp-connect-client-picker-trigger'));
		const menuLabel = await body().findByText('Devin');
		expect(
			menuLabel.closest('[role="menuitem"]')?.querySelector('svg.brand-icon'),
		).toBeInTheDocument();
		await userEvent.click(menuLabel);

		expect(body().getByText(/~\/\.config\/devin\/mcp_config\.json/)).toHaveTextContent(
			'Devin desktop app and CLI share this file',
		);
		expect(body().getByTestId('mcp-config-snippet')).toHaveTextContent('"transport": "http"');
		expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
	});

	describe('copy tracking', () => {
		beforeEach(() => {
			copySpy.mockClear();
			trackSpy.mockClear();
		});

		const expectCopyTracked = (parameter: string) => {
			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter,
				source: 'connect-dialog',
			});
		};

		it('should track the server URL copy of a web client', async () => {
			renderComponent({ pinia });
			await pickClient('Claude.ai');

			await userEvent.click(
				within(body().getByTestId('connection-parameter-value')).getByRole('button'),
			);

			expect(copySpy).toHaveBeenCalledWith('https://acme.app.n8n.cloud/mcp-server/http');
			expectCopyTracked('server-url');
		});

		it('should track the server URL and config copies of an IDE client', async () => {
			renderComponent({ pinia });
			await pickClient('Cursor');

			await userEvent.click(
				within(body().getByTestId('connection-parameter-value')).getByRole('button'),
			);
			expectCopyTracked('server-url');

			await userEvent.click(body().getByTestId('mcp-config-snippet-copy'));
			expect(copySpy).toHaveBeenLastCalledWith(expect.stringContaining('streamable-http'));
			expectCopyTracked('config');
		});
	});

	describe('CLI clients', () => {
		beforeEach(() => {
			copySpy.mockClear();
			trackSpy.mockClear();
		});

		it('should show the Codex install command, config file and login command', async () => {
			renderComponent({ pinia });
			await pickClient('Codex');

			expect(body().getByText('Add n8n to Codex')).toBeInTheDocument();
			expect(
				body().getByText('Run this command to add n8n to Codex (it must already be installed)'),
			).toBeInTheDocument();
			const [install, auth] = body().getAllByTestId('connection-parameter-value');
			expect(within(install).getByRole('textbox')).toHaveValue(
				'codex mcp add n8n --url "https://acme.app.n8n.cloud/mcp-server/http"',
			);
			expect(body().getByText('Or configure manually')).toBeInTheDocument();
			expect(body().getByTestId('mcp-config-snippet')).toHaveTextContent('[mcp_servers.n8n]');
			expect(
				body().getByText('Run this command, then log in to authorize n8n'),
			).toBeInTheDocument();
			expect(within(auth).getByRole('textbox')).toHaveValue('codex mcp login n8n');
			expect(body().queryByTestId('mcp-chatgpt-setup')).not.toBeInTheDocument();
		});

		it('should tell the user to run /mcp in a CLI client without a login command', async () => {
			renderComponent({ pinia });
			await pickClient('Claude Code');

			expect(
				body().getByText("Run '/mcp' in Claude Code and select n8n to connect"),
			).toBeInTheDocument();
			const [, auth] = body().getAllByTestId('connection-parameter-value');
			expect(within(auth).getByRole('textbox')).toHaveValue('/mcp');
		});

		it('should track the install, config and login command copies', async () => {
			renderComponent({ pinia });
			await pickClient('Codex');

			const [install, auth] = body().getAllByTestId('connection-parameter-value');
			await userEvent.click(within(install).getByRole('button'));
			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter: 'install-command',
				source: 'connect-dialog',
			});

			await userEvent.click(body().getByTestId('mcp-config-snippet-copy'));
			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter: 'config',
				source: 'connect-dialog',
			});

			await userEvent.click(within(auth).getByRole('button'));
			expect(copySpy).toHaveBeenLastCalledWith('codex mcp login n8n');
			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter: 'auth-command',
				source: 'connect-dialog',
			});
		});
	});

	describe('ChatGPT', () => {
		const pickChatGpt = async () => await pickClient('ChatGPT');

		beforeEach(() => {
			copySpy.mockClear();
			trackSpy.mockClear();
		});

		it('should show the ChatGPT setup steps instead of the generic web setup', async () => {
			renderComponent({ pinia });

			await pickChatGpt();

			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toHaveTextContent('ChatGPT');
			expect(body().getByRole('radio', { name: 'Web' })).toHaveAttribute('aria-checked', 'true');
			expect(body().getByTestId('mcp-chatgpt-steps')).toHaveTextContent('Copy your n8n server URL');
			// ChatGPT has no one-click connector, and the steps replace the generic server URL row.
			expect(body().queryByTestId('mcp-connect-one-click')).not.toBeInTheDocument();
			expect(body().queryByText('Server URL')).not.toBeInTheDocument();
			expect(trackSpy).toHaveBeenCalledWith('User selected MCP client in connect dialog', {
				client: 'chatgpt',
			});
		});

		it('should track the server URL copy as a connect dialog copy', async () => {
			renderComponent({ pinia });
			await pickChatGpt();

			await userEvent.click(
				within(body().getByTestId('mcp-chatgpt-step-copyUrl')).getByRole('button'),
			);

			expect(copySpy).toHaveBeenCalledWith('https://acme.app.n8n.cloud/mcp-server/http');
			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter: 'server-url',
				source: 'connect-dialog',
			});
		});

		it('should track the test request copy as a connect dialog copy', async () => {
			renderComponent({ pinia });
			await pickChatGpt();

			const hint = body().getByTestId('mcp-chatgpt-hint-check-connection');
			await userEvent.click(within(hint).getByTestId('mcp-setup-hint-toggle'));
			await userEvent.click(within(hint).getByTestId('mcp-config-snippet-copy'));

			expect(trackSpy).toHaveBeenCalledWith('User copied MCP connection parameter', {
				parameter: 'test-prompt',
				source: 'connect-dialog',
			});
		});

		it('should hide the ChatGPT steps after picking another client', async () => {
			renderComponent({ pinia });
			await pickChatGpt();

			await userEvent.click(body().getByTestId('mcp-connect-client-picker-trigger'));
			await userEvent.click(await body().findByText('Claude.ai'));

			expect(body().queryByTestId('mcp-chatgpt-setup')).not.toBeInTheDocument();
			expect(body().getByTestId('mcp-connect-one-click')).toBeInTheDocument();
		});
	});

	it('should show the OAuth client setup by default and switch to the API key tab', async () => {
		renderComponent({ pinia });

		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		expect(body().queryByTestId('token-tab-stub')).not.toBeInTheDocument();

		await userEvent.click(body().getByText('API key'));

		expect(body().getByTestId('token-tab-stub')).toBeInTheDocument();
		expect(body().queryByTestId('mcp-connect-client-picker-trigger')).not.toBeInTheDocument();
	});

	it('should close through the store', async () => {
		renderComponent({ pinia });

		await waitFor(() => {
			expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
		});
		await userEvent.keyboard('{Escape}');

		expect(mcpStore.closeConnectPopover).toHaveBeenCalled();
	});

	describe('preferences prompt', () => {
		const provideEntryPoints = (
			entryPoint: ReturnType<McpPreferencesEntryPoints['entryPoint']>,
		) => {
			const entryPoints = mock<McpPreferencesEntryPoints>();
			entryPoints.entryPoint.mockReturnValue(entryPoint);
			capabilityRegistry.provide(capabilities.mcpPreferencesEntryPoints, entryPoints);
			return entryPoints;
		};

		afterEach(() => {
			capabilityRegistry.clear();
		});

		it('hides the prompt for control', async () => {
			provideEntryPoints(undefined);
			renderComponent({ pinia });

			await waitFor(() => {
				expect(body().getByTestId('mcp-connect-client-picker-trigger')).toBeInTheDocument();
			});
			expect(body().queryByTestId('mcp-connect-preferences-prompt')).not.toBeInTheDocument();
		});

		it('shows the prompt for the selected client and tracks the copy', async () => {
			const entryPoints = provideEntryPoints('connection_row');
			renderComponent({ pinia });

			const prompt = await body().findByTestId('mcp-connect-preferences-prompt');
			expect(prompt).toHaveTextContent('Teach Werk how you build');
			expect(prompt).toHaveTextContent('Interview me about how I like to build in n8n');

			await userEvent.click(within(prompt).getByTestId('mcp-config-snippet-copy'));

			expect(copySpy).toHaveBeenCalledWith(
				expect.stringContaining('Interview me about how I like to build in n8n'),
			);
			expect(entryPoints.trackPromptCopied).toHaveBeenCalledWith('n8n-werk');
		});

		it('hides the prompt for ChatGPT, which has its own setup steps', async () => {
			provideEntryPoints('connection_row');
			renderComponent({ pinia });
			await body().findByTestId('mcp-connect-preferences-prompt');

			await pickClient('ChatGPT');

			expect(body().getByTestId('mcp-chatgpt-setup')).toBeInTheDocument();
			expect(body().queryByTestId('mcp-connect-preferences-prompt')).not.toBeInTheDocument();
		});

		it('closes the dialog when the user opens the preferences page', async () => {
			const entryPoints = provideEntryPoints('banner');
			renderComponent({ pinia });

			const link = await body().findByTestId('mcp-connect-preferences-link');
			expect(link).toHaveAttribute(
				'data-to',
				JSON.stringify({ name: 'SettingsContextPreferences' }),
			);
			await userEvent.click(link);

			expect(entryPoints.trackEntryPointClicked).toHaveBeenCalledWith('connect_dialog');
			expect(mcpStore.closeConnectPopover).toHaveBeenCalled();
			expect(mcpStore.resetCurrentUserMCPKey).toHaveBeenCalled();
		});
	});
});
