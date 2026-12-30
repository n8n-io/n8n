import type { IWorkflowBase } from 'n8n-workflow';

const TIME_SAVED_NODE_TYPE = 'n8n-nodes-base.timeSaved';

export interface TimeSavedSummary {
	mode: 'fixed' | 'dynamic';
	perExecution?: number;
	/** Enabled Track Time Saved nodes, by calculation mode. */
	nodeModes: { once: number; perItem: number };
}

export function summarizeTimeSaved(
	workflow: Pick<IWorkflowBase, 'nodes' | 'settings'>,
): TimeSavedSummary {
	const nodeModes = { once: 0, perItem: 0 };
	for (const node of workflow.nodes ?? []) {
		if (node.type !== TIME_SAVED_NODE_TYPE || node.disabled) continue;
		// The node parameter defaults to `once`, and defaults are not stored.
		if (node.parameters?.mode === 'perItem') nodeModes.perItem++;
		else nodeModes.once++;
	}

	return {
		// Workflows saved before the mode existed use the fixed value.
		mode: workflow.settings?.timeSavedMode === 'dynamic' ? 'dynamic' : 'fixed',
		perExecution: workflow.settings?.timeSavedPerExecution,
		nodeModes,
	};
}
