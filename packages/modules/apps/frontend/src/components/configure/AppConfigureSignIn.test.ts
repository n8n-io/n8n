import { capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { useUsersStore } from '@n8n/stores/users.store';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';

import { providePermissions, testApp } from '../../__tests__/fixtures';
import { updateApp } from '../../apps.api';
import AppConfigureSignIn from './AppConfigureSignIn.vue';

vi.mock('../../apps.api');

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal()),
	useMessage: () => ({ confirm }),
}));

const oidcApp = testApp({
	auth: {
		provider: 'oidc',
		issuer: 'https://accounts.google.com',
		clientId: 'client',
		allowedEmailDomains: ['example.com'],
		previewWithN8n: true,
		hasClientSecret: true,
	},
});

const renderComponent = createComponentRenderer(AppConfigureSignIn, {
	props: { app: testApp() },
});

async function chooseOidc(getByTestId: (id: string) => HTMLElement) {
	await userEvent.click(getByTestId('app-sign-in-provider'));
	await userEvent.click(getByTestId('app-sign-in-provider-oidc'));
}

describe('AppConfigureSignIn', () => {
	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	it('shows only the provider for n8n sign-in', () => {
		providePermissions(['app:update']);
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('app-sign-in-issuer')).toBeNull();
		expect(queryByTestId('app-sign-in-save')).toBeDisabled();
	});

	it('saves an OIDC provider with the client secret and domains', async () => {
		providePermissions(['app:update']);
		vi.mocked(updateApp).mockResolvedValue(oidcApp);
		const { getByTestId, emitted } = renderComponent();

		await chooseOidc(getByTestId);
		expect(getByTestId('app-sign-in-redirect-url')).toBeVisible();
		expect(getByTestId('app-sign-in-save')).toBeDisabled();

		await userEvent.type(getByTestId('app-sign-in-issuer'), 'https://accounts.google.com');
		await userEvent.type(getByTestId('app-sign-in-client-id'), 'client');
		await userEvent.type(getByTestId('app-sign-in-client-secret'), 'secret');
		await userEvent.type(getByTestId('app-sign-in-domains'), 'Example.com, ');
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() =>
			expect(updateApp).toHaveBeenCalledWith(expect.anything(), 'project-1', 'app-1', {
				auth: {
					provider: 'oidc',
					issuer: 'https://accounts.google.com',
					clientId: 'client',
					clientSecret: 'secret',
					allowedEmailDomains: ['Example.com'],
					previewWithN8n: true,
				},
			}),
		);
		expect(emitted('updated')).toEqual([[oidcApp]]);
		expect(confirm).not.toHaveBeenCalled();
	});

	it('keeps the stored secret when it is not replaced', async () => {
		providePermissions(['app:update']);
		vi.mocked(updateApp).mockResolvedValue(oidcApp);
		const { getByTestId } = renderComponent({ props: { app: oidcApp } });

		await userEvent.type(getByTestId('app-sign-in-display-name'), 'Google');
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() => expect(updateApp).toHaveBeenCalled());
		expect(vi.mocked(updateApp).mock.calls[0][3].auth).not.toHaveProperty('clientSecret');
	});

	it('asks before it changes the sign-in of a published app', async () => {
		providePermissions(['app:update']);
		confirm.mockResolvedValue('cancel');
		const { getByTestId } = renderComponent({
			props: { app: { ...oidcApp, publishedUrl: 'https://expenses.apps.example.com/' } },
		});

		await userEvent.click(getByTestId('app-sign-in-provider'));
		await userEvent.click(getByTestId('app-sign-in-provider-n8n'));
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(updateApp).not.toHaveBeenCalled();
	});

	it('disables the form without update permission', () => {
		providePermissions([]);
		const { getByTestId } = renderComponent({ props: { app: oidcApp } });

		expect(getByTestId('app-sign-in-issuer')).toBeDisabled();
		expect(getByTestId('app-sign-in-save')).toBeDisabled();
	});

	it('saves the preview option and warns when the n8n email is outside the domains', async () => {
		providePermissions(['app:update']);
		useUsersStore().usersById = { u1: { id: 'u1', email: 'eve@other.com' } as never };
		useUsersStore().currentUserId = 'u1';
		vi.mocked(updateApp).mockResolvedValue(oidcApp);
		const { getByTestId, queryByTestId } = renderComponent({ props: { app: oidcApp } });

		expect(getByTestId('app-sign-in-preview-refused')).toBeVisible();
		await userEvent.click(getByTestId('app-sign-in-preview-with-n8n'));
		expect(queryByTestId('app-sign-in-preview-refused')).toBeNull();
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() => expect(updateApp).toHaveBeenCalled());
		expect(vi.mocked(updateApp).mock.calls[0][3].auth).toMatchObject({ previewWithN8n: false });
	});
});
