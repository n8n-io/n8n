import { configure, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import type { ServiceAccountAccessResponse } from '@n8n/api-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import AgentAccessPanel from '../components/AgentAccessPanel.vue';

configure({ testIdAttribute: 'data-testid' });

const { confirm, getAgentAccess, deleteAgentOwnedResource, setAgentPersonalProjectAccess } =
	vi.hoisted(() => ({
		confirm: vi.fn(),
		getAgentAccess: vi.fn(),
		deleteAgentOwnedResource: vi.fn(),
		setAgentPersonalProjectAccess: vi.fn(),
	}));

vi.mock('@/app/composables/useMessage', () => ({ useMessage: () => ({ confirm }) }));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: vi.fn() }),
}));
vi.mock('../composables/useAgentApi', () => ({
	getAgentAccess,
	getServiceAccountAccess: vi.fn(),
	deleteAgentOwnedResource,
	moveAgentOwnedResource: vi.fn(),
	setAgentPersonalProjectAccess,
}));

const access: ServiceAccountAccessResponse = {
	accountId: 'account-1',
	agentId: 'agent-1',
	enforced: true,
	personalProjectFullAccess: false,
	canUse: [],
	owns: [{ resourceType: 'workflow', resourceId: 'wf-9', name: 'Agent helper' }],
};

const renderPanel = () =>
	createComponentRenderer(AgentAccessPanel, {
		props: { projectId: 'project-1', agentId: 'agent-1' },
		pinia: createTestingPinia({
			initialState: {
				users: {
					currentUserId: 'user-1',
					usersById: { 'user-1': { id: 'user-1', globalScopes: ['project:update'] } },
				},
			},
		}),
	})();

describe('AgentAccessPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getAgentAccess.mockResolvedValue(access);
		deleteAgentOwnedResource.mockResolvedValue(undefined);
	});

	it('loads the access of the agent', async () => {
		const view = renderPanel();

		expect(await view.findByText('Agent helper')).toBeInTheDocument();
		expect(getAgentAccess).toHaveBeenCalledWith(expect.anything(), 'project-1', 'agent-1');
	});

	it('deletes an owned resource after the user confirms', async () => {
		confirm.mockResolvedValue(MODAL_CONFIRM);
		const view = renderPanel();

		await userEvent.click(await view.findByTestId('service-account-access-delete'));

		await waitFor(() =>
			expect(deleteAgentOwnedResource).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'agent-1',
				access.owns[0],
			),
		);
	});

	it('keeps an owned resource when the user cancels the delete', async () => {
		confirm.mockResolvedValue(MODAL_CANCEL);
		const view = renderPanel();

		await userEvent.click(await view.findByTestId('service-account-access-delete'));

		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(deleteAgentOwnedResource).not.toHaveBeenCalled();
	});

	it('shows the new personal project access from the response', async () => {
		setAgentPersonalProjectAccess.mockResolvedValue({ ...access, personalProjectFullAccess: true });
		const view = renderPanel();

		await userEvent.click(await view.findByTestId('service-account-access-full-access-toggle'));

		expect(
			await view.findByText('The agent can create and edit resources in its personal project'),
		).toBeInTheDocument();
		expect(setAgentPersonalProjectAccess).toHaveBeenCalledWith(
			expect.anything(),
			'project-1',
			'agent-1',
			true,
		);
	});
});
