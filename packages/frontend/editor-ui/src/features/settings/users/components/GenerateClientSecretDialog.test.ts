import { createTestingPinia } from '@pinia/testing';
import { fireEvent, screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import GenerateClientSecretDialog from '@/features/settings/users/components/GenerateClientSecretDialog.vue';

const api = vi.hoisted(() => ({ createServiceAccountCredential: vi.fn() }));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const toast = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

// N8nDialog teleports out of the tree, so replace it with an inline pass-through.
vi.mock('@n8n/design-system', async () => {
	const actual = await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
	const passThrough = (name: string) => ({ name, template: '<div><slot /></div>' });
	return {
		...actual,
		N8nDialog: {
			name: 'N8nDialog',
			props: { open: Boolean },
			template: '<div v-if="open" role="dialog"><slot /></div>',
		},
		N8nDialogHeader: passThrough('N8nDialogHeader'),
		N8nDialogTitle: passThrough('N8nDialogTitle'),
	};
});

const renderComponent = createComponentRenderer(GenerateClientSecretDialog, {
	pinia: createTestingPinia(),
	props: { open: true, serviceAccountId: 'sa-1', disabled: false },
});

/** The value of a datetime-local input: a local date and time without a time zone. */
function localDateTime(date: Date): string {
	const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
	return local.toISOString().slice(0, 16);
}

const response = {
	credential: { id: 'c1', name: 'Production releases' },
	clientId: 'client-1',
	clientSecret: 'secret',
};

describe('GenerateClientSecretDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.createServiceAccountCredential.mockResolvedValue(response);
	});

	it('validates the name on submit, and keeps the submit button enabled', async () => {
		renderComponent();
		const submit = screen.getByTestId('generate-client-secret-submit');
		expect(submit).not.toBeDisabled();

		await userEvent.click(submit);

		const input = screen.getByPlaceholderText('Production releases');
		expect(screen.getByTestId('client-secret-name-error')).toHaveTextContent(
			'Enter a name for this secret',
		);
		expect(input).toHaveAttribute('aria-invalid', 'true');
		expect(input).toHaveFocus();
		expect(api.createServiceAccountCredential).not.toHaveBeenCalled();
	});

	it('generates a secret without an expiry and hands it over', async () => {
		const { emitted } = renderComponent();

		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Production releases');
		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		await waitFor(() => expect(emitted().generated).toEqual([[response]]));
		expect(api.createServiceAccountCredential).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
			name: 'Production releases',
		});
		expect(emitted()['update:open']).toEqual([[false]]);
	});

	it('sends an expiry in the future as an ISO date-time', async () => {
		const expiry = new Date(Date.now() + 86_400_000);
		expiry.setSeconds(0, 0);
		renderComponent();

		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Temporary');
		await fireEvent.update(screen.getByTestId('client-secret-expiry'), localDateTime(expiry));
		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		await waitFor(() =>
			expect(api.createServiceAccountCredential).toHaveBeenCalledWith(expect.anything(), 'sa-1', {
				name: 'Temporary',
				expiresAt: expiry.toISOString(),
			}),
		);
	});

	// The browser submits on Enter only if the form has a submit button. The button is in the
	// footer, outside the form, so it must belong to the form through its `form` attribute.
	// (user-event looks for a submit button only inside the form, so it cannot test Enter here.)
	it('has a submit button that belongs to the form, so that Enter submits', () => {
		renderComponent();

		const submit = screen.getByTestId('generate-client-secret-submit');
		const nameInput = screen.getByPlaceholderText('Production releases');
		expect(submit).toHaveAttribute('type', 'submit');
		expect((submit as HTMLButtonElement).form).not.toBeNull();
		expect((submit as HTMLButtonElement).form).toBe((nameInput as HTMLInputElement).form);
	});

	it('refuses an expiry that passed after the admin chose it', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			renderComponent();
			const expiry = new Date(Date.now() + 60_000);
			await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Soon');
			await fireEvent.update(screen.getByTestId('client-secret-expiry'), localDateTime(expiry));
			expect(screen.queryByText('Choose a date and time in the future')).not.toBeInTheDocument();

			vi.setSystemTime(Date.now() + 120_000);
			await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

			expect(screen.getByText('Choose a date and time in the future')).toBeInTheDocument();
			expect(api.createServiceAccountCredential).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('refuses an expiry in the past', async () => {
		renderComponent();

		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Old');
		await fireEvent.update(
			screen.getByTestId('client-secret-expiry'),
			localDateTime(new Date(Date.now() - 86_400_000)),
		);

		expect(screen.getByText('Choose a date and time in the future')).toBeInTheDocument();
		const expiry = screen.getByTestId('client-secret-expiry');
		expect(expiry).toHaveAttribute('aria-invalid', 'true');

		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		expect(expiry).toHaveFocus();
		expect(api.createServiceAccountCredential).not.toHaveBeenCalled();
	});

	it('refuses a date without a time, instead of creating a secret that never expires', async () => {
		renderComponent();
		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'Temporary');
		const expiry = screen.getByTestId('client-secret-expiry');
		// A browser reports a date without a time as bad input with an empty value.
		Object.defineProperty(expiry, 'validity', { value: { badInput: true }, configurable: true });

		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		expect(screen.getByText('Enter a full date and time, or clear the field')).toBeInTheDocument();
		expect(expiry).toHaveAttribute('aria-invalid', 'true');
		expect(expiry).toHaveFocus();
		expect(api.createServiceAccountCredential).not.toHaveBeenCalled();
	});

	it('tells that a disabled account cannot sign in yet', () => {
		renderComponent({ props: { open: true, serviceAccountId: 'sa-1', disabled: true } });

		expect(screen.getByText(/this account can’t sign in until you enable it/)).toBeInTheDocument();
	});

	it('shows an error and stays open when the secret cannot be generated', async () => {
		api.createServiceAccountCredential.mockRejectedValue(new Error('limit'));
		const { emitted } = renderComponent();

		await userEvent.type(screen.getByPlaceholderText('Production releases'), 'One more');
		await userEvent.click(screen.getByTestId('generate-client-secret-submit'));

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t generate the secret',
			),
		);
		expect(emitted().generated).toBeUndefined();
		expect(emitted()['update:open']).toBeUndefined();
	});
});
