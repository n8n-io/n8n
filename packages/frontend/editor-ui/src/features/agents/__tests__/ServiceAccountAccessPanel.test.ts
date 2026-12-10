import { configure, within } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountAccessResponse } from '@n8n/api-types';
import { describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import ServiceAccountAccessPanel from '../components/ServiceAccountAccessPanel.vue';

configure({ testIdAttribute: 'data-testid' });

const usage = (
	usageKey: string,
	usedBy: 'draft' | 'published' | 'both' = 'both',
): ServiceAccountAccessResponse['canUse'][number]['usages'][number] => ({
	usageKey,
	usedBy,
	createdById: 'user-1',
	createdAt: '2026-12-01T00:00:00.000Z',
});

const makeAccess = (
	overrides: Partial<ServiceAccountAccessResponse> = {},
): ServiceAccountAccessResponse => ({
	accountId: 'account-1',
	agentId: 'agent-1',
	enforced: true,
	personalProjectFullAccess: false,
	canUse: [
		{
			resourceType: 'credential',
			resourceId: 'cred-1',
			name: 'Slack account',
			access: 'use',
			source: 'connection',
			usages: [usage('tool:Send message'), usage('hitl:review-1', 'draft')],
		},
		{
			resourceType: 'credential',
			resourceId: 'cred-2',
			name: null,
			access: 'use',
			source: 'connection',
			usages: [usage('model', 'published')],
		},
		{
			resourceType: 'workflow',
			resourceId: 'wf-1',
			name: 'Lookup order',
			access: 'use',
			source: 'connection',
			usages: [usage('workflowTool:wf-1')],
		},
		{
			resourceType: 'workflow',
			resourceId: '*',
			name: null,
			access: 'use',
			source: 'connection',
			usages: [usage('tool:Run flow')],
		},
		{
			resourceType: 'dataTable',
			resourceId: 'table-1',
			name: 'Orders',
			access: 'use',
			source: 'share',
			usages: [],
		},
	],
	owns: [{ resourceType: 'credential', resourceId: 'cred-9', name: 'Agent API key' }],
	...overrides,
});

const renderPanel = (props: { access: ServiceAccountAccessResponse; canManage: boolean }) =>
	createComponentRenderer(ServiceAccountAccessPanel, {
		props,
		pinia: createTestingPinia(),
	})();

describe('ServiceAccountAccessPanel', () => {
	it('groups the resources that the account can use by type', () => {
		const view = renderPanel({ access: makeAccess(), canManage: false });

		const credentials = view.getByTestId('service-account-access-group-credential');
		expect(within(credentials).getAllByTestId('service-account-access-entry')).toHaveLength(2);
		expect(within(credentials).getByText('Slack account')).toBeInTheDocument();
		expect(within(credentials).getByText('Deleted resource')).toBeInTheDocument();
		expect(within(credentials).getByText('Send message')).toBeInTheDocument();
		expect(within(credentials).getByText('Human review')).toBeInTheDocument();
		expect(within(credentials).getByText('Draft only')).toBeInTheDocument();
		expect(within(credentials).getByText('Model')).toBeInTheDocument();
		expect(within(credentials).getByText('Published only')).toBeInTheDocument();

		const workflows = view.getByTestId('service-account-access-group-workflow');
		expect(within(workflows).getByText('Workflow tool')).toBeInTheDocument();
		expect(within(workflows).getByText('Any workflow in the project')).toBeInTheDocument();
		expect(within(workflows).queryByText('Deleted resource')).toBeNull();
		expect(within(workflows).queryByTestId('service-account-access-used-by')).toBeNull();

		const dataTables = view.getByTestId('service-account-access-group-dataTable');
		expect(within(dataTables).getByText('Shared with the agent')).toBeInTheDocument();

		expect(view.queryByTestId('service-account-access-group-knowledgeCollection')).toBeNull();
	});

	it('shows a notice only when access checks are off', () => {
		const enforced = renderPanel({ access: makeAccess(), canManage: false });
		expect(enforced.queryByTestId('service-account-access-not-enforced')).toBeNull();
		enforced.unmount();

		const notEnforced = renderPanel({ access: makeAccess({ enforced: false }), canManage: false });
		expect(notEnforced.getByTestId('service-account-access-not-enforced')).toBeInTheDocument();
	});

	it('shows owned resources without actions when the user cannot manage them', () => {
		const view = renderPanel({ access: makeAccess(), canManage: false });

		expect(view.getByText('Agent API key')).toBeInTheDocument();
		expect(view.queryByTestId('service-account-access-delete')).toBeNull();
		expect(view.queryByTestId('service-account-access-move')).toBeNull();
		expect(view.queryByTestId('service-account-access-full-access-toggle')).toBeNull();
		expect(
			view.getByText('The agent can only read and list resources in its personal project'),
		).toBeInTheDocument();
	});

	it('emits delete and move for an owned resource', async () => {
		const access = makeAccess();
		const view = renderPanel({ access, canManage: true });

		await userEvent.click(view.getByTestId('service-account-access-delete'));
		await userEvent.click(view.getByTestId('service-account-access-move'));

		expect(view.emitted('delete')).toEqual([[access.owns[0]]]);
		expect(view.emitted('move')).toEqual([[access.owns[0]]]);
	});

	it('emits the new personal project access when the user turns on full access', async () => {
		const view = renderPanel({ access: makeAccess(), canManage: true });

		await userEvent.click(view.getByTestId('service-account-access-full-access-toggle'));

		expect(view.emitted('toggle-full-access')).toEqual([[true]]);
	});

	it('shows the can-use empty state and hides the owns section when the account owns nothing', () => {
		const view = renderPanel({ access: makeAccess({ canUse: [], owns: [] }), canManage: true });

		expect(view.getByTestId('service-account-access-can-use-empty')).toBeInTheDocument();
		expect(view.queryByTestId('service-account-access-owns')).not.toBeInTheDocument();
	});
});
