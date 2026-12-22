import type { BuiltTool } from '@n8n/agents';

import { readPendingApproval, routeApproval } from '../pending-approval';

function builtTool(overrides: Partial<BuiltTool> = {}): BuiltTool {
	return { name: 'data_tables', description: 'Manage data tables', ...overrides };
}

describe('readPendingApproval', () => {
	it('reads a plain approval payload', () => {
		const approval = readPendingApproval(
			builtTool(),
			{ action: 'delete-rows', dataTableId: 'dt_1' },
			{
				requestId: 'req_1',
				message: 'Delete 3 rows',
				severity: 'destructive',
				resourceName: 'Leads',
				approvalDetails: { action: 'delete-table' },
			},
			'call_1',
		);

		expect(approval).toEqual({
			toolName: 'data_tables',
			toolCallId: 'call_1',
			args: { action: 'delete-rows', dataTableId: 'dt_1' },
			message: 'Delete 3 rows',
			severity: 'destructive',
			resourceName: 'Leads',
			approvalDetails: { action: 'delete-table' },
		});
	});

	it.each([
		['setupRequests', { setupRequests: [{ node: 'Slack' }] }],
		['questions', { inputType: 'questions', questions: [] }],
		['credentialRequests', { credentialRequests: [] }],
		['credentialDestination', { credentialDestination: { workflowId: 'wf_1' } }],
		['resourceDecision', { inputType: 'resource-decision', resourceDecision: {} }],
		['testListener', { testListener: { workflowId: 'wf_1' } }],
	])('ignores a card that needs input (%s)', (_name, extra) => {
		expect(
			readPendingApproval(
				builtTool(),
				{},
				{
					requestId: 'req_1',
					message: 'Set up the workflow',
					severity: 'info',
					...extra,
				},
			),
		).toBeUndefined();
	});

	it('ignores a payload without a message or a valid severity', () => {
		expect(
			readPendingApproval(builtTool(), {}, { requestId: 'r', message: '', severity: 'info' }),
		).toBeUndefined();
		expect(
			readPendingApproval(builtTool(), {}, { requestId: 'r', message: 'Do it', severity: 'loud' }),
		).toBeUndefined();
		expect(readPendingApproval(builtTool(), {}, 'not an object')).toBeUndefined();
	});

	it('reads the approval gate of an MCP tool with its hints', () => {
		const approval = readPendingApproval(
			builtTool({
				name: 'linear_delete_issue',
				mcpTool: true,
				mcpServerName: 'linear',
				mcpToolName: 'delete_issue',
				mcpAnnotations: { destructiveHint: true },
			}),
			{ id: 'ISS-1' },
			{ type: 'approval', toolName: 'linear_delete_issue', args: { id: 'ISS-1' } },
		);

		expect(approval).toMatchObject({
			toolName: 'linear_delete_issue',
			message: 'Call delete_issue',
			severity: 'destructive',
			mcp: { serverName: 'linear', hints: { destructiveHint: true } },
		});
	});

	it('ignores the approval gate of a tool that is not an MCP tool', () => {
		expect(
			readPendingApproval(
				builtTool({ name: 'agent_builder_call_agent' }),
				{},
				{ type: 'approval', toolName: 'send_email', args: {} },
			),
		).toBeUndefined();
	});
});

