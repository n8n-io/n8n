import { fireEvent, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import OAuthClientsTable from './OAuthClientsTable.vue';
import { createOAuthClient } from '../../mcp.test.utils';

const { mockMcpStore, mockHasScope, mockShowMessage, mockShowError } = vi.hoisted(() => ({
	mockMcpStore: {
		openConnectPopover: vi.fn(),
		updateOAuthClientDetails: vi.fn(),
		oauthClientsOwnership: 'mine' as 'mine' | 'all',
		oauthClientTotals: { mine: 0 } as { mine: number; all?: number },
		oauthClientsPage: 0,
		oauthClientsPageSize: 10,
		oauthClientsCount: 0,
		oauthClientOwners: [] as Array<{
			id: string;
			firstName: string | null;
			lastName: string | null;
			email: string;
		}>,
	},
	mockHasScope: vi.fn().mockReturnValue(false),
	mockShowMessage: vi.fn(),
	mockShowError: vi.fn(),
}));

vi.mock('../../mcp.store', () => ({
	useMCPStore: () => mockMcpStore,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: mockShowMessage, showError: mockShowError }),
}));

vi.mock('@n8n/stores/rbac.store', () => ({
	useRBACStore: () => ({
		hasScope: mockHasScope,
	}),
}));

const createComponent = createComponentRenderer(OAuthClientsTable, {
	pinia: createTestingPinia(),
	global: {
		stubs: {
			N8nTimeAgo: {
				props: ['date'],
				template: '<span>{{ date }}</span>',
			},
		},
	},
});

