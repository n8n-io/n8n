import type { ModelUsageCallItem } from '@n8n/api-types';
import { AGENT_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';

import ModelUsageCallSource from './ModelUsageCallSource.vue';

const stub = { render: () => null };
const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{ path: '/', component: stub },
		{ path: '/workflow/:workflowId', name: VIEWS.WORKFLOW, component: stub },
		{ path: '/projects/:projectId/agents/:agentId', name: AGENT_VIEW, component: stub },
	],
});

// The renderer stubs `RouterLink` by default. This test checks the real links.
const render = createComponentRenderer(ModelUsageCallSource, {
	global: { plugins: [router], stubs: { RouterLink: false } },
});

type Source = Pick<
	ModelUsageCallItem,
	'callerType' | 'workflowId' | 'workflowName' | 'agentId' | 'projectId' | 'nodeName'
>;

const call = (change: Partial<Source>): Source => ({
	callerType: 'node',
	workflowId: null,
	workflowName: null,
	agentId: null,
	projectId: null,
	nodeName: null,
	...change,
});

const renderSource = (change: Partial<Source>) =>
	render({ pinia: createPinia(), props: { call: call(change) } });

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

	it('links an agent call to its agent', () => {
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
		['an n8n Assistant call', { callerType: 'instance-ai' }, 'n8n Assistant'],
		['a call without a source', {}, 'Unknown'],
	] as const)('names %s without a link', (_case, change, label) => {
		const { getByTestId } = renderSource(change);

		expect(getByTestId('model-usage-call-source')).toHaveTextContent(label);
		expect(getByTestId('model-usage-call-source').closest('a')).toBeNull();
	});
});
