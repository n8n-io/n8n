import { parseClaudeStream } from '../cli/claude-stream';

function call(id: string, name: string, input: unknown, result: unknown, isError = false) {
	const use = { type: 'tool_use', id, name: `mcp__n8n__${name}`, input };
	const reply = {
		type: 'tool_result',
		tool_use_id: id,
		content: [{ type: 'text', text: JSON.stringify(result) }],
		is_error: isError,
	};
	return [
		JSON.stringify({ type: 'assistant', message: { content: [use] } }),
		JSON.stringify({ type: 'user', message: { content: [reply] } }),
	].join('\n');
}

describe('parseClaudeStream', () => {
	it('tracks JSON and SDK saves in order, including short success receipts', () => {
		const stream = [
			call('1', 'create_workflow', { body: { name: 'Sync' } }, { id: 'sync', name: 'Sync' }),
			call('2', 'update_workflow_from_code', { workflowId: 'helper' }, { workflowId: 'helper' }),
			call('3', 'update_workflow', { params: { workflowId: 'sync' } }, { success: true }),
			call('4', 'create_agent', { body: { name: 'Reporter' } }, { id: 'bot', projectId: 'team' }),
			call('5', 'update_agent', { params: { agentId: 'other' } }, { id: 'other' }),
		].join('\n');

		expect(parseClaudeStream(stream, 'n8n', 'n8n')).toMatchObject({
			createdWorkflowIds: ['sync'],
			updatedWorkflowIds: ['helper', 'sync'],
			createdAgents: [{ id: 'bot', projectId: 'team' }],
			updatedAgentIds: ['other'],
		});
	});

	it.each([
		['write_operation', 'create_agent_task', { taskId: 'task' }],
		['write_operation', 'update_agent_task', { taskId: 'task' }],
		['destructive_operation', 'delete_agent_task', { taskId: 'task', deleted: true }],
		['write_operation', 'create_agent_skill', { skillId: 'skill' }],
		['destructive_operation', 'detach_agent_skill', { skillId: 'skill', detached: true }],
	])('tracks the agent edited by %s / %s without changing the transcript', (tool, name, result) => {
		const args = { name, input: { agentId: 'bot' } };
		const capture = parseClaudeStream(call('1', tool, args, result), 'n8n', 'n8n');

		expect(capture.updatedAgentIds).toEqual(['bot']);
		expect(capture.steps).toEqual([
			{ kind: 'tool-call', toolName: tool, toolCallId: '1', args, result },
		]);
	});

	it('keeps legacy edits with text receipts but ignores failed, empty and unrelated calls', () => {
		const stream = [
			call('1', 'update_workflow', { workflowId: 'old' }, 'Saved'),
			call('2', 'mutate_agent', { agentId: 'existing' }, 'Saved'),
			call(
				'3',
				'update_agent',
				{ params: { agentId: 'empty' }, body: { config: null } },
				{ id: 'empty' },
			),
			call('4', 'create_workflow', {}, { success: false, id: 'failed' }),
			call('5', 'mutate_agent', { agentId: 'failed' }, { ok: false }),
			call('6', 'read_operation', { name: 'list_agent_assets', input: { agentId: 'read' } }, {}),
			call(
				'7',
				'destructive_operation',
				{ name: 'delete_agent_session', input: { agentId: 'session' } },
				{ deleted: true },
			),
			call(
				'8',
				'write_operation',
				{ name: 'create_agent_task', input: { agentId: 'error' } },
				'Denied',
				true,
			),
			call('9', 'update_workflow', { params: { workflowId: 'broken' } }, 'Invalid response'),
		].join('\n');

		expect(parseClaudeStream(stream, 'n8n', 'n8n')).toMatchObject({
			createdWorkflowIds: [],
			updatedWorkflowIds: ['old'],
			updatedAgentIds: ['existing'],
		});
	});

	it('uses the workflow ID from the routed tag update, not the returned tag ID', () => {
		const args = { name: 'update_workflow_tags', input: { params: { workflowId: 'sync' } } };
		const stream = call('1', 'write_operation', args, { result: [{ id: 'tag' }] });

		expect(parseClaudeStream(stream, 'n8n', 'n8n').updatedWorkflowIds).toEqual(['sync']);
	});
});