describe('routeApproval', () => {
	it('always asks before the assistant publishes an agent', () => {
		const payload = {
			message: 'Publish Support agent and go live.',
			severity: 'warning',
			resourceName: 'Support agent',
			approvalDetails: {
				action: 'publish-agent',
				liveAvailability: 'unpublished',
				selectedVersion: false,
				sendTargets: [{ kind: 'channel', name: 'Slack' }],
			},
		};
		const approval = readPendingApproval(
			builtTool({ name: 'agent_builder_publish_agent' }),
			{},
			payload,
			'call_1',
		);

		expect(approval).toMatchObject({
			toolName: 'agent_builder_publish_agent',
			approvalDetails: payload.approvalDetails,
		});
		expect(routeApproval(approval!)).toBe('always-ask');
		// A legacy name of the publish tool never reaches the judge either.
		expect(routeApproval({ toolName: 'publish_agent', args: {} })).toBe('always-ask');
	});

	it('always asks before a workflow run with conversation files, and lets the judge decide other runs', () => {
		expect(
			routeApproval({
				toolName: 'run_workflow',
				args: { workflowId: 'wf-1', files: { data: 'f1' } },
			}),
		).toBe('always-ask');
		expect(
			routeApproval({ toolName: 'run_workflow', args: { workflowId: 'wf-1', files: {} } }),
		).toBe('judge');
		expect(routeApproval({ toolName: 'run_workflow', args: { workflowId: 'wf-1' } })).toBe('judge');
		expect(
			routeApproval({
				toolName: 'run_workflow_step',
				args: { workflowId: 'wf-1', mockInput: [{ json: {}, files: { data: 'f1' } }] },
			}),
		).toBe('always-ask');
		expect(
			routeApproval({
				toolName: 'execute_node',
				args: { type: 'n8n-nodes-base.set', input: [{ json: {}, files: { data: 'f1' } }] },
			}),
		).toBe('always-ask');
	});

	it('always asks before a skill is deleted, and lets the judge decide other skill changes', () => {
		expect(routeApproval({ toolName: 'skills', args: { action: 'delete', skillId: 's1' } })).toBe(
			'always-ask',
		);
		expect(routeApproval({ toolName: 'skills', args: { action: 'import-from-source' } })).toBe(
			'always-ask',
		);
		expect(routeApproval({ toolName: 'skills', args: { action: 'update', skillId: 's1' } })).toBe(
			'judge',
		);
	});

	it.each(['publish', 'unpublish', 'revert'])(
		'always asks a person to %s a custom MCP server',
		(action) => {
			expect(routeApproval({ toolName: 'custom-mcp-servers', args: { action } })).toBe(
				'always-ask',
			);
		},
	);

	it('routes custom MCP server draft updates, including apps, to the judge', () => {
		const update = { toolName: 'custom-mcp-servers', args: { action: 'update', name: 'Stats' } };
		expect(routeApproval(update)).toBe('judge');
		expect(routeApproval({ ...update, args: { ...update.args, apps: [] } })).toBe('judge');
		const app = { id: 'stats', name: 'Stats' };
		expect(routeApproval({ ...update, args: { ...update.args, app } })).toBe('judge');
		expect(
			routeApproval({ ...update, args: { ...update.args, app: { ...app, remove: true } } }),
		).toBe('always-ask');
	});

	it('always asks before a custom MCP server or one of its tools is removed, and lets the judge decide other changes', () => {
		expect(
			routeApproval({ toolName: 'custom-mcp-servers', args: { action: 'delete', serverId: 's1' } }),
		).toBe('always-ask');
		expect(
			routeApproval({
				toolName: 'custom-mcp-servers',
				args: { action: 'remove-tool', serverId: 's1', toolId: 't1' },
			}),
		).toBe('always-ask');
		expect(
			routeApproval({
				toolName: 'custom-mcp-servers',
				args: { action: 'add-tools', serverId: 's1', workflowIds: ['w1'] },
			}),
		).toBe('judge');
	});

	it.each([
		{ actions: ['create', 'insert-rows', 'delete'], route: 'always-ask' },
		{ actions: ['create', 'add-column'], route: 'low-risk' },
		{ actions: ['create', 'insert-rows'], route: 'judge' },
		{ actions: ['delete-rows'], route: 'judge' },
	])('routes a data table batch of $actions to $route', ({ actions, route }) => {
		const changes = actions.map((action) => ({ action }));
		expect(routeApproval({ toolName: 'change_data_tables', args: { changes } })).toBe(route);
	});

	it('lets the judge decide a data table batch whose changes it cannot read', () => {
		expect(routeApproval({ toolName: 'change_data_tables', args: { changes: 'all' } })).toBe(
			'judge',
		);
		expect(routeApproval({ toolName: 'change_data_tables', args: { changes: [] } })).toBe('judge');
	});

	it('sends an MCP tool to the judge even when its name matches a built-in tool', () => {
		expect(
			routeApproval({
				toolName: 'delete_credential',
				args: {},
				mcp: { serverName: 'vault' },
			}),
		).toBe('judge');
	});
});