describe('OAuthClientsTable', () => {
	afterEach(() => {
		vi.clearAllMocks();
		mockHasScope.mockReturnValue(false);
		mockMcpStore.oauthClientsOwnership = 'mine';
		mockMcpStore.oauthClientTotals = { mine: 0 };
		mockMcpStore.oauthClientsPage = 0;
		mockMcpStore.oauthClientsPageSize = 10;
		mockMcpStore.oauthClientsCount = 0;
		mockMcpStore.oauthClientOwners = [];
	});

	describe('Loading state', () => {
		it('should render loading skeleton when loading is true', () => {
			const { container, queryByTestId } = createComponent({
				props: {
					clients: [],
					loading: true,
				},
			});

			expect(container.querySelector('.n8n-loading')).toBeInTheDocument();
			expect(queryByTestId('oauth-clients-data-table')).not.toBeInTheDocument();
		});
	});

	describe('Empty state', () => {
		it('should show only the empty state (no toolbar/table) when there are no clients', () => {
			const { getByTestId, queryByTestId } = createComponent({
				props: {
					clients: [],
					loading: false,
				},
			});

			const empty = getByTestId('mcp-clients-empty');
			expect(empty).toBeVisible();
			expect(empty).toHaveTextContent('No clients connected yet');
			expect(empty).toHaveTextContent('Clients you connect will appear here');
			// The tabs, search/filters and table are hidden when there are no clients.
			expect(queryByTestId('mcp-clients-search')).not.toBeInTheDocument();
			expect(queryByTestId('oauth-clients-data-table')).not.toBeInTheDocument();
		});

		it('should keep the tabs for a manager with no own clients but clients under All', () => {
			mockHasScope.mockReturnValue(true);
			mockMcpStore.oauthClientTotals = { mine: 0, all: 3 };

			const { getByTestId, queryByTestId } = createComponent({
				props: {
					// The Mine view is empty, but clients exist under All.
					clients: [],
					loading: false,
				},
			});

			// No standalone empty state: the tabs must stay so the manager can switch to All.
			expect(queryByTestId('mcp-clients-empty')).not.toBeInTheDocument();
			expect(getByTestId('mcp-clients-tabs')).toBeVisible();
		});
	});

	describe('Client rendering', () => {
		it('should render client name and connection date', () => {
			const client = createOAuthClient({
				name: 'My OAuth Client',
				grantedAt: new Date('2025-10-15T10:30:00.000Z').getTime(),
			});

			const { getByTestId } = createComponent({
				props: {
					clients: [client],
					loading: false,
				},
			});

			expect(getByTestId('mcp-client-name')).toHaveTextContent('My OAuth Client');
			expect(getByTestId('mcp-client-created-at')).toBeVisible();
		});

		it('should render the client type for recognized clients', () => {
			const client = createOAuthClient({ name: 'Claude Code' });

			const { getByTestId } = createComponent({
				props: {
					clients: [client],
					loading: false,
				},
			});

			expect(getByTestId('mcp-client-type')).toHaveTextContent('CLI');
		});

		it('should summarize granted scopes in the access column', () => {
			const client = createOAuthClient({
				scopes: ['workflow:read', 'execution:read', 'tag:read'],
			});

			const { getByTestId } = createComponent({
				props: {
					clients: [client],
					loading: false,
				},
			});

			expect(getByTestId('mcp-client-access')).toHaveTextContent(
				'List workflows, Get execution details +1',
			);
		});

		it('should render multiple clients in the table', () => {
			const clients = [
				createOAuthClient({ id: 'client-1', name: 'First Client' }),
				createOAuthClient({ id: 'client-2', name: 'Second Client' }),
				createOAuthClient({ id: 'client-3', name: 'Third Client' }),
			];

			const { getAllByTestId } = createComponent({
				props: {
					clients,
					loading: false,
				},
			});

			const clientNames = getAllByTestId('mcp-client-name');
			expect(clientNames).toHaveLength(3);
			expect(clientNames[0]).toHaveTextContent('First Client');
			expect(clientNames[1]).toHaveTextContent('Second Client');
			expect(clientNames[2]).toHaveTextContent('Third Client');
		});
	});

	describe('Mine/All tabs', () => {
		it('should not render tabs for users without mcp:manage', () => {
			const { queryByTestId } = createComponent({
				props: {
					clients: [createOAuthClient()],
					loading: false,
				},
			});

			expect(queryByTestId('mcp-clients-tabs')).not.toBeInTheDocument();
		});

		it('should render tabs with unfiltered totals for managers', () => {
			mockHasScope.mockReturnValue(true);
			mockMcpStore.oauthClientTotals = { mine: 2, all: 5 };

			const { getByTestId } = createComponent({
				props: {
					clients: [createOAuthClient()],
					loading: false,
				},
			});

			const tabs = getByTestId('mcp-clients-tabs');
			expect(tabs).toHaveTextContent('Mine');
			expect(tabs).toHaveTextContent('2');
			expect(tabs).toHaveTextContent('All');
			expect(tabs).toHaveTextContent('5');
		});

		it('should emit update:ownership when switching tabs', async () => {
			mockHasScope.mockReturnValue(true);
			mockMcpStore.oauthClientTotals = { mine: 1, all: 2 };

			const { getByText, emitted } = createComponent({
				props: {
					clients: [createOAuthClient()],
					loading: false,
				},
			});

			await userEvent.click(getByText('All'));

			expect(emitted('update:ownership')).toEqual([['all']]);
		});
	});

	describe('Search and filters', () => {
		beforeEach(() => {
			// disable the search debounce so assertions can run synchronously
			sessionStorage.setItem('N8N_DEBOUNCE_MULTIPLIER', '0');
		});

		afterEach(() => {
			sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER');
		});

		it('should emit the debounced search term so the parent can filter server-side', async () => {
			mockMcpStore.oauthClientsCount = 2;

			const { getByTestId, emitted } = createComponent({
				props: {
					clients: [
						createOAuthClient({ id: 'client-1', name: 'Claude Code' }),
						createOAuthClient({ id: 'client-2', name: 'Cursor' }),
					],
					loading: false,
				},
			});

			await userEvent.type(getByTestId('mcp-clients-search'), 'cursor');

			await waitFor(() => {
				const emissions = emitted('update:filters') as Array<[{ search: string }]>;
				expect(emissions).toBeTruthy();
				expect(emissions[emissions.length - 1][0].search).toBe('cursor');
			});
		});

		it('should show a no-results message when a search filters the set to empty', async () => {
			// Start with a client so the toolbar (and its search) is available.
			mockMcpStore.oauthClientsCount = 1;

			const { getByTestId, rerender } = createComponent({
				props: {
					clients: [createOAuthClient({ name: 'Claude Code' })],
					loading: false,
				},
			});

			await userEvent.type(getByTestId('mcp-clients-search'), 'nothing matches this');

			// The server matched nothing: the parent pushes an empty result set back.
			mockMcpStore.oauthClientsCount = 0;
			await rerender({ clients: [], loading: false });

			await waitFor(() => {
				expect(getByTestId('mcp-clients-no-results')).toBeVisible();
			});
		});
	});

	describe('Connected by column', () => {
		it('should not render the owner column in the mine view', () => {
			const { queryByTestId } = createComponent({
				props: {
					clients: [createOAuthClient()],
					loading: false,
				},
			});

			expect(queryByTestId('mcp-client-owner-cell')).not.toBeInTheDocument();
		});

		it('should render the owner in the all view', () => {
			mockHasScope.mockReturnValue(true);
			mockMcpStore.oauthClientsOwnership = 'all';

			const { getByTestId } = createComponent({
				props: {
					clients: [
						createOAuthClient({
							owner: { id: 'user-1', firstName: 'Jane', lastName: 'Doe', email: 'jane@n8n.io' },
						}),
					],
					loading: false,
				},
			});

			expect(getByTestId('mcp-client-owner-cell')).toHaveTextContent('Jane Doe');
		});
	});

	describe('Actions', () => {
		it('should emit revokeClient event when the revoke button is clicked', async () => {
			const client = createOAuthClient({ name: 'Client to Revoke' });

			const { getByTestId, emitted } = createComponent({
				props: {
					clients: [client],
					loading: false,
				},
			});

			await userEvent.click(getByTestId('mcp-oauth-client-revoke-button'));

			expect(emitted('revokeClient')).toBeTruthy();
			expect(emitted('revokeClient')[0]).toEqual([client]);
		});
	});

	describe('Details modal', () => {
		it('should open the details modal when a row is clicked', async () => {
			const client = createOAuthClient({
				name: 'Cursor',
				scopes: ['workflow:read', 'workflow:write', 'execution:read'],
			});

			const { getByTestId, queryByTestId } = createComponent({
				props: {
					clients: [client],
					loading: false,
					scopeTools: {
						'workflow:read': ['search_workflows', 'search_nodes'],
						'workflow:write': ['update_workflow', 'search_nodes'],
						'execution:read': ['get_workflow_execution'],
					},
				},
			});

			expect(queryByTestId('mcp-client-details-modal')).not.toBeInTheDocument();

			await userEvent.click(getByTestId('mcp-client-name'));

			const modal = document.querySelector('[data-test-id="mcp-client-details-modal"]');
			expect(modal).not.toBeNull();

			// access is listed plainly, one human-readable line per granted scope
			expect(
				within(modal as HTMLElement).getByTestId('mcp-client-details-access'),
			).toBeInTheDocument();
			expect(
				within(modal as HTMLElement).getByTestId('mcp-client-details-scope-workflow:read'),
			).toBeInTheDocument();
			expect(
				within(modal as HTMLElement).getByTestId('mcp-client-details-scope-workflow:write'),
			).toBeInTheDocument();
			expect(
				within(modal as HTMLElement).getByTestId('mcp-client-details-scope-execution:read'),
			).toBeInTheDocument();
		});

		it('should emit revokeClient from the details modal revoke button', async () => {
			const client = createOAuthClient({ name: 'Client to Revoke' });

			const { getByTestId, emitted } = createComponent({
				props: {
					clients: [client],
					loading: false,
				},
			});

			await userEvent.click(getByTestId('mcp-client-name'));

			const revokeButton = document.querySelector(
				'[data-test-id="mcp-client-details-revoke"]',
			) as HTMLElement;
			expect(revokeButton).not.toBeNull();
			await userEvent.click(revokeButton);

			expect(emitted('revokeClient')).toBeTruthy();
			expect(emitted('revokeClient')[0]).toEqual([client]);
		});

		const getModal = () =>
			document.querySelector('[data-test-id="mcp-client-details-modal"]') as HTMLElement;

		it('should let a manager edit and save the display name and description', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude', description: null });
			mockMcpStore.updateOAuthClientDetails.mockResolvedValue({
				...client,
				displayName: 'Marketing assistant',
				description: 'Used by the marketing team',
			});

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const saveButton = modal.getByTestId('mcp-client-details-save');
			expect(saveButton).toBeDisabled();

			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			expect(nameInput).toHaveValue('Claude');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, '  Marketing assistant ');
			await userEvent.type(
				modal.getByTestId('mcp-client-details-description-input'),
				'Used by the marketing team',
			);
			await userEvent.click(saveButton);

			expect(mockMcpStore.updateOAuthClientDetails).toHaveBeenCalledWith(
				client,
				{
					displayName: 'Marketing assistant',
					description: 'Used by the marketing team',
				},
				{ refreshList: true },
			);
			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			await waitFor(() => {
				expect(getModal()).toHaveTextContent('Marketing assistant');
			});
			expect(modal.getByTestId('mcp-client-details-registered-name')).toHaveTextContent('Claude');
			expect(modal.getByTestId('mcp-client-details-description-input')).toHaveValue(
				'Used by the marketing team',
			);
		});

		it('should send only the changed fields and clear an emptied description', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude', description: 'Old note' });
			mockMcpStore.updateOAuthClientDetails.mockResolvedValue({ ...client, description: null });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			await userEvent.clear(modal.getByTestId('mcp-client-details-description-input'));
			await userEvent.click(modal.getByTestId('mcp-client-details-save'));

			expect(mockMcpStore.updateOAuthClientDetails).toHaveBeenCalledWith(
				client,
				{ description: null },
				{ refreshList: true },
			);
		});

		it('should keep showing another client opened while an earlier save was in flight', async () => {
			mockHasScope.mockReturnValue(true);
			const claude = createOAuthClient({ id: 'client-1', name: 'Claude' });
			const cursor = createOAuthClient({ id: 'client-2', name: 'Cursor' });
			let resolveSave!: (value: typeof claude) => void;
			mockMcpStore.updateOAuthClientDetails.mockReturnValue(
				new Promise((resolve) => {
					resolveSave = resolve;
				}),
			);

			const { getAllByTestId } = createComponent({
				props: { clients: [claude, cursor], loading: false },
			});

			await userEvent.click(getAllByTestId('mcp-client-name')[0]);
			const nameInput = within(getModal()).getByTestId('mcp-client-details-name-input');
			await userEvent.type(nameInput, ' 2');
			await userEvent.click(within(getModal()).getByTestId('mcp-client-details-save'));

			// Close the modal and open the other client before the save finishes.
			await userEvent.keyboard('{Escape}');
			await userEvent.click(getAllByTestId('mcp-client-name')[1]);
			await waitFor(() => {
				expect(within(getModal()).getByTestId('mcp-client-details-name-input')).toHaveValue(
					'Cursor',
				);
			});

			resolveSave({ ...claude, displayName: 'Claude 2' });
			await waitFor(() => {
				expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			});

			expect(within(getModal()).getByTestId('mcp-client-details-name-input')).toHaveValue('Cursor');
			expect(getModal()).not.toHaveTextContent('Claude 2');
		});

		it('should lock the name and description inputs while a save is in flight', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude', description: null });
			let resolveSave!: (value: typeof client) => void;
			mockMcpStore.updateOAuthClientDetails.mockReturnValue(
				new Promise((resolve) => {
					resolveSave = resolve;
				}),
			);

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			const descriptionInput = modal.getByTestId('mcp-client-details-description-input');
			await userEvent.type(nameInput, ' 2');
			await userEvent.click(modal.getByTestId('mcp-client-details-save'));

			await waitFor(() => {
				expect(nameInput).toBeDisabled();
			});
			expect(descriptionInput).toBeDisabled();

			resolveSave({ ...client, displayName: 'Claude 2' });
			await waitFor(() => {
				expect(nameInput).toBeEnabled();
			});
			expect(descriptionInput).toBeEnabled();
			expect(nameInput).toHaveValue('Claude 2');
		});

		it('should not save on the Enter that commits an IME composition', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude' });
			mockMcpStore.updateOAuthClientDetails.mockResolvedValue({ ...client, displayName: '名前' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const nameInput = within(getModal()).getByTestId('mcp-client-details-name-input');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, '名前');

			await fireEvent.keyDown(nameInput, { key: 'Enter', isComposing: true });
			await fireEvent.keyDown(nameInput, { key: 'Enter', keyCode: 229 });
			expect(mockMcpStore.updateOAuthClientDetails).not.toHaveBeenCalled();

			await fireEvent.keyDown(nameInput, { key: 'Enter' });
			expect(mockMcpStore.updateOAuthClientDetails).toHaveBeenCalledWith(
				client,
				{ displayName: '名前' },
				{ refreshList: true },
			);
		});

		it('should reset to the registered name when the name is cleared', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude', displayName: 'Marketing assistant' });
			mockMcpStore.updateOAuthClientDetails.mockResolvedValue({ ...client, displayName: null });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			expect(nameInput).toHaveValue('Marketing assistant');
			await userEvent.clear(nameInput);
			await userEvent.click(modal.getByTestId('mcp-client-details-save'));

			expect(mockMcpStore.updateOAuthClientDetails).toHaveBeenCalledWith(
				client,
				{ displayName: null },
				{ refreshList: true },
			);
			await waitFor(() => {
				expect(nameInput).toHaveValue('Claude');
			});
			expect(getModal()).not.toHaveTextContent('Marketing assistant');
			expect(modal.queryByTestId('mcp-client-details-registered-name')).not.toBeInTheDocument();
		});

		it('should count the name length in code points, like the registered name', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			const saveButton = modal.getByTestId('mcp-client-details-save');

			// Each rocket is one code point but two UTF-16 code units.
			await userEvent.clear(nameInput);
			await userEvent.click(nameInput);
			await userEvent.paste('🚀'.repeat(255));
			expect(nameInput).toHaveValue('🚀'.repeat(255));
			expect(saveButton).toBeEnabled();
			expect(modal.queryByTestId('mcp-client-details-name-too-long')).not.toBeInTheDocument();
			expect(nameInput).not.toHaveAttribute('aria-invalid');

			await userEvent.paste('🚀');
			expect(modal.getByTestId('mcp-client-details-name-too-long')).toBeInTheDocument();
		});

		it('should validate the name on save and link the error to the input', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			const saveButton = modal.getByTestId('mcp-client-details-save');

			await userEvent.clear(nameInput);
			await userEvent.click(nameInput);
			await userEvent.paste('a'.repeat(256));

			const error = modal.getByTestId('mcp-client-details-name-too-long');
			expect(nameInput).toHaveAttribute('aria-invalid', 'true');
			expect(nameInput.getAttribute('aria-describedby')?.split(' ')).toContain(error.id);
			expect(nameInput).toHaveAccessibleDescription(error.textContent?.trim());

			expect(saveButton).toBeEnabled();
			await userEvent.click(saveButton);
			expect(mockMcpStore.updateOAuthClientDetails).not.toHaveBeenCalled();
			expect(nameInput).toHaveFocus();

			await fireEvent.keyDown(nameInput, { key: 'Enter' });
			expect(mockMcpStore.updateOAuthClientDetails).not.toHaveBeenCalled();
		});

		it('should link the registered name hint to the name input', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude', displayName: 'Marketing assistant' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const hint = modal.getByTestId('mcp-client-details-registered-name');
			expect(modal.getByTestId('mcp-client-details-name-input')).toHaveAttribute(
				'aria-describedby',
				hint.id,
			);
		});

		it('should not enable save for a registered name with spaces at either end', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: ' Claude ' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			expect(modal.getByTestId('mcp-client-details-save')).toBeDisabled();

			await fireEvent.keyDown(modal.getByTestId('mcp-client-details-name-input'), {
				key: 'Enter',
			});
			expect(mockMcpStore.updateOAuthClientDetails).not.toHaveBeenCalled();
		});

		it('should keep a stored display name that equals the trimmed registered name', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: ' Claude ', displayName: 'Claude' });
			mockMcpStore.updateOAuthClientDetails.mockResolvedValue({
				...client,
				description: 'Used by the marketing team',
			});

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const saveButton = modal.getByTestId('mcp-client-details-save');
			expect(saveButton).toBeDisabled();

			await userEvent.type(
				modal.getByTestId('mcp-client-details-description-input'),
				'Used by the marketing team',
			);
			await userEvent.click(saveButton);

			expect(mockMcpStore.updateOAuthClientDetails).toHaveBeenCalledWith(
				client,
				{ description: 'Used by the marketing team' },
				{ refreshList: true },
			);
		});

		it('should not allow saving the registered name as a display name', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			await userEvent.clear(nameInput);
			await userEvent.type(nameInput, ' Claude ');

			expect(modal.getByTestId('mcp-client-details-save')).toBeDisabled();
		});

		it('should show the display name and keep the brand of the registered name', async () => {
			const client = createOAuthClient({ name: 'Claude Code', displayName: 'Release bot' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			expect(getByTestId('mcp-client-name')).toHaveTextContent('Release bot');
			expect(getByTestId('mcp-client-type')).toBeInTheDocument();
		});

		it('should show an error and keep the edits when saving fails', async () => {
			mockHasScope.mockReturnValue(true);
			const client = createOAuthClient({ name: 'Claude' });
			const error = new Error('network');
			mockMcpStore.updateOAuthClientDetails.mockRejectedValue(error);

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());
			const nameInput = modal.getByTestId('mcp-client-details-name-input');
			await userEvent.type(nameInput, ' 2');
			await userEvent.click(modal.getByTestId('mcp-client-details-save'));

			expect(mockShowError).toHaveBeenCalledWith(error, expect.any(String));
			expect(nameInput).toHaveValue('Claude 2');
		});

		it('should show the description read-only to users without mcp:manage', async () => {
			const client = createOAuthClient({ name: 'Claude', description: 'Used by the team' });

			const { getByTestId } = createComponent({
				props: { clients: [client], loading: false },
			});

			// The description is shown in the modal only, not in the table.
			expect(getByTestId('oauth-clients-data-table')).not.toHaveTextContent('Used by the team');

			await userEvent.click(getByTestId('mcp-client-name'));
			const modal = within(getModal());

			expect(modal.getByTestId('mcp-client-details-description')).toHaveTextContent(
				'Used by the team',
			);
			expect(modal.queryByTestId('mcp-client-details-name-input')).not.toBeInTheDocument();
			expect(modal.queryByTestId('mcp-client-details-description-input')).not.toBeInTheDocument();
			expect(modal.queryByTestId('mcp-client-details-save')).not.toBeInTheDocument();
		});
	});
});
