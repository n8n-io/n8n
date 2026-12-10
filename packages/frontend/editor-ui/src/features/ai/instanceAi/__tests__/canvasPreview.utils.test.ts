import { describe, test, expect } from 'vitest';
import type { InstanceAiAgentNode, InstanceAiToolCallState } from '@n8n/api-types';
import { toArtifactTurns } from '../agentTreeArtifactTurns';
import type { ArtifactToolCall, ArtifactTurn } from '../artifactTurns';
import * as utils from '../canvasPreview.utils';
import { getAppArtifactFromToolCall, getSkillArtifactFromToolCall } from '../canvasPreview.utils';

// The fixtures are agent trees of the current runtime. The readers read the
// flattened turns, so these tests also cover the flattening.
const turns = (agentTree: InstanceAiAgentNode) =>
	toArtifactTurns([
		{
			id: 'msg-1',
			role: 'assistant',
			createdAt: '',
			content: '',
			reasoning: '',
			isStreaming: false,
			agentTree,
		},
	]);
const getLatestBuildResult = (node: InstanceAiAgentNode) => utils.getLatestBuildResult(turns(node));
const getLatestDataTableResult = (node: InstanceAiAgentNode) =>
	utils.getLatestDataTableResult(turns(node));
const getLatestDeletedDataTableIds = (node: InstanceAiAgentNode) =>
	utils.getLatestDeletedDataTableIds(turns(node));
const getLatestWorkflowUpdateResult = (node: InstanceAiAgentNode) =>
	utils.getLatestWorkflowUpdateResult(turns(node));
const getLatestAgentArtifactResult = (node: InstanceAiAgentNode) =>
	utils.getLatestAgentArtifactResult(turns(node));
const getLatestAgentConfigMutation = (node: InstanceAiAgentNode) =>
	utils.getLatestAgentConfigMutation(turns(node));
const getExecutionResultsByWorkflow = (node: InstanceAiAgentNode) =>
	utils.getExecutionResultsByWorkflow(turns(node));
const isAgentEditingWorkflow = (node: InstanceAiAgentNode, workflowId: string) =>
	utils.isAgentEditingWorkflow(turns(node), workflowId);
const isAgentEditingAgent = (node: InstanceAiAgentNode, agentId: string) =>
	utils.isAgentEditingAgent(turns(node), agentId);
const getActiveSelectedAgentIds = (node: InstanceAiAgentNode) =>
	utils.getActiveSelectedAgentIds(turns(node));
const getLatestSkillArtifactResult = (node: InstanceAiAgentNode) =>
	utils.getLatestSkillArtifactResult(turns(node));
const getLatestAppPreviewResult = (node: InstanceAiAgentNode) =>
	utils.getLatestAppPreviewResult(turns(node));
const getAppVersionWrites = (node: InstanceAiAgentNode) => utils.getAppVersionWrites(turns(node));

function makeToolCall(overrides: Partial<InstanceAiToolCallState>): InstanceAiToolCallState {
	return {
		toolCallId: 'tc-1',
		toolName: 'some-tool',
		args: {},
		isLoading: false,
		...overrides,
	};
}

function makeAgentNode(overrides: Partial<InstanceAiAgentNode> = {}): InstanceAiAgentNode {
	return {
		agentId: 'agent-1',
		role: 'orchestrator',
		status: 'completed',
		textContent: '',
		reasoning: '',
		toolCalls: [],
		children: [],
		timeline: [],
		...overrides,
	};
}

/** A finished `change_data_tables` call with the given result. */
function batchCall(
	result: Record<string, unknown>,
	toolCallId = 'tc-batch',
): InstanceAiToolCallState {
	return makeToolCall({
		toolCallId,
		toolName: 'change_data_tables',
		args: { changes: [] },
		result,
	});
}

function applied(index: number, action: string, id: string) {
	return { index, action, table: { id, name: `Table ${id}`, projectId: 'proj-1' }, result: {} };
}

describe('getLatestBuildResult', () => {
	test('returns undefined for node with no tool calls', () => {
		expect(getLatestBuildResult(makeAgentNode())).toBeUndefined();
	});

	test('returns undefined for non-build tool calls', () => {
		const node = makeAgentNode({
			toolCalls: [makeToolCall({ toolName: 'search-nodes', result: { nodes: [] } })],
		});
		expect(getLatestBuildResult(node)).toBeUndefined();
	});

	test('returns undefined for loading build-workflow call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					isLoading: true,
					result: undefined,
				}),
			],
		});
		expect(getLatestBuildResult(node)).toBeUndefined();
	});

	test('returns undefined for failed build-workflow call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					result: { success: false, errors: ['compile error'] },
				}),
			],
		});
		expect(getLatestBuildResult(node)).toBeUndefined();
	});

	test('returns workflowId and toolCallId from successful build-workflow call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-build-1',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-123' },
				}),
			],
		});
		expect(getLatestBuildResult(node)).toEqual({
			workflowId: 'wf-123',
			toolCallId: 'tc-build-1',
		});
	});

	test('returns workflowId from successful submit-workflow call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-submit-1',
					toolName: 'submit-workflow',
					result: { success: true, workflowId: 'wf-456' },
				}),
			],
		});
		expect(getLatestBuildResult(node)).toEqual({
			workflowId: 'wf-456',
			toolCallId: 'tc-submit-1',
		});
	});

	test('returns the latest result when multiple builds exist', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-old' },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-new' },
				}),
			],
		});
		expect(getLatestBuildResult(node)).toEqual({
			workflowId: 'wf-new',
			toolCallId: 'tc-2',
		});
	});

	test('detects rebuild of same workflow via different toolCallId', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-same' },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-same' },
				}),
			],
		});
		const result = getLatestBuildResult(node);
		expect(result?.workflowId).toBe('wf-same');
		expect(result?.toolCallId).toBe('tc-2');
	});

	test('finds result in child agent nodes', () => {
		const child = makeAgentNode({
			agentId: 'builder-1',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-child',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-child' },
				}),
			],
		});
		const parent = makeAgentNode({ children: [child] });
		expect(getLatestBuildResult(parent)).toEqual({
			workflowId: 'wf-child',
			toolCallId: 'tc-child',
		});
	});

	test('prefers child result over parent result (depth-first)', () => {
		const child = makeAgentNode({
			agentId: 'builder-1',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-child',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-child' },
				}),
			],
		});
		const parent = makeAgentNode({
			children: [child],
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-parent',
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-parent' },
				}),
			],
		});
		expect(getLatestBuildResult(parent)?.workflowId).toBe('wf-child');
	});
});

