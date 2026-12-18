import { createTestingPinia } from '@pinia/testing';
import { fireEvent, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createComponentRenderer } from '@/__tests__/render';
import ServiceAccountIdentity from '@/features/settings/users/components/ServiceAccountIdentity.vue';

const api = vi.hoisted(() => ({ updateServiceAccount: vi.fn() }));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const toast = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const permissions = vi.hoisted(() => ({ canUpdate: true }));
vi.mock('@/app/utils/rbac/permissions', () => ({
	hasPermission: () => permissions.canUpdate,
}));

// The real select opens a popover. This stub lets a test pick a role.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	return {
		...actual,
		N8nSelect2: {
			name: 'N8nSelect2',
			props: { modelValue: String, disabled: Boolean },
			emits: ['update:model-value'],
			template: `
				<select
					:value="modelValue"
					:disabled="disabled"
					v-bind="$attrs"
					@change="$emit('update:model-value', $event.target.value)"
				>
					<option value="global:member">Member</option>
					<option value="role:workflow-reader">Workflow reader</option>
				</select>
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
	createdAt: '2026-12-12T10:00:00.000Z',
	createdBy: { id: 'u-1', firstName: 'Jan', lastName: 'Ostrowka', email: 'jan@example.com' },
	...overrides,
});

const renderComponent = createComponentRenderer(ServiceAccountIdentity, {
	pinia: createTestingPinia(),
});

const nameInput = () => screen.getByRole('textbox', { name: 'Name' });
const descriptionInput = () => screen.getByRole('textbox', { name: 'Description' });

describe('ServiceAccountIdentity', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		permissions.canUpdate = true;
		api.updateServiceAccount.mockImplementation(async (_, __, payload) => ({
			...account(),
			...payload,
		}));
	});

	it('shows the name, the description, the role, the IDs and the creation', () => {
		renderComponent({ props: { account: account() } });

		expect(nameInput()).toHaveValue('Deploy bot');
		expect(descriptionInput()).toHaveValue('Deploys workflows');
		expect(screen.getByTestId('service-account-identity-role')).toHaveValue('global:member');
		expect(screen.getByRole('textbox', { name: 'Client ID' })).toHaveValue('client-1');
		expect(screen.getByTestId('service-account-identity-id')).toHaveTextContent('sa-1');
		expect(screen.getByTestId('service-account-identity-created')).toHaveTextContent(
			'12 Dec 2026 by Jan Ostrowka',
		);
	});

	it('shows only the date when n8n created the account', () => {
		renderComponent({ props: { account: account({ createdBy: null }) } });

		expect(screen.getByTestId('service-account-identity-created')).toHaveTextContent(
			/^12 Dec 2026$/,
		);
	});

	it('saves a new name when the field loses focus, and reports the new account', async () => {
		const { emitted } = renderComponent({ props: { account: account() } });

		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), '  Release bot ');
		await fireEvent.blur(nameInput());

		await waitFor(() =>
			expect(api.updateServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
				name: 'Release bot',
			}),
		);
		expect(emitted().updated).toEqual([[expect.objectContaining({ name: 'Release bot' })]]);
		expect(toast.showToast).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Service account updated', message: 'Release bot' }),
		);
	});

	it('does not save a name that did not change', async () => {
		renderComponent({ props: { account: account() } });

		await fireEvent.blur(nameInput());

		expect(api.updateServiceAccount).not.toHaveBeenCalled();
	});

	it('refuses an empty name, and tells why', async () => {
		renderComponent({ props: { account: account() } });

		await userEvent.clear(nameInput());
		await fireEvent.blur(nameInput());

		expect(screen.getByTestId('service-account-identity-name-error')).toHaveTextContent(
			'Enter a name for this service account',
		);
		expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
		expect(nameInput()).toHaveAttribute('aria-describedby', 'service-account-identity-name-error');
		expect(api.updateServiceAccount).not.toHaveBeenCalled();
	});

	it('saves the description when the field loses focus, and removes it when empty', async () => {
		renderComponent({ props: { account: account() } });

		await userEvent.clear(descriptionInput());
		await fireEvent.blur(descriptionInput());

		await waitFor(() =>
			expect(api.updateServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
				description: '',
			}),
		);
	});

	it('saves a new role at once', async () => {
		renderComponent({ props: { account: account() } });

		await userEvent.selectOptions(
			screen.getByTestId('service-account-identity-role'),
			'role:workflow-reader',
		);

		await waitFor(() =>
			expect(api.updateServiceAccount).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
				role: 'role:workflow-reader',
			}),
		);
	});

	it('shows the saved values again and an error when a save fails', async () => {
		api.updateServiceAccount.mockRejectedValue(new Error('Role not allowed'));
		const { emitted } = renderComponent({ props: { account: account() } });

		await userEvent.selectOptions(
			screen.getByTestId('service-account-identity-role'),
			'role:workflow-reader',
		);

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t update the service account',
			),
		);
		expect(screen.getByTestId('service-account-identity-role')).toHaveValue('global:member');
		expect(emitted().updated).toBeUndefined();
	});

	it('keeps what the user types in one field while another field saves', async () => {
		const answer = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValueOnce(answer.promise);
		const { rerender } = renderComponent({ props: { account: account() } });

		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'Release bot');
		await fireEvent.blur(nameInput());
		// The user goes on to the description while the name saves.
		await userEvent.clear(descriptionInput());
		await userEvent.type(descriptionInput(), 'Ships releases');

		const saved = account({ name: 'Release bot' });
		answer.resolve(saved);
		await waitFor(() => expect(toast.showToast).toHaveBeenCalled());
		// The page gives the component the new account.
		await rerender({ account: saved });

		expect(nameInput()).toHaveValue('Release bot');
		expect(descriptionInput()).toHaveValue('Ships releases');
	});

	it('keeps what the user types when the account loads again, for example after a disable', async () => {
		const { rerender } = renderComponent({ props: { account: account() } });

		await userEvent.clear(descriptionInput());
		await userEvent.type(descriptionInput(), 'Ships releases');
		await rerender({ account: account({ disabled: true, role: 'role:workflow-reader' }) });

		expect(descriptionInput()).toHaveValue('Ships releases');
		// A field that the user did not change shows the new value.
		expect(screen.getByTestId('service-account-identity-role')).toHaveValue('role:workflow-reader');
	});

	it('sends the saves one after the other', async () => {
		const first = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValueOnce(first.promise);
		renderComponent({ props: { account: account() } });

		await userEvent.selectOptions(
			screen.getByTestId('service-account-identity-role'),
			'role:workflow-reader',
		);
		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'Release bot');
		await fireEvent.blur(nameInput());

		// The name waits until the role is saved.
		expect(api.updateServiceAccount).toHaveBeenCalledTimes(1);
		first.resolve(account({ role: 'role:workflow-reader' }));

		await waitFor(() => expect(api.updateServiceAccount).toHaveBeenCalledTimes(2));
		expect(api.updateServiceAccount).toHaveBeenLastCalledWith(expect.anything(), 'sa-1', {
			name: 'Release bot',
		});
	});

	it('shows the saved value again only in the field whose save failed', async () => {
		api.updateServiceAccount.mockImplementation(async (_, __, payload) => {
			if (payload.role) throw new Error('Role not allowed');
			return { ...account(), ...payload };
		});
		renderComponent({ props: { account: account() } });

		await userEvent.clear(descriptionInput());
		await userEvent.type(descriptionInput(), 'Ships releases');
		await userEvent.selectOptions(
			screen.getByTestId('service-account-identity-role'),
			'role:workflow-reader',
		);

		await waitFor(() => expect(toast.showError).toHaveBeenCalled());
		expect(screen.getByTestId('service-account-identity-role')).toHaveValue('global:member');
		expect(descriptionInput()).toHaveValue('Ships releases');
	});

	it('saves a change back to the saved role while the first save runs', async () => {
		const first = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValueOnce(first.promise);
		const role = () => screen.getByTestId('service-account-identity-role');
		renderComponent({ props: { account: account() } });

		await userEvent.selectOptions(role(), 'role:workflow-reader');
		// The user changes their mind before the first save returns.
		await userEvent.selectOptions(role(), 'global:member');
		first.resolve(account({ role: 'role:workflow-reader' }));

		await waitFor(() => expect(api.updateServiceAccount).toHaveBeenCalledTimes(2));
		expect(api.updateServiceAccount).toHaveBeenLastCalledWith(expect.anything(), 'sa-1', {
			role: 'global:member',
		});
		await waitFor(() => expect(role()).toHaveValue('global:member'));
	});

	it('saves a name changed back to the saved one while the first save runs', async () => {
		const first = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValueOnce(first.promise);
		renderComponent({ props: { account: account() } });

		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'Release bot');
		await fireEvent.blur(nameInput());
		await userEvent.clear(nameInput());
		await userEvent.type(nameInput(), 'Deploy bot');
		await fireEvent.blur(nameInput());
		first.resolve(account({ name: 'Release bot' }));

		await waitFor(() => expect(api.updateServiceAccount).toHaveBeenCalledTimes(2));
		expect(api.updateServiceAccount).toHaveBeenLastCalledWith(expect.anything(), 'sa-1', {
			name: 'Deploy bot',
		});
		await waitFor(() => expect(nameInput()).toHaveValue('Deploy bot'));
	});

	it('removes spaces that change nothing, and the field still follows the account', async () => {
		const { rerender } = renderComponent({ props: { account: account() } });

		await userEvent.type(nameInput(), '  ');
		await fireEvent.blur(nameInput());

		expect(api.updateServiceAccount).not.toHaveBeenCalled();
		expect(nameInput()).toHaveValue('Deploy bot');
		await rerender({ account: account({ name: 'Renamed elsewhere' }) });
		expect(nameInput()).toHaveValue('Renamed elsewhere');
	});

	it('keeps the newest value when an older save of the field fails', async () => {
		const first = createDeferredPromise<ServiceAccountResponse>();
		api.updateServiceAccount.mockReturnValueOnce(first.promise);
		const { emitted, rerender } = renderComponent({ props: { account: account() } });
		const blurWith = async (value: string) => {
			await userEvent.clear(nameInput());
			await userEvent.type(nameInput(), value);
			await fireEvent.blur(nameInput());
		};

		// "B", then "C", then "B" again, before the first save returns.
		await blurWith('B');
		await blurWith('C');
		await blurWith('B');
		first.reject(new Error('Network error'));

		await waitFor(() => expect(api.updateServiceAccount).toHaveBeenCalledTimes(3));
		await waitFor(() => expect(emitted().updated).toHaveLength(2));
		await rerender({ account: account({ name: 'B' }) });

		expect(nameInput()).toHaveValue('B');
		// A blur without an edit saves nothing.
		await fireEvent.blur(nameInput());
		expect(api.updateServiceAccount).toHaveBeenCalledTimes(3);
	});

	it('shows the fields read-only without the right to change the account', () => {
		permissions.canUpdate = false;
		renderComponent({ props: { account: account() } });

		expect(nameInput()).toBeDisabled();
		expect(descriptionInput()).toBeDisabled();
		expect(screen.getByTestId('service-account-identity-role')).toBeDisabled();
	});
});
