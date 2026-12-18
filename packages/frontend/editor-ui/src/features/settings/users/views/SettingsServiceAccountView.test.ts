import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountCredentialResponse, ServiceAccountResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import SettingsServiceAccountView from '@/features/settings/users/views/SettingsServiceAccountView.vue';

const api = vi.hoisted(() => ({
	getServiceAccount: vi.fn(),
	getServiceAccountCredentials: vi.fn(),
	createServiceAccountCredential: vi.fn(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => ({ params: { serviceAccountId: 'sa-1' }, query: {} }),
	useRouter: () => router,
}));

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
		api.getServiceAccount.mockResolvedValue(account());
		api.getServiceAccountCredentials.mockResolvedValue([]);
	});

	it('shows the account and its client ID', async () => {
		renderComponent();

		expect(
			await screen.findByRole('heading', { level: 1, name: 'Deploy bot' }),
		).toBeInTheDocument();
		expect(screen.getByText('Deploys workflows')).toBeInTheDocument();
		expect(screen.getByRole('textbox', { name: 'Client ID' })).toHaveValue('client-1');
		expect(api.getServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1');
	});

	it('shows the empty state when the account has no secret', async () => {
		renderComponent();

		expect(await screen.findByText('No client secrets yet')).toBeInTheDocument();
	});

	it('generates a secret and shows it one time', async () => {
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
		// The account has a secret now, so the empty state gives way to the button.
		expect(await screen.findByTestId('generate-client-secret-button')).toBeInTheDocument();
		expect(screen.queryByText('No client secrets yet')).not.toBeInTheDocument();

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