describe('getLatestAgentArtifactResult', () => {
	test('reads a created agent from the select-agent result', () => {
		const orchestrator = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-select',
					toolName: 'agent_builder_select_agent',
					args: { name: 'Support' },
					result: { ok: true, agentId: 'agent-9', projectId: 'project-1', agentChange: 'created' },
				}),
			],
		});

		expect(getLatestAgentArtifactResult(orchestrator)).toEqual({
			agentId: 'agent-9',
			projectId: 'project-1',
			toolCallId: 'tc-select',
			kind: 'created',
		});
	});

	test('reads a selected agent when select-agent selects an existing agent', () => {
		const orchestrator = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-select',
					toolName: 'agent_builder_select_agent',
					args: { agentRef: 'support' },
					result: { ok: true, agentId: 'agent-9', projectId: 'project-1', agentChange: 'none' },
				}),
			],
		});

		expect(getLatestAgentArtifactResult(orchestrator)).toEqual({
			agentId: 'agent-9',
			projectId: 'project-1',
			toolCallId: 'tc-select',
			kind: 'selected',
		});
	});

	test('returns no artifact when select-agent fails', () => {
		const orchestrator = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_select_agent',
					args: { agentId: 'agent-9' },
					result: { ok: false, agentId: 'agent-9', error: 'Agent agent-9 was not found.' },
				}),
			],
		});

		expect(getLatestAgentArtifactResult(orchestrator)).toBeUndefined();
	});

	test('reads a mutated agent from a builder tool result stamped configMutated', () => {
		const orchestrator = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-patch',
					toolName: 'agent_builder_patch_config',
					args: {},
					result: { ok: true, configMutated: true, agentId: 'agent-9', projectId: 'project-1' },
				}),
			],
		});

		expect(getLatestAgentArtifactResult(orchestrator)).toEqual({
			agentId: 'agent-9',
			projectId: 'project-1',
			toolCallId: 'tc-patch',
			kind: 'mutated',
		});
	});
});

describe('getLatestAgentConfigMutation', () => {
	test('returns the latest stamped mutation with agentId and toolCallId', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-write',
					toolName: 'agent_builder_write_config',
					isLoading: false,
					result: { ok: true, configMutated: true, agentId: 'agent-1' },
				}),
				makeToolCall({
					toolCallId: 'tc-patch',
					toolName: 'agent_builder_patch_config',
					isLoading: false,
					result: { ok: true, configMutated: true, agentId: 'agent-1' },
				}),
			],
		});

		expect(getLatestAgentConfigMutation(node)).toEqual({
			agentId: 'agent-1',
			toolCallId: 'tc-patch',
		});
	});

	test('ignores loading calls and results without the configMutated marker', () => {
		const inFlight = makeAgentNode({
			toolCalls: [makeToolCall({ toolName: 'agent_builder_write_config', isLoading: true })],
		});
		expect(getLatestAgentConfigMutation(inFlight)).toBeUndefined();

		const unstamped = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_write_config',
					isLoading: false,
					result: { ok: true },
				}),
				makeToolCall({ toolName: 'read_config', isLoading: false, result: { ok: true } }),
			],
		});
		expect(getLatestAgentConfigMutation(unstamped)).toBeUndefined();
	});

	test('finds stamped mutations in nested children, most recent last', () => {
		const nestedChild = makeAgentNode({
			agentId: 'nested-child',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-nested',
					toolName: 'agent_builder_patch_config',
					isLoading: false,
					result: { ok: true, configMutated: true, agentId: 'agent-1' },
				}),
			],
		});
		const parent = makeAgentNode({ children: [nestedChild] });

		expect(getLatestAgentConfigMutation(parent)).toEqual({
			agentId: 'agent-1',
			toolCallId: 'tc-nested',
		});
	});
});

