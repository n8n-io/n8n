import type { WorkflowEntity } from '@n8n/db';
import type { INode } from 'n8n-workflow';

import { extractWorkflowRequirements } from '../extract-workflow-requirements';

function makeWorkflow(nodes: INode[]): WorkflowEntity {
	return {
		id: 'wf-parent',
		nodes,
	} as WorkflowEntity;
}

function makeWorkflowWithSettings(settings: WorkflowEntity['settings']): WorkflowEntity {
	const workflow = makeWorkflow([]);
	workflow.settings = settings;
	return workflow;
}

function executeWorkflowNode(
	workflowId: INode['parameters'][string],
	overrides: Partial<INode> = {},
): INode {
	return {
		id: 'node-1',
		name: 'Execute Workflow',
		type: 'n8n-nodes-base.executeWorkflow',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			workflowId,
		},
		...overrides,
	};
}

describe('extractWorkflowRequirements', () => {
	it('dedupes repeated references in one workflow', () => {
		const workflow = makeWorkflow([
			executeWorkflowNode({ __rl: true, mode: 'list', value: 'wf-child' }, { id: 'node-1' }),
			executeWorkflowNode({ __rl: true, mode: 'list', value: 'wf-child' }, { id: 'node-2' }),
		]);

		expect(extractWorkflowRequirements(workflow)).toEqual([
			{ workflowId: 'wf-parent', referencedWorkflowId: 'wf-child' },
		]);
	});

	it('extracts error workflow references', () => {
		const workflow = makeWorkflowWithSettings({ errorWorkflow: 'wf-error-handler' });

		expect(extractWorkflowRequirements(workflow)).toEqual([
			{ workflowId: 'wf-parent', referencedWorkflowId: 'wf-error-handler' },
		]);
	});

	it('dedupes error workflow references already extracted from nodes', () => {
		const workflow = {
			...makeWorkflow([
				executeWorkflowNode({ __rl: true, mode: 'list', value: 'wf-child' }, { id: 'node-1' }),
			]),
			settings: { errorWorkflow: 'wf-child' },
		} as WorkflowEntity;

		expect(extractWorkflowRequirements(workflow)).toEqual([
			{ workflowId: 'wf-parent', referencedWorkflowId: 'wf-child' },
		]);
	});
});
