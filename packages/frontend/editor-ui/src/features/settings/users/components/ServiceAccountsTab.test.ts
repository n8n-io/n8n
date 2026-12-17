import { defineComponent } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import ServiceAccountsTab from '@/features/settings/users/components/ServiceAccountsTab.vue';

const api = vi.hoisted(() => ({
	getServiceAccounts: vi.fn(),
	createServiceAccount: vi.fn(),
}));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...api,
}));

const toast = vi.hoisted(() => ({ showToast: vi.fn(), showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));

// The search waits for the user to stop typing. The tests do not wait.
vi.mock('@n8n/composables/useDebounce', () => ({ getDebounceTime: () => 0 }));

// The table has its own tests. This stub renders the names.
vi.mock('@/features/settings/users/components/ServiceAccountsTable.vue', () => ({
	default: defineComponent({
		props: { items: { type: Array, required: true } },
		emits: ['update:options'],
		template: `
			<ul data-test-id="service-accounts-table">
				<li v-for="item in items" :key="item.id">
					{{ item.name }}
				</li>
			</ul>
		`,
	}),
}));

const account = (overrides: Partial<ServiceAccountResponse> = {}): ServiceAccountResponse => ({
	id: 'sa-1',
	name: 'Deploy bot',
	description: null,
	role: 'global:member',
	clientId: 'client-1',
	disabled: false,
	lastUsedAt: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	createdBy: null,
	...overrides,
});

const renderComponent = createComponentRenderer(ServiceAccountsTab, {
	pinia: createTestingPinia(),
});

describe('ServiceAccountsTab', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.getServiceAccounts.mockResolvedValue({ items: [account()], count: 1 });
	});

	it('loads the first page and lists the accounts', async () => {
		renderComponent();

		expect(await screen.findByText('Deploy bot')).toBeInTheDocument();
		expect(api.getServiceAccounts).toHaveBeenCalledWith(expect.anything(), {
			skip: 0,
			take: 10,
			search: undefined,
		});
	});

	it('shows the empty state when there is no service account', async () => {
		api.getServiceAccounts.mockResolvedValue({ items: [], count: 0 });

		renderComponent();

		expect(await screen.findByText('No service accounts yet')).toBeInTheDocument();
		expect(screen.queryByTestId('service-accounts-search')).not.toBeInTheDocument();
	});

	it('opens the create dialog from the empty state', async () => {
		api.getServiceAccounts.mockResolvedValue({ items: [], count: 0 });
		renderComponent();

		await userEvent.click(await screen.findByRole('button', { name: 'Create service account' }));

		expect(await screen.findByTestId('create-service-account-dialog')).toBeInTheDocument();
	});

	it('searches by name through the API, and says when nothing matches', async () => {
		renderComponent();
		await screen.findByText('Deploy bot');
		api.getServiceAccounts.mockResolvedValue({ items: [], count: 0 });

		await userEvent.type(screen.getByPlaceholderText('Search by name…'), 'missing');

		await waitFor(() =>
			expect(api.getServiceAccounts).toHaveBeenLastCalledWith(expect.anything(), {
				skip: 0,
				take: 10,
				search: 'missing',
			}),
		);
		expect(await screen.findByText('No service accounts match your search.')).toBeInTheDocument();
		expect(screen.queryByText('No service accounts yet')).not.toBeInTheDocument();
	});

	it('shows the result of the newest search when an older one answers last', async () => {
		renderComponent();
		await screen.findByText('Deploy bot');
		let answerOlder: (value: unknown) => void = () => {};
		api.getServiceAccounts
			.mockImplementationOnce(async () => await new Promise((resolve) => (answerOlder = resolve)))
			.mockResolvedValueOnce({ items: [account({ id: 'sa-2', name: 'Report bot' })], count: 1 });
		const input = screen.getByPlaceholderText('Search by name…');

		await userEvent.type(input, 'd');
		await waitFor(() => expect(api.getServiceAccounts).toHaveBeenCalledTimes(2));
		await userEvent.type(input, 'r');
		expect(await screen.findByText('Report bot')).toBeInTheDocument();

		// The older search answers last. Its result must not replace the newer one.
		answerOlder({ items: [account({ id: 'sa-3', name: 'Old result' })], count: 1 });
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(screen.getByText('Report bot')).toBeInTheDocument();
		expect(screen.queryByText('Old result')).not.toBeInTheDocument();
	});

	it('keeps the search box when the user clears a search that had no matches', async () => {
		renderComponent();
		await screen.findByText('Deploy bot');
		const input = screen.getByPlaceholderText('Search by name…');
		api.getServiceAccounts.mockResolvedValue({ items: [], count: 0 });
		await userEvent.type(input, 'zzz');
		await screen.findByText('No service accounts match your search.');
		let answer: (value: unknown) => void = () => {};
		api.getServiceAccounts.mockImplementation(
			async () => await new Promise((resolve) => (answer = resolve)),
		);

		await userEvent.clear(input);

		// The reload for the empty search is still running: the old no-match result is shown.
		expect(screen.queryByText('No service accounts yet')).not.toBeInTheDocument();
		expect(screen.getByPlaceholderText('Search by name…')).toBeInTheDocument();
		answer({ items: [account()], count: 1 });
		expect(await screen.findByText('Deploy bot')).toBeInTheDocument();
	});

	it('reports the count when the user types before the first load ends', async () => {
		let answerFirst: (value: unknown) => void = () => {};
		api.getServiceAccounts
			.mockImplementationOnce(async () => await new Promise((resolve) => (answerFirst = resolve)))
			.mockResolvedValueOnce({ items: [], count: 0 });
		const { emitted } = renderComponent();
		await waitFor(() => expect(api.getServiceAccounts).toHaveBeenCalledTimes(1));

		// The search box shows during the first load. Typing starts a newer request.
		await userEvent.type(screen.getByPlaceholderText('Search by name…'), 'x');
		await waitFor(() => expect(api.getServiceAccounts).toHaveBeenCalledTimes(2));
		answerFirst({ items: [account()], count: 3 });

		await waitFor(() => expect(emitted().count).toEqual([[3]]));
	});

	it('reports the count of all accounts for the heading, not the count of a search', async () => {
		api.getServiceAccounts.mockResolvedValue({ items: [account()], count: 7 });
		const { emitted } = renderComponent();
		await waitFor(() => expect(emitted().count).toEqual([[7]]));
		api.getServiceAccounts.mockResolvedValue({ items: [], count: 0 });

		await userEvent.type(screen.getByPlaceholderText('Search by name…'), 'x');

		await waitFor(() => expect(api.getServiceAccounts).toHaveBeenCalledTimes(2));
		expect(emitted().count).toEqual([[7]]);
	});

	it('shows an error and no empty state when the list cannot load', async () => {
		api.getServiceAccounts.mockRejectedValue(new Error('network'));

		renderComponent();

		await waitFor(() =>
			expect(toast.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Couldn’t load the service accounts',
			),
		);
		expect(screen.queryByText('No service accounts yet')).not.toBeInTheDocument();
	});
});