describe('getLatestDataTableResult', () => {
	test('returns undefined for node with no tool calls', () => {
		expect(getLatestDataTableResult(makeAgentNode())).toBeUndefined();
	});

	test('returns undefined for non-data-table tool calls', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toBeUndefined();
	});

	test('returns undefined for loading data-table tool call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'create' },
					isLoading: true,
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toBeUndefined();
	});

	test('returns dataTableId from successful create action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-create',
					toolName: 'data_tables',
					args: { action: 'create' },
					result: { table: { id: 'dt-1', name: 'My Table' } },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-1',
			toolCallId: 'tc-create',
		});
	});

	test('returns undefined for create action without table.id', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'create' },
					result: { table: { name: 'No ID' } },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toBeUndefined();
	});

	test('returns dataTableId from successful schema action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-schema',
					toolName: 'data_tables',
					args: { action: 'schema', dataTableId: 'Table Name' },
					result: { dataTableId: 'dt-schema', columns: [] },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-schema',
			toolCallId: 'tc-schema',
		});
	});

	test('returns dataTableId from successful query action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-query',
					toolName: 'data_tables',
					args: { action: 'query', dataTableId: 'dt-query' },
					result: { dataTableId: 'dt-query', count: 1, data: [{ id: 1 }] },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-query',
			toolCallId: 'tc-query',
		});
	});

	test('returns dataTableId from successful insert-rows action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-insert',
					toolName: 'data_tables',
					args: { action: 'insert-rows', dataTableId: 'dt-2' },
					result: { insertedCount: 5 },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-2',
			toolCallId: 'tc-insert',
		});
	});

	test('returns undefined for insert-rows action without args.dataTableId', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'insert-rows' },
					result: { insertedCount: 5 },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toBeUndefined();
	});

	test('returns dataTableId from successful update-rows action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-update',
					toolName: 'data_tables',
					args: { action: 'update-rows', dataTableId: 'dt-3' },
					result: { updatedCount: 2 },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-3',
			toolCallId: 'tc-update',
		});
	});

	test('returns dataTableId from successful add-column action', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-add-col',
					toolName: 'data_tables',
					args: { action: 'add-column', dataTableId: 'dt-4' },
					result: { column: { name: 'Status', type: 'string' } },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-4',
			toolCallId: 'tc-add-col',
		});
	});

	test.each(['delete-rows', 'delete-column', 'rename-column'] as const)(
		'returns dataTableId from successful %s action',
		(action) => {
			const node = makeAgentNode({
				toolCalls: [
					makeToolCall({
						toolCallId: `tc-${action}`,
						toolName: 'data_tables',
						args: { action, dataTableId: 'dt-5' },
						result: { success: true },
					}),
				],
			});
			expect(getLatestDataTableResult(node)).toEqual({
				dataTableId: 'dt-5',
				toolCallId: `tc-${action}`,
			});
		},
	);

	test('returns the latest result when multiple data-table tool calls exist', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'data_tables',
					args: { action: 'create' },
					result: { table: { id: 'dt-old' } },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'data_tables',
					args: { action: 'insert-rows', dataTableId: 'dt-new' },
					result: { insertedCount: 3 },
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-new',
			toolCallId: 'tc-2',
		});
	});

	test('finds result in child agent nodes', () => {
		const child = makeAgentNode({
			agentId: 'dt-agent',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-child',
					toolName: 'data_tables',
					args: { action: 'create' },
					result: { table: { id: 'dt-child' } },
				}),
			],
		});
		const parent = makeAgentNode({ children: [child] });
		expect(getLatestDataTableResult(parent)).toEqual({
			dataTableId: 'dt-child',
			toolCallId: 'tc-child',
		});
	});
});

describe('getLatestDataTableResult for batch data table changes', () => {
	test('returns the last table that the batch changed', () => {
		const node = makeAgentNode({
			toolCalls: [
				batchCall({
					success: true,
					applied: [applied(0, 'create', 'dt-a'), applied(1, 'insert-rows', 'dt-b')],
					skipped: [],
				}),
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({
			dataTableId: 'dt-b',
			toolCallId: 'tc-batch',
		});
	});

	test('ignores tables that the batch deleted', () => {
		const node = makeAgentNode({
			toolCalls: [
				batchCall({
					success: true,
					applied: [
						applied(0, 'insert-rows', 'dt-a'),
						applied(1, 'insert-rows', 'dt-b'),
						applied(2, 'delete', 'dt-b'),
					],
					skipped: [],
				}),
			],
		});
		expect(getLatestDataTableResult(node)?.dataTableId).toBe('dt-a');
	});

	test('returns an applied table of a batch that failed later', () => {
		const node = makeAgentNode({
			toolCalls: [
				batchCall({
					success: false,
					applied: [applied(0, 'add-column', 'dt-a')],
					failed: { index: 1, action: 'insert-rows', error: 'Bad value' },
					skipped: [2],
				}),
			],
		});
		expect(getLatestDataTableResult(node)?.dataTableId).toBe('dt-a');
	});

	test('skips a batch that only deleted tables, or that is still loading', () => {
		const node = makeAgentNode({
			toolCalls: [
				batchCall(
					{ success: true, applied: [applied(0, 'create', 'dt-old')], skipped: [] },
					'tc-1',
				),
				batchCall({ success: true, applied: [applied(0, 'delete', 'dt-x')], skipped: [] }, 'tc-2'),
				{ ...batchCall({}, 'tc-3'), isLoading: true, result: undefined },
			],
		});
		expect(getLatestDataTableResult(node)).toEqual({ dataTableId: 'dt-old', toolCallId: 'tc-1' });
	});
});

describe('getLatestDeletedDataTableIds', () => {
	test('returns undefined for node with no tool calls', () => {
		expect(getLatestDeletedDataTableIds(makeAgentNode())).toEqual([]);
	});

	test('returns undefined for non-delete-data-table tool calls', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'create' },
					result: { table: { id: 'dt-1' } },
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual([]);
	});

	test('returns undefined for loading delete-data-table call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete' },
					isLoading: true,
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual([]);
	});

	test('returns undefined when delete-data-table result has success: false', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-1' },
					result: { success: false },
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual([]);
	});

	test('returns undefined when args lacks dataTableId', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete' },
					result: { success: true },
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual([]);
	});

	test('returns dataTableId from successful delete-data-table', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-deleted' },
					result: { success: true },
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual(['dt-deleted']);
	});

	test('returns the latest result when multiple deletes exist', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-old' },
					result: { success: true },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-new' },
					result: { success: true },
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual(['dt-new']);
	});

	test('finds result in child agent nodes', () => {
		const child = makeAgentNode({
			agentId: 'dt-agent',
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-child' },
					result: { success: true },
				}),
			],
		});
		const parent = makeAgentNode({ children: [child] });
		expect(getLatestDeletedDataTableIds(parent)).toEqual(['dt-child']);
	});

	test('returns every table that the latest batch deleted', () => {
		const node = makeAgentNode({
			toolCalls: [
				batchCall({
					success: false,
					applied: [
						applied(0, 'delete', 'dt-a'),
						applied(1, 'insert-rows', 'dt-b'),
						applied(2, 'delete', 'dt-c'),
					],
					failed: { index: 3, action: 'delete', error: 'Not found' },
					skipped: [],
				}),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual(['dt-a', 'dt-c']);
	});

	test('skips a batch that deleted no table', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'data_tables',
					args: { action: 'delete', dataTableId: 'dt-old' },
					result: { success: true },
				}),
				batchCall({ success: true, applied: [applied(0, 'insert-rows', 'dt-b')], skipped: [] }),
			],
		});
		expect(getLatestDeletedDataTableIds(node)).toEqual(['dt-old']);
	});
});

