import { configure, screen, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import type { ServiceAccountAccessResponse } from '@n8n/api-types';
import { describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import ServiceAccountAccessModal from '../components/ServiceAccountAccessModal.vue';

configure({ testIdAttribute: 'data-testid' });

const { getAgentAccess, getServiceAccountAccess } = vi.hoisted(() => ({
	getAgentAccess: vi.fn(),
	getServiceAccountAccess: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn(), showMessage: vi.fn() }),
}));
vi.mock('../composables/useAgentApi', () => ({
	getAgentAccess,
	getServiceAccountAccess,
	deleteAgentOwnedResource: vi.fn(),
	moveAgentOwnedResource: vi.fn(),
	setAgentPersonalProjectAccess: vi.fn(),
}));

const access: ServiceAccountAccessResponse = {
	accountId: 'account-1',
	agentId: null,
	enforced: true,
	personalProjectFullAccess: true,
	canUse: [],
	owns: [{ resourceType: 'credential', resourceId: 'cred-1', name: 'Deploy key' }],
};

const renderModal = (
	account: InstanceType<typeof ServiceAccountAccessModal>['$props']['account'],
) =>
	createComponentRenderer(ServiceAccountAccessModal, {
		props: { open: true, account },
		pinia: createTestingPinia({
			initialState: {
				users: {
					currentUserId: 'user-1',
					usersById: { 'user-1': { id: 'user-1', globalScopes: ['project:update'] } },
				},
			},
		}),
	})();

describe('ServiceAccountAccessModal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getAgentAccess.mockResolvedValue({ ...access, agentId: 'agent-1' });
		getServiceAccountAccess.mockResolvedValue(access);
	});

	it('shows a standalone account read-only, from the service account endpoint', async () => {
		renderModal({ accountId: 'account-1', name: 'Deploy bot' });

		expect(await screen.findByText('Deploy key')).toBeInTheDocument();
		expect(screen.getByText('Access of Deploy bot')).toBeInTheDocument();
		expect(getServiceAccountAccess).toHaveBeenCalledWith(expect.anything(), 'account-1');
		expect(getAgentAccess).not.toHaveBeenCalled();
		expect(screen.queryByTestId('service-account-access-delete')).toBeNull();
		expect(screen.queryByTestId('service-account-access-full-access-toggle')).toBeNull();
	});

	it('shows the account of a project agent with its manage actions, from the agent endpoint', async () => {
		renderModal({
			accountId: 'account-1',
			name: 'Support agent',
			agentId: 'agent-1',
			projectId: 'project-1',
		});

		expect(await screen.findByText('Deploy key')).toBeInTheDocument();
		expect(getAgentAccess).toHaveBeenCalledWith(expect.anything(), 'project-1', 'agent-1');
		expect(getServiceAccountAccess).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(screen.getByTestId('service-account-access-delete')).toBeInTheDocument(),
		);
		expect(screen.getByTestId('service-account-access-full-access-toggle')).toBeInTheDocument();
	});
});
