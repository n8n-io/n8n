import { describe, it, expect } from 'vitest';
import {
	APPROVAL_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	WAIT_TOOL_NAME,
	type AgentPersistedMessageContentPart,
	type AgentPersistedMessageDto,
} from '@n8n/api-types';

import {
	applyOpenSuspensions,
	convertDbMessages,
	rebuildInteractiveFromHistory,
} from '@/features/ai/shared/agentsChat/messageMappers';
import { buildDisplayGroups, isGroupable } from '@/features/ai/shared/agentsChat/displayGroups';
import type { ChatMessage } from '@/features/ai/shared/agentsChat/types';

const convertRaw = convertDbMessages;

describe('rebuildInteractiveFromHistory', () => {
	it('returns undefined for non-interactive tool names', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'write_config',
			toolCallId: 'call-3',
			input: { json: '{}' },
			state: 'done',
		});
		expect(result).toBeUndefined();
	});

	it('rebuilds an OPEN approval card from an approval suspend payload', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'calculator',
			toolCallId: 'call-approval-1',
			input: {
				type: 'approval',
				toolName: 'calculator',
				displayName: 'Calculator',
				args: { input: '2 + 2' },
			},
			state: 'suspended',
		});

		expect(result).toBeTruthy();
		expect(result?.toolName).toBe(APPROVAL_TOOL_NAME);
		expect(result?.input).toEqual({
			type: 'approval',
			toolName: 'calculator',
			displayName: 'Calculator',
			args: { input: '2 + 2' },
		});
		expect(result?.resolvedAt).toBeUndefined();
		expect(result?.resolvedValue).toBeUndefined();
	});

	it('rebuilds a rejected approval card from a declined tool result', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'calculator',
			toolCallId: 'call-approval-2',
			input: {
				type: 'approval',
				toolName: 'calculator',
				args: { input: '2 + 2' },
			},
			output: { declined: true, message: 'Tool "calculator" was not approved' },
			state: 'done',
		});

		expect(result?.toolName).toBe(APPROVAL_TOOL_NAME);
		expect(result?.resolvedAt).toBeDefined();
		expect(result?.resolvedValue).toEqual({ approved: false });
	});

	// The workflow tool's name is per-workflow, so the payload's own marker is
	// what makes the card renderable here as well as on the chat platforms.
	it('rebuilds an OPEN waiting card from a Wait-node suspend payload', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'approval_workflow',
			toolCallId: 'call-wait-1',
			input: { input: 'go' },
			suspendPayload: {
				type: 'workflow_wait',
				title: 'Waiting on "Approval workflow"',
				components: [
					{ type: 'section', text: 'The "Approval workflow" workflow is paused.' },
					{ type: 'button', label: 'Check for the result', value: 'continue', style: 'primary' },
					{ type: 'button', label: 'Stop waiting', value: 'cancel', style: 'danger' },
				],
			},
			state: 'suspended',
		});

		expect(result?.toolName).toBe(WAIT_TOOL_NAME);
		expect(result?.input).toEqual({
			card: {
				title: 'Waiting on "Approval workflow"',
				components: [
					{ type: 'section', text: 'The "Approval workflow" workflow is paused.' },
					{ type: 'button', label: 'Check for the result', value: 'continue', style: 'primary' },
					{ type: 'button', label: 'Stop waiting', value: 'cancel', style: 'danger' },
				],
			},
		});
		expect(result?.resolvedAt).toBeUndefined();
	});

	it('resolves the waiting card with the button the user clicked', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'approval_workflow',
			toolCallId: 'call-wait-1',
			suspendPayload: {
				type: 'workflow_wait',
				title: 'Waiting on "Approval workflow"',
				components: [{ type: 'button', value: 'cancel' }],
			},
			output: { type: 'button', value: 'cancel' },
			state: 'done',
		});

		expect(result?.resolvedAt).toBe(1);
		expect(result?.resolvedValue).toEqual({ type: 'button', value: 'cancel' });
	});

	it('does not show a declined nested approval as approved from the delegate result', () => {
		const result = rebuildInteractiveFromHistory({
			tool: 'delegate_subagent',
			toolCallId: 'call-delegate-1',
			input: { subAgentId: 'inline', taskName: 'Research API' },
			suspendPayload: {
				type: 'approval',
				toolName: 'http_request',
				args: { url: 'https://example.com' },
			},
			output: { status: 'completed', answer: 'The request was declined.' },
			state: 'done',
		});

		expect(result?.resolvedValue).toBeUndefined();
	});
});