describe('getExecutionResultsByWorkflow', () => {
	test('returns empty map for node with no tool calls', () => {
		expect(getExecutionResultsByWorkflow(makeAgentNode()).size).toBe(0);
	});

	test('extracts successful run-workflow result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-1', status: 'success' });
	});

	test('extracts successful verify-built-workflow result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_verify_built_workflow',
					args: { workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-1', status: 'success' });
	});

	test('extracts a failed verify-built-workflow result, so the saved canvas marks its nodes', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_verify_built_workflow',
					args: { workflowId: 'wf-1' },
					result: {
						success: false,
						executionId: 'exec-2',
						status: 'error',
						nodeErrors: [{ nodeName: 'HTTP Request', message: 'Bad request' }],
					},
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-2', status: 'error' });
	});

	test('extracts simulated node names from a verify-built-workflow result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_verify_built_workflow',
					args: { workflowId: 'wf-1' },
					result: {
						executionId: 'exec-1',
						status: 'success',
						simulatedNodes: [
							{ nodeName: 'Gmail', reason: 'Mocked credentials' },
							{ nodeName: 'HTTP Request', reason: 'Declared output fixture' },
						],
					},
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')?.simulatedNodeNames).toEqual(['Gmail', 'HTTP Request']);
	});

	test('omits simulatedNodeNames when absent or malformed', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_verify_built_workflow',
					args: { workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success' },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'workflow_builder_verify_built_workflow',
					args: { workflowId: 'wf-2' },
					result: {
						executionId: 'exec-2',
						status: 'success',
						simulatedNodes: ['not-an-object', { reason: 'missing nodeName' }, null],
					},
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).not.toHaveProperty('simulatedNodeNames');
		expect(results.get('wf-2')).not.toHaveProperty('simulatedNodeNames');
	});

	test('extracts error run-workflow result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'error' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-1', status: 'error' });
	});

	test('keeps only the latest result per workflow', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'error' },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-2', status: 'success' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-2', status: 'success' });
	});

	test('tracks multiple workflows independently', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success' },
				}),
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-2' },
					result: { executionId: 'exec-2', status: 'error' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')?.status).toBe('success');
		expect(results.get('wf-2')?.status).toBe('error');
	});

	test('walks children depth-first', () => {
		const child = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-child', status: 'success' },
				}),
			],
		});
		const parent = makeAgentNode({ children: [child] });
		const results = getExecutionResultsByWorkflow(parent);
		expect(results.get('wf-1')?.executionId).toBe('exec-child');
	});

	test('child result wins over parent result for same workflowId', () => {
		const child = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-child',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-child', status: 'success' },
				}),
			],
		});
		const parent = makeAgentNode({
			children: [child],
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-parent',
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-parent', status: 'error' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(parent);
		expect(results.get('wf-1')).toEqual({ executionId: 'exec-child', status: 'success' });
	});

	test('extracts finishedAt when present in result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success', finishedAt: '2026-03-30T10:00:00Z' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')?.finishedAt).toBe('2026-03-30T10:00:00Z');
	});

	test('omits finishedAt when absent from result', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'success' },
				}),
			],
		});
		const results = getExecutionResultsByWorkflow(node);
		expect(results.get('wf-1')?.finishedAt).toBeUndefined();
	});

	test('ignores loading tool calls', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					isLoading: true,
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'running' },
				}),
			],
		});
		expect(getExecutionResultsByWorkflow(node).size).toBe(0);
	});

	test('ignores running status results', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					args: { action: 'run', workflowId: 'wf-1' },
					result: { executionId: 'exec-1', status: 'running' },
				}),
			],
		});
		expect(getExecutionResultsByWorkflow(node).size).toBe(0);
	});
});

