import { nextTick, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import type { McpExposeAllOffer, McpPreferencesEntryPoints } from '@n8n/frontend-module-sdk';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { Mock } from 'vitest';
import {
	createComponentRenderer,
	mockedStore,
	type MockedStore,
	waitAllPromises,
} from '@n8n/frontend-test-utils';
import SettingsMCPView from './SettingsMCPView.vue';
import { useMCPStore } from './mcp.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import type { FrontendSettings, OAuthClientResponseDto } from '@n8n/api-types';
import { MCP_CLIENTS_VIEW, MCP_WORKFLOWS_VIEW, UNKNOWN_COUNT_VALUE } from './mcp.constants';
import type { McpAgent, McpWorkflow } from './mcp.types';

import { createOAuthClient } from './mcp.test.utils';
import { useToast } from '@n8n/composables/useToast';

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));
const {
	trackSpy,
	trackAutoExposeToggledSpy,
	trackConnectClientClickedSpy,
	trackClientAccessRevokedSpy,
} = vi.hoisted(() => ({
	trackSpy: vi.fn(),
	trackAutoExposeToggledSpy: vi.fn(),
	trackConnectClientClickedSpy: vi.fn(),
	trackClientAccessRevokedSpy: vi.fn(),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackSpy }),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showMessage = vi.fn();
	const showError = vi.fn();
	return {
		useToast: () => ({ showMessage, showError }),
	};
});

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({ push: routerPush, replace: vi.fn() }),
	useRoute: vi.fn(() => ({
		params: {},
	})),
	RouterLink: {
		template: '<a><slot /></a>',
	},
}));

vi.mock('@n8n/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({
		set: vi.fn(),
	}),
}));

vi.mock('./composables/useMcp', () => ({
	useMcp: () => ({
		trackUserToggledMcpAccess: vi.fn(),
		trackAutoExposeToggled: trackAutoExposeToggledSpy,
		trackConnectClientClicked: trackConnectClientClickedSpy,
		trackClientAccessRevoked: trackClientAccessRevokedSpy,
	}),
}));

let pinia: ReturnType<typeof createTestingPinia>;
let mcpStore: MockedStore<typeof useMCPStore>;
let settingsStore: MockedStore<typeof useSettingsStore>;
let rbacStore: MockedStore<typeof useRBACStore>;
let exposeAllOffer: {
	isEnabled: Mock<McpExposeAllOffer['isEnabled']>;
	offer: Mock<McpExposeAllOffer['offer']>;
};

const createComponent = createComponentRenderer(SettingsMCPView, {
	global: {
		stubs: {
			N8nTimeAgo: {
				props: ['date'],
				template: '<span>{{ date }}</span>',
			},
			MCPEmptyState: {
				props: ['disabled', 'loading'],
				template:
					'<div data-test-id="mcp-empty-state"><button data-test-id="enable-mcp-button" :disabled="disabled" @click="$emit(\'turnOnMcp\')">Turn On</button></div>',
			},
			McpStatusControl: {
				props: ['disabled', 'loading'],
				template:
					'<button data-test-id="disable-mcp-button" :disabled="disabled" @click="$emit(\'disable\')">Disable</button>',
			},
			McpConnectClientDialog: {
				template: '<div data-test-id="mcp-connect-dialog-stub" />',
			},
			McpGatewayCreditsRedirectUrisDialog: {
				props: ['open', 'uris', 'saving'],
				template:
					'<div v-if="open" data-test-id="mcp-gateway-credits-redirect-uris-dialog-stub"><span data-test-id="stub-redirect-uris">{{ uris.join(\',\') }}</span><button data-test-id="stub-save-redirect-uris" @click="$emit(\'save\', [\'https://nod.example.com/callback\'])">Save</button></div>',
			},
			McpAllowedCallbackUrlsDialog: {
				props: ['open', 'uris', 'saving'],
				template:
					'<div v-if="open" data-test-id="mcp-callback-urls-dialog-stub"><button data-test-id="stub-save-urls" @click="$emit(\'save\', [\'https://client.example.com/cb\'])">Save</button></div>',
			},
		},
	},
});

const workflowPage = (data: McpWorkflow[] = [], count = data.length) => ({ data, count });

const enableMcpSettings = () => {
	settingsStore.moduleSettings = {
		mcp: {
			mcpAccessEnabled: true,
			mcpManagedByEnv: false,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
		},
	};
};