describe('convertDbMessages — interactive turn synthesis', () => {
	it('restores reasoning segments and their timing from history', () => {
		const [assistant] = convertDbMessages([
			{
				id: 'assistant-1',
				role: 'assistant',
				content: [
					{ type: 'reasoning', text: 'Inspect the inputs.', startTime: 1_000, endTime: 2_000 },
					{ type: 'reasoning', text: 'Form the answer.', startTime: 3_000, endTime: 5_000 },
					{ type: 'text', text: 'Done' },
				],
			},
		]);

		expect(assistant.thinkingSegments).toEqual([
			{
				id: 'assistant-1:reasoning:0',
				content: 'Inspect the inputs.',
				startTime: 1_000,
				endTime: 2_000,
			},
			{
				id: 'assistant-1:reasoning:1',
				content: 'Form the answer.',
				startTime: 3_000,
				endTime: 5_000,
			},
		]);
	});

	it('uses executionId from the persisted message dto', () => {
		const chat = convertDbMessages([
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [{ type: 'text', text: 'Hi' }],
				executionId: 'exec-1',
			},
		]);

		expect(chat[0].executionId).toBe('exec-1');
	});

	it('does not invent executionId from the message id when the dto omits it', () => {
		const chat = convertDbMessages([
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [{ type: 'text', text: 'Hi' }],
			},
		]);

		expect(chat[0].executionId).toBeUndefined();
	});

	it('preserves multiple resolved n8n chat cards from one persisted assistant message', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'card-1',
						input: {
							action: 'respond',
							input: {
								message: {
									card: {
										title: 'First card',
										components: [{ type: 'fields', fields: [{ label: 'Status', value: 'Ready' }] }],
									},
								},
							},
						},
						state: 'resolved',
						output: { ok: true },
					},
					{
						type: 'tool-call',
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'card-2',
						input: {
							action: 'respond',
							input: {
								message: {
									card: {
										title: 'Second card',
										components: [{ type: 'fields', fields: [{ label: 'Owner', value: 'Sales' }] }],
									},
								},
							},
						},
						state: 'resolved',
						output: { ok: true },
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		const assistant = chat[0];

		expect(assistant.toolCalls).toHaveLength(2);
		expect(assistant.interactives).toHaveLength(2);
		expect(assistant.interactives?.map((payload) => payload.toolCallId)).toEqual([
			'card-1',
			'card-2',
		]);
	});

	it('preserves text and n8n chat card render order from persisted content', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{ type: 'text', text: 'Before the card.' },
					{
						type: 'tool-call',
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'card-1',
						input: {
							action: 'respond',
							input: {
								message: {
									card: {
										title: 'Account snapshot',
										components: [{ type: 'fields', fields: [{ label: 'ARR', value: '$1m' }] }],
									},
								},
							},
						},
						state: 'resolved',
						output: { ok: true },
					},
					{ type: 'text', text: 'After the card.' },
				],
			},
		];

		const [assistant] = convertDbMessages(dbMessages);

		expect(assistant.content).toBe('Before the card.After the card.');
		expect(assistant.renderParts).toEqual([
			{ type: 'text', text: 'Before the card.' },
			{ type: 'tool-call', toolCallId: 'card-1' },
			{ type: 'interactive', toolCallId: 'card-1' },
			{ type: 'text', text: 'After the card.' },
		]);
	});

	it('sets state:error when tool-call block is rejected', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delete_file',
						toolCallId: 'tc-1',
						input: { path: '/tmp/foo.txt' },
						state: 'rejected',
						error: 'Error: permission denied',
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		expect(chat).toHaveLength(1);
		const tc = chat[0].toolCalls?.[0];
		expect(tc?.state).toBe('error');
		expect(tc?.output).toBe('Error: permission denied');
	});

	describe('tool calls with rejected input', () => {
		// The settle step runs in applyOpenSuspensions, after the open cards are corrected.
		const convertDbMessages = (db: AgentPersistedMessageDto[]) =>
			applyOpenSuspensions(convertRaw(db), []);
		const rejectedSearch = {
			type: 'tool-call' as const,
			toolName: 'search_text',
			toolCallId: 'tc-bad',
			input: { pattern: 'adoption', C: 3 },
			state: 'rejected' as const,
			error: 'Invalid input for tool search_text: unknown key `C`. Allowed keys: `pattern`.',
		};
		const resolvedSearch = {
			type: 'tool-call' as const,
			toolName: 'search_text',
			toolCallId: 'tc-retry',
			input: { pattern: 'adoption', context_lines: 3 },
			state: 'resolved' as const,
			output: { matches: [] },
		};
		const states = (chat: ReturnType<typeof convertDbMessages>) =>
			chat.flatMap((message) => message.toolCalls ?? []).map((call) => call.state);

		it('shows a failed attempt when a later call to the same tool in the turn succeeds', () => {
			const chat = convertDbMessages([
				{ id: 'm1', role: 'assistant', content: [rejectedSearch] },
				{ id: 'm2', role: 'assistant', content: [resolvedSearch] },
			]);

			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'done', inputRejected: true });
			expect(states(chat)).toEqual(['done', 'done']);
		});

		it('shows an error when the turn has no successful retry of the tool', () => {
			const chat = convertDbMessages([
				{
					id: 'm1',
					role: 'assistant',
					content: [
						rejectedSearch,
						{ ...resolvedSearch, toolName: 'read_file', toolCallId: 'tc-other' },
					],
				},
			]);

			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'error', inputRejected: true });
		});

		it('counts a successful call in a later turn, because the tool schema works', () => {
			const chat = convertDbMessages([
				{ id: 'm1', role: 'assistant', content: [rejectedSearch] },
				{ id: 'u2', role: 'user', content: [{ type: 'text', text: 'Try again' }] },
				{ id: 'm2', role: 'assistant', content: [resolvedSearch] },
			]);

			expect(states(chat)).toEqual(['done', 'done']);
		});

		it('counts a retry after a steering message of the same run', () => {
			const chat = convertDbMessages([
				{ id: 'u1', role: 'user', executionId: 'e1', content: [{ type: 'text', text: 'Go' }] },
				{ id: 'm1', role: 'assistant', executionId: 'e1', content: [rejectedSearch] },
				{ id: 'u2', role: 'user', executionId: 'e1', content: [{ type: 'text', text: 'Steer' }] },
				{ id: 'm2', role: 'assistant', executionId: 'e1', content: [resolvedSearch] },
			]);

			expect(states(chat)).toEqual(['done', 'done']);
		});

		it('counts a retry in the execution that resumes the run after an approval', () => {
			const chat = convertDbMessages([
				{ id: 'm1', role: 'assistant', executionId: 'e1', content: [rejectedSearch] },
				{ id: 'm2', role: 'assistant', executionId: 'e2', content: [resolvedSearch] },
			]);

			expect(states(chat)).toEqual(['done', 'done']);
		});

		it('keeps a failed attempt while the run waits for an approval', () => {
			const chat = applyOpenSuspensions(
				convertRaw([
					{
						id: 'm1',
						role: 'assistant',
						executionId: 'e1',
						executionStatus: 'awaiting',
						content: [
							rejectedSearch,
							{
								type: 'tool-call',
								toolName: APPROVAL_TOOL_NAME,
								toolCallId: 'tc-approval',
								input: { type: 'approval', toolName: 'send_email', args: {} },
								state: 'pending',
							},
						],
					},
				]),
				[{ toolCallId: 'tc-approval', runId: 'run-1' }],
			);

			expect(chat[0].status).toBe('awaitingUser');
			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'done', inputRejected: true });
		});

		it('shows an error when the waiting approval is stale, so nothing is open on the backend', () => {
			const chat = applyOpenSuspensions(
				convertRaw([
					{
						id: 'm1',
						role: 'assistant',
						executionId: 'e1',
						executionStatus: 'cancelled',
						content: [
							rejectedSearch,
							{
								type: 'tool-call',
								toolName: APPROVAL_TOOL_NAME,
								toolCallId: 'tc-approval',
								input: { type: 'approval', toolName: 'send_email', args: {} },
								state: 'pending',
							},
						],
					},
				]),
				[],
			);

			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'error', inputRejected: true });
		});

		it('treats an open card in an older turn as stale, so the rejection is an error', () => {
			const approval = {
				type: 'tool-call' as const,
				toolName: APPROVAL_TOOL_NAME,
				toolCallId: 'tc-approval',
				input: { type: 'approval', toolName: 'send_email', args: {} },
				state: 'pending' as const,
			};
			const chat = convertDbMessages([
				{ id: 'm1', role: 'assistant', executionId: 'e1', content: [rejectedSearch, approval] },
				{ id: 'u2', role: 'user', executionId: 'e2', content: [{ type: 'text', text: 'Next' }] },
				{ id: 'm2', role: 'assistant', executionId: 'e2', content: [] },
			]);

			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'error', inputRejected: true });
		});

		it('keeps a failed attempt while the turn still runs', () => {
			const chat = convertDbMessages([
				{ id: 'm1', role: 'assistant', executionStatus: 'running', content: [rejectedSearch] },
			]);

			expect(states(chat)).toEqual(['done']);
		});

		it('keeps a rejected call with another error as an error', () => {
			const chat = convertDbMessages([
				{
					id: 'm1',
					role: 'assistant',
					content: [
						{
							...rejectedSearch,
							error: 'Error: Invalid input for tool read_file: `file`: Required',
						},
						resolvedSearch,
					],
				},
			]);

			expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'error' });
			expect(chat[0].toolCalls?.[0].inputRejected).toBeUndefined();
		});
	});

	it('marks unfinished tool calls from failed executions as errors', () => {
		const [assistant] = applyOpenSuspensions(
			convertDbMessages([
				{
					id: 'm-error',
					role: 'assistant',
					executionStatus: 'error',
					content: [
						{
							type: 'tool-call',
							toolName: 'calculator',
							toolCallId: 'tc-error',
							input: {
								type: 'approval',
								toolName: 'calculator',
								args: { input: '2 + 2' },
							},
						},
					],
				},
			]),
			[],
		);

		expect(assistant.toolCalls?.[0].state).toBe('error');
		expect(assistant.status).toBe('error');
		expect(assistant.interactive).toBeUndefined();
	});

	it('treats state:resolved non-interactive tool call as done with output', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'search_nodes',
						toolCallId: 'tc-2',
						input: { query: 'Slack' },
						state: 'resolved',
						output: [{ name: 'Slack' }],
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		expect(chat).toHaveLength(1);
		const tc = chat[0].toolCalls?.[0];
		expect(tc?.state).toBe('done');
		expect(tc?.output).toEqual([{ name: 'Slack' }]);
	});

	it('treats cancelled resolved tool calls as cancelled', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delete_file',
						toolCallId: 'tc-cancel',
						input: { path: '/tmp/foo.txt' },
						state: 'resolved',
						output: 'The sibling tool call was skipped',
						canceled: true,
					} as AgentPersistedMessageContentPart,
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		expect(chat).toHaveLength(1);
		const tc = chat[0].toolCalls?.[0];
		expect(tc?.state).toBe('cancelled');
		expect(tc?.output).toBe('The sibling tool call was skipped');
		expect(tc?.canceled).toBe(true);
	});

	it('renders a resolved-but-failed delegate_subagent call as an error', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delegate_subagent',
						toolCallId: 'tc-d',
						input: { subAgentId: 'inline', taskName: 'research' },
						state: 'resolved',
						output: { status: 'failed', answer: '', error: 'child failed' },
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		const tc = chat[0].toolCalls?.[0];
		expect(tc?.state).toBe('error');
		expect(tc?.output).toEqual({ status: 'failed', answer: '', error: 'child failed' });
	});

	it('renders a resolved-and-completed delegate_subagent call as done', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delegate_subagent',
						toolCallId: 'tc-d2',
						input: { subAgentId: 'inline' },
						state: 'resolved',
						output: { status: 'completed', answer: 'all good' },
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		const tc = chat[0].toolCalls?.[0];
		expect(tc?.state).toBe('done');
	});

	it('hydrates childProgress from a persisted childTrace', () => {
		const childTrace = {
			text: 'Looking things up',
			reasoningSegments: [{ id: 'r-1', content: 'Checking schemas.' }],
			steps: [{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false }],
		};
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delegate_subagent',
						toolCallId: 'tc-d-trace',
						input: { subAgentId: 'inline' },
						state: 'resolved',
						output: { status: 'completed', answer: 'all good' },
						childTrace,
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		expect(chat[0].toolCalls?.[0].childProgress).toEqual(childTrace);
	});

	it('leaves delegate difficulty summary for render-time i18n on reload', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'delegate_subagent',
						toolCallId: 'tc-d3',
						input: { subAgentId: 'inline', taskName: 'research_api', difficulty: 'high' },
						state: 'resolved',
						output: {
							status: 'completed',
							answer: 'all good',
							model: 'anthropic/claude-haiku-4-5',
						},
					},
				],
			},
		];

		const chat = convertDbMessages(dbMessages);
		expect(chat[0].toolCalls?.[0].displaySummary).toBeUndefined();
		expect(chat[0].toolCalls?.[0].input).toEqual({
			subAgentId: 'inline',
			taskName: 'research_api',
			difficulty: 'high',
		});
	});
});