describe('getLatestWorkflowUpdateResult', () => {
	test('returns undefined for non-mutating workflows actions', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_workflows',
					args: { action: 'get-json', workflowId: 'wf-1' },
					result: { workflow: { id: 'wf-1' } },
				}),
			],
		});
		expect(getLatestWorkflowUpdateResult(node)).toBeUndefined();
	});

	test('returns undefined for a failed update call', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_workflows',
					args: { action: 'update', workflowId: 'wf-1' },
					result: { success: false, error: 'invalid workflow' },
				}),
			],
		});
		expect(getLatestWorkflowUpdateResult(node)).toBeUndefined();
	});

	test('returns workflowId (from args) and toolCallId for a successful update', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-update-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'update', workflowId: 'wf-1', workflow: { id: 'wf-1' } },
					result: { success: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(getLatestWorkflowUpdateResult(node)).toEqual({
			workflowId: 'wf-1',
			toolCallId: 'tc-update-1',
		});
	});

	test('returns workflowId from args for restore-version (result omits workflowId)', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-restore-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'restore-version', workflowId: 'wf-2', versionId: 'v-1' },
					result: { success: true },
				}),
			],
		});
		expect(getLatestWorkflowUpdateResult(node)).toEqual({
			workflowId: 'wf-2',
			toolCallId: 'tc-restore-1',
		});
	});

	test('returns workflowId from args for a successful setup (result omits workflowId)', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-setup-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'setup', workflowId: 'wf-3' },
					result: { success: true, completedNodes: [] },
				}),
			],
		});
		expect(getLatestWorkflowUpdateResult(node)).toEqual({
			workflowId: 'wf-3',
			toolCallId: 'tc-setup-1',
		});
	});
});

describe('isAgentEditingWorkflow', () => {
	test('keeps early setup active between tool calls until the agent finishes', () => {
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolName: 'credentials',
					args: { action: 'setup' },
					result: { announced: true, preBuild: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
		expect(isAgentEditingWorkflow(node, 'wf-2')).toBe(false);
		node.status = 'completed';
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
	});

	test('locks an announced workflow while its first build has no result yet', () => {
		const call = makeToolCall({
			toolName: 'workflow_builder_build_workflow',
			args: { filePath: 'workflow.ts' },
			isLoading: true,
		});
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [call],
			setupItemsByWorkflowId: { 'wf-other': [], 'wf-1': [] },
			latestSetupAnnouncement: {
				workflowId: 'wf-1',
				agentId: 'agent-1',
				timestamp: '2026-09-15T08:00:01.000Z',
			},
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
		expect(isAgentEditingWorkflow(node, 'wf-other')).toBe(false);
		call.isLoading = false;
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
	});

	test('locks while an active agent run has already built the workflow', () => {
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
	});

	test('does not lock for a completed agent run that built the workflow', () => {
		const node = makeAgentNode({
			status: 'completed',
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					result: { success: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
	});

	test('locks while a build/setup/verification tool call is in flight on the workflow', () => {
		for (const toolName of [
			'workflow_builder_build_workflow',
			'build-workflow-with-agent',
			'workflow_builder_apply_workflow_credentials',
			'setup-workflow',
			'workflow_builder_verify_built_workflow',
		]) {
			const node = makeAgentNode({
				toolCalls: [makeToolCall({ toolName, isLoading: true, args: { workflowId: 'wf-1' } })],
			});
			expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
		}
	});

	test('locks while an agent workflow execution is in flight on the workflow', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_executions',
					isLoading: true,
					args: { action: 'run', workflowId: 'wf-1' },
				}),
			],
		});

		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
	});

	test('locks while a workflows update / restore-version / setup is in flight on the workflow', () => {
		for (const action of ['update', 'restore-version', 'setup']) {
			const node = makeAgentNode({
				toolCalls: [
					makeToolCall({
						toolName: 'workflow_builder_workflows',
						isLoading: true,
						args: { action, workflowId: 'wf-1' },
					}),
				],
			});
			expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(true);
		}
	});

	test('does NOT lock for in-flight read-only workflows actions', () => {
		for (const action of ['get-json', 'get', 'list']) {
			const node = makeAgentNode({
				toolCalls: [
					makeToolCall({
						toolName: 'workflow_builder_workflows',
						isLoading: true,
						args: { action, workflowId: 'wf-1' },
					}),
				],
			});
			expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
		}
	});

	test('does not lock once the mutating call has finished', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_workflows',
					isLoading: false,
					args: { action: 'update', workflowId: 'wf-1' },
					result: { success: true, workflowId: 'wf-1' },
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
	});

	test('does not lock when the in-flight edit targets a different workflow', () => {
		const node = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'workflow_builder_build_workflow',
					isLoading: true,
					args: { workflowId: 'wf-other' },
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-1')).toBe(false);
	});

	test('detects an in-flight edit in a child node', () => {
		const node = makeAgentNode({
			children: [
				makeAgentNode({
					agentId: 'child-1',
					toolCalls: [
						makeToolCall({
							toolName: 'workflow_builder_workflows',
							isLoading: true,
							args: { action: 'update', workflowId: 'wf-9' },
						}),
					],
				}),
			],
		});
		expect(isAgentEditingWorkflow(node, 'wf-9')).toBe(true);
	});
});

