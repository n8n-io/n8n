import type {
	INode,
	IRunExecutionData,
	IWorkflowExecuteAdditionalData,
	Workflow,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { buildModelUsageNodeContext } from '../model-usage-context';

describe('buildModelUsageNodeContext', () => {
	const workflow = mock<Workflow>({ id: 'wf-1' });
	const node = mock<INode>({ name: 'Model', type: '@n8n/n8n-nodes-langchain.lmChatOpenAi' });

	it('builds the context of a manual run', () => {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			executionId: '101',
			projectId: 'project-1',
			userId: 'user-1',
			rootExecutionMode: undefined,
		});

		expect(buildModelUsageNodeContext(workflow, node, additionalData, { mode: 'manual' })).toEqual({
			callerType: 'node',
			workflowId: 'wf-1',
			executionId: '101',
			executionMode: 'manual',
			nodeName: 'Model',
			nodeType: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
			projectId: 'project-1',
			userId: 'user-1',
		});
	});

	it('takes the user from the manual run data on a worker, where additionalData has none', () => {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			userId: undefined,
			rootExecutionMode: undefined,
		});
		const runExecutionData = mock<IRunExecutionData>({ manualData: { userId: 'user-2' } });

		expect(
			buildModelUsageNodeContext(workflow, node, additionalData, { runExecutionData }).userId,
		).toBe('user-2');
	});

	it('reports the mode of the root run for a sub-workflow', () => {
		const additionalData = mock<IWorkflowExecuteAdditionalData>({ rootExecutionMode: 'trigger' });

		expect(
			buildModelUsageNodeContext(workflow, node, additionalData, { mode: 'integrated' })
				.executionMode,
		).toBe('trigger');
	});

	it('builds the context from the additionalData that engine v2 provides', () => {
		// Engine v2 sets its own execution UUID, the user and the project. It has no root mode
		// and no manual run data.
		const additionalData = mock<IWorkflowExecuteAdditionalData>({
			executionId: '0193b3a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
			userId: 'user-3',
			projectId: 'project-3',
			rootExecutionMode: undefined,
		});
		const runExecutionData = mock<IRunExecutionData>({ manualData: undefined });

		expect(
			buildModelUsageNodeContext(workflow, node, additionalData, {
				runExecutionData,
				mode: 'webhook',
			}),
		).toMatchObject({
			executionId: '0193b3a4-5c6d-7e8f-9a0b-1c2d3e4f5a6b',
			executionMode: 'webhook',
			projectId: 'project-3',
			userId: 'user-3',
		});
	});
});
