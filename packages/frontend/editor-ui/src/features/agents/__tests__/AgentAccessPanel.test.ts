import { configure, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentAccessPanel from '@/features/agents/components/AgentAccessPanel.vue';

configure({ testIdAttribute: 'data-testid' });

const { getAgentAccess } = vi.hoisted(() => ({
	getAgentAccess: vi.fn(),
}));

vi.mock('@/features/agents/composables/useAgentApi', () => ({ getAgentAccess }));

const renderPanel = () =>
	createComponentRenderer(AgentAccessPanel, {
		props: { projectId: 'project-1', agentId: 'agent-1' },
		pinia: createTestingPinia(),
	})();

describe('AgentAccessPanel', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('shows each credential with the route that gives it', async () => {
		getAgentAccess.mockResolvedValue({
			credentials: [
				{ id: 'c-gh', name: 'Alice GitHub', type: 'githubApi', sources: ['sharedWithAgent'] },
				{ id: 'c-slack', name: 'Support Slack', type: 'slackApi', sources: ['homeProject'] },
			],
		});

		const view = renderPanel();

		await waitFor(() => expect(view.getAllByTestId('agent-access-row')).toHaveLength(2));
		const [github, slack] = view.getAllByTestId('agent-access-row');
		expect(github.textContent).toContain('Alice GitHub');
		expect(github.textContent).toContain('Shared with this agent');
		expect(slack.textContent).toContain('Support Slack');
		expect(slack.textContent).toContain('Project');
		expect(getAgentAccess).toHaveBeenCalledWith(expect.anything(), 'project-1', 'agent-1');
	});

	it('says so when the agent has no credentials', async () => {
		getAgentAccess.mockResolvedValue({ credentials: [] });

		const view = renderPanel();

		expect(await view.findByText('This agent cannot use any credentials yet')).toBeVisible();
	});

	it('shows an error when the access does not load', async () => {
		getAgentAccess.mockRejectedValue(new Error('network'));

		const view = renderPanel();

		expect(await view.findByText("Couldn't load what this agent can use")).toBeVisible();
	});
});