describe('isAgentEditingAgent', () => {
	test('locks while an active agent run has a config mutation for the agent', () => {
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_add_skill',
					result: { ok: true, configMutated: true, agentId: 'agent-1', projectId: 'project-1' },
				}),
			],
		});
		expect(isAgentEditingAgent(node, 'agent-1')).toBe(true);
	});

	test('does not lock the same tree once the root node is no longer active', () => {
		const node = makeAgentNode({
			status: 'completed',
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_add_skill',
					result: { ok: true, configMutated: true, agentId: 'agent-1', projectId: 'project-1' },
				}),
			],
		});
		expect(isAgentEditingAgent(node, 'agent-1')).toBe(false);
	});

	test('does not lock when the active builder targets a different agent id', () => {
		const builder = makeAgentNode({
			agentId: 'agent-builder-1',
			kind: 'agent-builder',
			status: 'active',
			targetResource: { type: 'agent', id: 'agent-other' },
		});
		const parent = makeAgentNode({ children: [builder] });
		expect(isAgentEditingAgent(parent, 'agent-1')).toBe(false);
	});

	test('locks while an active run has selected the agent without changing it', () => {
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-1', projectId: 'project-1', agentChange: 'none' },
				}),
			],
		});
		expect(isAgentEditingAgent(node, 'agent-1')).toBe(true);
		expect(isAgentEditingAgent(node, 'agent-other')).toBe(false);
	});

	test('releases the previous agent once the active run selects another agent', () => {
		const node = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-select-a',
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-a', agentChange: 'none' },
				}),
				makeToolCall({
					toolCallId: 'tc-select-b',
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-b', agentChange: 'none' },
				}),
				makeToolCall({
					toolCallId: 'tc-select-failed',
					toolName: 'agent_builder_select_agent',
					result: { ok: false, agentId: 'agent-c' },
				}),
			],
		});
		expect(isAgentEditingAgent(node, 'agent-a')).toBe(false);
		expect(isAgentEditingAgent(node, 'agent-b')).toBe(true);
		expect(isAgentEditingAgent(node, 'agent-c')).toBe(false);
	});

	test('does not lock for a failed or finished agent selection', () => {
		const selectAgent = (result: Record<string, unknown>, status: 'active' | 'completed') =>
			makeAgentNode({
				status,
				toolCalls: [makeToolCall({ toolName: 'agent_builder_select_agent', result })],
			});
		expect(
			isAgentEditingAgent(selectAgent({ ok: false, agentId: 'agent-1' }, 'active'), 'agent-1'),
		).toBe(false);
		expect(
			isAgentEditingAgent(
				selectAgent({ ok: true, agentId: 'agent-1', agentChange: 'none' }, 'completed'),
				'agent-1',
			),
		).toBe(false);
	});
});

describe('getActiveSelectedAgentIds', () => {
	test('returns the agents that live turns selected last', () => {
		const finished = makeAgentNode({
			agentId: 'old-run',
			toolCalls: [
				makeToolCall({
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-old' },
				}),
			],
		});
		const live = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-select',
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-1', agentChange: 'none' },
				}),
				makeToolCall({
					toolCallId: 'tc-loading',
					toolName: 'agent_builder_select_agent',
					isLoading: true,
				}),
			],
		});
		expect(utils.getActiveSelectedAgentIds([...turns(finished), ...turns(live)])).toEqual(
			new Set(['agent-1']),
		);
	});

	test('returns only the latest selection of an active node', () => {
		const root = makeAgentNode({
			status: 'active',
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-select-a',
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-a' },
				}),
				makeToolCall({
					toolCallId: 'tc-select-b',
					toolName: 'agent_builder_select_agent',
					result: { ok: true, agentId: 'agent-b' },
				}),
			],
		});
		expect(getActiveSelectedAgentIds(root)).toEqual(new Set(['agent-b']));
	});
});

describe('getSkillArtifactFromToolCall', () => {
	test('returns the skill of a successful create', () => {
		expect(
			getSkillArtifactFromToolCall(
				makeToolCall({
					toolName: 'skills',
					args: { action: 'create' },
					result: { success: true, skill: { id: 'skill-1', name: 'Brand voice' } },
				}),
			),
		).toEqual({ skillId: 'skill-1', name: 'Brand voice' });
	});

	test('returns the skill of a successful update and falls back to the skill id argument', () => {
		expect(
			getSkillArtifactFromToolCall(
				makeToolCall({
					toolName: 'skills',
					args: { action: 'update', skillId: 'skill-1' },
					result: { success: true, saved: { version: 3 } },
				}),
			),
		).toEqual({ skillId: 'skill-1' });
	});

	test.each([
		['a list', { action: 'list' }, { count: 1, skills: [{ id: 'skill-1' }] }],
		['a get', { action: 'get', skillId: 'skill-1' }, { id: 'skill-1', name: 'Brand voice' }],
		['a delete', { action: 'delete', skillId: 'skill-1' }, { success: true, skillId: 'skill-1' }],
		['a denied create', { action: 'create' }, { success: false, denied: true }],
		['a refused update', { action: 'update', skillId: 'skill-1' }, { success: false }],
	])('returns undefined for %s', (_label, args, result) => {
		expect(
			getSkillArtifactFromToolCall(makeToolCall({ toolName: 'skills', args, result })),
		).toBeUndefined();
	});

	const asUntrustedToolOutput = (result: unknown) => ({
		type: 'content',
		value: [
			{
				type: 'text',
				text: `<untrusted_data source="tool:skills">\n${JSON.stringify(result).replace(/<(\s*\/\s*untrusted_data)/gi, '&lt;$1')}\n</untrusted_data>`,
			},
		],
	});

	test.each([
		[
			'create',
			{ action: 'create', projectId: 'project-1', scope: 'project' },
			{
				success: true,
				skill: {
					id: 'skill_OoDEBCj0pt0q2Old',
					name: 'Release Notes Writer',
					scope: 'project',
					projectId: 'project-1',
					latestVersion: 1,
					skill: { name: 'Release Notes Writer', instructions: '## Overview\n</untrusted_data>' },
				},
			},
		],
		[
			'update',
			{ action: 'update', skillId: 'skill_OoDEBCj0pt0q2Old' },
			{
				success: true,
				saved: {
					id: 'skill_OoDEBCj0pt0q2Old',
					versionId: 'version-2',
					version: 2,
					created: true,
					name: 'Release Notes Writer',
				},
			},
		],
	])(
		'returns the skill of a successful %s wrapped as untrusted tool output',
		(_label, args, result) => {
			expect(
				getSkillArtifactFromToolCall(
					makeToolCall({ toolName: 'skills', args, result: asUntrustedToolOutput(result) }),
				),
			).toEqual({ skillId: 'skill_OoDEBCj0pt0q2Old', name: 'Release Notes Writer' });
		},
	);

	test('returns undefined for a denied create wrapped as untrusted tool output', () => {
		expect(
			getSkillArtifactFromToolCall(
				makeToolCall({
					toolName: 'skills',
					args: { action: 'create' },
					result: asUntrustedToolOutput({ success: false, denied: true }),
				}),
			),
		).toBeUndefined();
	});

	test('returns undefined for a call that is still running', () => {
		expect(
			getSkillArtifactFromToolCall(
				makeToolCall({ toolName: 'skills', args: { action: 'create' }, isLoading: true }),
			),
		).toBeUndefined();
	});

	test('returns undefined for another tool with the same result shape', () => {
		expect(
			getSkillArtifactFromToolCall(
				makeToolCall({
					toolName: 'agent_builder_create_skills',
					args: { action: 'create' },
					result: { success: true, skill: { id: 'skill-1' } },
				}),
			),
		).toBeUndefined();
	});
});

