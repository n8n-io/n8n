import { describe, test, expect } from 'vitest';
import { toArtifactTurns } from '../agentTreeArtifactTurns';
import { ref, nextTick, watchEffect } from 'vue';
import type {
	InstanceAiMessage,
	InstanceAiAgentNode,
	InstanceAiToolCallState,
} from '@n8n/api-types';
import { turnHasArtifact, useResourceRegistry } from '../useResourceRegistry';
import type { ArtifactTurn } from '../artifactTurns';
import type { ResourceEntry } from '../useResourceRegistry';

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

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

function makeMessage(overrides: Partial<InstanceAiMessage> = {}): InstanceAiMessage {
	return {
		id: 'msg-1',
		role: 'assistant',
		content: '',
		createdAt: new Date().toISOString(),
		...overrides,
	} as InstanceAiMessage;
}

function setup(
	workflowNameLookup?: (id: string) => string | undefined,
	agentBuilderTarget?: () => { agentId: string; projectId: string; name?: string } | undefined,
	pendingAgentTarget?: () => { agentId: string; projectId: string; name: string } | undefined,
	pendingWorkflowAttachment?: () =>
		| { type: 'workflow'; id: string; name?: string; executionId?: string }
		| undefined,
	agentBuilderTargets?: () => Array<{ agentId: string; projectId: string; name?: string }>,
	appTargets?: () => Array<{ appId: string; projectId: string; name?: string }>,
	mcpServerTarget?: () => { serverId: string; projectId: string; name?: string } | undefined,
) {
	const messages = ref<InstanceAiMessage[]>([]);
	const {
		producedArtifacts,
		resourceNameIndex,
		linkableResourceNameIndex,
		producedArtifactOrigins,
		seedArtifactOrigins,
	} = useResourceRegistry(() => toArtifactTurns(messages.value), {
		workflowNameLookup,
		agentBuilderTarget,
		pendingAgentTarget,
		pendingWorkflowAttachment,
		agentBuilderTargets,
		appTargets,
		mcpServerTarget,
	});
	return {
		messages,
		producedArtifacts,
		resourceNameIndex,
		linkableResourceNameIndex,
		producedArtifactOrigins,
		seedArtifactOrigins,
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('useResourceRegistry', () => {
	test('registers an App linked in thread metadata as a preview artifact', async () => {
		const appTargets = ref([
			{ appId: '019a4012-272c-7313-91af-5c94a3d819a9', projectId: 'project-1', name: 'Portal' },
		]);
		const { producedArtifacts, linkableResourceNameIndex } = setup(
			undefined,
			undefined,
			undefined,
			undefined,
			undefined,
			() => appTargets.value,
		);
		await nextTick();

		expect(producedArtifacts.get(appTargets.value[0].appId)).toEqual({
			type: 'app',
			id: appTargets.value[0].appId,
			name: 'Portal',
			projectId: 'project-1',
		});
		expect(linkableResourceNameIndex.has('portal')).toBe(false);
	});

	describe('producedArtifacts — workflow registration', () => {
		test('registers workflow with workflowName from result', async () => {
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-1', workflowName: 'My Workflow' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-1')).toEqual(
				expect.objectContaining({ type: 'workflow', id: 'wf-1', name: 'My Workflow' }),
			);
			expect(resourceNameIndex.get('my workflow')?.id).toBe('wf-1');
			expect(linkableResourceNameIndex.get('my workflow')?.id).toBe('wf-1');
		});

		test('keeps the known name when a follow-up call reports a blank name', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-1', workflowName: 'Lead routing' },
							}),
							makeToolCall({
								toolCallId: 'tc-2',
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-1', workflowName: '' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-1')?.name).toBe('Lead routing');
			expect(linkableResourceNameIndex.get('lead routing')?.id).toBe('wf-1');
			expect(linkableResourceNameIndex.has('')).toBe(false);
		});

		test('falls back to args.name when result has no workflowName', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { name: 'From Args' },
								result: { workflowId: 'wf-2' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-2')).toEqual(
				expect.objectContaining({ type: 'workflow', id: 'wf-2', name: 'From Args' }),
			);
			expect(linkableResourceNameIndex.get('from args')?.id).toBe('wf-2');
		});

		test('falls back to Untitled when neither workflowName nor args.name is present', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { success: true, workflowId: 'wf-3' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-3')).toEqual(
				expect.objectContaining({ type: 'workflow', id: 'wf-3', name: 'Untitled' }),
			);
		});

		test('replays historical raw workflow update results', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-update', name: 'Updated Workflow' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-update')).toEqual(
				expect.objectContaining({
					type: 'workflow',
					id: 'wf-update',
					name: 'Updated Workflow',
				}),
			);
		});

		test('replays historical workflows get-json results', async () => {
			const { messages, producedArtifacts, resourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_workflows',
								args: { action: 'get-json', workflowId: 'wf-existing' },
								result: {
									id: 'wf-existing',
									name: 'Existing Workflow',
									nodes: [],
									connections: {},
									settings: {},
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-existing')).toEqual(
				expect.objectContaining({
					type: 'workflow',
					id: 'wf-existing',
					name: 'Existing Workflow',
				}),
			);
			expect(resourceNameIndex.get('existing workflow')?.id).toBe('wf-existing');
		});

		test('registers a get_workflow_as_code read under the workflow name', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'get_workflow_as_code',
								args: { workflowId: '234' },
								result: {
									workflowId: '234',
									name: 'Add labels to Github PRs',
									nodeCount: 1,
									nodes: [{ name: 'Schedule Trigger', line: 3 }],
									filePath: '/workspace/workflows/234.ts',
									status: 'written',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('234')).toEqual(
				expect.objectContaining({ type: 'workflow', id: '234', name: 'Add labels to Github PRs' }),
			);
			expect(linkableResourceNameIndex.get('add labels to github prs')?.id).toBe('234');
			expect(linkableResourceNameIndex.has('untitled')).toBe(false);
		});

		test('keeps the workflow name when a versioned get_workflow read returns a version label', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'get_workflow_as_code',
								args: { workflowId: '234' },
								result: { workflowId: '234', name: 'Add labels to Github PRs', nodes: [] },
							}),
							makeToolCall({
								toolCallId: 'tc-2',
								toolName: 'get_workflow',
								args: { workflowId: '234', versionId: 'v-1' },
								result: {
									workflowId: '234',
									versionId: 'v-1',
									name: 'Before refactor',
									nodes: [],
									connections: {},
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('234')?.name).toBe('Add labels to Github PRs');
			expect(linkableResourceNameIndex.has('before refactor')).toBe(false);
		});

		test('registers a large get_workflow read that returns a structure summary', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'get_workflow',
								args: { workflowId: '234' },
								result: {
									id: '234',
									name: 'Add labels to Github PRs',
									nodeCount: 40,
									structure: 'Schedule Trigger → GitHub → If Community',
									note: 'Node parameters omitted to keep context small.',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('234')).toEqual(
				expect.objectContaining({ type: 'workflow', id: '234', name: 'Add labels to Github PRs' }),
			);
			expect(linkableResourceNameIndex.get('add labels to github prs')?.id).toBe('234');
		});

		test.each([
			{
				toolName: 'get_workflow',
				result: { workflowId: 'wf-missing', found: false, error: 'Not found' },
			},
			{
				toolName: 'get_workflow_as_code',
				result: { workflowId: 'wf-missing', name: '', code: '', error: 'Not found' },
			},
		])('does not register a failed $toolName read', async ({ toolName, result }) => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [makeToolCall({ toolName, args: { workflowId: 'wf-missing' }, result })],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.has('wf-missing')).toBe(false);
			expect(linkableResourceNameIndex.size).toBe(0);
		});

		test('does not collide when multiple workflows have no name', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { success: true, workflowId: 'wf-a' },
							}),
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { success: true, workflowId: 'wf-b' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-a')?.id).toBe('wf-a');
			expect(producedArtifacts.get('wf-b')?.id).toBe('wf-b');
		});

		test('a failed build does not rename a workflow an earlier build saved', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-saved',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1', workflowName: 'Orders Sync' },
							}),
							makeToolCall({
								toolCallId: 'tc-failed',
								toolName: 'workflow_builder_build_workflow',
								args: { name: 'Orders Sync v2' },
								result: {
									success: false,
									workflowId: 'wf-1',
									workflowName: 'Orders Sync v2',
									errors: ['Workflow save failed: no permission'],
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(1);
			expect(producedArtifacts.get('wf-1')?.name).toBe('Orders Sync');
			expect(linkableResourceNameIndex.get('orders sync')?.id).toBe('wf-1');
			expect(linkableResourceNameIndex.has('orders sync v2')).toBe(false);
		});
	});

	describe('producedArtifacts — message attachments', () => {
		test('registers the parent workflow from a nodes attachment with display metadata', async () => {
			const { messages, producedArtifacts } = setup();
			messages.value = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'nodes',
							workflowId: 'wf-1',
							workflowName: 'Orders',
							sets: [{ nodes: [{ id: 'n1', name: 'Validate' }] }],
						},
					],
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-1')).toMatchObject({
				type: 'workflow',
				id: 'wf-1',
				name: 'Orders',
			});
		});

		test('keeps a pending new-agent attachment produced but not linkable', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'agent',
							id: 'agent-1',
							name: 'Support Agent',
							projectId: 'proj-1',
							pending: true,
						},
					],
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toEqual({
				type: 'agent',
				id: 'agent-1',
				name: 'Support Agent',
				projectId: 'proj-1',
				pending: true,
			});
			expect(linkableResourceNameIndex.get('support agent')).toBeUndefined();
		});

		test('registers a pending workflow attachment as a produced tab', async () => {
			const pending = ref<
				{ type: 'workflow'; id: string; name?: string; executionId?: string } | undefined
			>({ type: 'workflow', id: 'wf-1', name: 'FAQ Responder' });
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				() => pending.value,
			);

			await nextTick();

			expect(producedArtifacts.get('wf-1')).toEqual({
				type: 'workflow',
				id: 'wf-1',
				name: 'FAQ Responder',
			});
			expect(linkableResourceNameIndex.get('faq responder')?.id).toBe('wf-1');

			messages.value = [
				makeMessage({
					role: 'user',
					attachments: [{ type: 'workflow', id: 'wf-1', name: 'FAQ Responder' }],
				}),
			];
			pending.value = undefined;
			await nextTick();

			expect(producedArtifacts.get('wf-1')).toEqual({
				type: 'workflow',
				id: 'wf-1',
				name: 'FAQ Responder',
			});
			expect(producedArtifacts.size).toBe(1);
		});

		test('falls back to Untitled when the pending workflow name is blank', async () => {
			const pending = ref<
				{ type: 'workflow'; id: string; name?: string; executionId?: string } | undefined
			>({ type: 'workflow', id: 'wf-blank', name: '   ' });
			const { producedArtifacts, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				() => pending.value,
			);

			await nextTick();

			expect(producedArtifacts.get('wf-blank')?.name).toBe('Untitled');
			expect(linkableResourceNameIndex.get('untitled')?.id).toBe('wf-blank');
		});
	});

	describe('producedArtifacts — updates and merges', () => {
		test('second write to the same workflow id updates the existing entry', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-1',
								toolName: 'workflow_builder_build_workflow',
								args: { name: 'Initial' },
								result: { workflowId: 'wf-1' },
							}),
							makeToolCall({
								toolCallId: 'tc-2',
								toolName: 'submit-workflow',
								result: { workflowId: 'wf-1', workflowName: 'Renamed' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(1);
			expect(producedArtifacts.get('wf-1')?.name).toBe('Renamed');
		});

		test('patch call without a name preserves the existing name (no regression to Untitled)', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create',
								toolName: 'workflow_builder_build_workflow',
								args: { name: 'Keep Me' },
								result: { workflowId: 'wf-1' },
							}),
							makeToolCall({
								toolCallId: 'tc-patch',
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-1')?.name).toBe('Keep Me');
		});

		test('mutation result enriches an existing data-table entry with projectId', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1', name: 'Signups' } },
							}),
							makeToolCall({
								toolName: 'insert-data-table-rows',
								result: {
									insertedCount: 5,
									dataTableId: 'dt-1',
									tableName: 'Signups',
									projectId: 'proj-2',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(1);
			expect(producedArtifacts.get('dt-1')).toEqual(
				expect.objectContaining({
					type: 'data-table',
					id: 'dt-1',
					name: 'Signups',
					projectId: 'proj-2',
				}),
			);
			expect(linkableResourceNameIndex.get('signups')?.id).toBe('dt-1');
		});
	});

	describe('producedArtifacts — agent registration', () => {
		test('registers an agent with agentName from a build-agent tool result', async () => {
			const { messages, producedArtifacts, resourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1', agentName: 'Support Bot' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toEqual({
				type: 'agent',
				id: 'agent-1',
				name: 'Support Bot',
			});
			expect(resourceNameIndex.get('support bot')?.id).toBe('agent-1');
		});

		test('registers an agent created by the select-agent tool', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_select_agent',
								result: {
									ok: true,
									agentId: 'agent-1',
									agentName: 'Support Bot',
									projectId: 'project-1',
									agentChange: 'created',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toEqual({
				type: 'agent',
				id: 'agent-1',
				name: 'Support Bot',
				projectId: 'project-1',
			});
		});

		test('registers an agent from a successful selection and from a builder tool config change', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_select_agent',
								result: {
									ok: true,
									agentId: 'agent-2',
									agentName: 'Billing Bot',
									projectId: 'project-1',
									agentChange: 'none',
								},
							}),
							makeToolCall({
								toolName: 'agent_builder_select_agent',
								result: { ok: false, agentId: 'agent-3', error: 'Agent agent-3 was not found.' },
							}),
							makeToolCall({
								toolName: 'agent_builder_patch_config',
								result: {
									ok: true,
									configMutated: true,
									agentId: 'agent-1',
									agentName: 'Support Bot',
									projectId: 'project-1',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toMatchObject({
				type: 'agent',
				name: 'Support Bot',
			});
			expect(producedArtifacts.get('agent-2')).toMatchObject({
				type: 'agent',
				name: 'Billing Bot',
				projectId: 'project-1',
			});
			expect(producedArtifacts.has('agent-3')).toBe(false);
		});

		test('does not register an Agent after a read-only builder turn', async () => {
			const { messages, producedArtifacts } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				() => [{ agentId: 'agent-1', projectId: 'project-1' }],
			);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						children: [
							makeAgentNode({
								activity: 'exploring',
								targetResource: { type: 'agent', id: 'agent-1', name: 'Support Bot' },
							}),
						],
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1', agentChange: 'none' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.has('agent-1')).toBe(false);
		});

		test('keeps a pending Agent unconfirmed until a build changes it', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();
			const builder = makeAgentNode({
				activity: 'exploring',
				targetResource: { type: 'agent', id: 'agent-1', name: 'New agent' },
			});
			messages.value = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'agent',
							id: 'agent-1',
							name: 'New agent',
							projectId: 'project-1',
							pending: true,
						},
					],
				}),
				makeMessage({ id: 'msg-2', agentTree: builder }),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')?.pending).toBe(true);
			expect(linkableResourceNameIndex.has('new agent')).toBe(false);

			messages.value[1].agentTree!.toolCalls.push(
				makeToolCall({
					toolName: 'agent_builder_build_agent',
					result: { ok: true, agentId: 'agent-1', agentChange: 'none' },
				}),
			);
			await nextTick();

			expect(producedArtifacts.get('agent-1')?.pending).toBe(true);
			expect(linkableResourceNameIndex.has('new agent')).toBe(false);

			messages.value[1].agentTree!.toolCalls.push(
				makeToolCall({
					toolCallId: 'tc-2',
					toolName: 'agent_builder_build_agent',
					result: { ok: true, agentId: 'agent-1', agentChange: 'created' },
				}),
			);
			await nextTick();

			expect(producedArtifacts.get('agent-1')?.pending).toBeUndefined();
			expect(linkableResourceNameIndex.get('new agent')?.id).toBe('agent-1');
		});

		test('keeps project links for two changed Agents after the thread reloads', async () => {
			const { messages, producedArtifacts } = setup(
				undefined,
				() => ({ agentId: 'agent-2', projectId: 'project-1', name: 'Second Agent' }),
				undefined,
				undefined,
				() => [
					{ agentId: 'agent-1', projectId: 'project-1' },
					{ agentId: 'agent-2', projectId: 'project-1' },
				],
			);

			messages.value = [
				makeMessage({
					id: 'msg-1',
					agentTree: makeAgentNode({
						activity: 'creating',
						targetResource: {
							type: 'agent',
							id: 'agent-1',
							name: 'Draft name',
						},
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_build_agent',
								result: {
									ok: true,
									agentId: 'agent-1',
									agentName: 'First Agent',
									agentChange: 'created',
								},
							}),
						],
					}),
				}),
				makeMessage({
					id: 'msg-2',
					agentTree: makeAgentNode({
						activity: 'editing',
						targetResource: {
							type: 'agent',
							id: 'agent-2',
							name: 'Old name',
						},
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_build_agent',
								result: {
									ok: true,
									agentId: 'agent-2',
									agentName: 'Second Agent',
									agentChange: 'updated',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toMatchObject({
				type: 'agent',
				id: 'agent-1',
				name: 'First Agent',
				projectId: 'project-1',
			});
			expect(producedArtifacts.get('agent-2')).toMatchObject({
				type: 'agent',
				id: 'agent-2',
				name: 'Second Agent',
				projectId: 'project-1',
			});
		});

		test('a later build-agent result without agentName does not regress a known name', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-1',
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1', agentName: 'Support Bot' },
							}),
							makeToolCall({
								toolCallId: 'tc-2',
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')?.name).toBe('Support Bot');
		});

		test('names an agent from persisted agent-builder target metadata when no event carried a name', async () => {
			const { messages, producedArtifacts } = setup(undefined, () => ({
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Metadata Agent',
			}));

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						targetResource: { type: 'agent', id: 'agent-1' },
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toEqual({
				type: 'agent',
				id: 'agent-1',
				name: 'Metadata Agent',
				projectId: 'project-1',
			});
		});

		test('event-derived names win over a metadata name that an earlier event carried', async () => {
			const { messages, producedArtifacts } = setup(undefined, () => ({
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support Agent',
			}));

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						targetResource: { type: 'agent', id: 'agent-1', projectId: 'project-1' },
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-1',
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1', agentName: 'Support Agent' },
							}),
							makeToolCall({
								toolCallId: 'tc-2',
								toolName: 'agent_builder_build_agent',
								result: { ok: true, agentId: 'agent-1', agentName: 'Support Bot' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('agent-1')).toEqual({
				type: 'agent',
				id: 'agent-1',
				name: 'Support Bot',
				projectId: 'project-1',
			});
		});

		test('a name the user saved in the agent builder wins over the event-derived name', async () => {
			const target = ref({ agentId: 'agent-1', projectId: 'project-1', name: 'Support Bot' });
			const { messages, producedArtifacts } = setup(undefined, () => target.value);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						targetResource: { type: 'agent', id: 'agent-1', projectId: 'project-1' },
						toolCalls: [
							makeToolCall({
								toolName: 'build-agent',
								result: { ok: true, agentId: 'agent-1', agentName: 'Support Bot' },
							}),
						],
					}),
				}),
			];
			await nextTick();
			expect(producedArtifacts.get('agent-1')?.name).toBe('Support Bot');

			target.value = { ...target.value, name: 'Helpdesk Bot' };
			await nextTick();

			expect(producedArtifacts.get('agent-1')?.name).toBe('Helpdesk Bot');
		});
	});

	describe('producedArtifacts — app registration', () => {
		test('registers an app the assistant committed, but not one it only read', async () => {
			const { messages, producedArtifacts } = setup();
			const app = { id: 'app-1', name: 'Todos', projectId: 'project-1' };

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-get',
								toolName: 'get_app',
								args: { appId: 'app-2' },
								result: { app: { ...app, id: 'app-2' } },
							}),
							makeToolCall({
								toolCallId: 'tc-commit',
								toolName: 'commit_app',
								args: { appId: 'app-1', label: 'Add list' },
								result: { app, versionId: 'v1', buildStatus: 'succeeded' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('app-1')).toEqual({ type: 'app', ...app });
			expect(producedArtifacts.has('app-2')).toBe(false);
		});

		test('keeps the latest app name from a tool result over thread metadata', async () => {
			const appTargets = ref([{ appId: 'app-1', projectId: 'project-1', name: 'Old name' }]);
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				() => appTargets.value,
			);
			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'commit_app',
								args: { appId: 'app-1' },
								result: {
									app: { id: 'app-1', name: 'New name', projectId: 'project-1' },
									versionId: 'v1',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('app-1')?.name).toBe('New name');
			expect(resourceNameIndex.get('new name')?.id).toBe('app-1');
			expect(linkableResourceNameIndex.get('new name')?.id).toBe('app-1');
			expect(resourceNameIndex.has('old name')).toBe(false);
		});
	});

	describe('producedArtifacts — skill registration', () => {
		function skillsMessage(calls: Array<Partial<InstanceAiToolCallState>>) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: calls.map((call, index) =>
						makeToolCall({ toolCallId: `tc-${index}`, toolName: 'skills', ...call }),
					),
				}),
			});
		}

		test('registers a skill the assistant created', async () => {
			const { messages, producedArtifacts, producedArtifactOrigins } = setup();

			messages.value = [
				skillsMessage([
					{
						args: { action: 'create', scope: 'instance' },
						result: { success: true, skill: { id: 'skill-1', name: 'Brand voice' } },
					},
				]),
			];
			await nextTick();

			expect(producedArtifacts.get('skill-1')).toEqual({
				type: 'skill',
				id: 'skill-1',
				name: 'Brand voice',
			});
			expect(producedArtifactOrigins.get('skill-1')).toBe('built');
		});

		test('registers a skill the assistant saved, with the name from the result', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				skillsMessage([
					{
						args: { action: 'update', skillId: 'skill-1' },
						result: { success: true, saved: { id: 'skill-1', name: 'Brand voice v2' } },
					},
				]),
			];
			await nextTick();

			expect(producedArtifacts.get('skill-1')).toEqual(
				expect.objectContaining({ type: 'skill', name: 'Brand voice v2' }),
			);
		});

		test('keeps the known name when a saved result has no name', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				skillsMessage([
					{
						args: { action: 'create' },
						result: { success: true, skill: { id: 'skill-1', name: 'Brand voice' } },
					},
					{
						args: { action: 'update', skillId: 'skill-1' },
						result: { success: true, saved: { id: 'skill-1' } },
					},
				]),
			];
			await nextTick();

			expect(producedArtifacts.get('skill-1')?.name).toBe('Brand voice');
		});

		test('does not register a skill that the assistant only read, listed or failed to write', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				skillsMessage([
					{
						args: { action: 'list' },
						result: { count: 1, skills: [{ id: 'skill-1', name: 'Brand voice' }] },
					},
					{
						args: { action: 'get', skillId: 'skill-1' },
						result: { id: 'skill-1', name: 'Brand voice', skill: {} },
					},
					{
						args: { action: 'create' },
						result: { success: false, denied: true, reason: 'User denied the action' },
					},
					{
						args: { action: 'update', skillId: 'skill-1' },
						result: { success: false, refused: true, reason: 'No permission' },
					},
					{
						args: { action: 'create' },
						isLoading: true,
						result: undefined,
					},
				]),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(0);
		});
	});

	describe('producedArtifacts — custom MCP server registration', () => {
		function untrusted(result: Record<string, unknown>) {
			return {
				type: 'content',
				value: [
					{
						type: 'text',
						text: `<untrusted_data source="tool:custom-mcp-servers">\n${JSON.stringify(result)}\n</untrusted_data>`,
					},
				],
			};
		}

		test('registers a custom MCP server linked in thread metadata as a linkable preview artifact', async () => {
			const target = ref({ serverId: 'srv-1', projectId: 'project-1', name: 'Marketing tools' });
			const { producedArtifacts, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				() => target.value,
			);
			await nextTick();

			expect(producedArtifacts.get('srv-1')).toEqual({
				type: 'mcp-server',
				id: 'srv-1',
				name: 'Marketing tools',
				projectId: 'project-1',
			});
			expect(linkableResourceNameIndex.get('marketing tools')?.id).toBe('srv-1');
		});

		test('registers created and mutated servers, indexes listed servers, and ignores reads/denials', async () => {
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup();
			const server = { id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' };

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-list',
								toolName: 'custom-mcp-servers',
								args: { action: 'list' },
								result: untrusted({
									servers: [
										server,
										{ id: 'srv-2', name: 'Read only server', projectId: 'project-1' },
									],
								}),
							}),
							makeToolCall({
								toolCallId: 'tc-denied',
								toolName: 'custom-mcp-servers',
								args: { action: 'update', serverId: 'srv-2', name: 'Denied' },
								result: untrusted({ success: false, denied: true }),
							}),
							makeToolCall({
								toolCallId: 'tc-create',
								toolName: 'custom-mcp-servers',
								args: { action: 'create', name: 'Support tools', projectId: 'project-2' },
								result: untrusted({
									success: true,
									server: { id: 'srv-3', name: 'Support tools', projectId: 'project-2' },
								}),
							}),
							makeToolCall({
								toolCallId: 'tc-add',
								toolName: 'custom-mcp-servers',
								args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-1'] },
								result: untrusted({ success: true, serverMutated: true, tools: [] }),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(resourceNameIndex.get('read only server')?.id).toBe('srv-2');
			expect(producedArtifacts.has('srv-2')).toBe(false);
			expect(producedArtifacts.get('srv-3')).toEqual({
				type: 'mcp-server',
				id: 'srv-3',
				name: 'Support tools',
				projectId: 'project-2',
			});
			expect(linkableResourceNameIndex.get('support tools')?.id).toBe('srv-3');
			expect(producedArtifacts.get('srv-1')).toEqual({
				type: 'mcp-server',
				id: 'srv-1',
				name: 'Marketing tools',
				projectId: 'project-1',
			});
		});

		test('removes a deleted server from the registry and does not re-add it from thread metadata', async () => {
			const target = ref({ serverId: 'srv-1', projectId: 'project-1', name: 'Marketing tools' });
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				() => target.value,
			);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create',
								toolName: 'custom-mcp-servers',
								args: { action: 'create', name: 'Support tools', projectId: 'project-2' },
								result: untrusted({
									success: true,
									server: { id: 'srv-2', name: 'Support tools', projectId: 'project-2' },
								}),
							}),
							makeToolCall({
								toolCallId: 'tc-delete-target',
								toolName: 'custom-mcp-servers',
								args: { action: 'delete', serverId: 'srv-1' },
								result: untrusted({ success: true, serverMutated: true, serverId: 'srv-1' }),
							}),
							makeToolCall({
								toolCallId: 'tc-delete-created',
								toolName: 'custom-mcp-servers',
								args: { action: 'delete', serverId: 'srv-2' },
								result: untrusted({ success: true, serverMutated: true, serverId: 'srv-2' }),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.has('srv-1')).toBe(false);
			expect(producedArtifacts.has('srv-2')).toBe(false);
			expect(resourceNameIndex.has('marketing tools')).toBe(false);
			expect(resourceNameIndex.has('support tools')).toBe(false);
			expect(linkableResourceNameIndex.has('marketing tools')).toBe(false);
			expect(linkableResourceNameIndex.has('support tools')).toBe(false);
		});

		test('prefers the latest name from an update tool call over thread metadata', async () => {
			const target = ref({ serverId: 'srv-1', projectId: 'project-1', name: 'Old name' });
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				() => target.value,
			);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'custom-mcp-servers',
								args: { action: 'update', serverId: 'srv-1', name: 'Revenue tools' },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: { id: 'srv-1', name: 'Revenue tools', projectId: 'project-1' },
								}),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('srv-1')?.name).toBe('Revenue tools');
			expect(linkableResourceNameIndex.get('revenue tools')?.id).toBe('srv-1');
		});

		test('registers name and projectId from tool-mutation server summary without a prior lookup', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-add',
								toolName: 'custom-mcp-servers',
								args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-1'] },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: { id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' },
									tools: [],
								}),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('srv-1')).toEqual({
				type: 'mcp-server',
				id: 'srv-1',
				name: 'Marketing tools',
				projectId: 'project-1',
			});
			expect(linkableResourceNameIndex.get('marketing tools')?.id).toBe('srv-1');
		});

		test('marks a partial mutation entry as fallback name and replaces it when real metadata arrives', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-add-partial',
								toolName: 'custom-mcp-servers',
								args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-1'] },
								result: untrusted({ success: true, serverMutated: true, tools: [] }),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('srv-1')).toEqual({
				type: 'mcp-server',
				id: 'srv-1',
				name: 'MCP server',
				isFallbackName: true,
			});
			expect(linkableResourceNameIndex.size).toBe(0);

			messages.value = [
				...messages.value,
				makeMessage({
					id: 'msg-2',
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-get',
								toolName: 'custom-mcp-servers',
								args: { action: 'get', serverId: 'srv-1' },
								result: untrusted({
									server: { id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' },
									tools: [],
								}),
							}),
							makeToolCall({
								toolCallId: 'tc-remove',
								toolName: 'custom-mcp-servers',
								args: { action: 'remove-tool', serverId: 'srv-1', toolId: 't-1' },
								result: untrusted({ success: true, serverMutated: true, toolId: 't-1' }),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('srv-1')).toEqual({
				type: 'mcp-server',
				id: 'srv-1',
				name: 'Marketing tools',
				projectId: 'project-1',
			});
			expect(linkableResourceNameIndex.get('marketing tools')?.id).toBe('srv-1');
		});

		test('shows the new name after a rename that follows a lookup of the old name', async () => {
			const target = ref({ serverId: 'srv-1', projectId: 'project-1', name: 'Marketing tools' });
			const { messages, producedArtifacts, resourceNameIndex } = setup(
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				() => target.value,
			);
			const oldServer = { id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' };
			const newServer = { ...oldServer, name: 'Sales tools' };
			const getCall = makeToolCall({
				toolCallId: 'tc-get',
				toolName: 'custom-mcp-servers',
				args: { action: 'get', serverId: 'srv-1' },
				result: untrusted({ server: oldServer, tools: [] }),
			});
			messages.value = [makeMessage({ agentTree: makeAgentNode({ toolCalls: [getCall] }) })];
			await nextTick();
			expect(producedArtifacts.get('srv-1')?.name).toBe('Marketing tools');

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							getCall,
							makeToolCall({
								toolCallId: 'tc-rename',
								toolName: 'custom-mcp-servers',
								args: { action: 'update', serverId: 'srv-1', name: 'Sales tools' },
								result: untrusted({ success: true, serverMutated: true, server: newServer }),
							}),
							makeToolCall({
								toolCallId: 'tc-remove',
								toolName: 'custom-mcp-servers',
								args: { action: 'remove-tool', serverId: 'srv-1', toolId: 't-1' },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: newServer,
									toolId: 't-1',
								}),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('srv-1')?.name).toBe('Sales tools');
			expect(resourceNameIndex.get('marketing tools')?.name).toBe('Marketing tools');
		});
	});

	describe('list results do not populate producedArtifacts', () => {
		test('workflows action=list result is indexed by name only, never in producedArtifacts', async () => {
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_workflows',
								args: { action: 'list' },
								result: {
									workflows: [
										{ id: 'wf-list-1', name: 'Workspace Workflow 1' },
										{ id: 'wf-list-2', name: 'Workspace Workflow 2' },
									],
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(0);
			expect(resourceNameIndex.get('workspace workflow 1')?.id).toBe('wf-list-1');
			expect(resourceNameIndex.get('workspace workflow 2')?.id).toBe('wf-list-2');
			expect(linkableResourceNameIndex.size).toBe(0);
		});

		test('data-tables action=list result is indexed by name only', async () => {
			const { messages, producedArtifacts, resourceNameIndex, linkableResourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'list' },
								result: {
									tables: [{ id: 'dt-a', name: 'Existing Table' }],
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(0);
			expect(resourceNameIndex.get('existing table')?.id).toBe('dt-a');
			expect(linkableResourceNameIndex.get('existing table')).toBeUndefined();
		});

		test('a later write promotes a previously-listed resource into producedArtifacts', async () => {
			const { messages, producedArtifacts, resourceNameIndex } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_workflows',
								args: { action: 'list' },
								result: { workflows: [{ id: 'wf-1', name: 'Existing' }] },
							}),
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.size).toBe(1);
			// Produced entry keeps the 'Existing' name via fallback-to-untitled
			// avoidance — the patch call has no name of its own.
			expect(producedArtifacts.get('wf-1')?.name).toBe('Untitled');
			// Name index still resolves 'existing'
			expect(resourceNameIndex.get('existing')?.id).toBe('wf-1');
		});
	});

	describe('workflowNameLookup enrichment', () => {
		test('enriches fallback name from store lookup', async () => {
			const lookup = (id: string) => (id === 'wf-3' ? 'Insert Random City Data' : undefined);
			const { messages, producedArtifacts, resourceNameIndex } = setup(lookup);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								args: { patches: [{ op: 'replace' }] },
								result: { success: true, workflowId: 'wf-3' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-3')?.name).toBe('Insert Random City Data');
			expect(resourceNameIndex.get('insert random city data')?.id).toBe('wf-3');
			expect(resourceNameIndex.get('untitled')).toBeUndefined();
		});

		test('keeps original name when lookup returns undefined', async () => {
			const lookup = () => undefined;
			const { messages, producedArtifacts } = setup(lookup);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-4', workflowName: 'Original Name' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('wf-4')?.name).toBe('Original Name');
		});

		test('does not enrich data-table entries', async () => {
			const lookup = () => 'Should Not Apply';
			const { messages, producedArtifacts } = setup(lookup);

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1', name: 'cities1' } },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('dt-1')?.name).toBe('cities1');
		});
	});

	describe('data table mutation artifact metadata', () => {
		test.each(['insert-data-table-rows', 'update-data-table-rows', 'delete-data-table-rows'])(
			'registers data table from %s result with name and projectId',
			async (toolName) => {
				const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

				messages.value = [
					makeMessage({
						agentTree: makeAgentNode({
							toolCalls: [
								makeToolCall({
									toolName,
									result: {
										dataTableId: 'dt-mut-1',
										tableName: 'Orders',
										projectId: 'proj-1',
									},
								}),
							],
						}),
					}),
				];
				await nextTick();

				const entry = producedArtifacts.get('dt-mut-1') as ResourceEntry;
				expect(entry).toEqual({
					type: 'data-table',
					id: 'dt-mut-1',
					name: 'Orders',
					projectId: 'proj-1',
				});
				expect(linkableResourceNameIndex.get('orders')?.id).toBe('dt-mut-1');
			},
		);

		test('uses dataTableId as fallback name when tableName is missing', async () => {
			const { messages, producedArtifacts } = setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'insert-data-table-rows',
								result: {
									insertedCount: 1,
									dataTableId: 'dt-no-name',
									projectId: 'proj-3',
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(producedArtifacts.get('dt-no-name')).toEqual({
				type: 'data-table',
				id: 'dt-no-name',
				name: 'dt-no-name',
				projectId: 'proj-3',
			});
		});

		test.each([
			{ toolName: 'data_tables', action: 'schema' },
			{ toolName: 'data_tables', action: 'query' },
			{ toolName: 'get_data_table_schema', action: 'schema' },
			{ toolName: 'query_data_table', action: 'query' },
		] as const)(
			'registers data table from $toolName $action result with resolved metadata',
			async ({ toolName, action }) => {
				const { messages, producedArtifacts, linkableResourceNameIndex } = setup();

				messages.value = [
					makeMessage({
						agentTree: makeAgentNode({
							toolCalls: [
								makeToolCall({
									toolName,
									args:
										toolName === 'data_tables'
											? { action, dataTableId: 'Signups' }
											: { dataTableId: 'Signups' },
									result: {
										dataTableId: 'dt-signups',
										dataTableName: 'Signups',
										projectId: 'proj-4',
										...(action === 'schema' ? { columns: [] } : { count: 0, data: [] }),
									},
								}),
							],
						}),
					}),
				];
				await nextTick();

				expect(producedArtifacts.get('dt-signups')).toEqual({
					type: 'data-table',
					id: 'dt-signups',
					name: 'Signups',
					projectId: 'proj-4',
				});
				expect(linkableResourceNameIndex.get('signups')).toBeUndefined();
			},
		);
	});

	describe('batch data table changes', () => {
		const table = (id: string, name: string) => ({ id, name, projectId: 'proj-1' });

		test('registers each changed table as a built artifact and skips deleted tables', async () => {
			const { messages, producedArtifacts, linkableResourceNameIndex, producedArtifactOrigins } =
				setup();

			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'change_data_tables',
								args: { changes: [] },
								result: {
									success: false,
									applied: [
										{ index: 0, action: 'create', table: table('dt-a', 'Leads'), result: {} },
										{ index: 1, action: 'insert-rows', table: table('dt-b', 'Orders'), result: {} },
										{ index: 2, action: 'add-column', table: table('dt-c', 'Old'), result: {} },
										{ index: 3, action: 'delete', table: table('dt-c', 'Old'), result: {} },
									],
									failed: { index: 4, action: 'update-rows', error: 'Bad filter' },
									skipped: [5],
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect([...producedArtifacts.keys()]).toEqual(['dt-a', 'dt-b']);
			expect(producedArtifacts.get('dt-b')).toEqual({
				type: 'data-table',
				...table('dt-b', 'Orders'),
			});
			expect(linkableResourceNameIndex.get('leads')?.id).toBe('dt-a');
			expect(producedArtifactOrigins.get('dt-a')).toBe('built');
		});
	});

	describe('in-place reactivity contract', () => {
		function setupWithArtifact() {
			const result = setup();
			result.messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-1', workflowName: 'Pipeline' },
							}),
						],
					}),
				}),
			];
			return result;
		}

		test('surfaces an unsaved new-agent artifact from the pending marker', async () => {
			const { producedArtifacts } = setup(undefined, undefined, () => ({
				agentId: 'aBcDeFgHiJkLmNoP',
				projectId: 'project-1',
				name: 'New agent',
			}));
			await nextTick();

			expect(producedArtifacts.get('aBcDeFgHiJkLmNoP')).toEqual({
				type: 'agent',
				id: 'aBcDeFgHiJkLmNoP',
				name: 'New agent',
				projectId: 'project-1',
				pending: true,
			});
		});

		test('drops the pending flag once the agent is bound to the thread', async () => {
			const { messages, producedArtifacts } = setup(
				undefined,
				() => ({ agentId: 'aBcDeFgHiJkLmNoP', projectId: 'project-1', name: 'Support Triage' }),
				() => ({ agentId: 'aBcDeFgHiJkLmNoP', projectId: 'project-1', name: 'New agent' }),
			);
			messages.value = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'agent',
							id: 'aBcDeFgHiJkLmNoP',
							name: 'New agent',
							projectId: 'project-1',
							pending: true,
						},
					],
				}),
			];
			await nextTick();

			const entry = producedArtifacts.get('aBcDeFgHiJkLmNoP');
			expect(entry?.pending).toBeUndefined();
			expect(entry?.name).toBe('Support Triage');
			expect(producedArtifacts.size).toBe(1);
		});

		test('entry objects keep their identity across rebuilds', async () => {
			const { messages, producedArtifacts } = setupWithArtifact();
			await nextTick();
			const entryBefore = producedArtifacts.get('wf-1');
			expect(entryBefore).toBeDefined();

			messages.value[0].agentTree!.toolCalls.push(
				makeToolCall({ toolCallId: 'tc-2', toolName: 'search' }),
			);
			await nextTick();

			expect(producedArtifacts.get('wf-1')).toBe(entryBefore);
		});

		test('rebuilds that change nothing do not notify subscribers', async () => {
			const { messages, resourceNameIndex } = setupWithArtifact();
			let runs = 0;
			const stop = watchEffect(() => {
				void [...resourceNameIndex.values()];
				runs++;
			});
			await nextTick();
			const runsAfterSetup = runs;

			// Structural event that does not change the registry: the derivation
			// re-runs, the reconcile produces zero writes, nobody is notified.
			messages.value[0].agentTree!.toolCalls.push(
				makeToolCall({ toolCallId: 'tc-2', toolName: 'search' }),
			);
			await nextTick();
			expect(runs).toBe(runsAfterSetup);

			// A real registry change notifies.
			messages.value[0].agentTree!.toolCalls.push(
				makeToolCall({
					toolCallId: 'tc-3',
					toolName: 'workflow_builder_build_workflow',
					result: { workflowId: 'wf-2', workflowName: 'Second Pipeline' },
				}),
			);
			await nextTick();
			expect(runs).toBe(runsAfterSetup + 1);
			expect(resourceNameIndex.get('second pipeline')?.id).toBe('wf-2');

			stop();
		});

		test('field-level changes notify field readers, and removed fields are swept', async () => {
			const messages = ref<InstanceAiMessage[]>([]);
			const archived = ref<ReadonlySet<string>>(new Set());
			const { producedArtifacts } = useResourceRegistry(() => toArtifactTurns(messages.value), {
				archivedWorkflowIds: () => archived.value,
			});
			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_build_workflow',
								result: { workflowId: 'wf-1', workflowName: 'Pipeline' },
							}),
						],
					}),
				}),
			];

			let observed: boolean | undefined;
			const stop = watchEffect(() => {
				observed = producedArtifacts.get('wf-1')?.archived;
			});
			await nextTick();
			expect(observed).toBeUndefined();

			archived.value = new Set(['wf-1']);
			await nextTick();
			expect(observed).toBe(true);

			// Un-archiving rebuilds the entry WITHOUT the field — the reconcile's
			// removed-field sweep must delete it, not leave a stale true behind.
			archived.value = new Set();
			await nextTick();
			expect(observed).toBeUndefined();
			expect(Object.keys(producedArtifacts.get('wf-1') ?? {})).not.toContain('archived');

			stop();
		});
	});

	describe('producedArtifactOrigins', () => {
		const buildMessage = (workflowId: string) =>
			makeMessage({
				id: `build-${workflowId}`,
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolName: 'workflow_builder_build_workflow',
							result: { workflowId, workflowName: 'Orders' },
						}),
					],
				}),
			});
		const attachMessage = (workflowId: string) =>
			makeMessage({
				id: `attach-${workflowId}`,
				role: 'user',
				attachments: [{ type: 'workflow', id: workflowId, name: 'Orders' }],
			});

		test('records how each artifact entered: built, attached, or mentioned', async () => {
			const { messages, producedArtifactOrigins, seedArtifactOrigins } = setup(
				undefined,
				undefined,
				undefined,
				() => ({ type: 'workflow', id: 'wf-handoff', name: 'Canvas' }),
			);
			// A mention is a message attachment on the wire; the send seeds its origin first.
			seedArtifactOrigins(['wf-mentioned'], 'mentioned');
			messages.value = [
				attachMessage('wf-attached'),
				buildMessage('wf-built'),
				attachMessage('wf-mentioned'),
			];
			await nextTick();

			expect(Object.fromEntries(producedArtifactOrigins)).toEqual({
				'wf-attached': 'attached',
				'wf-built': 'built',
				'wf-handoff': 'attached',
				'wf-mentioned': 'mentioned',
			});
		});

		test('marks a tab the agent opened by reading a workflow as fetched, not built', async () => {
			const { messages, producedArtifactOrigins } = setup();
			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							// A small `get` returns the document itself.
							makeToolCall({
								toolCallId: 'tc-get',
								toolName: 'workflow_builder_workflows',
								args: { action: 'get', workflowId: 'wf-read' },
								result: { id: 'wf-read', name: 'Orders', nodes: [], connections: {} },
							}),
							// A version read carries a workflowId like a build result does.
							makeToolCall({
								toolCallId: 'tc-version',
								toolName: 'workflow_builder_workflows',
								args: { action: 'get', workflowId: 'wf-version', versionId: 'v1' },
								result: { workflowId: 'wf-version', name: 'Leads', versionId: 'v1' },
							}),
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-edited' },
								result: { success: true, workflowName: 'Invoices' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(Object.fromEntries(producedArtifactOrigins)).toEqual({
				'wf-read': 'fetched',
				'wf-version': 'fetched',
				'wf-edited': 'built',
			});
		});

		test('classifies the split workflow tools as fetched or built', async () => {
			const { messages, producedArtifactOrigins } = setup();
			messages.value = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-get',
								toolName: 'get_workflow',
								args: { workflowId: 'wf-read' },
								result: { id: 'wf-read', name: 'Orders', nodes: [], connections: {} },
							}),
							makeToolCall({
								toolCallId: 'tc-restore',
								toolName: 'restore_workflow_version',
								args: { workflowId: 'wf-restored', versionId: 'v1' },
								result: { success: true, workflowName: 'Invoices' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(Object.fromEntries(producedArtifactOrigins)).toEqual({
				'wf-read': 'fetched',
				'wf-restored': 'built',
			});
		});

		test('keeps the first intake when the agent later edits an attached workflow', async () => {
			const { messages, producedArtifactOrigins } = setup();
			messages.value = [attachMessage('wf-1'), buildMessage('wf-1')];
			await nextTick();

			expect(producedArtifactOrigins.get('wf-1')).toBe('attached');
		});

		test('keeps a mention as mentioned when the agent later edits the workflow', async () => {
			const { messages, producedArtifactOrigins, seedArtifactOrigins } = setup();
			seedArtifactOrigins(['wf-1'], 'mentioned');
			messages.value = [attachMessage('wf-1')];
			await nextTick();
			expect(producedArtifactOrigins.get('wf-1')).toBe('mentioned');

			messages.value = [...messages.value, buildMessage('wf-1')];
			await nextTick();

			expect(producedArtifactOrigins.get('wf-1')).toBe('mentioned');
		});

		test('a seeded origin wins over what the same tick then collects, and keeps a known one', async () => {
			const { messages, producedArtifactOrigins, seedArtifactOrigins } = setup();
			messages.value = [buildMessage('wf-built')];
			await nextTick();

			seedArtifactOrigins(['wf-new', 'wf-built'], 'mentioned');
			messages.value = [...messages.value, attachMessage('wf-new')];
			await nextTick();

			expect(producedArtifactOrigins.get('wf-new')).toBe('mentioned');
			expect(producedArtifactOrigins.get('wf-built')).toBe('built');
		});

		test('drops a seeded origin that no artifact follows', async () => {
			const { messages, producedArtifactOrigins, seedArtifactOrigins } = setup();

			seedArtifactOrigins(['wf-ghost'], 'mentioned');
			messages.value = [buildMessage('wf-other')];
			await nextTick();

			expect(producedArtifactOrigins.has('wf-ghost')).toBe(false);
		});

		test('forgets the origin of an artifact that leaves the thread', async () => {
			const { messages, producedArtifactOrigins, seedArtifactOrigins } = setup();
			seedArtifactOrigins(['wf-1'], 'mentioned');
			messages.value = [attachMessage('wf-1')];
			await nextTick();
			expect(producedArtifactOrigins.get('wf-1')).toBe('mentioned');

			// A refused send rolls its optimistic message back.
			messages.value = [];
			await nextTick();

			expect(producedArtifactOrigins.has('wf-1')).toBe(false);
		});
	});
});