describe('isGroupable', () => {
	it('groups interactive messages alongside other tool-only messages', () => {
		const groupable = isGroupable({
			id: 'm1',
			role: 'assistant',
			content: '',
			toolCalls: [{ tool: 'calculator', toolCallId: 'c1', state: 'suspended' }],
			interactive: {
				toolName: APPROVAL_TOOL_NAME,
				toolCallId: 'c1',
				input: { type: 'approval', toolName: 'calculator', args: {} },
			},
			status: 'awaitingUser',
		});
		expect(groupable).toBe(true);
	});

	it('groups tool-only assistant messages without interactive payload', () => {
		const groupable = isGroupable({
			id: 'm2',
			role: 'assistant',
			content: '',
			toolCalls: [{ tool: 'search_nodes', toolCallId: 'c2', state: 'done' }],
			status: 'success',
		});
		expect(groupable).toBe(true);
	});
});

describe('buildDisplayGroups — interactive payloads', () => {
	it('collects interactive payloads from each grouped message into the toolRun group', () => {
		const groups = buildDisplayGroups([
			// First grouped turn: a resolved approval card
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'tool_a', toolCallId: 'c1', state: 'done' }],
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'c1',
					input: { type: 'approval', toolName: 'tool_a', args: {} },
					resolvedAt: 1,
					resolvedValue: { approved: true },
				},
				status: 'success',
			},
			// Second grouped turn: a normal tool call (no interactive)
			{
				id: 'm2',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search_nodes', toolCallId: 'c2', state: 'done' }],
				status: 'success',
			},
			// Third grouped turn: an open approval card
			{
				id: 'm3',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'tool_b', toolCallId: 'c3', state: 'suspended' }],
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'c3',
					input: { type: 'approval', toolName: 'tool_b', args: {} },
				},
				status: 'awaitingUser',
			},
		]);
		expect(groups).toHaveLength(1);
		const grouped = groups[0];
		expect(grouped.kind).toBe('toolRun');
		if (grouped.kind !== 'toolRun') return;
		expect(grouped.toolCalls).toHaveLength(3);
		expect(grouped.interactives).toHaveLength(2);
		expect(grouped.interactives[0].input).toMatchObject({ toolName: 'tool_a' });
		expect(grouped.interactives[0].resolvedAt).toBeDefined();
		expect(grouped.interactives[1].input).toMatchObject({ toolName: 'tool_b' });
		expect(grouped.interactives[1].resolvedAt).toBeUndefined();
	});

	it('collects multiple interactive payloads from one grouped message', () => {
		const groups = buildDisplayGroups([
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{ tool: N8N_CHAT_ACTION_TOOL_NAME, toolCallId: 'card-1', state: 'done' },
					{ tool: N8N_CHAT_ACTION_TOOL_NAME, toolCallId: 'card-2', state: 'done' },
				],
				interactives: [
					{
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'card-1',
						input: { card: { title: 'First card', components: [] } },
						resolvedAt: 1,
					},
					{
						toolName: N8N_CHAT_ACTION_TOOL_NAME,
						toolCallId: 'card-2',
						input: { card: { title: 'Second card', components: [] } },
						resolvedAt: 1,
					},
				],
				status: 'success',
			},
		]);

		expect(groups).toHaveLength(1);
		const grouped = groups[0];
		expect(grouped.kind).toBe('toolRun');
		if (grouped.kind !== 'toolRun') return;
		expect(grouped.interactives.map((payload) => payload.toolCallId)).toEqual(['card-1', 'card-2']);
	});

	it('merges duplicate persisted tool calls by id and keeps the resolved one', () => {
		const chat = convertDbMessages([
			{
				id: 'user-1',
				role: 'user',
				content: [{ type: 'text', text: 'Can you fetch this page?' }],
			},
			{
				id: 'assistant-pending',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'notion_notion-fetch',
						toolCallId: 'toolu_1',
						input: { id: 'https://app.notion.com/p/example' },
						startTime: 1_000,
					},
				],
			},
			{
				id: 'assistant-resolved',
				role: 'assistant',
				content: [
					{
						type: 'tool-call',
						toolName: 'notion_notion-fetch',
						toolCallId: 'toolu_1',
						state: 'resolved',
						output: { content: [{ type: 'text', text: 'Page contents' }] },
						startTime: 2_000,
						endTime: 2_000,
					},
					{ type: 'text', text: 'Here is the page I fetched.' },
				],
			},
		]);

		const groups = buildDisplayGroups(chat);

		expect(groups).toHaveLength(2);
		const toolRun = groups[1];
		expect(toolRun.kind).toBe('toolRun');
		if (toolRun.kind !== 'toolRun') return;
		expect(toolRun.toolCalls).toHaveLength(1);
		expect(toolRun.toolCalls[0]).toEqual(
			expect.objectContaining({
				tool: 'notion_notion-fetch',
				toolCallId: 'toolu_1',
				state: 'done',
				input: { id: 'https://app.notion.com/p/example' },
				output: { content: [{ type: 'text', text: 'Page contents' }] },
				startTime: 1_000,
				endTime: 2_000,
			}),
		);
		expect(toolRun.finalMessage?.content).toBe('Here is the page I fetched.');
	});
});