describe('getLatestSkillArtifactResult', () => {
	test('returns the latest skill write, also from a child agent', () => {
		const root = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-create',
					toolName: 'skills',
					args: { action: 'create' },
					result: { success: true, skill: { id: 'skill-1', name: 'One' } },
				}),
			],
			children: [
				makeAgentNode({
					agentId: 'child',
					toolCalls: [
						makeToolCall({
							toolCallId: 'tc-update',
							toolName: 'skills',
							args: { action: 'update', skillId: 'skill-2' },
							result: { success: true, saved: { id: 'skill-2', name: 'Two' } },
						}),
					],
				}),
			],
		});

		expect(getLatestSkillArtifactResult(root)).toEqual({
			skillId: 'skill-2',
			name: 'Two',
			toolCallId: 'tc-update',
		});
	});
});

describe('getAppArtifactFromToolCall', () => {
	const app = { id: 'app-1', name: 'Todos', projectId: 'project-1', namespace: 'todos' };
	const expected = { appId: 'app-1', name: 'Todos', projectId: 'project-1' };

	test.each([
		['create_app', { blueprint: { name: 'Todos', namespace: 'todos' } }, { app }],
		['commit_app', { appId: 'app-1', label: 'Add list' }, { app, versionId: 'v1' }],
	])('returns the app of a successful %s', (toolName, args, result) => {
		expect(getAppArtifactFromToolCall(makeToolCall({ toolName, args, result }))).toEqual(expected);
	});

	test.each([
		['get_app', { appId: 'app-1' }, { app }],
		['open_app', { appId: 'app-1' }, { app, path: 'apps/app-1' }],
		['commit_app', { appId: 'app-1' }, { error: 'There are no staged changes.' }],
	])('returns undefined for a %s call without a written app', (toolName, args, result) => {
		expect(getAppArtifactFromToolCall(makeToolCall({ toolName, args, result }))).toBeUndefined();
	});

	test('returns undefined for a call that is still running', () => {
		expect(
			getAppArtifactFromToolCall(
				makeToolCall({ toolName: 'create_app', args: {}, isLoading: true }),
			),
		).toBeUndefined();
	});
});

describe('getAppVersionWrites', () => {
	test('returns the versions of app commits and binding changes with their bases, also from a child agent', () => {
		const root = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolName: 'commit_app',
					result: { app: { id: 'app-1' }, baseVersionId: null, versionId: 'v1' },
				}),
				makeToolCall({
					toolName: 'bind_app_resource',
					result: { baseVersionId: 'v1', versionId: 'v2', bindings: [] },
				}),
			],
			children: [
				makeAgentNode({
					agentId: 'child',
					toolCalls: [
						makeToolCall({ toolName: 'unbind_app_resource', result: { versionId: 'v3' } }),
					],
				}),
			],
		});

		expect(getAppVersionWrites(root)).toEqual([
			{ versionId: 'v1', baseVersionId: null },
			{ versionId: 'v2', baseVersionId: 'v1' },
			{ versionId: 'v3', baseVersionId: undefined },
		]);
	});

	test('ignores other tools, failed writes and running calls', () => {
		const root = makeAgentNode({
			toolCalls: [
				makeToolCall({ toolName: 'get_app', result: { versionId: 'v1' } }),
				makeToolCall({ toolName: 'commit_app', result: { error: 'There are no staged changes.' } }),
				makeToolCall({ toolName: 'commit_app', isLoading: true }),
			],
		});

		expect(getAppVersionWrites(root)).toEqual([]);
	});
});

