import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import CreateServiceAccountDialog from '@/features/settings/users/components/CreateServiceAccountDialog.vue';

const api = vi.hoisted(() => ({
	createServiceAccount: vi.fn(),
	createServiceAccountCredential: vi.fn(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => router,
}));

// N8nDialog teleports out of the tree (Reka UI's DialogPortal), so replace it with an inline
// pass-through. The parts of the title row read the context of the real dialog root.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const passThrough = (name: string) => ({ name, template: '<div><slot /></div>' });
	return {
		...actual,
		N8nDialog: {
			name: 'N8nDialog',
			props: { open: Boolean },
			emits: ['update:open'],
			template: `
				<div v-if="open" role="dialog" v-bind="$attrs">
					<button data-test-id="dialog-close" @click="$emit('update:open', false)" />
					<slot />
				</div>
			`,
		},
		N8nDialogHeader: passThrough('N8nDialogHeader'),
		N8nDialogTitle: passThrough('N8nDialogTitle'),
	};
});

const toast = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

const renderComponent = createComponentRenderer(CreateServiceAccountDialog, {
	pinia: createTestingPinia(),
	props: { open: true },
});

async function fillAndSubmit(name = 'Deploy bot') {
	await userEvent.type(screen.getByPlaceholderText('Deploy bot'), name);
	await userEvent.click(screen.getByTestId('create-service-account-submit'));
}

describe('CreateServiceAccountDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.createServiceAccount.mockResolvedValue({ id: 'sa-1', name: 'Deploy bot' });
	});

	it('validates the name on submit, and keeps the submit button enabled', async () => {
		renderComponent();
		const submit = screen.getByTestId('create-service-account-submit');
		expect(submit).not.toBeDisabled();

		await userEvent.click(submit);

		const input = screen.getByPlaceholderText('Deploy bot');
		expect(screen.getByTestId('service-account-name-error')).toHaveTextContent(
			'Enter a name for this service account',
		);
		expect(input).toHaveAttribute('aria-invalid', 'true');
		expect(input).toHaveAttribute('aria-describedby', 'service-account-name-error');
		expect(input).toHaveFocus();
		expect(api.createServiceAccount).not.toHaveBeenCalled();

		await userEvent.type(input, 'Deploy bot');
		expect(screen.queryByTestId('service-account-name-error')).not.toBeInTheDocument();
	});

	it('creates the account without a secret, and opens its page', async () => {
		const { emitted } = renderComponent();

		await fillAndSubmit();

		await waitFor(() =>
			expect(router.push).toHaveBeenCalledWith({
				name: 'ServiceAccountSettings',
				params: { serviceAccountId: 'sa-1' },
				query: { tab: 'secrets' },
			}),
		);
		expect(api.createServiceAccount).toHaveBeenCalledWith(expect.anything(), {
			name: 'Deploy bot',
			description: undefined,
			role: 'global:member',
		});
		// The admin generates the secret on the page of the account.
		expect(api.createServiceAccountCredential).not.toHaveBeenCalled();
		expect(toast.showToast).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Service account created', message: 'Deploy bot' }),
		);
		expect(emitted().created).toHaveLength(1);
		expect(emitted()['update:open']).toEqual([[false]]);
	});

	it('closes without creating anything', async () => {
		const { emitted } = renderComponent();

		await userEvent.click(screen.getByTestId('dialog-close'));

		expect(emitted()['update:open']).toEqual([[false]]);
		expect(api.createServiceAccount).not.toHaveBeenCalled();
	});

	it('shows an error and stays open when the account cannot be created', async () => {
		api.createServiceAccount.mockRejectedValue(new Error('role not allowed'));
		const { emitted } = renderComponent();

		await fillAndSubmit();

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t create the service account',
			),
		);
		expect(router.push).not.toHaveBeenCalled();
		expect(emitted().created).toBeUndefined();
		expect(emitted()['update:open']).toBeUndefined();
	});
});
