import { render, waitFor } from '@testing-library/vue';
import type { InstanceAiWorkflowEditPreview } from '@n8n/api-types';
import { defineComponent, h } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestNode, createTestWorkflow } from '@/__tests__/mocks';
import InstanceAiWorkflowEditDiff from '../InstanceAiWorkflowEditDiff.vue';

const { fetchWorkflow, diffViewProps } = vi.hoisted(() => ({
	fetchWorkflow: vi.fn(),
	diffViewProps: { current: undefined as Record<string, unknown> | undefined },
}));

vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({ fetchWorkflow }),
}));

vi.mock('@/app/stores/nodeTypes.store', () => ({
	useNodeTypesStore: () => ({
		getNodeType: () => null,
		loadNodeTypesIfNotLoaded: async () => await Promise.resolve(),
	}),
}));

vi.mock('@/features/workflows/workflowDiff/WorkflowDiffView.vue', () => ({
	default: defineComponent({
		name: 'WorkflowDiffView',
		props: {
			sourceWorkflow: Object,
			targetWorkflow: Object,
			sourceLabel: String,
			targetLabel: String,
			reverseLayout: Boolean,
			hideTitle: Boolean,
			showFullscreenButton: Boolean,
			requireCanvasFocus: Boolean,
			canvasIdPrefix: String,
		},
		setup(props) {
			diffViewProps.current = props;
			return () => h('div', { 'data-test-id': 'workflow-diff-view-stub' });
		},
	}),
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const proposed: InstanceAiWorkflowEditPreview = {
	name: 'Proposed name',
	nodes: [
		{
			id: 'node-1',
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 1,
			position: [0, 0],
		},
		{ id: 'node-2', name: 'Set', type: 'n8n-nodes-base.set', typeVersion: 3, position: [200, 0] },
	],
	connections: {},
};

describe('InstanceAiWorkflowEditDiff', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		diffViewProps.current = undefined;
		fetchWorkflow.mockResolvedValue(
			createTestWorkflow({
				id: 'wf-1',
				name: 'Saved name',
				nodes: [createTestNode({ id: 'node-1', name: 'Webhook', type: 'n8n-nodes-base.webhook' })],
			}),
		);
	});

	it('shows a loading state until the saved workflow arrives', async () => {
		const { getByText, queryByTestId } = render(InstanceAiWorkflowEditDiff, {
			props: { workflowId: 'wf-1', proposed },
		});

		expect(getByText('instanceAi.workflowEditDiff.loading')).toBeVisible();
		expect(queryByTestId('workflow-diff-view-stub')).toBeNull();

		await waitFor(() => expect(queryByTestId('workflow-diff-view-stub')).toBeInTheDocument());
	});

	it('compares the saved workflow with the proposal, showing the proposal on top', async () => {
		const { queryByTestId } = render(InstanceAiWorkflowEditDiff, {
			props: { workflowId: 'wf-1', proposed },
		});
		await waitFor(() => expect(queryByTestId('workflow-diff-view-stub')).toBeInTheDocument());

		expect(fetchWorkflow).toHaveBeenCalledWith('wf-1');
		expect(diffViewProps.current).toMatchObject({
			sourceLabel: 'instanceAi.workflowEditDiff.current',
			targetLabel: 'instanceAi.workflowEditDiff.proposed',
			reverseLayout: true,
			hideTitle: true,
			requireCanvasFocus: true,
			canvasIdPrefix: 'instance-ai-edit',
		});
		expect(diffViewProps.current?.sourceWorkflow).toMatchObject({
			name: 'Saved name',
			nodes: [expect.objectContaining({ id: 'node-1' })],
		});
		expect(diffViewProps.current?.targetWorkflow).toMatchObject({
			name: 'Proposed name',
			nodes: [expect.objectContaining({ id: 'node-1' }), expect.objectContaining({ id: 'node-2' })],
		});
	});

	it('reports that no diff is available when the saved workflow cannot load', async () => {
		fetchWorkflow.mockRejectedValue(new Error('not found'));

		const { emitted } = render(InstanceAiWorkflowEditDiff, {
			props: { workflowId: 'wf-1', proposed },
		});

		await waitFor(() => expect(emitted()).toHaveProperty('unavailable'));
	});
});
