import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/vue';
import type { ServiceAccountOverviewItem } from '@n8n/api-types';

import { createComponentRenderer } from '@/__tests__/render';
import SettingsServiceAccountsTable from './SettingsServiceAccountsTable.vue';

const agentAccount: ServiceAccountOverviewItem = {
	accountId: 'account-agent',
	name: 'Support agent',
	description: null,
	kind: 'agent',
	role: 'global:agent',
	disabled: false,
	createdAt: new Date().toISOString(),
	agent: { id: 'agent-1', name: 'Support agent', project: { id: 'p1', name: 'Customer support' } },
	projects: [],
};

const deployBot: ServiceAccountOverviewItem = {
	accountId: 'account-bot',
	name: 'GitHub Actions deploy',
	description: 'Imports workflow packages on every release',
	kind: 'service',
	role: 'global:member',
	disabled: true,
	createdAt: new Date().toISOString(),
	agent: null,
	projects: [
		{ id: 'p2', name: 'Platform' },
		{ id: 'p3', name: 'Finance ops' },
	],
};

const renderTable = (items: ServiceAccountOverviewItem[]) =>
	createComponentRenderer(SettingsServiceAccountsTable, {
		props: { data: { items, count: items.length } },
		pinia: createTestingPinia({
			initialState: {
				roles: {
					roles: {
						global: [
							{ slug: 'global:member', displayName: 'Member' },
							{ slug: 'global:agent', displayName: 'Agent' },
						],
						project: [],
						credential: [],
						workflow: [],
					},
				},
			},
		}),
	})();

describe('SettingsServiceAccountsTable', () => {
	it('describes an agent account by its agent and shows the home project', () => {
		renderTable([agentAccount]);

		expect(
			screen.getByText('Provisioned automatically for the n8n Agent "Support agent"'),
		).toBeInTheDocument();
		expect(screen.getByText('Customer support')).toBeInTheDocument();
		expect(screen.getByText('Agent')).toBeInTheDocument();
	});

	it('shows the description, the role, the projects and the disabled state of a standalone account', () => {
		renderTable([deployBot]);

		expect(screen.getByText('Imports workflow packages on every release')).toBeInTheDocument();
		expect(screen.getByText('Platform, Finance ops')).toBeInTheDocument();
		expect(screen.getByText('Member')).toBeInTheDocument();
		expect(screen.getByText('Disabled')).toBeInTheDocument();
	});

	it('emits the account whose access the user wants to see', async () => {
		const view = renderTable([deployBot]);

		await userEvent.click(screen.getByTestId('service-account-actions'));
		await userEvent.click(await screen.findByText('View access'));

		await waitFor(() => expect(view.emitted('view-access')).toEqual([[deployBot]]));
	});
});
