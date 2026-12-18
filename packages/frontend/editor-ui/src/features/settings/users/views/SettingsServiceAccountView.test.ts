import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountCredentialResponse, ServiceAccountResponse } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createComponentRenderer } from '@/__tests__/render';
import SettingsServiceAccountView from '@/features/settings/users/views/SettingsServiceAccountView.vue';

const api = vi.hoisted(() => ({
	getServiceAccount: vi.fn(),
	getServiceAccountCredentials: vi.fn(),
	createServiceAccountCredential: vi.fn(),
	revokeServiceAccountCredential: vi.fn(),
	disableServiceAccount: vi.fn(),
	enableServiceAccount: vi.fn(),
	deleteServiceAccount: vi.fn(),
	updateServiceAccount: vi.fn(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
/** Most tests are about the secrets, so they open that tab. The identity tests clear the query. */
/**
 * Most tests are about the secrets, so they open that tab. The identity tests clear the query.
 * The route is reactive, so that a test can change the tab.
 */
const state = vi.hoisted(() => ({
	route: undefined as unknown as { params: Record<string, string>; query: Record<string, string> },
}));
vi.mock('vue-router', async (importOriginal) => {
	const { reactive } = await import('vue');
	state.route = reactive({ params: { serviceAccountId: 'sa-1' }, query: {} });
	return {
		...(await importOriginal<typeof import('vue-router')>()),
		useRoute: () => state.route,
		useRouter: () => router,
	};
});

// The admin can change the account.
vi.mock('@/app/utils/rbac/permissions', () => ({ hasPermission: () => true }));

vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({ set: vi.fn() }),
}));

const toast = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

// The dialogs teleport out of the tree (Reka UI portals), and the link needs a router, so
// replace them with inline pass-throughs.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const passThrough = (name: string) => ({ name, template: '<div><slot /></div>' });
	return {
		...actual,
		N8nLink: { name: 'N8nLink', template: '<a><slot /></a>' },
		N8nDialog: {
			name: 'N8nDialog',
			props: { open: Boolean },
			template: '<div v-if="open" role="dialog" v-bind="$attrs"><slot /></div>',
		},
		N8nDialogHeader: passThrough('N8nDialogHeader'),
		N8nDialogTitle: passThrough('N8nDialogTitle'),
		N8nActionDropdown: {
			name: 'N8nActionDropdown',
			props: { items: { type: Array, required: true } },
			emits: ['select'],
			template: `
				<div>
					<button
						v-for="item in items"
						:key="item.id"
						:data-test-id="'page-action-' + item.id"
						@click="$emit('select', item.id)"
					/>
				</div>
			`,
		},
		N8nAlertDialog: {
			name: 'N8nAlertDialog',
			props: { open: Boolean, title: String, actionLabel: String },
			emits: ['action', 'cancel'],
			template: `
				<div v-if="open" role="alertdialog">
					<h2>{{ title }}</h2>
					<slot />
					<button data-test-id="confirm-action" @click="$emit('action')">{{ actionLabel }}</button>
					<button data-test-id="confirm-cancel" @click="$emit('cancel')" />
				</div>
			`,
		},
	};
});

const account = (overrides: Partial<ServiceAccountResponse> = {}): ServiceAccountResponse => ({
	id: 'sa-1',
	name: 'Deploy bot',
	description: 'Deploys workflows',
	role: 'global:member',
	clientId: 'client-1',
	disabled: false,
	lastUsedAt: null,
	projects: [],
	createdAt: '2026-01-01T00:00:00.000Z',
	createdBy: null,
	...overrides,
});

const credential = (
	id: string,
	overrides: Partial<ServiceAccountCredentialResponse> = {},
): ServiceAccountCredentialResponse => ({
	id,
	name: `Secret ${id}`,
	type: 'client_secret',
	status: 'active',
	createdAt: '2026-01-01T00:00:00.000Z',
	createdBy: null,
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
	revokedBy: null,
	...overrides,
});

const renderComponent = createComponentRenderer(SettingsServiceAccountView, {
	pinia: createTestingPinia(),
});

