import { createTestingPinia } from '@pinia/testing';
import { screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountResponse } from '@n8n/api-types';
import { createComponentRenderer } from '@/__tests__/render';
import ServiceAccountsTable from '@/features/settings/users/components/ServiceAccountsTable.vue';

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
	createdBy: null,
	...overrides,
});

const renderComponent = createComponentRenderer(ServiceAccountsTable, {
	pinia: createTestingPinia(),
});

describe('ServiceAccountsTable', () => {
	it('shows the name, description, instance role, last use and creation date', () => {
		renderComponent({ props: { items: [account()], count: 1 } });

		expect(screen.getByText('Deploy bot')).toBeInTheDocument();
		expect(screen.getByText('Deploys workflows')).toBeInTheDocument();
		expect(screen.getByText('Member')).toBeInTheDocument();
		expect(screen.getByTestId('service-account-last-used')).toHaveTextContent('Never');
		expect(screen.getByText('12 Dec 2026')).toBeInTheDocument();
		for (const column of ['Name', 'Instance role', 'Projects', 'Last used', 'Created']) {
			expect(screen.getByRole('columnheader', { name: column })).toBeInTheDocument();
		}
	});

	it('shows the team projects of each account, and "None" without one', () => {
		renderComponent({
			props: {
				items: [
					account({
						projects: [
							{ id: 'p-1', name: 'Platform' },
							{ id: 'p-2', name: 'Product research' },
						],
					}),
					account({ id: 'sa-2', name: 'Legacy sync' }),
				],
				count: 2,
			},
		});

		const [withProjects, without] = screen.getAllByTestId('service-account-projects');
		expect(withProjects).toHaveTextContent('Platform, Product research');
		expect(withProjects).toHaveAttribute('title', 'Platform, Product research');
		expect(without).toHaveTextContent('None');
	});

	it('marks only a disabled account as disabled', () => {
		renderComponent({
			props: {
				items: [account(), account({ id: 'sa-2', name: 'Legacy sync', disabled: true })],
				count: 2,
			},
		});

		const badges = screen.getAllByTestId('service-account-disabled');
		expect(badges).toHaveLength(1);
		expect(badges[0]).toHaveTextContent('Disabled');
	});

	it('shows a time for an account that logged in', () => {
		renderComponent({
			props: { items: [account({ lastUsedAt: new Date().toISOString() })], count: 1 },
		});

		expect(screen.getByTestId('service-account-last-used')).not.toHaveTextContent('Never');
	});

	it.each([
		[false, 'Disable'],
		[true, 'Enable'],
	])('offers %s → %s and delete in the menu', async (disabled, toggle) => {
		const { emitted } = renderComponent({
			props: { items: [account({ disabled })], count: 1 },
		});

		await userEvent.click(screen.getByRole('button', { name: 'Actions for Deploy bot' }));
		expect(await screen.findByText('Delete')).toBeInTheDocument();
		expect(screen.getByText('Open')).toBeInTheDocument();
		await userEvent.click(screen.getByText(toggle));

		expect(emitted().action).toEqual([
			[expect.objectContaining({ id: 'sa-1' }), disabled ? 'enable' : 'disable'],
		]);
	});

	it('opens an account when its row is clicked', async () => {
		const { emitted } = renderComponent({ props: { items: [account()], count: 1 } });

		await userEvent.click(screen.getByText('Member'));

		expect(emitted().action).toEqual([[expect.objectContaining({ id: 'sa-1' }), 'open']]);
	});

	it('makes the name a link, so that the keyboard and a new tab work too', () => {
		renderComponent({ props: { items: [account()], count: 1 } });

		expect(screen.getByTestId('service-account-name').closest('a')).not.toBeNull();
	});
});
