import type { ProjectScopeService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { AgentImportBindings, type AgentImportBindingScope } from '../agent-import-bindings';
import type { AgentImportMatchService } from '../agent-import-match.service';
import type { AgentPlanItem } from '../agent-import.types';
import type { WorkflowImportMatchService } from '../../workflow/workflow-import-match.service';
import type { WorkflowImportPlan } from '../../workflow/workflow-import.types';

it('remaps guardrail and decision workflow IDs without changing the source Agent', async () => {
	const agents = mock<AgentImportMatchService>();
	agents.findBySourceAgentIds.mockResolvedValue(new Map());
	agents.findTaskIdConflicts.mockResolvedValue([]);
	const workflows = mock<WorkflowImportMatchService>();
	workflows.findBySourceWorkflowIds.mockResolvedValue({
		matches: new Map(),
		lineageConflicts: [],
	});
	const finder = mock<WorkflowFinderService>();
	finder.findWorkflowsByIdsForUser.mockResolvedValue([]);
	finder.findWorkflowIdsWithScopeForUser.mockResolvedValue(new Set());
	const projects = mock<ProjectScopeService>();
	projects.getProjectIds.mockResolvedValue(null);
	const service = new AgentImportBindings(agents, workflows, finder, projects);
	const item: AgentPlanItem = {
		name: 'Reviewer',
		availableInMCP: false,
		isArchived: false,
		archiveTransition: null,
		tools: {},
		tasks: {},
		metadata: { versionId: null, publishedVersionId: null },
		publishingAction: 'noop',
		channels: [],
		action: 'create',
		sourceAgentId: 'agent',
		existing: null,
		config: {
			name: 'Reviewer',
			model: 'anthropic/test',
			instructions: 'Review tool calls.',
			config: {
				guardrails: {
					tools: [{ kind: 'workflow', id: 'check_1', workflowId: 'source-check' }],
				},
			},
			hitlConfigurations: [
				{
					id: 'interaction_review',
					name: 'Review',
					method: 'workflow',
					workflowId: 'source-review',
				},
			],
		},
	};
	const original = structuredClone(item.config);
	const scope: AgentImportBindingScope = {
		input: { context: { user: mock(), projectId: 'destination' } },
		agentPlan: { items: [item], issues: [] },
		workflowPlan: {
			items: ['check', 'review'].map((name) =>
				mock<WorkflowImportPlan['items'][number]>({
					action: 'create',
					sourceWorkflowId: `source-${name}`,
					decidedId: `target-${name}`,
				}),
			),
		},
		credentialPlan: { successes: new Map(), stubIds: new Map() },
	};

	const plan = (await service.resolve([scope])).get(scope);

	expect(plan?.issues).toEqual([]);
	expect(plan?.items[0].config).toMatchObject({
		config: {
			guardrails: { tools: [{ kind: 'workflow', id: 'check_1', workflowId: 'target-check' }] },
		},
		hitlConfigurations: [
			{
				id: 'interaction_review',
				name: 'Review',
				method: 'workflow',
				workflowId: 'target-review',
			},
		],
	});
	expect(item.config).toEqual(original);
});
