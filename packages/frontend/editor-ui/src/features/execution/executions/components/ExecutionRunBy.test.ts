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

const supportIcon = {
	icon: 'headset',
	gradient: { from: '#1E88E5', to: '#8E24AA', angle: 200, fromStop: 10, toStop: 90 },
};

const agent = (canOpen: boolean): Extract<RunBy, { kind: 'agent' }> => ({
	kind: 'agent',
	agent: {
		status: 'found',
		agentId: 'agent-1',
		projectId: 'project-1',
		name: 'Support Agent',
		canOpen,
		personalisation: supportIcon,
	},
});
const deletedAgent: RunBy = { kind: 'agent', agent: { status: 'deleted' } };
const requestedBy = { name: 'Alice Ng' };
const user: RunBy = { kind: 'user', firstName: 'Ada', lastName: 'Lovelace' };
const unnamedUser: RunBy = { kind: 'user', firstName: null, lastName: null };
const deletedAccount: RunBy = { kind: 'deleted' };
// The server never lets a viewer open an instance agent, but the route needs a project.
const instanceAgent: RunBy = {
	kind: 'agent',
	agent: {
		status: 'found',
		agentId: 'builder',
		projectId: null,
		name: 'Builder',
		canOpen: true,
		personalisation: supportIcon,
	},
};