describe('applyOpenSuspensions', () => {
	it('rebuilds a nested approval and leaves resolved cards closed', () => {
		const delegateInput = {
			subAgentId: 'inline',
			taskName: 'research_api',
			goal: 'Research the requested API',
			context: 'Use the configured research agent',
		};
		const suspendPayload = {
			type: 'approval',
			toolName: 'http_request',
			args: { url: 'https://example.com/data' },
		};
		const chat: ChatMessage[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{
						tool: 'delegate_subagent',
						toolCallId: 'parent-tool-call-1',
						input: delegateInput,
						state: 'running',
					},
				],
			},
			{
				id: 'm2',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'tool_b', toolCallId: 'c-resolved', state: 'done' }],
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'c-resolved',
					input: { type: 'approval', toolName: 'tool_b', args: {} },
					resolvedAt: 1,
					resolvedValue: { approved: true },
				},
				status: 'success',
			},
		];

		const result = applyOpenSuspensions(chat, [
			{
				toolCallId: 'parent-tool-call-1',
				runId: 'parent-run-1',
				suspendPayload,
			},
		]);

		expect(result[0].toolCalls?.[0]).toMatchObject({
			input: delegateInput,
			suspendPayload,
			state: 'suspended',
			runId: 'parent-run-1',
		});
		expect(result[0].interactive).toMatchObject({
			toolName: APPROVAL_TOOL_NAME,
			input: suspendPayload,
			runId: 'parent-run-1',
		});
		expect(result[0].status).toBe('awaitingUser');
		expect(result[1].interactive?.runId).toBeUndefined();
	});

	it('retires unmatched unresolved interactive cards when no suspension is open', () => {
		const chat: ChatMessage[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'tool_a', toolCallId: 'c1', state: 'suspended' }],
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'c1',
					input: { type: 'approval', toolName: 'tool_a', args: {} },
				},
				status: 'awaitingUser',
			},
		];
		const result = applyOpenSuspensions(chat, []);
		expect(result).toBe(chat);
		expect(result[0].interactive).toBeUndefined();
		expect(result[0].toolCalls?.[0]).toMatchObject({ state: 'cancelled', canceled: true });
		expect(result[0].status).toBe('success');
	});

	it('retires unfinished non-interactive tools when no suspension is open', () => {
		const chat: ChatMessage[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'external_action', toolCallId: 'c1', state: 'running' }],
			},
		];

		applyOpenSuspensions(chat, []);

		expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'cancelled', canceled: true });
	});

	it('attaches the run id to an open non-interactive suspension', () => {
		const chat: ChatMessage[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'external_action', toolCallId: 'c1', state: 'running' }],
			},
		];

		applyOpenSuspensions(chat, [{ toolCallId: 'c1', runId: 'run-1' }]);

		expect(chat[0].toolCalls?.[0]).toMatchObject({ state: 'suspended', runId: 'run-1' });
	});

	it('ignores suspensions that do not match any interactive card', () => {
		const chat: ChatMessage[] = [
			{
				id: 'm1',
				role: 'assistant',
				content: '',
				interactive: {
					toolName: APPROVAL_TOOL_NAME,
					toolCallId: 'c1',
					input: { type: 'approval', toolName: 'tool_a', args: {} },
				},
			},
		];
		applyOpenSuspensions(chat, [{ toolCallId: 'unknown', runId: 'run-x' }]);
		expect(chat[0].interactive).toBeUndefined();
	});
});

describe('background task signals in history', () => {
	it('keeps a signal-only message and its stable execution ID', () => {
		const backgroundJobSignal = {
			tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
		} as const;
		const messages = convertDbMessages([
			{
				id: 'wake:assistant',
				executionId: 'wake',
				role: 'assistant',
				content: [],
				executionStatus: 'running',
				backgroundTaskSignal: { tasks: [...backgroundJobSignal.tasks] },
			},
		]);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({ executionId: 'wake', content: '', backgroundJobSignal });
		expect(buildDisplayGroups(messages)).toEqual([
			{
				id: 'wake:background-job-signal',
				kind: 'backgroundJobSignal',
				signal: backgroundJobSignal,
			},
		]);
	});
});
