import { describe, expect, it } from 'vitest';
import type { InstanceAiConfirmation, InstanceAiWorkflowEditPreview } from '@n8n/api-types';

import type { PendingConfirmationItem } from '../../instanceAi.threadRuntime';
import { usePendingWorkflowEditPreview } from '../usePendingWorkflowEditPreview';

const proposed: InstanceAiWorkflowEditPreview = {
	name: 'Proposed',
	nodes: [{ id: 'node-1', name: 'Webhook', type: 'n8n-nodes-base.webhook' }],
	connections: {},
};

function makeItem(confirmation: Partial<InstanceAiConfirmation>): PendingConfirmationItem {
	return {
		toolCall: {
			toolCallId: 'tc-1',
			toolName: 'workflow_builder_build_workflow',
			args: {},
			isLoading: true,
			confirmation: {
				requestId: 'request-1',
				severity: 'warning',
				message: 'Save the changes to this workflow',
				...confirmation,
			},
		},
		agentNode: {},
		messageId: 'message-1',
	} as PendingConfirmationItem;
}

function usePreview(items: PendingConfirmationItem[], isGranted = false) {
	return usePendingWorkflowEditPreview({
		pendingConfirmations: items,
		hasSessionAlwaysAllowGrant: () => isGranted,
	});
}

describe('usePendingWorkflowEditPreview', () => {
	it('returns the edit that the approval card asks about', () => {
		const preview = usePreview([
			makeItem({
				workflowId: 'wf-1',
				resourceName: 'CRM Lead enrichment',
				workflowEditPreview: proposed,
			}),
		]);

		expect(preview.value).toEqual({
			requestId: 'request-1',
			workflowId: 'wf-1',
			workflowName: 'CRM Lead enrichment',
			proposed,
		});
	});

	it('is empty when the approval has no preview', () => {
		expect(usePreview([makeItem({ workflowId: 'wf-1' })]).value).toBeUndefined();
	});

	it('is empty when the approval names no workflow', () => {
		expect(usePreview([makeItem({ workflowEditPreview: proposed })]).value).toBeUndefined();
	});

	it('is empty when an Always allow grant approves the edit without a card', () => {
		const preview = usePreview(
			[makeItem({ workflowId: 'wf-1', workflowEditPreview: proposed })],
			true,
		);

		expect(preview.value).toBeUndefined();
	});

	it('follows only the card that the floating panel shows', () => {
		const preview = usePreview([
			makeItem({ requestId: 'request-1', workflowId: 'wf-1' }),
			makeItem({ requestId: 'request-2', workflowId: 'wf-2', workflowEditPreview: proposed }),
		]);

		expect(preview.value).toBeUndefined();
	});

	it('ignores confirmations that the panel shows inline', () => {
		const preview = usePreview([
			makeItem({ requestId: 'request-1', inputType: 'text', workflowId: 'wf-1' }),
			makeItem({ requestId: 'request-2', workflowId: 'wf-2', workflowEditPreview: proposed }),
		]);

		expect(preview.value).toMatchObject({ requestId: 'request-2', workflowId: 'wf-2' });
	});
});