describe('ExecutionRunBy', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	describe('sentence variant', () => {
		it('links to the agent when the viewer can open it', () => {
			const { container, getByRole } = renderComponent({ props: { runBy: agent(true) } });

			expect(container).toHaveTextContent('Started by Support Agent');
			expect(getByRole('link', { name: 'Support Agent' })).toHaveAttribute(
				'href',
				'/projects/project-1/agents/agent-1',
			);
		});

		it('shows the agent name without a link when the viewer cannot open it', () => {
			const { container, queryByRole, getByTestId } = renderComponent({
				props: { runBy: agent(false) },
			});

			expect(container).toHaveTextContent('Started by Support Agent');
			expect(queryByRole('link')).not.toBeInTheDocument();
			expect(
				getByTestId('execution-run-by-agent-icon').parentElement?.nextElementSibling,
			).toHaveTextContent('Support Agent');
		});

		it('names a deleted agent', () => {
			const { container } = renderComponent({ props: { runBy: deletedAgent } });

			expect(container).toHaveTextContent('Started by a deleted agent');
		});

		it('places the user avatar after "Started by" next to the name', () => {
			const { container, getByText } = renderComponent({ props: { runBy: user } });

			expect(container).toHaveTextContent(/^Started by /);
			const avatar = getByText('Ada Lovelace').previousElementSibling;
			expect(avatar).toHaveTextContent('AL');
			expect(avatar).toHaveAttribute('aria-hidden', 'true');
		});

		it('names a user without a name', () => {
			const { container } = renderComponent({ props: { runBy: unnamedUser } });

			expect(container).toHaveTextContent('Started by an unnamed user');
		});

		it('names a deleted account', () => {
			const { container } = renderComponent({ props: { runBy: deletedAccount } });

			expect(container).toHaveTextContent('Started by a deleted account');
		});

		it('stacks the requester avatar with the agent icon without changing the link name', () => {
			const runBy: RunBy = { kind: 'agent', agent: { ...agent(true).agent, requestedBy } };
			const { container, getByRole, getByTestId, getByText } = renderComponent({
				props: { runBy },
			});

			expect(container).toHaveTextContent('Support Agent for Alice Ng');
			const icon = getByTestId('execution-run-by-agent-icon');
			expect(getByRole('link', { name: 'Support Agent' })).toContainElement(icon);
			expect(icon.parentElement).toHaveAttribute('aria-hidden', 'true');
			expect(icon.nextElementSibling).toContainElement(getByText('AN'));
		});

		it('names the person who asked a deleted agent', () => {
			const runBy: RunBy = { kind: 'agent', agent: { status: 'deleted', requestedBy } };
			const { container } = renderComponent({ props: { runBy } });

			expect(container).toHaveTextContent('Started by a deleted agent for Alice Ng');
		});

		it('names an instance agent without a link, because it has no project', () => {
			const { container, queryByRole } = renderComponent({ props: { runBy: instanceAgent } });

			expect(container).toHaveTextContent('Started by Builder');
			expect(queryByRole('link')).not.toBeInTheDocument();
		});
	});

	describe('name variant', () => {
		it('shows initials only from the name parts that exist', () => {
			const serviceAccount: RunBy = { kind: 'user', firstName: 'Zapier', lastName: null };
			const { container } = renderComponent({ props: { runBy: serviceAccount, variant: 'name' } });

			expect(container).toHaveTextContent('Zapier');
			expect(container).not.toHaveTextContent('Zn');
		});

		it.each([
			['an agent', agent(true), 'Support Agent'],
			['a deleted agent', deletedAgent, 'Deleted agent'],
			['a user', user, 'Ada Lovelace'],
			['a user without a name', unnamedUser, 'Unnamed user'],
			['a deleted account', deletedAccount, 'Deleted account'],
		])('shows the name of %s without a link', (_case, runBy, name) => {
			const { container, queryByRole } = renderComponent({ props: { runBy, variant: 'name' } });

			expect(container).toHaveTextContent(name);
			expect(container).not.toHaveTextContent('Started by');
			expect(queryByRole('link')).not.toBeInTheDocument();
		});
	});

	describe('source', () => {
		it.each([
			['webhook', 'Webhook', 'Started by a webhook'],
			['trigger', 'Trigger', 'Started by a trigger'],
			['error', 'Workflow error', 'Started by an error in another workflow'],
			['cli', 'n8n', 'Started by n8n'],
			['internal', 'n8n', 'Started by n8n'],
			['integrated', 'Workflow call', 'Started by a workflow call'],
		] as const)('labels the %s source', (mode, name, sentence) => {
			const runBy = { kind: 'source', mode } as const;

			const table = renderComponent({ props: { runBy, variant: 'name' } });
			expect(table.getByTestId('execution-run-by-source')).toHaveTextContent(name);
			expect(table.getByTestId('execution-run-by-source')).not.toHaveTextContent('Started by');
			table.unmount();

			const header = renderComponent({ props: { runBy } });
			expect(header.getByTestId('execution-run-by-source')).toHaveTextContent(sentence);
		});

		it('explains the source on hover', async () => {
			const { getByTestId } = renderComponent({
				props: { runBy: { kind: 'source', mode: 'trigger' }, variant: 'name' },
			});

			await hoverTooltipTrigger(getByTestId('execution-run-by-source'));
			await waitFor(
				() =>
					expect(getTooltip()).toHaveTextContent(
						'A trigger started this execution, for example a schedule or an app event.',
					),
				{ timeout: 3000 },
			);
		});
	});

	describe('avatar variant', () => {
		// The tooltip shows the same text as the label. The source test covers the hover.
		it('labels the avatar with the sentence', () => {
			const { getByTestId } = renderComponent({
				props: { runBy: deletedAgent, variant: 'avatar' },
			});

			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'Started by a deleted agent',
			);
		});

		it('names the person who asked the agent in the tooltip', () => {
			const runBy: RunBy = { kind: 'agent', agent: { ...agent(true).agent, requestedBy } };
			const { getByTestId } = renderComponent({ props: { runBy, variant: 'avatar' } });

			expect(getByTestId('execution-run-by-avatar')).toHaveAttribute(
				'aria-label',
				'Started by Support Agent for Alice Ng',
			);
		});
	});

	it.each(['sentence', 'name', 'avatar'] as const)(
		'shows the icon and gradient of a found agent, and none of a deleted agent, in the %s variant',
		(variant) => {
			const found = renderComponent({ props: { runBy: agent(false), variant } });
			const tile = found.getByTestId('execution-run-by-agent-icon');
			expect(tile.style.getPropertyValue('--agent-personalisation-gradient-from')).toBe('#1E88E5');
			expect(tile).toHaveStyle({ width: '20px', height: '20px' });
			found.unmount();

			const deleted = renderComponent({ props: { runBy: deletedAgent, variant } });
			expect(deleted.queryByTestId('execution-run-by-agent-icon')).not.toBeInTheDocument();
		},
	);
});
