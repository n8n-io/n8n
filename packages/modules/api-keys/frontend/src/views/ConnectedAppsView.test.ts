import type { ConnectedApp, ListConnectedAppsResponseDto } from '@n8n/api-types';
import { mockedStore, renderComponent } from '@n8n/frontend-test-utils';
import { getConnectedApps, revokeConnectedApp } from '@n8n/rest-api-client/api/connected-apps';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { setActivePinia } from 'pinia';

import ConnectedAppsView from './ConnectedAppsView.vue';

vi.mock('@n8n/rest-api-client/api/connected-apps', () => ({
	getConnectedApps: vi.fn(),
	revokeConnectedApp: vi.fn(),
}));

const { showError, showMessage } = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError, showMessage }) }));

const cli: ConnectedApp = {
	clientId: 'cli',
	name: 'n8n CLI (work-laptop)',
	grantedAt: Date.now(),
	lastUsedAt: null,
	scopes: ['tag:list', 'workflow:read'],
	status: 'active',
};
const jane = { id: 'u2', firstName: 'Jane', lastName: 'Doe', email: 'jane@n8n.io' };

function answer(items: ConnectedApp[], totals: ListConnectedAppsResponseDto['totals']) {
	return { items, count: items.length, totals };
}

async function renderPage({ isAdmin = false } = {}) {
	setActivePinia(createTestingPinia());
	mockedStore(useRBACStore).hasScope.mockImplementation(
		(scope) => isAdmin && scope === 'apiKey:manage',
	);
	mockedStore(useUsersStore).currentUserId = 'u1';
	renderComponent(ConnectedAppsView);
	await waitFor(() => expect(getConnectedApps).toHaveBeenCalled());
}

const lastQuery = () => vi.mocked(getConnectedApps).mock.lastCall?.[1];

describe('ConnectedAppsView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(revokeConnectedApp).mockResolvedValue({ success: true });
	});

	it('explains how to connect an app when there is none', async () => {
		vi.mocked(getConnectedApps).mockResolvedValue(answer([], { mine: 0 }));

		await renderPage();

		expect(await screen.findByTestId('connected-apps-empty')).toHaveTextContent('n8n-cli login');
		expect(screen.queryByTestId('connected-apps-table')).not.toBeInTheDocument();
	});

	it('shows the apps of the user, and no tabs without the admin permission', async () => {
		const signedOut = { ...cli, clientId: 'old', name: 'Old app', status: 'signed-out' as const };
		vi.mocked(getConnectedApps).mockResolvedValue(answer([cli, signedOut], { mine: 2 }));

		await renderPage();

		const names = await screen.findAllByTestId('connected-app-name');
		expect(names.map((name) => name.textContent)).toEqual(['n8n CLI (work-laptop)', 'Old app']);
		const statuses = screen.getAllByTestId('connected-app-status');
		expect(statuses.map((status) => status.textContent?.trim())).toEqual(['Active', 'Signed out']);
		expect(screen.queryByTestId('connected-apps-tabs')).not.toBeInTheDocument();
		expect(lastQuery()).toMatchObject({ ownership: 'mine', take: 10, skip: 0 });
	});

	it('lists the granted scopes of an app', async () => {
		vi.mocked(getConnectedApps).mockResolvedValue(answer([cli], { mine: 1 }));
		await renderPage();

		await userEvent.click(await screen.findByTestId('connected-app-scopes'));

		const dialog = await screen.findByRole('dialog');
		expect(within(dialog).getByText('tag:list')).toBeInTheDocument();
		expect(within(dialog).getByText('workflow:read')).toBeInTheDocument();
	});

	it('revokes an app after confirmation and reloads the list', async () => {
		vi.mocked(getConnectedApps)
			.mockResolvedValueOnce(answer([cli], { mine: 1 }))
			.mockResolvedValue(answer([], { mine: 0 }));
		await renderPage();

		await userEvent.click(await screen.findByTestId('connected-app-revoke'));
		const dialog = await screen.findByRole('dialog');
		expect(dialog).toHaveTextContent('Revoke access for "n8n CLI (work-laptop)"?');
		expect(revokeConnectedApp).not.toHaveBeenCalled();
		await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

		expect(revokeConnectedApp).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'cli', undefined);
		expect(await screen.findByTestId('connected-apps-empty')).toBeInTheDocument();
		expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
	});

	it('lets an admin revoke the app of another user, and names that user', async () => {
		vi.mocked(getConnectedApps).mockImplementation(async (_context, { ownership }) =>
			ownership === 'all'
				? answer([{ ...cli, owner: jane }], { mine: 0, all: 1 })
				: answer([], { mine: 0, all: 1 }),
		);
		await renderPage({ isAdmin: true });
		await screen.findByTestId('connected-apps-no-results');

		await userEvent.click(within(screen.getByTestId('connected-apps-tabs')).getByText('All'));
		await userEvent.click(await screen.findByTestId('connected-app-revoke'));

		const dialog = await screen.findByRole('dialog');
		expect(dialog).toHaveTextContent('Jane Doe');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));
		expect(revokeConnectedApp).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'cli', 'u2');
	});

	it('keeps the list and reports the error when the revoke fails', async () => {
		vi.mocked(getConnectedApps).mockResolvedValue(answer([cli], { mine: 1 }));
		vi.mocked(revokeConnectedApp).mockRejectedValue(new Error('no'));
		await renderPage();

		await userEvent.click(await screen.findByTestId('connected-app-revoke'));
		const dialog = await screen.findByRole('dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

		await waitFor(() => expect(showError).toHaveBeenCalled());
		expect(showMessage).not.toHaveBeenCalled();
		expect(screen.getByTestId('connected-app-name')).toBeInTheDocument();
	});

	it('searches by name from the first page', async () => {
		vi.mocked(getConnectedApps).mockResolvedValue(answer([cli], { mine: 1 }));
		await renderPage();
		const search = await screen.findByTestId('connected-apps-search');
		const input = search instanceof HTMLInputElement ? search : within(search).getByRole('textbox');

		await userEvent.type(input, 'laptop');

		await waitFor(() => expect(lastQuery()).toMatchObject({ name: 'laptop', skip: 0 }));
	});
});
