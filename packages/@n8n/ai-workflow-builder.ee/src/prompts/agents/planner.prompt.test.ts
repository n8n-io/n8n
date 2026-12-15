import type { DiscoveryContext } from '@/types/discovery-types';
import type { SimpleWorkflow } from '@/types/workflow';

import { buildPlannerContext, buildPlannerPrompt } from './planner.prompt';

const emptyDiscoveryContext: DiscoveryContext = {
	nodesFound: [],
	bestPractices: '',
};

const emptyWorkflow: SimpleWorkflow = {
	name: 'Empty Workflow',
	nodes: [],
	connections: {},
};

const sampleWorkflow: SimpleWorkflow = {
	name: 'Weather Alert',
	nodes: [
		{
			id: '1',
			name: 'Schedule Trigger',
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		},
	],
	connections: {},
};

describe('planner.prompt', () => {
	describe('buildPlannerPrompt', () => {
		it('references the existing_workflow section in modification_mode', () => {
			const promptText = buildPlannerPrompt();

			expect(promptText).toContain('existing_workflow section');
			expect(promptText).not.toContain('existing_workflow_summary');
		});
	});

	describe('buildPlannerContext', () => {
		it('emits an existing_workflow section when workflowJSON has nodes', () => {
			const context = buildPlannerContext({
				userRequest: 'Add a Slack notification',
				discoveryContext: emptyDiscoveryContext,
				workflowJSON: sampleWorkflow,
			});

			expect(context).toContain('<existing_workflow>');
			expect(context).toContain('</existing_workflow>');
			expect(context).toContain('Schedule Trigger');
		});

		it('omits the existing_workflow section when workflowJSON has no nodes', () => {
			const context = buildPlannerContext({
				userRequest: 'Create a weather alert workflow',
				discoveryContext: emptyDiscoveryContext,
				workflowJSON: emptyWorkflow,
			});

			expect(context).not.toContain('<existing_workflow>');
		});
	});
});