describe('turnHasArtifact', () => {
	function turn(overrides: Partial<ArtifactTurn> = {}): ArtifactTurn {
		return { id: 'turn-1', role: 'assistant', isLive: false, toolCalls: [], ...overrides };
	}

	test('is true when the agent built a workflow in the turn', () => {
		const built = turn({
			toolCalls: [
				{
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_build_workflow',
					args: {},
					result: { workflowId: 'wf-1', workflowName: 'My Workflow' },
					isLoading: false,
				},
			],
		});

		expect(turnHasArtifact(built)).toBe(true);
	});

	test('is true when the agent opened an existing workflow in the turn', () => {
		const opened = turn({
			toolCalls: [
				{
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_workflows',
					args: { action: 'get-json', workflowId: 'wf-existing' },
					result: { id: 'wf-existing', name: 'Existing Workflow', nodes: [], connections: {} },
					isLoading: false,
				},
			],
		});

		expect(turnHasArtifact(opened)).toBe(true);
	});

	test('is false when the turn has no tool calls', () => {
		expect(turnHasArtifact(turn())).toBe(false);
	});

	test('is false when no tool call produces an artifact', () => {
		const other = turn({
			toolCalls: [{ toolCallId: 'tc-1', toolName: 'some-tool', args: {}, isLoading: false }],
		});

		expect(turnHasArtifact(other)).toBe(false);
	});

	test('is false when the build failed and returned no result', () => {
		const failed = turn({
			toolCalls: [
				{
					toolCallId: 'tc-1',
					toolName: 'workflow_builder_build_workflow',
					args: {},
					error: 'The build failed',
					isLoading: false,
				},
			],
		});

		expect(turnHasArtifact(failed)).toBe(false);
	});

	test('is false for a resource that the user attached to the message', () => {
		const attached = turn({
			role: 'user',
			attachments: [{ type: 'workflow', id: 'wf-attached', name: 'Attached' }],
		});

		expect(turnHasArtifact(attached)).toBe(false);
	});
});