describe('getLatestAppPreviewResult', () => {
	const app = { id: 'app-1', name: 'One', projectId: 'project-1' };

	test('returns the latest app commit, also from a child agent', () => {
		const root = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-open',
					toolName: 'open_app',
					args: { appId: 'app-1' },
					result: { path: 'apps/app-1', baseVersionId: 'v1' },
				}),
			],
			children: [
				makeAgentNode({
					agentId: 'child',
					toolCalls: [
						makeToolCall({
							toolCallId: 'tc-commit',
							toolName: 'commit_app',
							args: { appId: 'app-2' },
							result: { app: { id: 'app-2', name: 'Two', projectId: 'project-1' } },
						}),
					],
				}),
			],
		});

		expect(getLatestAppPreviewResult(root)).toEqual({ appId: 'app-2', toolCallId: 'tc-commit' });
	});

	test('returns an app that the assistant opened', () => {
		const root = makeAgentNode({
			toolCalls: [
				makeToolCall({
					toolCallId: 'tc-open',
					toolName: 'open_app',
					args: { appId: 'app-1' },
					result: { path: 'apps/app-1', baseVersionId: 'v1' },
				}),
			],
		});

		expect(getLatestAppPreviewResult(root)).toEqual({ appId: 'app-1', toolCallId: 'tc-open' });
	});

	test.each([
		['create_app', {}, { app }],
		[
			'open_app',
			{ appId: 'app-1' },
			{ path: 'apps/app-1', baseVersionId: 'v1', alreadyOpen: true },
		],
		['open_app', { appId: 'app-1' }, { error: 'App not found' }],
		['commit_app', { appId: 'app-1' }, { error: 'There are no staged changes.' }],
	])('ignores a %s call with result %j', (toolName, args, result) => {
		const root = makeAgentNode({ toolCalls: [makeToolCall({ toolName, args, result })] });

		expect(getLatestAppPreviewResult(root)).toBeUndefined();
	});
});

describe('isAppInLiveTurn', () => {
	const call = (
		toolName: string,
		args: Record<string, unknown>,
		result?: unknown,
		isLoading = false,
	): ArtifactToolCall => ({ toolCallId: `${toolName}-1`, toolName, args, result, isLoading });
	const turn = (isLive: boolean, toolCalls: ArtifactToolCall[]): ArtifactTurn => ({
		id: 'turn-1',
		role: 'assistant',
		isLive,
		toolCalls,
	});
	const created = call(
		'create_app',
		{ blueprint: {} },
		{ app: { id: 'app-1', name: 'Todos', projectId: 'project-1' } },
	);

	test('is true when the live turn created the app', () => {
		expect(utils.isAppInLiveTurn([turn(true, [created])], 'app-1')).toBe(true);
	});

	test('is true while the live turn commits the app', () => {
		const committing = call('commit_app', { appId: 'app-1', label: 'Add tasks' }, undefined, true);

		expect(utils.isAppInLiveTurn([turn(true, [committing])], 'app-1')).toBe(true);
	});

	test.each(['open_app', 'bind_app_resource', 'unbind_app_resource', 'discard_app_changes'])(
		'is true while the live turn works on the app with %s',
		(toolName) => {
			expect(
				utils.isAppInLiveTurn([turn(true, [call(toolName, { appId: 'app-1' })])], 'app-1'),
			).toBe(true);
		},
	);

	test('is false for another app', () => {
		expect(utils.isAppInLiveTurn([turn(true, [created])], 'app-2')).toBe(false);
	});

	test('is false when only a finished turn worked on the app', () => {
		const unrelated = call('list_workflows', {});

		expect(utils.isAppInLiveTurn([turn(false, [created]), turn(true, [unrelated])], 'app-1')).toBe(
			false,
		);
	});

	test('is false while the plan card waits for approval', () => {
		const waiting = call('create_app', { blueprint: {} }, undefined, true);

		expect(utils.isAppInLiveTurn([turn(true, [waiting])], 'app-1')).toBe(false);
	});
});

describe('isMcpServerInLiveTurn', () => {
	const call = (
		args: Record<string, unknown>,
		result?: unknown,
		isLoading = false,
		toolName = utils.CUSTOM_MCP_SERVERS_TOOL_NAME,
	): ArtifactToolCall => ({ toolCallId: `${toolName}-1`, toolName, args, result, isLoading });
	const turn = (isLive: boolean, toolCalls: ArtifactToolCall[]): ArtifactTurn => ({
		id: 'turn-1',
		role: 'assistant',
		isLive,
		toolCalls,
	});

	test('is true while the live turn works on the server', () => {
		const adding = call({ action: 'add-tools', serverId: 'srv-1' }, undefined, true);

		expect(utils.isMcpServerInLiveTurn([turn(true, [adding])], 'srv-1')).toBe(true);
	});

	test('is true when the live turn created the server', () => {
		const created = call(
			{ action: 'create', name: 'Support' },
			{ success: true, server: { id: 'srv-1', name: 'Support', projectId: 'project-1' } },
		);

		expect(utils.isMcpServerInLiveTurn([turn(true, [created])], 'srv-1')).toBe(true);
	});

	test('is false for another server', () => {
		const adding = call({ action: 'add-tools', serverId: 'srv-1' });

		expect(utils.isMcpServerInLiveTurn([turn(true, [adding])], 'srv-2')).toBe(false);
	});

	test('is false when only a finished turn worked on the server', () => {
		const adding = call({ action: 'add-tools', serverId: 'srv-1' });

		expect(utils.isMcpServerInLiveTurn([turn(false, [adding])], 'srv-1')).toBe(false);
	});

	test('is false for another tool with the same server id', () => {
		const other = call({ serverId: 'srv-1' }, undefined, false, 'list_workflows');

		expect(utils.isMcpServerInLiveTurn([turn(true, [other])], 'srv-1')).toBe(false);
	});
});