describe('SettingsMCPView', () => {
	beforeEach(() => {
		pinia = createTestingPinia();
		rbacStore = mockedStore(useRBACStore);
		rbacStore.hasScope.mockReturnValue(true);
		mcpStore = mockedStore(useMCPStore);
		settingsStore = mockedStore(useSettingsStore);
		exposeAllOffer = {
			isEnabled: vi.fn(() => false),
			offer: vi.fn(async () => false),
		};
		capabilityRegistry.provide(capabilities.mcpExposeAllOffer, exposeAllOffer);

		settingsStore.settings = {
			enterprise: {},
			aiPreferences: { enabled: true, managedByEnv: false },
		} as FrontendSettings;

		settingsStore.moduleSettings = {
			mcp: {
				mcpAccessEnabled: false,
				mcpManagedByEnv: false,
				autoExposeNewWorkflows: false,
				preferencesEnabled: true,
			},
		};

		mcpStore.allowedRedirectUris = [];
		mcpStore.oauthClientTotals = { mine: 0 };
		mcpStore.oauthClientsPreview = [];
		mcpStore.fetchOAuthClientsPreview.mockResolvedValue([]);
		mcpStore.fetchWorkflowsAvailableForMCP.mockResolvedValue(workflowPage());
		mcpStore.fetchAllowedRedirectUris.mockResolvedValue([]);
	});

	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	describe('Empty state (MCP disabled)', () => {
		it('should render empty state when MCP access is disabled', async () => {
			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('mcp-settings-header')).toBeVisible();
			expect(getByTestId('mcp-empty-state')).toBeVisible();
			expect(queryByTestId('mcp-enabled-section')).not.toBeInTheDocument();
		});
	});

	describe('MCP enabled state', () => {
		beforeEach(() => {
			enableMcpSettings();
			mcpStore.oauthClientTotals = { mine: 2 };
		});

		it('should render the settings sections and the connected-clients row', async () => {
			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('mcp-settings-header')).toBeVisible();
			expect(getByTestId('mcp-enabled-section')).toBeVisible();
			expect(getByTestId('mcp-workflows-exposed-row')).toBeVisible();
			expect(getByTestId('mcp-clients-view-all-row')).toBeVisible();
			expect(queryByTestId('mcp-empty-state')).not.toBeInTheDocument();
		});

		it('should keep the connected-clients row (stating the count) when there are none', async () => {
			mcpStore.oauthClientTotals = { mine: 0 };
			mcpStore.fetchOAuthClientsPreview.mockResolvedValue([]);

			const { getByTestId, queryByTestId } = createComponent({ pinia });

			await waitFor(() => {
				expect(queryByTestId('mcp-clients-empty')).not.toBeInTheDocument();
				expect(queryByTestId('mcp-clients-preview')).not.toBeInTheDocument();
				const row = getByTestId('mcp-clients-view-all-row');
				expect(row).toBeVisible();
				expect(row).toHaveTextContent('0');
			});
		});

		it("should navigate to the user's own clients from the view-all row", async () => {
			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('mcp-clients-view-all-row'));

			expect(routerPush).toHaveBeenCalledWith({
				name: MCP_CLIENTS_VIEW,
				query: { tab: 'mine' },
			});
		});

		it("should open everyone's clients when a manager has none of their own", async () => {
			mcpStore.oauthClientTotals = { mine: 0, all: 4 };

			const { getByTestId } = createComponent({ pinia });
			await waitFor(() => {
				expect(getByTestId('mcp-clients-view-all-row')).toHaveTextContent('4 clients have access');
			});

			await userEvent.click(getByTestId('mcp-clients-view-all-row'));

			expect(routerPush).toHaveBeenCalledWith({
				name: MCP_CLIENTS_VIEW,
				query: { tab: 'all' },
			});
		});

		it('should show the exposed workflows count on the access row', async () => {
			mcpStore.fetchWorkflowsAvailableForMCP.mockResolvedValue(workflowPage([], 3));

			const { getByTestId } = createComponent({ pinia });

			await waitFor(() => {
				expect(getByTestId('mcp-workflows-exposed-row').textContent).toContain('3 workflows');
			});
			expect(mcpStore.fetchWorkflowsAvailableForMCP).toHaveBeenCalledWith(1, 1);
		});

		it('should navigate to the workflows sub-view when the row is clicked', async () => {
			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('mcp-workflows-exposed-row'));

			expect(routerPush).toHaveBeenCalledWith({ name: MCP_WORKFLOWS_VIEW });
		});

		it('should open the connect dialog from the Your client row', async () => {
			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('mcp-connect-client-button'));

			expect(mcpStore.openConnectPopover).toHaveBeenCalled();
			expect(trackConnectClientClickedSpy).toHaveBeenCalledWith('settings');
		});
	});

	describe('Connected clients loading state', () => {
		beforeEach(() => {
			enableMcpSettings();
		});

		it('should show placeholder instead of 0 while the clients preview is pending', async () => {
			// Create a promise we control so we can keep it pending
			let resolveClients!: (value: OAuthClientResponseDto[]) => void;
			const clientsPromise = new Promise<OAuthClientResponseDto[]>((res) => {
				resolveClients = res;
			});
			mcpStore.fetchOAuthClientsPreview.mockReturnValue(clientsPromise);

			const { getAllByText, queryByText, queryAllByText } = createComponent({ pinia });
			await nextTick();

			expect(getAllByText(UNKNOWN_COUNT_VALUE).length).toBeGreaterThan(0);
			expect(queryByText('0 clients have access')).not.toBeInTheDocument();

			resolveClients([]);
			await waitFor(() => {
				expect(queryAllByText(UNKNOWN_COUNT_VALUE)).toHaveLength(0);
			});
		});

		it('should show 0 after the clients preview resolves with zero clients', async () => {
			mcpStore.oauthClientTotals = { mine: 0 };
			mcpStore.fetchOAuthClientsPreview.mockResolvedValue([]);

			const { getByTestId } = createComponent({ pinia });

			await waitFor(() => {
				const row = getByTestId('mcp-clients-view-all-row');
				expect(row).not.toHaveTextContent(UNKNOWN_COUNT_VALUE);
				expect(row).toHaveTextContent('0');
			});
		});

		it('should keep — and not silently show 0 when the clients preview fails', async () => {
			mcpStore.fetchOAuthClientsPreview.mockRejectedValue(new Error('network error'));

			const { getAllByText, queryByText } = createComponent({ pinia });

			await waitFor(() => {
				expect(mcpStore.fetchOAuthClientsPreview).toHaveBeenCalled();
			});

			expect(getAllByText(UNKNOWN_COUNT_VALUE).length).toBeGreaterThan(0);
			expect(queryByText('0 clients have access')).not.toBeInTheDocument();
		});
	});

	describe('Connected clients preview', () => {
		const ownClients = [
			createOAuthClient({ id: 'client-1', name: 'Cursor' }),
			createOAuthClient({ id: 'client-2', name: 'Claude Code' }),
		];

		beforeEach(() => {
			enableMcpSettings();
			mcpStore.oauthClientsPreview = ownClients;
			mcpStore.oauthClientTotals = { mine: 2 };
			mcpStore.fetchOAuthClientsPreview.mockResolvedValue(ownClients);
		});

		it("should preview the user's own clients and drop the view-all row when it shows them all", async () => {
			const { getAllByTestId, queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			const rows = getAllByTestId('mcp-client-preview-row');
			expect(rows).toHaveLength(2);
			expect(rows[0]).toHaveTextContent('Cursor');
			expect(rows[0]).toHaveTextContent('IDE');
			expect(rows[1]).toHaveTextContent('Claude Code');
			expect(rows[1]).toHaveTextContent('CLI');
			expect(queryByTestId('mcp-clients-view-all-row')).not.toBeInTheDocument();
		});

		it('should keep the view-all row when the user has more clients than the preview shows', async () => {
			mcpStore.oauthClientTotals = { mine: 5 };

			const { getAllByTestId, getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getAllByTestId('mcp-client-preview-row')).toHaveLength(2);
			expect(getByTestId('mcp-clients-view-all-row')).toHaveTextContent('5 clients have access');
		});

		it("should keep the view-all row for a manager when other users' clients exist", async () => {
			mcpStore.oauthClientTotals = { mine: 2, all: 6 };

			const { getAllByTestId, getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			// Only the user's own clients are previewed; the others stay behind the clients page.
			expect(getAllByTestId('mcp-client-preview-row')).toHaveLength(2);
			expect(getByTestId('mcp-clients-view-all-row')).toHaveTextContent('6 clients have access');
		});

		it('should open the client details when a preview row is clicked', async () => {
			const { getAllByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getAllByTestId('mcp-client-preview-row')[0]);

			await waitFor(() => {
				expect(within(document.body).getByTestId('mcp-client-details-modal')).toBeVisible();
			});
			expect(within(document.body).getByTestId('mcp-client-details-modal')).toHaveTextContent(
				'Cursor',
			);
		});

		it('should confirm before revoking from a preview row, then refresh the preview', async () => {
			mcpStore.removeOAuthClient.mockResolvedValue({ success: true, message: '' });

			const { getAllByTestId } = createComponent({ pinia });
			await waitAllPromises();
			mcpStore.fetchOAuthClientsPreview.mockClear();

			await userEvent.click(getAllByTestId('mcp-client-preview-revoke-button')[1]);

			// nothing is revoked until the dialog is confirmed
			await waitFor(() => {
				expect(
					within(document.body).getByText('Revoke access for "Claude Code"?'),
				).toBeInTheDocument();
			});
			expect(mcpStore.removeOAuthClient).not.toHaveBeenCalled();

			await userEvent.click(within(document.body).getByRole('button', { name: 'Revoke' }));

			await waitFor(() => {
				// No list refetch from the overview: it never renders the clients page's
				// list, whose persisted ownership might be "all".
				expect(mcpStore.removeOAuthClient).toHaveBeenCalledWith('client-2', undefined, {
					refreshList: false,
				});
			});
			expect(trackClientAccessRevokedSpy).toHaveBeenCalledWith({
				clientId: 'client-2',
				clientName: 'Claude Code',
				revokedForOther: false,
			});
			await waitFor(() => {
				expect(mcpStore.fetchOAuthClientsPreview).toHaveBeenCalledTimes(1);
			});
		});

		it('should drop the cached preview when leaving the page', async () => {
			const { unmount } = createComponent({ pinia });
			await waitAllPromises();
			expect(mcpStore.clearOAuthClientsPreview).not.toHaveBeenCalled();

			unmount();

			expect(mcpStore.clearOAuthClientsPreview).toHaveBeenCalled();
		});

		it('should not open the client details when the revoke action is clicked', async () => {
			const { getAllByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getAllByTestId('mcp-client-preview-revoke-button')[0]);

			await waitFor(() => {
				expect(within(document.body).getByText('Revoke access for "Cursor"?')).toBeInTheDocument();
			});
			expect(within(document.body).queryByTestId('mcp-client-details-modal')).toBeNull();
		});
	});

	describe('Workflows and agents loading state', () => {
		beforeEach(() => {
			enableMcpSettings();
			settingsStore.isModuleActive = vi.fn().mockReturnValue(true);
			settingsStore.isAgentsEnabled = true;
			mcpStore.fetchAgentsAvailableForMCP.mockResolvedValue({ data: [], count: 0 });
		});

		it('should show placeholder while fetchWorkflowsAvailableForMCP is pending', async () => {
			let resolveWorkflows!: (value: { data: McpWorkflow[]; count: number }) => void;
			const workflowsPromise = new Promise<{ data: McpWorkflow[]; count: number }>((res) => {
				resolveWorkflows = res;
			});
			mcpStore.fetchWorkflowsAvailableForMCP.mockReturnValue(workflowsPromise);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('mcp-workflows-exposed-row')).toHaveTextContent(UNKNOWN_COUNT_VALUE);

			resolveWorkflows({ data: [], count: 3 });
			await waitFor(() => {
				expect(getByTestId('mcp-workflows-exposed-row')).toHaveTextContent('3 workflows');
			});
		});

		it('should show 0 after fetchWorkflowsAvailableForMCP resolves with zero', async () => {
			mcpStore.fetchWorkflowsAvailableForMCP.mockResolvedValue({ data: [], count: 0 });

			const { getByTestId } = createComponent({ pinia });

			await waitFor(() => {
				expect(getByTestId('mcp-workflows-exposed-row')).not.toHaveTextContent(UNKNOWN_COUNT_VALUE);
				expect(getByTestId('mcp-workflows-exposed-row')).toHaveTextContent('0');
			});
		});

		it('should keep — when fetchWorkflowsAvailableForMCP fails', async () => {
			mcpStore.fetchWorkflowsAvailableForMCP.mockRejectedValue(new Error('network error'));

			const { getByTestId } = createComponent({ pinia });

			await waitFor(() => {
				expect(mcpStore.fetchWorkflowsAvailableForMCP).toHaveBeenCalled();
			});

			expect(getByTestId('mcp-workflows-exposed-row')).toHaveTextContent(UNKNOWN_COUNT_VALUE);
		});

		it('should show placeholder while fetchAgentsAvailableForMCP is pending', async () => {
			let resolveAgents!: (value: { data: McpAgent[]; count: number }) => void;
			const agentsPromise = new Promise<{ data: McpAgent[]; count: number }>((res) => {
				resolveAgents = res;
			});

			mcpStore.fetchAgentsAvailableForMCP.mockReturnValue(agentsPromise);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('mcp-agents-exposed-row')).toHaveTextContent(UNKNOWN_COUNT_VALUE);

			resolveAgents({ data: [], count: 2 });
			await waitFor(() => {
				expect(getByTestId('mcp-agents-exposed-row')).toHaveTextContent('2');
			});
		});

		it('should keep — when fetchAgentsAvailableForMCP fails', async () => {
			mcpStore.fetchAgentsAvailableForMCP.mockRejectedValue(new Error('network error'));

			const { getByTestId } = createComponent({ pinia });
			await waitFor(() => {
				expect(mcpStore.fetchAgentsAvailableForMCP).toHaveBeenCalled();
			});

			expect(getByTestId('mcp-agents-exposed-row')).toHaveTextContent(UNKNOWN_COUNT_VALUE);
		});
	});

	describe('Allowed callback URLs', () => {
		beforeEach(() => {
			enableMcpSettings();
		});

		it('should show the callback URLs row for admins only', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			const admin = createComponent({ pinia });
			await nextTick();
			expect(admin.getByTestId('mcp-callback-urls-row')).toBeVisible();
			admin.unmount();

			rbacStore.hasScope.mockReturnValue(false);
			const member = createComponent({ pinia });
			await nextTick();
			expect(member.queryByTestId('mcp-callback-urls-row')).not.toBeInTheDocument();
		});

		it('should show "All" when no URLs are configured and the count otherwise', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			mcpStore.allowedRedirectUris = [];
			const all = createComponent({ pinia });
			await nextTick();
			expect(all.getByTestId('mcp-callback-urls-row').textContent).toContain('All');
			all.unmount();

			mcpStore.allowedRedirectUris = ['https://a.example.com/cb', 'https://b.example.com/cb'];
			const counted = createComponent({ pinia });
			await nextTick();
			expect(counted.getByTestId('mcp-callback-urls-row').textContent).toContain('2 URLs');
		});

		it('should open the dialog from the row and persist on save', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			mcpStore.setAllowedRedirectUris.mockResolvedValue(undefined);

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await nextTick();

			expect(queryByTestId('mcp-callback-urls-dialog-stub')).not.toBeInTheDocument();
			await userEvent.click(getByTestId('mcp-callback-urls-row'));
			expect(getByTestId('mcp-callback-urls-dialog-stub')).toBeVisible();

			await userEvent.click(getByTestId('stub-save-urls'));

			await waitFor(() => {
				expect(mcpStore.setAllowedRedirectUris).toHaveBeenCalledWith([
					'https://client.example.com/cb',
				]);
			});
		});

		it('should load the redirect URIs on mount for admins', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			createComponent({ pinia });
			await nextTick();

			expect(mcpStore.fetchAllowedRedirectUris).toHaveBeenCalled();
		});
	});

	describe('Toggle MCP on/off', () => {
		beforeEach(() => {
			rbacStore.hasScope.mockReturnValue(true);
		});

		it('should call setMcpAccessEnabled when turning on MCP', async () => {
			mcpStore.setMcpAccessEnabled.mockResolvedValue(true);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('enable-mcp-button'));

			expect(mcpStore.setMcpAccessEnabled).toHaveBeenCalledWith(true);
		});

		it('should fetch the workflow count and oauth clients after enabling MCP', async () => {
			mcpStore.setMcpAccessEnabled.mockResolvedValue(true);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('enable-mcp-button'));

			expect(mcpStore.fetchWorkflowsAvailableForMCP).toHaveBeenCalledWith(1, 1);
			expect(mcpStore.fetchOAuthClientsPreview).toHaveBeenCalled();
		});

		it('should only disable after the confirmation dialog is confirmed', async () => {
			enableMcpSettings();
			mcpStore.setMcpAccessEnabled.mockResolvedValue(false);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('disable-mcp-button'));

			// nothing happens until the dialog is confirmed
			await waitFor(() => {
				expect(within(document.body).getByText('Disable MCP access?')).toBeInTheDocument();
			});
			expect(mcpStore.setMcpAccessEnabled).not.toHaveBeenCalled();

			await userEvent.click(
				within(document.body).getByRole('button', { name: 'Disable MCP access' }),
			);

			await waitFor(() => {
				expect(mcpStore.setMcpAccessEnabled).toHaveBeenCalledWith(false);
			});
		});

		it('should not disable when the confirmation dialog is cancelled', async () => {
			enableMcpSettings();

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('disable-mcp-button'));
			await waitFor(() => {
				expect(within(document.body).getByText('Disable MCP access?')).toBeInTheDocument();
			});

			await userEvent.click(within(document.body).getByRole('button', { name: 'Cancel' }));

			expect(mcpStore.setMcpAccessEnabled).not.toHaveBeenCalled();
		});

		it('should disable the enable button for non-owner/non-admin users', async () => {
			rbacStore.hasScope.mockReturnValue(false);

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('enable-mcp-button')).toBeDisabled();
		});

		it('should disable the enable button when MCP is managed by env', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			settingsStore.moduleSettings = {
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: true,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
				},
			};

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			expect(getByTestId('enable-mcp-button')).toBeDisabled();
		});
	});

	describe('Expose all workflows experiment', () => {
		beforeEach(() => {
			rbacStore.hasScope.mockReturnValue(true);
			mcpStore.setMcpAccessEnabled.mockResolvedValue(true);
		});

		it('should offer to expose all workflows after enabling MCP', async () => {
			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('enable-mcp-button'));

			await waitFor(() => {
				expect(exposeAllOffer.offer).toHaveBeenCalledWith(expect.any(Function));
			});
			// The connect dialog must not stack on top of the expose-all modal
			expect(mcpStore.openConnectPopover).not.toHaveBeenCalled();
		});

		it('should enable MCP without an offer when the shell provides none', async () => {
			capabilityRegistry.clear();

			const { getByTestId } = createComponent({ pinia });
			await nextTick();

			await userEvent.click(getByTestId('enable-mcp-button'));

			await waitFor(() => {
				expect(mcpStore.setMcpAccessEnabled).toHaveBeenCalledWith(true);
			});
			expect(exposeAllOffer.offer).not.toHaveBeenCalled();
			// Enabling MCP no longer auto-opens the connect dialog.
			expect(mcpStore.openConnectPopover).not.toHaveBeenCalled();
		});
	});

	describe('Instance capacity notice', () => {
		beforeEach(() => {
			enableMcpSettings();
			mcpStore.getInstanceClientStats.mockResolvedValue(null);
		});

		it('should render the notice for an instance owner when atCapacity is true', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			mcpStore.instanceClientStats = { count: 2, limit: 2, atCapacity: true };

			const { findByTestId } = createComponent({ pinia });

			const notice = await findByTestId('mcp-instance-capacity-notice');
			expect(notice).toBeVisible();
			expect(notice.textContent).toContain('2/2');
		});

		it('should NOT render the notice for a non-admin member', async () => {
			rbacStore.hasScope.mockReturnValue(false);
			mcpStore.instanceClientStats = { count: 2, limit: 2, atCapacity: true };

			const { queryByTestId } = createComponent({ pinia });
			await nextTick();

			expect(queryByTestId('mcp-instance-capacity-notice')).not.toBeInTheDocument();
		});

		it('should NOT render the notice when atCapacity is false', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			mcpStore.instanceClientStats = { count: 1, limit: 5, atCapacity: false };

			const { queryByTestId } = createComponent({ pinia });
			await nextTick();

			expect(queryByTestId('mcp-instance-capacity-notice')).not.toBeInTheDocument();
		});

		it('should fetch instance stats on mount for an admin/owner', async () => {
			rbacStore.hasScope.mockReturnValue(true);

			createComponent({ pinia });
			await nextTick();

			expect(mcpStore.getInstanceClientStats).toHaveBeenCalled();
		});

		it('should not fetch instance stats on mount for a regular member', async () => {
			rbacStore.hasScope.mockReturnValue(false);

			createComponent({ pinia });
			await nextTick();

			expect(mcpStore.getInstanceClientStats).not.toHaveBeenCalled();
		});
	});

	describe('auto-expose toggle', () => {
		beforeEach(() => {
			enableMcpSettings();
		});

		it('renders for a user with mcp:manage when the experiment is on', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			exposeAllOffer.isEnabled.mockReturnValue(true);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-auto-expose-toggle')).toBeTruthy();
		});

		it('is hidden without the experiment flag', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			exposeAllOffer.isEnabled.mockReturnValue(false);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-auto-expose-toggle')).toBeNull();
		});

		it('is hidden for a user without mcp:manage', async () => {
			rbacStore.hasScope.mockReturnValue(false);
			exposeAllOffer.isEnabled.mockReturnValue(true);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-auto-expose-toggle')).toBeNull();
		});

		it('persists the new state and tracks the resulting value', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			exposeAllOffer.isEnabled.mockReturnValue(true);
			mcpStore.setAutoExposeNewWorkflows.mockResolvedValue(true);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-auto-expose-toggle'));

			expect(mcpStore.setAutoExposeNewWorkflows).toHaveBeenCalledWith(true);
			expect(trackAutoExposeToggledSpy).toHaveBeenCalledWith({ enabled: true, source: 'settings' });
		});

		it('shows a toast error and does not track when persisting fails', async () => {
			rbacStore.hasScope.mockReturnValue(true);
			exposeAllOffer.isEnabled.mockReturnValue(true);
			mcpStore.setAutoExposeNewWorkflows.mockRejectedValueOnce(new Error('nope'));

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-auto-expose-toggle'));
			await waitAllPromises();

			expect(trackAutoExposeToggledSpy).not.toHaveBeenCalled();
			expect(useToast().showError).toHaveBeenCalledWith(
				expect.anything(),
				'Could not update setting',
			);
		});
	});

	describe('preferences switch', () => {
		beforeEach(() => {
			enableMcpSettings();
			mcpStore.preferencesEnabled = true;
		});

		it.each([true, false])(
			'shows the saved value %s to a user with mcp:manage',
			async (preferencesEnabled) => {
				mcpStore.preferencesEnabled = preferencesEnabled;

				const { getByTestId } = createComponent({ pinia });
				await waitAllPromises();

				expect(getByTestId('mcp-preferences-toggle')).toHaveAttribute(
					'aria-checked',
					String(preferencesEnabled),
				);
				expect(getByTestId('mcp-preferences-toggle')).not.toBeDisabled();
			},
		);

		it('hides the switch from a user without mcp:manage', async () => {
			rbacStore.hasScope.mockReturnValue(false);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-context-section')).toBeNull();
		});

		it('saves the new value', async () => {
			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-preferences-toggle'));
			await waitAllPromises();

			expect(mcpStore.setPreferencesEnabled).toHaveBeenCalledWith(false);
		});

		it('shows a toast error when saving fails', async () => {
			mcpStore.setPreferencesEnabled.mockRejectedValueOnce(new Error('nope'));

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-preferences-toggle'));
			await waitAllPromises();

			expect(useToast().showError).toHaveBeenCalledWith(
				expect.anything(),
				'Could not update setting',
			);
		});

		it('shows Preferences as off and disabled while the global preferences switch is off', async () => {
			settingsStore.settings = {
				enterprise: {},
				aiPreferences: { enabled: false, managedByEnv: false },
			} as FrontendSettings;

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-preferences-toggle')).toHaveAttribute('aria-checked', 'false');
			expect(getByTestId('mcp-preferences-toggle')).toBeDisabled();
		});

		it('disables the switch when MCP settings are managed by env', async () => {
			mcpStore.mcpManagedByEnv = true;

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-preferences-toggle')).toBeDisabled();
		});

		it.each([true, false])(
			'shows the enterprise readiness badge only on the enterprise plan: %s',
			async (isEnterprisePlan) => {
				settingsStore.isEnterprisePlan = isEnterprisePlan;

				const { queryAllByTestId } = createComponent({ pinia });
				await waitAllPromises();

				expect(queryAllByTestId('settings-enable-row-enterprise-readiness-badge')).toHaveLength(
					isEnterprisePlan ? 1 : 0,
				);
			},
		);
	});

	describe('Gateway credits section', () => {
		beforeEach(() => {
			enableMcpSettings();
			mcpStore.gatewayCreditsAvailable = true;
			mcpStore.gatewayCreditsAccess = 'admins';
			mcpStore.gatewayCreditsDailyLimitUsd = 5;
			mcpStore.gatewayCreditsAllowedRedirectUris = [];
			mcpStore.gatewayCreditsAllowedRedirectUrisLoaded = true;
			// Run the debounced limit save on the next tick.
			sessionStorage.setItem('N8N_DEBOUNCE_MULTIPLIER', '0');
		});

		afterEach(() => {
			sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER');
		});

		it('shows the saved access and daily limit to a user with mcp:manage', async () => {
			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-gateway-credits-section')).toBeVisible();
			expect(getByTestId('mcp-gateway-credits-access-select')).toHaveTextContent(
				'Owner and admins',
			);
			expect(
				within(getByTestId('mcp-gateway-credits-daily-limit-input')).getByRole('spinbutton'),
			).toHaveValue('5');
		});

		it('is hidden when Gateway credits are not available on the instance', async () => {
			mcpStore.gatewayCreditsAvailable = false;

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-gateway-credits-section')).toBeNull();
		});

		it('is hidden from a user without mcp:manage', async () => {
			rbacStore.hasScope.mockImplementation((scope) => scope !== 'mcp:manage');

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-gateway-credits-section')).toBeNull();
		});

		it('does not open the redirect URIs dialog before the saved list loads', async () => {
			mcpStore.gatewayCreditsAllowedRedirectUrisLoaded = false;

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await waitAllPromises();
			await userEvent.click(getByTestId('mcp-gateway-credits-redirect-uris-row'));
			await waitAllPromises();

			expect(getByTestId('mcp-gateway-credits-redirect-uris-row')).not.toHaveTextContent('None');
			expect(queryByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeNull();
		});

		it('loads the saved list again when the row is clicked after a failed load', async () => {
			mcpStore.gatewayCreditsAllowedRedirectUrisLoaded = false;
			mcpStore.fetchGatewayCreditsAllowedRedirectUris.mockRejectedValueOnce(new Error('offline'));

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await waitAllPromises();
			expect(queryByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeNull();

			mcpStore.fetchGatewayCreditsAllowedRedirectUris.mockImplementationOnce(async () => {
				mcpStore.gatewayCreditsAllowedRedirectUrisLoaded = true;
				return [];
			});
			await userEvent.click(getByTestId('mcp-gateway-credits-redirect-uris-row'));
			await waitAllPromises();

			expect(mcpStore.fetchGatewayCreditsAllowedRedirectUris).toHaveBeenCalledTimes(2);
			expect(getByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeVisible();
		});

		it('is hidden from a user without mcp:gatewayCredits, and does not load the allowlist', async () => {
			rbacStore.hasScope.mockImplementation((scope) => scope !== 'mcp:gatewayCredits');

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-gateway-credits-section')).toBeNull();
			expect(mcpStore.fetchGatewayCreditsAllowedRedirectUris).not.toHaveBeenCalled();
		});

		it('loads the allowlist when the section shows', async () => {
			createComponent({ pinia });
			await waitAllPromises();

			expect(mcpStore.fetchGatewayCreditsAllowedRedirectUris).toHaveBeenCalled();
		});

		it('is hidden while MCP access is off', async () => {
			settingsStore.moduleSettings = {
				mcp: {
					mcpAccessEnabled: false,
					mcpManagedByEnv: false,
					autoExposeNewWorkflows: false,
					preferencesEnabled: true,
				},
			};
			mcpStore.mcpAccessEnabled = false;

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-gateway-credits-section')).toBeNull();
		});

		it('disables the controls when MCP settings are managed by env', async () => {
			mcpStore.mcpManagedByEnv = true;

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-gateway-credits-access-select')).toHaveAttribute('data-disabled');
			expect(
				within(getByTestId('mcp-gateway-credits-daily-limit-input')).getByRole('spinbutton'),
			).toBeDisabled();
		});

		it('saves the access that the user selects', async () => {
			mcpStore.setGatewayCreditsAccess.mockResolvedValue('everyone');

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-gateway-credits-access-select'));
			await userEvent.click(await within(document.body).findByRole('option', { name: 'Everyone' }));
			await waitAllPromises();

			expect(mcpStore.setGatewayCreditsAccess).toHaveBeenCalledWith('everyone');
		});

		it('shows a toast error when the access does not save', async () => {
			mcpStore.setGatewayCreditsAccess.mockRejectedValueOnce(new Error('nope'));

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-gateway-credits-access-select'));
			await userEvent.click(await within(document.body).findByRole('option', { name: 'Nobody' }));
			await waitAllPromises();

			expect(useToast().showError).toHaveBeenCalledWith(
				expect.anything(),
				'Could not update setting',
			);
		});

		it('saves the daily limit that the user enters', async () => {
			mcpStore.setGatewayCreditsDailyLimitUsd.mockResolvedValue(12);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			const input = within(getByTestId('mcp-gateway-credits-daily-limit-input')).getByRole(
				'spinbutton',
			);
			await userEvent.clear(input);
			await userEvent.type(input, '12{Enter}');

			await waitFor(() => expect(mcpStore.setGatewayCreditsDailyLimitUsd).toHaveBeenCalledWith(12));
			expect(mcpStore.setGatewayCreditsDailyLimitUsd).toHaveBeenCalledTimes(1);
		});

		it('shows "None" on the redirect URIs row when no URIs are saved', async () => {
			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-gateway-credits-redirect-uris-row')).toHaveTextContent('None');
		});

		it('shows the number of saved redirect URIs', async () => {
			mcpStore.gatewayCreditsAllowedRedirectUris = [
				'https://a.example.com/callback',
				'https://b.example.com/callback',
			];

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(getByTestId('mcp-gateway-credits-redirect-uris-row')).toHaveTextContent('2 URIs');
		});

		it('opens the dialog with the saved URIs and saves the new list', async () => {
			mcpStore.gatewayCreditsAllowedRedirectUris = ['https://a.example.com/callback'];
			mcpStore.setGatewayCreditsAllowedRedirectUris.mockResolvedValue([
				'https://nod.example.com/callback',
			]);

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-gateway-credits-redirect-uris-row'));
			expect(getByTestId('stub-redirect-uris')).toHaveTextContent('https://a.example.com/callback');

			await userEvent.click(getByTestId('stub-save-redirect-uris'));
			await waitAllPromises();

			expect(mcpStore.setGatewayCreditsAllowedRedirectUris).toHaveBeenCalledWith([
				'https://nod.example.com/callback',
			]);
			expect(useToast().showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'success', title: 'Redirect URIs saved' }),
			);
			expect(queryByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeNull();
		});

		it('keeps the dialog open and shows a toast error when the redirect URIs do not save', async () => {
			mcpStore.setGatewayCreditsAllowedRedirectUris.mockRejectedValueOnce(new Error('nope'));

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-gateway-credits-redirect-uris-row'));
			await userEvent.click(getByTestId('stub-save-redirect-uris'));
			await waitAllPromises();

			expect(useToast().showError).toHaveBeenCalledWith(
				expect.anything(),
				'Could not update setting',
			);
			expect(getByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeVisible();
		});

		it('does not open the redirect URIs dialog when MCP settings are managed by env', async () => {
			mcpStore.mcpManagedByEnv = true;

			const { getByTestId, queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			await userEvent.click(getByTestId('mcp-gateway-credits-redirect-uris-row'));

			expect(queryByTestId('mcp-gateway-credits-redirect-uris-dialog-stub')).toBeNull();
			expect(getByTestId('mcp-gateway-credits-redirect-uris-value')).toHaveTextContent('None');
		});

		it('shows the saved daily limit again and a toast error when the limit does not save', async () => {
			mcpStore.setGatewayCreditsDailyLimitUsd.mockRejectedValueOnce(new Error('nope'));

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			const input = within(getByTestId('mcp-gateway-credits-daily-limit-input')).getByRole(
				'spinbutton',
			);
			await userEvent.clear(input);
			await userEvent.type(input, '20{Enter}');

			await waitFor(() =>
				expect(useToast().showError).toHaveBeenCalledWith(
					expect.anything(),
					'Could not update setting',
				),
			);
			await waitFor(() => expect(input).toHaveValue('5'));
		});
	});

	describe('preferences entry points experiment', () => {
		let entryPoints: MockProxy<McpPreferencesEntryPoints>;

		const provideEntryPoints = (
			entryPoint: ReturnType<McpPreferencesEntryPoints['entryPoint']>,
			preferenceCount = 0,
		) => {
			entryPoints = mock<McpPreferencesEntryPoints>();
			entryPoints.entryPoint.mockReturnValue(entryPoint);
			entryPoints.isBannerDismissed.mockReturnValue(false);
			entryPoints.fetchPreferenceCount.mockResolvedValue(preferenceCount);
			capabilityRegistry.provide(capabilities.mcpPreferencesEntryPoints, entryPoints);
		};

		beforeEach(() => {
			enableMcpSettings();
			mcpStore.preferencesEnabled = true;
		});

		it('tracks exposure and shows no entry point for control', async () => {
			provideEntryPoints(undefined);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(entryPoints.trackExposure).toHaveBeenCalled();
			expect(entryPoints.fetchPreferenceCount).not.toHaveBeenCalled();
			expect(queryByTestId('mcp-preferences-banner')).toBeNull();
			expect(queryByTestId('mcp-preferences-connection-row')).toBeNull();
		});

		it('tracks exposure again when the assigned variant arrives after mount', async () => {
			const variant = ref<string>();
			provideEntryPoints(undefined);
			entryPoints.trackExposure.mockImplementation(() => {
				void variant.value;
			});

			createComponent({ pinia });
			await waitAllPromises();
			variant.value = 'control';
			await nextTick();

			expect(entryPoints.trackExposure).toHaveBeenCalledTimes(2);
		});

		it('shows the banner to a user without preferences and opens the preferences page', async () => {
			provideEntryPoints('banner', 0);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(entryPoints.fetchPreferenceCount).toHaveBeenCalled();
			await userEvent.click(getByTestId('mcp-preferences-banner-button'));

			expect(entryPoints.trackEntryPointClicked).toHaveBeenCalledWith('banner');
			expect(routerPush).toHaveBeenCalledWith({ name: 'SettingsContextPreferences' });
		});

		it('dismisses the banner', async () => {
			provideEntryPoints('banner', 0);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();
			await userEvent.click(getByTestId('mcp-preferences-banner-dismiss'));

			expect(entryPoints.dismissBanner).toHaveBeenCalled();
		});

		it('hides the banner from a user with preferences', async () => {
			provideEntryPoints('banner', 2);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(queryByTestId('mcp-preferences-banner')).toBeNull();
		});

		it('does not load the count after the user dismissed the banner', async () => {
			provideEntryPoints('banner', 0);
			entryPoints.isBannerDismissed.mockReturnValue(true);

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(entryPoints.fetchPreferenceCount).not.toHaveBeenCalled();
			expect(queryByTestId('mcp-preferences-banner')).toBeNull();
		});

		it.each([
			[0, 'Tell connected clients how you like to build, like which nodes to avoid.', 'Set up'],
			[3, 'Connected clients follow your 3 preferences when they build with you.', 'Manage'],
		])('shows the connection row for %s preferences', async (count, description, buttonLabel) => {
			provideEntryPoints('connection_row', count);

			const { getByTestId } = createComponent({ pinia });
			await waitAllPromises();

			const row = getByTestId('mcp-preferences-connection-row');
			expect(row).toHaveTextContent(description);
			await userEvent.click(within(row).getByRole('button', { name: buttonLabel }));

			expect(entryPoints.trackEntryPointClicked).toHaveBeenCalledWith('connection_row');
			expect(routerPush).toHaveBeenCalledWith({ name: 'SettingsContextPreferences' });
		});

		it('hides the connection row and shows a toast error when the count does not load', async () => {
			provideEntryPoints('connection_row');
			entryPoints.fetchPreferenceCount.mockRejectedValueOnce(new Error('nope'));

			const { queryByTestId } = createComponent({ pinia });
			await waitAllPromises();

			expect(useToast().showError).toHaveBeenCalledWith(
				expect.anything(),
				'Could not load preferences',
			);
			expect(queryByTestId('mcp-preferences-connection-row')).toBeNull();
		});
	});
});
