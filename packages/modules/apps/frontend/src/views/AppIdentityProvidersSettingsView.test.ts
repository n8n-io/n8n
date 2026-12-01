import type { AppIdentityProviderResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';

import { deleteAppIdentityProvider, listAppIdentityProviders } from '../apps.api';
import AppIdentityProvidersSettingsView from './AppIdentityProvidersSettingsView.vue';

vi.mock('../apps.api');

const { confirm, showError } = vi.hoisted(() => ({ confirm: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));
vi.mock('@n8n/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({ set: vi.fn() }),
}));
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal()),
	useMessage: () => ({ confirm }),
}));

const redirectUrl = 'https://n8n.example.com/rest/apps/oidc/callback';
const provider: AppIdentityProviderResponse = {
	id: '22222222-2222-4222-8222-222222222222',
	name: 'Google',
	type: 'oidc',
	issuer: 'https://accounts.google.com',
	clientId: 'client',
	hasClientSecret: true,
	usedByAppCount: 2,
	createdAt: '2026-10-01T10:00:00.000Z',
	updatedAt: '2026-10-01T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(AppIdentityProvidersSettingsView, {
	global: { stubs: { AppIdentityProviderDialog: true } },
});

describe('AppIdentityProvidersSettingsView', () => {
	afterEach(() => vi.clearAllMocks());

	it('shows the redirect URL and each provider with its use', async () => {
		vi.mocked(listAppIdentityProviders).mockResolvedValue({ data: [provider], redirectUrl });
		const { findByTestId, getByDisplayValue } = renderComponent();

		const row = await findByTestId(`app-identity-provider-${provider.id}`);
		expect(row).toHaveTextContent('Google');
		expect(row).toHaveTextContent('https://accounts.google.com · Used by 2 apps');
		expect(getByDisplayValue(redirectUrl)).toBeVisible();
	});

	it('shows an empty state without providers', async () => {
		vi.mocked(listAppIdentityProviders).mockResolvedValue({ data: [], redirectUrl });
		const { findByTestId } = renderComponent();

		expect(await findByTestId('app-identity-providers-empty')).toBeVisible();
	});

	it('deletes a provider after confirmation and reloads the list', async () => {
		vi.mocked(listAppIdentityProviders).mockResolvedValue({ data: [provider], redirectUrl });
		confirm.mockResolvedValue('confirm');
		const { findByTestId } = renderComponent();

		await userEvent.click(await findByTestId('app-identity-provider-delete'));

		await waitFor(() =>
			expect(deleteAppIdentityProvider).toHaveBeenCalledWith(expect.anything(), provider.id),
		);
		await waitFor(() => expect(listAppIdentityProviders).toHaveBeenCalledTimes(2));
	});

	it('shows the error of a provider that apps still use', async () => {
		vi.mocked(listAppIdentityProviders).mockResolvedValue({ data: [provider], redirectUrl });
		vi.mocked(deleteAppIdentityProvider).mockRejectedValue(new Error('These apps use it'));
		confirm.mockResolvedValue('confirm');
		const { findByTestId } = renderComponent();

		await userEvent.click(await findByTestId('app-identity-provider-delete'));

		await waitFor(() => expect(showError).toHaveBeenCalled());
	});
});
