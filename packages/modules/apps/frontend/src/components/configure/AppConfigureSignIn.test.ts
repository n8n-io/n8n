import { capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useUsersStore } from '@n8n/stores/users.store';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';

import { providePermissions, testApp } from '../../__tests__/fixtures';
import { listProjectAppIdentityProviders, updateApp } from '../../apps.api';
import { APP_IDENTITY_PROVIDERS_SETTINGS_VIEW } from '../../apps.constants';
import AppConfigureSignIn from './AppConfigureSignIn.vue';

vi.mock('../../apps.api');

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRouter: () => ({ push }),
}));

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: vi.fn() }) }));
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal()),
	useMessage: () => ({ confirm }),
}));

const google = {
	id: '22222222-2222-4222-8222-222222222222',
	name: 'Google',
	type: 'oidc' as const,
};

const providerApp = testApp({
	auth: {
		provider: 'identityProvider',
		identityProvider: google,
		allowedEmailDomains: ['example.com'],
		previewWithN8n: true,
	},
});

const renderComponent = createComponentRenderer(AppConfigureSignIn, {
	props: { app: testApp() },
});

describe('AppConfigureSignIn', () => {
	beforeEach(() => {
		vi.mocked(listProjectAppIdentityProviders).mockResolvedValue([google]);
	});

	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	it('shows only the provider for n8n sign-in', () => {
		providePermissions(['app:update']);
		const { queryByTestId } = renderComponent();

		expect(queryByTestId('app-sign-in-domains')).toBeNull();
		expect(queryByTestId('app-sign-in-save')).toBeDisabled();
	});

	it('saves a provider with the allowed domains', async () => {
		providePermissions(['app:update']);
		vi.mocked(updateApp).mockResolvedValue(providerApp);
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('app-sign-in-provider'));
		await userEvent.click(await waitFor(() => getByTestId(`app-sign-in-provider-${google.id}`)));
		await userEvent.type(getByTestId('app-sign-in-domains'), 'Example.com, ');
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() =>
			expect(updateApp).toHaveBeenCalledWith(expect.anything(), 'project-1', 'app-1', {
				auth: {
					provider: 'identityProvider',
					identityProviderId: google.id,
					allowedEmailDomains: ['Example.com'],
					previewWithN8n: true,
				},
			}),
		);
		expect(emitted('updated')).toEqual([[providerApp]]);
		expect(confirm).not.toHaveBeenCalled();
	});

	it('asks before it changes the sign-in of a published app', async () => {
		providePermissions(['app:update']);
		confirm.mockResolvedValue('cancel');
		const { getByTestId } = renderComponent({
			props: { app: { ...providerApp, publishedUrl: 'https://expenses.apps.example.com/' } },
		});

		await userEvent.click(getByTestId('app-sign-in-provider'));
		await userEvent.click(getByTestId('app-sign-in-provider-n8n'));
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(updateApp).not.toHaveBeenCalled();
	});

	it('disables the form without update permission', () => {
		providePermissions([]);
		const { getByTestId } = renderComponent({ props: { app: providerApp } });

		expect(getByTestId('app-sign-in-domains')).toBeDisabled();
		expect(getByTestId('app-sign-in-save')).toBeDisabled();
		expect(listProjectAppIdentityProviders).not.toHaveBeenCalled();
	});

	it.each([
		{ admin: true, link: true },
		{ admin: false, link: false },
	])('points to more providers in the dropdown (admin: $admin)', async ({ admin, link }) => {
		providePermissions(['app:update']);
		vi.spyOn(useRBACStore(), 'hasScope').mockReturnValue(admin);
		const { getByTestId, findByTestId, queryByTestId } = renderComponent();

		await userEvent.click(getByTestId('app-sign-in-provider'));

		const hint = link ? 'app-sign-in-manage-providers' : 'app-sign-in-ask-admin';
		expect(await findByTestId(hint)).toBeInTheDocument();
		expect(!!queryByTestId('app-sign-in-manage-providers')).toBe(link);
		if (!link) return;
		await userEvent.click(getByTestId('app-sign-in-manage-providers'));
		expect(push).toHaveBeenCalledWith({ name: APP_IDENTITY_PROVIDERS_SETTINGS_VIEW });
	});

	it('shows a divider under the provider only when more settings follow', async () => {
		providePermissions(['app:update']);
		const n8n = renderComponent();
		expect(n8n.queryAllByTestId('settings-row-divider')).toHaveLength(0);
		n8n.unmount();

		const { getAllByTestId } = renderComponent({ props: { app: providerApp } });
		expect(getAllByTestId('settings-row-divider')).toHaveLength(2);
	});

	it('saves the preview option and warns when the n8n email is outside the domains', async () => {
		providePermissions(['app:update']);
		useUsersStore().usersById = { u1: { id: 'u1', email: 'eve@other.com' } as never };
		useUsersStore().currentUserId = 'u1';
		vi.mocked(updateApp).mockResolvedValue(providerApp);
		const { getByTestId, queryByTestId } = renderComponent({ props: { app: providerApp } });

		expect(getByTestId('app-sign-in-preview-refused')).toBeVisible();
		await userEvent.click(getByTestId('app-sign-in-preview-with-n8n'));
		expect(queryByTestId('app-sign-in-preview-refused')).toBeNull();
		await userEvent.click(getByTestId('app-sign-in-save'));

		await waitFor(() => expect(updateApp).toHaveBeenCalled());
		expect(vi.mocked(updateApp).mock.calls[0][3].auth).toMatchObject({ previewWithN8n: false });
	});
});