describe('SettingsServiceAccountView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		state.route.query = { tab: 'secrets' };
		api.getServiceAccount.mockResolvedValue(account());
		api.getServiceAccountCredentials.mockResolvedValue([]);
	});

	it('shows the account and its client ID', async () => {
		state.route.query = {};
		renderComponent();

		expect(
			await screen.findByRole('heading', { level: 1, name: 'Deploy bot' }),
		).toBeInTheDocument();
		expect(screen.getByText('Deploys workflows')).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Client ID' })).toHaveValue('client-1');
		expect(api.getServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1');
	});

	it('shows the empty state and the count when the account has no secret', async () => {
		renderComponent();

		expect(await screen.findByText('No client secrets yet')).toBeInTheDocument();
		expect(screen.getByTestId('client-secrets-count')).toHaveTextContent('0 of 5 active');
	});

	it('generates a secret, shows it one time, and lists it', async () => {
		api.createServiceAccountCredential.mockResolvedValue({
			credential: credential('c1', { name: 'Production releases' }),
			clientId: 'client-1',
			clientSecret: 'the-generated-secret',
		});
		renderComponent();
		await userEvent.click(await screen.findByRole('button', { name: 'Generate client secret' }));
		api.getServiceAccountCredentials.mockResolvedValue([credential('c1')]);

		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Production releases');
		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		const reveal = await screen.findByTestId('client-secret-reveal-dialog');
		expect(within(reveal).getByRole('textbox', { name: 'Client secret' })).toHaveValue(
			'the-generated-secret',
		);
		// Session recordings must not capture the secret. The client ID is not a secret.
		expect(
			within(reveal).getByRole('textbox', { name: 'Client secret' }).closest('.ph-no-capture'),
		).not.toBeNull();
		expect(api.createServiceAccountCredential).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
			name: 'Production releases',
		});
		expect(await screen.findByTestId('client-secrets-table')).toBeInTheDocument();

		await userEvent.click(within(reveal).getByTestId('client-secret-reveal-done'));
		expect(screen.queryByTestId('client-secret-reveal-dialog')).not.toBeInTheDocument();
	});

	it('shows an error and no empty state when the secrets cannot load', async () => {
		api.getServiceAccountCredentials.mockRejectedValue(new Error('network'));

		renderComponent();

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t load the client secrets',
			),
		);
		expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
		expect(screen.queryByText('No client secrets yet')).not.toBeInTheDocument();
	});

	it('offers a retry and the generate action when the secrets cannot load', async () => {
		api.getServiceAccountCredentials.mockRejectedValueOnce(new Error('network'));
		renderComponent();

		expect(await screen.findByTestId('client-secrets-load-error')).toBeInTheDocument();
		expect(screen.getByTestId('generate-client-secret-button')).toBeInTheDocument();
		api.getServiceAccountCredentials.mockResolvedValue([]);
		await userEvent.click(screen.getByTestId('client-secrets-retry'));

		expect(await screen.findByText('No client secrets yet')).toBeInTheDocument();
		expect(screen.queryByTestId('client-secrets-load-error')).not.toBeInTheDocument();
	});

	it('goes back to the service accounts tab', async () => {
		renderComponent();
		await screen.findByRole('heading', { level: 1 });

		await userEvent.click(screen.getByRole('button', { name: 'Back to Service accounts' }));

		expect(router.push).toHaveBeenCalledWith({ name: 'UsersSettings', query: { tab: 'service' } });
	});

	it('lists the secrets with the count of active ones and the hint to rotate', async () => {
		api.getServiceAccountCredentials.mockResolvedValue([
			credential('c1'),
			credential('c2', { status: 'revoked', revokedAt: '2026-02-01T00:00:00.000Z' }),
		]);

		renderComponent();

		expect(await screen.findByTestId('client-secrets-count')).toHaveTextContent('1 of 5 active');
		expect(screen.getByText(/To rotate a secret/)).toBeInTheDocument();
		expect(screen.getByTestId('generate-client-secret-button')).not.toBeDisabled();
	});

	it('stops new secrets at the limit of active secrets', async () => {
		api.getServiceAccountCredentials.mockResolvedValue(
			['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => credential(id)),
		);

		renderComponent();

		const notice = await screen.findByTestId('client-secrets-limit');
		const generate = screen.getByTestId('generate-client-secret-button');
		// The button stays focusable, so keyboard and screen reader users reach it and hear why it
		// is off: it refers to the notice.
		expect(generate).not.toHaveAttribute('disabled');
		expect(generate).toHaveAttribute('aria-disabled', 'true');
		expect(generate).toHaveAttribute('aria-describedby', notice.id);
		expect(notice.id).not.toBe('');
		generate.focus();
		expect(generate).toHaveFocus();

		await userEvent.click(generate);
		expect(screen.queryByTestId('generate-client-secret-dialog')).not.toBeInTheDocument();
	});

	it('keeps the revoke dialog open on Cancel while the revoke runs', async () => {
		api.getServiceAccountCredentials.mockResolvedValue([credential('c1')]);
		let answer: (value: unknown) => void = () => {};
		api.revokeServiceAccountCredential.mockImplementationOnce(
			async () => await new Promise((resolve) => (answer = resolve)),
		);
		renderComponent();
		await userEvent.click(await screen.findByTestId('revoke-client-secret-c1'));
		await userEvent.click(screen.getByTestId('confirm-action'));

		await userEvent.click(screen.getByTestId('confirm-cancel'));
		expect(screen.getByText('Revoke client secret?')).toBeInTheDocument();

		answer(credential('c1', { status: 'revoked' }));
		await waitFor(() =>
			expect(toast.showToast).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Client secret revoked', message: 'Secret c1' }),
			),
		);
		expect(toast.showError).not.toHaveBeenCalled();
	});

	it('names the secret and its creation in the revoke dialog', async () => {
		api.getServiceAccountCredentials.mockResolvedValue([
			credential('c1', {
				name: 'Design team',
				createdAt: new Date(2026, 11, 14, 9, 28).toISOString(),
				createdBy: { id: 'u-1', firstName: 'Jan', lastName: 'Ostrowka', email: 'jan@example.com' },
			}),
			credential('c2', { createdAt: new Date(2026, 11, 15, 10, 5).toISOString() }),
		]);
		renderComponent();

		await userEvent.click(await screen.findByTestId('revoke-client-secret-c1'));
		const details = screen.getByTestId('revoke-client-secret-details');
		expect(details).toHaveTextContent('Design team');
		expect(details).toHaveTextContent('Created 14 Dec 2026, 09:28 by Jan Ostrowka');

		await userEvent.click(screen.getByTestId('confirm-cancel'));
		await userEvent.click(screen.getByTestId('revoke-client-secret-c2'));
		// n8n created the second secret, so its line has no name.
		expect(screen.getByTestId('revoke-client-secret-details')).toHaveTextContent(
			/Created 15 Dec 2026, 10:05$/,
		);
	});

	it('revokes a secret after a confirmation', async () => {
		api.getServiceAccountCredentials.mockResolvedValue([credential('c1')]);
		renderComponent();
		await userEvent.click(await screen.findByTestId('revoke-client-secret-c1'));

		expect(screen.getByText('Revoke client secret?')).toBeInTheDocument();
		await userEvent.click(screen.getByTestId('confirm-action'));

		await waitFor(() =>
			expect(api.revokeServiceAccountCredential).toHaveBeenCalledWith(
				expect.anything(),
				'sa-1',
				'c1',
			),
		);
		expect(toast.showToast).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Client secret revoked', message: 'Secret c1' }),
		);
		expect(api.getServiceAccountCredentials).toHaveBeenCalledTimes(2);
	});

	it('offers disable and delete in the menu of the page, and enable for a disabled account', async () => {
		renderComponent();
		await screen.findByRole('heading', { level: 1 });

		expect(screen.getByTestId('page-action-disable')).toBeInTheDocument();
		expect(screen.getByTestId('page-action-delete')).toBeInTheDocument();
		expect(screen.queryByTestId('page-action-open')).not.toBeInTheDocument();
		expect(screen.queryByTestId('page-action-enable')).not.toBeInTheDocument();
	});

	it('disables the account from the page after a confirmation, and shows the new state', async () => {
		renderComponent();
		await screen.findByRole('heading', { level: 1 });
		api.getServiceAccount.mockResolvedValue(account({ disabled: true }));

		await userEvent.click(screen.getByTestId('page-action-disable'));
		expect(screen.getByText('Disable Deploy bot?')).toBeInTheDocument();
		await userEvent.click(screen.getByTestId('confirm-action'));

		await waitFor(() =>
			expect(api.disableServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1'),
		);
		expect(await screen.findByTestId('page-action-enable')).toBeInTheDocument();
		expect(toast.showToast).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Service account disabled', message: 'Deploy bot' }),
		);
	});

	it('enables a disabled account from the page without a confirmation', async () => {
		api.getServiceAccount.mockResolvedValue(account({ disabled: true }));
		renderComponent();
		await screen.findByRole('heading', { level: 1 });
		api.getServiceAccount.mockResolvedValue(account());

		await userEvent.click(screen.getByTestId('page-action-enable'));

		await waitFor(() =>
			expect(api.enableServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1'),
		);
		expect(await screen.findByTestId('page-action-disable')).toBeInTheDocument();
	});

	it('deletes the account from the page after a confirmation, and goes back to the list', async () => {
		renderComponent();
		await screen.findByRole('heading', { level: 1 });

		await userEvent.click(screen.getByTestId('page-action-delete'));
		expect(screen.getByText('Delete Deploy bot?')).toBeInTheDocument();
		await userEvent.click(screen.getByTestId('confirm-action'));

		await waitFor(() =>
			expect(api.deleteServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1'),
		);
		expect(router.push).toHaveBeenCalledWith({ name: 'UsersSettings', query: { tab: 'service' } });
	});

	it('opens on the Identity tab, and puts the secrets tab in the URL', async () => {
		state.route.query = {};
		renderComponent();

		expect(await screen.findByTestId('service-account-identity')).toBeInTheDocument();
		expect(screen.queryByTestId('client-secrets-empty-state')).not.toBeInTheDocument();

		await userEvent.click(
			screen.getByText('Client secrets', { selector: '[role="tab"] *, [role="tab"]' }),
		);

		expect(router.replace).toHaveBeenCalledWith({ query: { tab: 'secrets' } });
	});

	it('shows the new name in the header after the identity changes', async () => {
		state.route.query = {};
		api.updateServiceAccount.mockResolvedValue(account({ name: 'Release bot' }));
		renderComponent();
		const name = await screen.findByRole('textbox', { name: 'Name' });

		await userEvent.clear(name);
		await userEvent.type(name, 'Release bot');
		await userEvent.tab();

		expect(
			await screen.findByRole('heading', { level: 1, name: 'Release bot' }),
		).toBeInTheDocument();
	});

	it('shows the new name in the header when the save ends after a tab change', async () => {
		state.route.query = {};
		const answer = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValue(answer.promise);
		renderComponent();
		const name = await screen.findByRole('textbox', { name: 'Name' });

		await userEvent.clear(name);
		await userEvent.type(name, 'Release bot');
		await userEvent.tab();
		// The user opens the secrets before the save returns.
		state.route.query = { tab: 'secrets' };
		await screen.findByTestId('client-secrets-empty-state');
		answer.resolve(account({ name: 'Release bot' }));

		expect(
			await screen.findByRole('heading', { level: 1, name: 'Release bot' }),
		).toBeInTheDocument();
	});

	it('tells that a disabled account cannot sign in, and enables it from the notice', async () => {
		api.getServiceAccount.mockResolvedValue(account({ disabled: true }));
		renderComponent();

		const notice = await screen.findByTestId('service-account-disabled-notice');
		expect(notice).toHaveTextContent(
			'This account can’t sign in or access resources while disabled',
		);
		api.getServiceAccount.mockResolvedValue(account());
		await userEvent.click(screen.getByTestId('service-account-enable'));

		await waitFor(() =>
			expect(api.enableServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1'),
		);
		await waitFor(() =>
			expect(screen.queryByTestId('service-account-disabled-notice')).not.toBeInTheDocument(),
		);
	});

	it('shows no disabled notice for an enabled account', async () => {
		renderComponent();
		await screen.findByRole('heading', { level: 1 });

		expect(screen.queryByTestId('service-account-disabled-notice')).not.toBeInTheDocument();
	});

	it('shows the client ID next to the secrets, without a second title', async () => {
		renderComponent();

		expect(await screen.findByTestId('client-secrets-client-id')).toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: 'Client secrets' })).not.toBeInTheDocument();
	});

	it('shows an error when the account cannot load', async () => {
		api.getServiceAccount.mockRejectedValue(new Error('not found'));

		renderComponent();

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t load the service account',
			),
		);
		expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
	});

	it('offers a retry when the account cannot load, and shows the account after it', async () => {
		api.getServiceAccount.mockRejectedValueOnce(new Error('network'));
		renderComponent();

		expect(await screen.findByTestId('service-account-load-error')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

		expect(
			await screen.findByRole('heading', { level: 1, name: 'Deploy bot' }),
		).toBeInTheDocument();
		expect(screen.queryByTestId('service-account-load-error')).not.toBeInTheDocument();
	});
});
