import type { AppIdentityProviderResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';

import { createAppIdentityProvider, updateAppIdentityProvider } from '../../apps.api';
import AppIdentityProviderDialog from './AppIdentityProviderDialog.vue';

vi.mock('../../apps.api');
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: vi.fn() }) }));

const provider: AppIdentityProviderResponse = {
	id: '22222222-2222-4222-8222-222222222222',
	name: 'Google',
	type: 'oidc',
	issuer: 'https://accounts.google.com',
	clientId: 'client',
	hasClientSecret: true,
	usedByAppCount: 1,
	createdAt: '2026-10-01T10:00:00.000Z',
	updatedAt: '2026-10-01T10:00:00.000Z',
};

const renderComponent = createComponentRenderer(AppIdentityProviderDialog, {
	props: { open: true },
});

describe('AppIdentityProviderDialog', () => {
	afterEach(() => vi.clearAllMocks());

	it('adds an OIDC provider', async () => {
		vi.mocked(createAppIdentityProvider).mockResolvedValue(provider);
		const { emitted } = renderComponent();

		const save = await screen.findByTestId('app-identity-provider-save');
		expect(save).toBeDisabled();
		await userEvent.type(screen.getByTestId('app-identity-provider-name'), 'Google');
		await userEvent.type(
			screen.getByTestId('app-identity-provider-issuer'),
			'https://accounts.google.com',
		);
		await userEvent.type(screen.getByTestId('app-identity-provider-client-id'), 'client');
		await userEvent.type(screen.getByTestId('app-identity-provider-client-secret'), 'secret');
		await userEvent.click(save);

		await waitFor(() => expect(emitted('saved')).toEqual([[provider]]));
		expect(createAppIdentityProvider).toHaveBeenCalledWith(expect.anything(), {
			name: 'Google',
			type: 'oidc',
			issuer: 'https://accounts.google.com',
			clientId: 'client',
			clientSecret: 'secret',
		});
		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('keeps the stored secret when the field stays empty', async () => {
		vi.mocked(updateAppIdentityProvider).mockResolvedValue(provider);
		renderComponent({ props: { open: true, provider } });

		const name = await screen.findByTestId('app-identity-provider-name');
		await userEvent.clear(name);
		await userEvent.type(name, 'Workspace');
		await userEvent.click(screen.getByTestId('app-identity-provider-save'));

		await waitFor(() =>
			expect(updateAppIdentityProvider).toHaveBeenCalledWith(expect.anything(), provider.id, {
				name: 'Workspace',
				issuer: provider.issuer,
				clientId: provider.clientId,
			}),
		);
	});
});
