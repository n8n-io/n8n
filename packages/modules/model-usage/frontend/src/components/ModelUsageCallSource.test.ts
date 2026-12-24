import type { ModelUsageCallItem } from '@n8n/api-types';
import {
	AGENT_BUILDER_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	AGENT_VIEW,
} from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { useUsersStore } from '@n8n/stores/users.store';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

import ModelUsageCallSource from './ModelUsageCallSource.vue';

const stub = { render: () => null };
const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{ path: '/', component: stub },
		{ path: '/workflow/:workflowId', name: VIEWS.WORKFLOW, component: stub },
		// The nesting of the real agent routes: the parent renders nothing on its own.
		{
			path: '/projects/:projectId/agents/:agentId',
			name: AGENT_VIEW,
			component: stub,
			children: [
				{ path: '', name: AGENT_BUILDER_VIEW, component: stub },
				{ path: 'sessions/:threadId', name: AGENT_SESSION_DETAIL_VIEW, component: stub },
			],
		},
	],
});

// The renderer stubs `RouterLink` by default. This test checks the real links.
const render = createComponentRenderer(ModelUsageCallSource, {
	global: { plugins: [router], stubs: { RouterLink: false } },
});

type Source = Pick<
	ModelUsageCallItem,
	| 'callerType'
	| 'workflowId'
	| 'workflowName'
	| 'agentId'
	| 'agentName'
	| 'projectId'
	| 'threadId'
	| 'nodeName'
	| 'userId'
>;

const call = (change: Partial<Source>): Source => ({
	callerType: 'node',
	workflowId: null,
	workflowName: null,
	agentId: null,
	agentName: null,
	projectId: null,
	threadId: null,
	nodeName: null,
	userId: null,
	...change,
});

const CURRENT_USER_ID = 'user-1';

const renderSource = (change: Partial<Source>) => {
	const pinia = createPinia();
	useUsersStore(pinia).currentUserId = CURRENT_USER_ID;
	return render({ pinia, props: { call: call(change) } });
};

describe('ModelUsageCallSource', () => {
	it('links a node call to its workflow and names the node', () => {
		const { getByTestId, getByText } = renderSource({
			workflowId: 'wf-1',
			workflowName: 'Support bot',
			nodeName: 'OpenAI Chat Model',
		});

		expect(getByTestId('model-usage-call-source')).toHaveTextContent('Support bot');
		expect(getByTestId('model-usage-call-source').closest('a')).toHaveAttribute(
			'href',
			'/workflow/wf-1',
		);
		expect(getByText('OpenAI Chat Model')).toBeInTheDocument();
	});

	it('shows a deleted workflow without a link', () => {
		const { getByTestId } = renderSource({ workflowId: 'wf-gone' });

		expect(getByTestId('model-usage-call-source')).toHaveTextContent('Deleted workflow');
		expect(getByTestId('model-usage-call-source').closest('a')).toBeNull();
	});

	it('links an agent call to its session, by the name of the agent', () => {
		const { getByTestId } = renderSource({
			callerType: 'agent',
			agentId: 'agent-1',
			agentName: 'Support agent',
			projectId: 'project-1',
			threadId: 'thread-1',
		});

		expect(getByTestId('model-usage-call-source')).toHaveTextContent('Support agent');
		expect(getByTestId('model-usage-call-source').closest('a')).toHaveAttribute(
			'href',
			'/projects/project-1/agents/agent-1/sessions/thread-1',
		);
	});

	it('links an agent call without a session to its agent', () => {
		const { getByTestId } = renderSource({
			callerType: 'agent',
			agentId: 'agent-1',
			projectId: 'project-1',
		});

		expect(getByTestId('model-usage-call-source')).toHaveTextContent('Agent');
		expect(getByTestId('model-usage-call-source').closest('a')).toHaveAttribute(
			'href',
			'/projects/project-1/agents/agent-1',
		);
	});

	it.each([
		['the Assistant chat', 'assistant'],
		['the earlier Assistant, which has no agent', null],
	])(
		'links an n8n Assistant call of %s to its session for the user of the call',
		(_case, agentId) => {
			const { getByTestId } = renderSource({
				callerType: 'instance-ai',
				agentId,
				threadId: 'thread-1',
				userId: CURRENT_USER_ID,
			});

			expect(getByTestId('model-usage-call-source')).toHaveTextContent('n8n Assistant');
			expect(getByTestId('model-usage-call-source').closest('a')).toHaveAttribute(
				'href',
				'/assistant/thread-1',
			);
		},
	);

	it.each([
		[
			'an n8n Assistant call of another user',
			{ callerType: 'instance-ai', threadId: 'thread-1', userId: 'user-2' },
			'n8n Assistant',
		],
		[
			'an n8n Assistant call without a session',
			{ callerType: 'instance-ai', userId: CURRENT_USER_ID },
			'n8n Assistant',
		],
		[
			'a call of another system agent of the Assistant, which the Assistant chat does not open',
			{
				callerType: 'instance-ai',
				agentId: 'self-healing',
				agentName: 'Self-healing',
				threadId: 'thread-1',
				userId: CURRENT_USER_ID,
			},
			'n8n Assistant',
		],
		['a call without a source', {}, 'Unknown'],
	] as const)('names %s without a link', (_case, change, label) => {
		const { getByTestId } = renderSource(change);

		expect(getByTestId('model-usage-call-source')).toHaveTextContent(label);
		expect(getByTestId('model-usage-call-source').closest('a')).toBeNull();
	});

	it('treats a call of an Assistant system agent that was recorded as an agent call as an Assistant call', () => {
		const { getByTestId } = renderSource({
			callerType: 'agent',
			agentId: 'assistant',
			agentName: 'Assistant',
			projectId: 'project-1',
			threadId: 'thread-1',
			userId: 'user-2',
		});

		// Not the agent page, which cannot load a system agent, and no session of another user.
		expect(getByTestId('model-usage-call-source')).toHaveTextContent('n8n Assistant');
		expect(getByTestId('model-usage-call-source').closest('a')).toBeNull();
	});

	it('names the system agent of an Assistant call under the Assistant', () => {
		const { getByText } = renderSource({
			callerType: 'instance-ai',
			agentId: 'self-healing',
			agentName: 'Self-healing',
		});

		expect(getByText('Self-healing')).toBeInTheDocument();
	});
});
