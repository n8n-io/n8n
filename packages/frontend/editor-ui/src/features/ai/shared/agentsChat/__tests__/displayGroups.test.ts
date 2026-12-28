import { describe, expect, it } from 'vitest';

import { buildDisplayGroups, isGroupable } from '../displayGroups';
import { createStoppedMessage } from '../messageMappers';
import type { AgentsChatMessage } from '../types';

describe('shared agents chat display groups', () => {
	it('keeps the notice of a stopped turn in its own group, below the reasoning', () => {
		const groups = buildDisplayGroups([
			{
				id: 'a1',
				executionId: 'exec-1',
				role: 'assistant',
				content: '',
				thinkingSegments: [{ id: 'reasoning-1', content: 'Choose a tool.' }],
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'cancelled' }],
			},
			createStoppedMessage('exec-1'),
		]);

		expect(groups.map(({ kind, id }) => [kind, id])).toEqual([
			['toolRun', 'a1'],
			['message', 'exec-1:stopped'],
		]);
		expect(
			groups.map((group) => 'thinkingSegments' in group && group.thinkingSegments.length),
		).toEqual([1, 0]);
	});

	it('keeps the results entry unchanged when the assistant reply arrives', () => {
		const previous: AgentsChatMessage = {
			id: 'previous',
			role: 'assistant',
			content: '',
			toolCalls: [{ tool: 'search', toolCallId: 'search-1', state: 'done' }],
		};
		const wake: AgentsChatMessage = {
			id: 'wake:assistant',
			executionId: 'wake',
			role: 'assistant',
			content: '',
			backgroundJobSignal: {
				tasks: [{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed' }],
			},
		};
		const initial = buildDisplayGroups([previous, wake]);
		expect(initial.map(({ kind }) => kind)).toEqual(['toolRun', 'backgroundJobSignal']);
		const updated = buildDisplayGroups([previous, { ...wake, content: 'Done' }]);
		expect(updated.map(({ kind }) => kind)).toEqual(['toolRun', 'backgroundJobSignal', 'message']);
		expect(updated[1]).toEqual(initial[1]);
		const retry = buildDisplayGroups([
			wake,
			{ ...wake, id: 'retry:assistant', executionId: 'retry' },
		]);
		expect(retry.map(({ id }) => id)).toEqual([
			'wake:background-job-signal',
			'retry:background-job-signal',
		]);
	});

	it('keeps a model guardrail stop from a tool-only folded message on the group', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'start' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
				guardrailStopCode: 'guardrail.pii.pii_1',
			},
		];

		const groups = buildDisplayGroups(messages);

		expect(groups[1].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun') {
			expect(groups[1].guardrailStopCode).toBe('guardrail.pii.pii_1');
		}
	});

	it('keeps budget notices from a tool-only folded message on the group', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'start' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
				budgetNotices: [{ id: 'n1', code: 'budget.session' }],
			},
		];

		const groups = buildDisplayGroups(messages);

		expect(groups[1].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun') {
			expect(groups[1].finalMessage).toBeUndefined();
			expect(groups[1].budgetNotices).toEqual([{ id: 'n1', code: 'budget.session' }]);
		}
	});

	it('merges budget notices across folded messages and dedupes by code', () => {
		const messages: AgentsChatMessage[] = [
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
				budgetNotices: [{ id: 'n1', code: 'budget.alert' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'write', toolCallId: 'tc2', state: 'done' }],
				budgetNotices: [
					{ id: 'n2', code: 'budget.alert' },
					{ id: 'n3', code: 'budget.monthly' },
				],
			},
			{
				id: 'a3',
				role: 'assistant',
				content: 'final text',
				budgetNotices: [{ id: 'n4', code: 'budget.session' }],
			},
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(1);
		if (groups[0].kind === 'toolRun') {
			expect(groups[0].budgetNotices).toEqual([
				{ id: 'n1', code: 'budget.alert' },
				{ id: 'n3', code: 'budget.monthly' },
				{ id: 'n4', code: 'budget.session' },
			]);
		}
	});

	it('merges attachments across folded messages and dedupes by fileId', () => {
		const report = { fileName: 'report.csv', mimeType: 'text/csv', fileId: 'f1' };
		const chart = { fileName: 'chart.png', mimeType: 'image/png', fileId: 'f2' };
		const messages: AgentsChatMessage[] = [
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
				attachments: [report],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'write', toolCallId: 'tc2', state: 'done' }],
				attachments: [{ ...report }, chart],
			},
			{ id: 'a3', role: 'assistant', content: 'final text' },
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(1);
		expect(groups[0].kind).toBe('toolRun');
		if (groups[0].kind === 'toolRun') {
			expect(groups[0].attachments).toEqual([report, chart]);
		}
	});

	it('folds consecutive assistant tool-only messages into one tool run', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'start' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				toolCalls: [{ tool: 'write', toolCallId: 'tc2', state: 'running' }],
			},
			{ id: 'a3', role: 'assistant', content: 'finished' },
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(2);
		expect(groups[1].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun') {
			expect(groups[1].toolCalls.map((tc) => tc.toolCallId)).toEqual(['tc1', 'tc2']);
			expect(groups[1].finalMessage?.id).toBe('a3');
		}
	});

	it('clears awaiting input when a later folded message resolves the interactive', () => {
		const messages: AgentsChatMessage[] = [
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				status: 'awaitingUser',
				toolCalls: [{ tool: 'approval', toolCallId: 'tc1', state: 'suspended' }],
				interactive: {
					toolName: 'approval',
					toolCallId: 'tc1',
					input: { type: 'approval', toolName: 'publish', args: {} },
				},
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				status: 'success',
				toolCalls: [{ tool: 'approval', toolCallId: 'tc1', state: 'done' }],
				interactive: {
					toolName: 'approval',
					toolCallId: 'tc1',
					input: { type: 'approval', toolName: 'publish', args: {} },
					resolvedAt: 1,
					resolvedValue: { approved: true },
				},
			},
		];

		const [group] = buildDisplayGroups(messages);
		expect(group.kind).toBe('toolRun');
		if (group.kind !== 'toolRun') return;
		expect(group.awaitingInput).toBe(false);
		expect(group.interactives[0].resolvedAt).toBe(1);
	});

	it('keeps reasoning segments in order when folding a tool run', () => {
		const messages: AgentsChatMessage[] = [
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				thinkingSegments: [{ id: 'r1', content: 'Plan the search.', startTime: 1, endTime: 2 }],
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				thinkingSegments: [{ id: 'r2', content: 'Review the result.', startTime: 3, endTime: 4 }],
				toolCalls: [{ tool: 'write', toolCallId: 'tc2', state: 'done' }],
			},
		];

		const [group] = buildDisplayGroups(messages);
		expect(group.kind).toBe('toolRun');
		if (group.kind !== 'toolRun') return;
		expect(group.thinkingSegments.map((segment) => segment.id)).toEqual(['r1', 'r2']);
	});

	it('keeps executionId on folded toolRun groups', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'start', executionId: 'exec-1' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				executionId: 'exec-1',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				executionId: 'exec-1',
				toolCalls: [{ tool: 'write', toolCallId: 'tc2', state: 'error' }],
			},
			{ id: 'a3', role: 'assistant', content: 'finished', executionId: 'exec-1' },
		];

		const groups = buildDisplayGroups(messages);
		expect(groups[1].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun') {
			expect(groups[1].executionId).toBe('exec-1');
		}
	});

	it('does not fold tool-only assistants with different executionIds (HITL resume history)', () => {
		// Suspended turn has no user message on the resume execution, so history
		// is user → tool-only assistant (exec-1) → tool-only + final (exec-2).
		// Folding those would keep exec-1 via ??= while the error lives on exec-2.
		const messages: AgentsChatMessage[] = [
			{ id: 'exec-1:user', role: 'user', content: 'do it', executionId: 'exec-1' },
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: '',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r1', content: 'Plan the first execution.' }],
				toolCalls: [
					{ tool: 'search', toolCallId: 'tc1', state: 'done' },
					{ tool: 'approval', toolCallId: 'tc-hitl', state: 'done' },
				],
			},
			{
				id: 'exec-2:assistant',
				role: 'assistant',
				content: '',
				executionId: 'exec-2',
				thinkingSegments: [{ id: 'r2', content: 'Plan the resumed execution.' }],
				toolCalls: [{ tool: 'write_file', toolCallId: 'tc2', state: 'error' }],
			},
			{
				id: 'exec-2:final',
				role: 'assistant',
				content: 'failed to write',
				executionId: 'exec-2',
				thinkingSegments: [{ id: 'r3', content: 'Explain the failure.' }],
			},
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(3);
		expect(groups[0].kind).toBe('message');
		expect(groups[1].kind).toBe('toolRun');
		expect(groups[2].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun' && groups[2].kind === 'toolRun') {
			expect(groups[1].executionId).toBe('exec-1');
			expect(groups[1].toolCalls.map((tc) => tc.toolCallId)).toEqual(['tc1', 'tc-hitl']);
			expect(groups[1].thinkingSegments.map((segment) => segment.id)).toEqual(['r1']);
			expect(groups[1].finalMessage).toBeUndefined();
			expect(groups[2].executionId).toBe('exec-2');
			expect(groups[2].toolCalls.map((tc) => tc.toolCallId)).toEqual(['tc2']);
			expect(groups[2].thinkingSegments.map((segment) => segment.id)).toEqual(['r2', 'r3']);
			expect(groups[2].finalMessage?.id).toBe('exec-2:final');
		}
	});

	it('still folds when earlier messages lack executionId (live stream before done)', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'do it' },
			{
				id: 'a1',
				role: 'assistant',
				content: '',
				toolCalls: [
					{ tool: 'search', toolCallId: 'tc1', state: 'done' },
					{ tool: 'approval', toolCallId: 'tc-hitl', state: 'done' },
				],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				executionId: 'exec-2',
				toolCalls: [{ tool: 'write_file', toolCallId: 'tc2', state: 'error' }],
			},
			{ id: 'a3', role: 'assistant', content: 'failed', executionId: 'exec-2' },
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(2);
		expect(groups[1].kind).toBe('toolRun');
		if (groups[1].kind === 'toolRun') {
			expect(groups[1].executionId).toBe('exec-2');
			expect(groups[1].toolCalls.map((tc) => tc.toolCallId)).toEqual(['tc1', 'tc-hitl', 'tc2']);
			expect(groups[1].finalMessage?.id).toBe('a3');
		}
	});

	it('moves reasoning from later tool steps to the first assistant group', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'research this', executionId: 'exec-1' },
			{
				id: 'a1',
				role: 'assistant',
				content: 'I will search first.',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r1', content: 'Choose the search query.' }],
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r2', content: 'Review the result.' }],
				toolCalls: [{ tool: 'fetch', toolCallId: 'tc2', state: 'done' }],
			},
			{
				id: 'a3',
				role: 'assistant',
				content: 'Here is the answer.',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r3', content: 'Compose the answer.' }],
			},
		];

		const groups = buildDisplayGroups(messages);

		expect(groups).toHaveLength(3);
		expect(groups[1].kind).toBe('message');
		expect(groups[2].kind).toBe('toolRun');
		if (groups[1].kind !== 'message' || groups[2].kind !== 'toolRun') return;
		expect(groups[1].thinkingSegments.map((segment) => segment.id)).toEqual(['r1', 'r2', 'r3']);
		expect(groups[2].thinkingSegments).toEqual([]);
	});

	it('with ordered runs, folds every step of a run into one group in order', () => {
		const messages: AgentsChatMessage[] = [
			{ id: 'u1', role: 'user', content: 'research this', executionId: 'exec-1' },
			{
				id: 'a1',
				role: 'assistant',
				content: 'I will search first.',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r1', content: 'Choose the search query.' }],
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			},
			{
				id: 'a2',
				role: 'assistant',
				content: '',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r2', content: 'Review the result.' }],
				toolCalls: [{ tool: 'fetch', toolCallId: 'tc2', state: 'done' }],
			},
			{
				id: 'a3',
				role: 'assistant',
				content: 'Here is the answer.',
				executionId: 'exec-1',
				thinkingSegments: [{ id: 'r3', content: 'Compose the answer.' }],
			},
		];

		const groups = buildDisplayGroups(messages, { orderedRuns: true });

		expect(groups).toHaveLength(2);
		const [, run] = groups;
		if (run.kind !== 'toolRun') throw new Error('expected a tool run');
		expect(run.messages.map(({ id }) => id)).toEqual(['a1', 'a2', 'a3']);
		expect(run.finalMessage?.id).toBe('a3');
		expect(run.thinkingSegments.map(({ id }) => id)).toEqual(['r1', 'r2', 'r3']);
		expect(run.runTail).toBeUndefined();
	});

	it('with ordered runs, keeps the notice of a failed run in its own bubble', () => {
		const groups = buildDisplayGroups(
			[
				{
					id: 'a1',
					role: 'assistant',
					content: '',
					toolCalls: [{ tool: 'lookup', toolCallId: 'tc1', state: 'done' }],
				},
				{ id: 'err', role: 'assistant', content: 'Provider error', errorNotice: true },
			],
			{ orderedRuns: true },
		);

		expect(groups.map(({ id }) => id)).toEqual(['a1', 'err']);
	});

	it('opens an ordered run with a step that has text and tools', () => {
		const first: AgentsChatMessage = {
			id: 'a1',
			role: 'assistant',
			content: 'I will search.',
			executionId: 'exec-1',
			status: 'streaming',
			toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'running' }],
		};
		const [live] = buildDisplayGroups([first], { orderedRuns: true });
		expect(live).toMatchObject({
			kind: 'toolRun',
			id: 'a1',
			executionId: 'exec-1',
			active: true,
			toolCalls: [{ toolCallId: 'tc1' }],
			finalMessage: { id: 'a1' },
		});

		const messages: AgentsChatMessage[] = [
			{ ...first, status: 'success' },
			{ id: 'a2', role: 'assistant', content: 'Here is the answer.', executionId: 'exec-1' },
		];
		const ordered = buildDisplayGroups(messages, { orderedRuns: true });
		expect(ordered).toMatchObject([
			{
				kind: 'toolRun',
				id: 'a1',
				messages: [{ id: 'a1' }, { id: 'a2' }],
				finalMessage: { id: 'a2' },
			},
		]);
		expect(buildDisplayGroups(messages).map(({ kind }) => kind)).toEqual(['message', 'message']);
	});

	it('does not group assistant messages with visible text as tool-only messages', () => {
		expect(
			isGroupable({
				id: 'a1',
				role: 'assistant',
				content: 'Visible answer',
				toolCalls: [{ tool: 'search', toolCallId: 'tc1', state: 'done' }],
			}),
		).toBe(false);
	});
});
