import type { ExecutionRunBy as RunBy } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import { createRouter, createWebHistory, RouterLink } from 'vue-router';
import { createComponentRenderer } from '@/__tests__/render';
import { getTooltip, hoverTooltipTrigger } from '@/__tests__/utils';
import { AGENT_BUILDER_VIEW } from '@/features/agents/constants';
import ExecutionRunBy from './ExecutionRunBy.vue';

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{ path: '/', component: { template: '<div></div>' } },
		{
			path: '/projects/:projectId/agents/:agentId',
			name: AGENT_BUILDER_VIEW,
			component: { template: '<div></div>' },
		},
	],
});

const renderComponent = createComponentRenderer(ExecutionRunBy, {
	// The test setup stubs RouterLink. The link test needs the real one.
	global: { plugins: [router], stubs: { RouterLink } },
});

const agent = (canOpen: boolean): RunBy => ({
	kind: 'agent',
	agent: {
		status: 'found',
		agentId: 'agent-1',
		projectId: 'project-1',
		name: 'Support Agent',
		canOpen,
	},
});
const deletedAgent: RunBy = { kind: 'agent', agent: { status: 'deleted' } };
const user: RunBy = { kind: 'user', firstName: 'Ada', lastName: 'Lovelace' };
const unnamedUser: RunBy = { kind: 'user', firstName: null, lastName: null };

describe('ExecutionRunBy', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	describe('sentence variant', () => {
		it('links to the agent when the viewer can open it', () => {
			const { container, getByRole } = renderComponent({ props: { runBy: agent(true) } });

			expect(container).toHaveTextContent('Run by Support Agent');
			expect(getByRole('link', { name: 'Support Agent' })).toHaveAttribute(
				'href',
				'/projects/project-1/agents/agent-1',
			);
		});

		it('shows the agent name without a link when the viewer cannot open it', () => {
			const { container, queryByRole } = renderComponent({ props: { runBy: agent(false) } });

			expect(container).toHaveTextContent('Run by Support Agent');
			expect(queryByRole('link')).not.toBeInTheDocument();
		});

		it('names a deleted agent', () => {
			const { container } = renderComponent({ props: { runBy: deletedAgent } });

			expect(container).toHaveTextContent('Run by a deleted agent');
		});

		it('names the user', () => {
			const { container } = renderComponent({ props: { runBy: user } });

			expect(container).toHaveTextContent('Run by Ada Lovelace');
		});

		it('names a user without a name', () => {
			const { container } = renderComponent({ props: { runBy: unnamedUser } });

			expect(container).toHaveTextContent('Run by an unnamed user');
		});
	});

	describe('name variant', () => {
		it.each([
			['an agent', agent(true), 'Support Agent'],
			['a deleted agent', deletedAgent, 'Deleted agent'],
			['a user', user, 'Ada Lovelace'],
			['a user without a name', unnamedUser, 'Unnamed user'],
		])('shows the name of %s without a link', (_case, runBy, name) => {
			const { container, queryByRole } = renderComponent({ props: { runBy, variant: 'name' } });

			expect(container).toHaveTextContent(name);
			expect(container).not.toHaveTextContent('Run by');
			expect(queryByRole('link')).not.toBeInTheDocument();
		});
	});

	describe('avatar variant', () => {
		it('shows the sentence in a tooltip', async () => {
			const { getByTestId } = renderComponent({
				props: { runBy: deletedAgent, variant: 'avatar' },
			});

			const avatar = getByTestId('execution-run-by-avatar');
			expect(avatar).toHaveAttribute('aria-label', 'Run by a deleted agent');

			await hoverTooltipTrigger(avatar);
			await waitFor(() => expect(getTooltip()).toHaveTextContent('Run by a deleted agent'));
		});
	});
});
