import { describe, it, expect } from 'vitest';
import type { AgentBackgroundJobDto } from '@n8n/api-types';
import {
	builtinToolLabelKey,
	timelineItemKey,
	itemFilterKey,
	sessionBounds,
	formatDuration,
	flattenExecutionsToTimelineItems,
	itemStatusFilterKey,
	hitlRequestLabelKey,
	matchesSearch,
	isErroredToolCallTimelineItem,
	isErroredTimelineItem,
	timelineItemGuardrailStop,
	timelineItemStatus,
	matchesTimelineFilters,
	timelineItemErrorMessage,
	executionErrorLabel,
	executionErrorMessage,
	threadTokenBreakdownOf,
	sessionAlertsOf,
} from '../session-timeline.utils';
import type { TimelineItem } from '../session-timeline.types';

function item(partial: Partial<TimelineItem>): TimelineItem {
	return {
		kind: 'agent',
		executionId: 'e1',
		timestamp: 0,
		...partial,
	};
}

describe('itemFilterKey', () => {
	it('returns the literal kind for every event', () => {
		expect(itemFilterKey(item({ kind: 'user' }))).toBe('user');
		expect(itemFilterKey(item({ kind: 'agent' }))).toBe('agent');
		expect(itemFilterKey(item({ kind: 'suspension' }))).toBe('suspension');
	});

	it('returns "workflow" for workflow events', () => {
		expect(itemFilterKey(item({ kind: 'workflow', toolName: 'run-wf' }))).toBe('workflow');
	});

	it('groups all generic tool events under a single "tool" key', () => {
		expect(itemFilterKey(item({ kind: 'tool', toolName: 'http' }))).toBe('tool');
		expect(itemFilterKey(item({ kind: 'tool', toolName: 'search' }))).toBe('tool');
		expect(itemFilterKey(item({ kind: 'tool' }))).toBe('tool');
	});
});

describe('timeline status filters', () => {
	const approved = item({ kind: 'hitl-response', hitlResponseStatus: 'approved' });
	const declined = item({ kind: 'hitl-response', hitlResponseStatus: 'declined' });
	const errored = item({ kind: 'tool', toolOutcome: 'error' });
	const executionError = item({ kind: 'execution-error', executionStatus: 'error' });
	const handledWorkflowError = item({
		kind: 'workflow',
		toolOutcome: 'success',
		toolOutput: { executionId: 'exec-1', status: 'error' },
	});

	it('derives only the statuses exposed by the filter menu', () => {
		expect(itemStatusFilterKey(approved)).toBe('approved');
		expect(itemStatusFilterKey(declined)).toBe('declined');
		expect(itemStatusFilterKey(errored)).toBe('error');
		expect(itemStatusFilterKey(handledWorkflowError)).toBe('error');
		expect(itemStatusFilterKey(executionError)).toBe('error');
		expect(
			itemStatusFilterKey(item({ kind: 'hitl-response', hitlResponseStatus: 'responded' })),
		).toBeUndefined();
		expect(itemStatusFilterKey(item({ kind: 'tool', toolOutcome: 'success' }))).toBeUndefined();
	});

	it('matches items by either event kind or status', () => {
		expect(matchesTimelineFilters(approved, new Set(['approved']))).toBe(true);
		expect(matchesTimelineFilters(approved, new Set(['hitl-response']))).toBe(true);
		expect(matchesTimelineFilters(approved, new Set(['declined']))).toBe(false);
		expect(matchesTimelineFilters(errored, new Set(['error']))).toBe(true);
		expect(matchesTimelineFilters(errored, new Set(['tool']))).toBe(true);
		expect(matchesTimelineFilters(handledWorkflowError, new Set(['error']))).toBe(true);
		expect(matchesTimelineFilters(executionError, new Set(['error']))).toBe(true);
	});
});

describe('tool guardrail stops', () => {
	const stopText = 'Tool call stopped by guardrail: guardrail.keywords.block-secrets';
	const stringStop = item({
		kind: 'tool',
		toolOutcome: 'error',
		toolOutput: `GuardrailStopError: ${stopText}`,
	});
	const objectStop = item({
		kind: 'workflow',
		toolOutcome: 'error',
		toolOutput: { error: stopText },
	});

	it.each([
		['string output', stringStop],
		['object output', objectStop],
	])('treats a guardrail stop as expected behavior for %s', (_name, stop) => {
		expect(timelineItemGuardrailStop(stop)).toEqual({ kind: 'keywords', stage: 'before' });
		expect(isErroredToolCallTimelineItem(stop)).toBe(false);
		expect(isErroredTimelineItem(stop)).toBe(false);
		expect(itemStatusFilterKey(stop)).toBe('guardrail');
		expect(timelineItemStatus(stop)).toMatchObject({ kind: 'tool-guardrail', theme: 'info' });
		expect(matchesTimelineFilters(stop, new Set(['guardrail']))).toBe(true);
		expect(matchesTimelineFilters(stop, new Set(['error']))).toBe(false);
		expect(matchesSearch(stop, 'guardrail', (key) => key)).toBe(true);
	});

	it('marks the result stage', () => {
		expect(
			timelineItemGuardrailStop(
				item({
					kind: 'tool',
					toolOutcome: 'error',
					toolOutput: 'Tool result blocked by guardrail: guardrail.pii.mask',
				}),
			),
		).toEqual({ kind: 'pii', stage: 'after' });
	});

	it('keeps other tool errors as errors', () => {
		const other = item({ kind: 'tool', toolOutcome: 'error', toolOutput: 'boom' });
		expect(timelineItemGuardrailStop(other)).toBeUndefined();
		expect(isErroredToolCallTimelineItem(other)).toBe(true);
		expect(itemStatusFilterKey(other)).toBe('error');
	});

	it('ignores a stop text on a successful call', () => {
		const success = item({ kind: 'tool', toolOutcome: 'success', toolOutput: stopText });
		expect(timelineItemGuardrailStop(success)).toBeUndefined();
	});
});

describe('sessionBounds', () => {
	it('returns min timestamp and max endTimestamp (or timestamp) across items', () => {
		const items = [
			item({ timestamp: 100 }),
			item({ timestamp: 500, endTimestamp: 800 }),
			item({ timestamp: 300 }),
		];
		expect(sessionBounds(items)).toEqual({ start: 100, end: 800 });
	});

	it('returns { start: 0, end: 1 } for empty input', () => {
		expect(sessionBounds([])).toEqual({ start: 0, end: 1 });
	});

	it('enforces a minimum span of 1ms for single-item sessions', () => {
		expect(sessionBounds([item({ timestamp: 500 })])).toEqual({ start: 500, end: 501 });
	});
});

describe('matchesSearch', () => {
	const labelForKey = (key: string) => key;

	it('matches tool call input and output values', () => {
		const toolItem = item({
			kind: 'tool',
			toolName: 'fetch_urlscan_results',
			toolInput: {
				url: 'https://urlscan.io/api/v1/search/?q=domain%3Aapp.n8n.cloud',
			},
			toolOutput: {
				domain: 'monicasue.app.n8n.cloud',
				stats: { uniqIPs: 1 },
			},
		});

		expect(matchesSearch(toolItem, 'monicasue', labelForKey)).toBe(true);
		expect(matchesSearch(toolItem, 'uniqIPs', labelForKey)).toBe(true);
	});
});

describe('formatDuration', () => {
	it('returns empty string for zero or negative input', () => {
		expect(formatDuration(0)).toBe('');
		expect(formatDuration(-100)).toBe('');
	});
	it('formats sub-second durations as ms', () => {
		expect(formatDuration(450)).toBe('450ms');
	});
	it('formats sub-minute durations with one decimal of seconds', () => {
		expect(formatDuration(1500)).toBe('1.5s');
		expect(formatDuration(3400)).toBe('3.4s');
	});
	it('formats sub-hour durations as minutes and seconds', () => {
		expect(formatDuration(60_000)).toBe('1m');
		expect(formatDuration(90_000)).toBe('1m 30s');
		expect(formatDuration(15 * 60_000 + 5_000)).toBe('15m 5s');
	});
	it('formats multi-hour durations as hours and minutes', () => {
		expect(formatDuration(60 * 60_000)).toBe('1h');
		expect(formatDuration(2 * 60 * 60_000 + 30 * 60_000)).toBe('2h 30m');
	});
});

describe('builtinToolLabelKey', () => {
	it('uses the chat display key for native and fallback web search tools', () => {
		expect(builtinToolLabelKey('web_search')).toBe('agents.chat.toolNames.webSearch');
		expect(builtinToolLabelKey('anthropic.web_search_20250305')).toBe(
			'agents.chat.toolNames.webSearch',
		);
		expect(builtinToolLabelKey('openai.web_search')).toBe('agents.chat.toolNames.webSearch');
	});

	it('does not label unrelated tools as web search', () => {
		expect(builtinToolLabelKey('custom_web_search')).toBeNull();
	});

	it('labels memory flags only after the enqueue succeeded', () => {
		expect(builtinToolLabelKey('flag_memory', { status: 'noted' })).toBe(
			'agents.chat.toolNames.flagMemory',
		);
		expect(builtinToolLabelKey('flag_memory', { status: 'error' })).toBeNull();
	});
});

import type {
	AgentExecution,
	AgentExecutionTimelineEvent,
} from '../composables/useAgentThreadsApi';

function exec(overrides: Partial<AgentExecution> = {}): AgentExecution {
	return {
		id: 'e-1',
		threadId: 't-1',
		agentId: 'a-1',
		status: 'success',
		createdAt: '2026-04-24T10:00:00Z',
		startedAt: '2026-04-24T10:00:00Z',
		stoppedAt: null,
		duration: 0,
		userMessage: null,
		author: null,
		attachments: null,
		model: null,
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		cost: null,
		timeline: null,
		error: null,
		failureSummary: null,
		hitlStatus: null,
		source: null,
		finishReason: null,
		guardrailCode: null,
		...overrides,
	};
}

function withTimeline(
	events: AgentExecutionTimelineEvent[],
	overrides: Partial<AgentExecution> = {},
): AgentExecution {
	return exec({ timeline: events, ...overrides });
}

function toolCallEvent(overrides: Record<string, unknown> = {}): AgentExecutionTimelineEvent {
	return {
		type: 'tool-call',
		kind: 'tool',
		name: 'protected_action',
		toolCallId: 'tc-1',
		startTime: 100,
		endTime: 0,
		success: false,
		...overrides,
	};
}

describe('turn usage', () => {
	const usage = {
		model: 'claude-sonnet-4-5',
		promptTokens: 1000,
		cacheReadTokens: 750,
		cacheWriteTokens: 200,
		completionTokens: 50,
		totalTokens: 1050,
		cost: 0.01,
		stoppedAt: '2026-04-24T10:00:09Z',
	};

	it('puts the usage of a turn on its last agent message only', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					{ type: 'text', timestamp: 100, content: 'Working on it' },
					toolCallEvent({ endTime: 200, success: true }),
					{ type: 'text', timestamp: 300, content: 'Done' },
				],
				{ userMessage: 'Build it', ...usage },
			),
		]);

		const withUsage = items.filter((item) => item.turnUsage);
		expect(withUsage).toHaveLength(1);
		expect(withUsage[0].content).toBe('Done');
		expect(withUsage[0].turnUsage).toEqual({
			inputTokens: 1000,
			cacheReadTokens: 750,
			cacheWriteTokens: 200,
			outputTokens: 50,
			totalTokens: 1050,
			cost: 0.01,
			startedAt: new Date('2026-04-24T10:00:00Z').getTime(),
			stoppedAt: new Date('2026-04-24T10:00:09Z').getTime(),
		});
	});

	it('keeps each turn on its own message', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'text', timestamp: 100, content: 'First' }], {
				id: 'e-1',
				...usage,
			}),
			withTimeline([{ type: 'text', timestamp: 500, content: 'Second' }], {
				id: 'e-2',
				...usage,
				totalTokens: 20,
			}),
		]);

		expect(items.map((item) => item.turnUsage?.totalTokens)).toEqual([1050, 20]);
	});

	it('adds no usage to a turn without tokens or without an agent message', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'text', timestamp: 100, content: 'No usage' }], { id: 'e-1' }),
			withTimeline([toolCallEvent({ endTime: 200, success: true })], { id: 'e-2', ...usage }),
		]);

		expect(items.some((item) => item.turnUsage)).toBe(false);
	});

	it('sums the turns of a thread, also turns without an agent message', () => {
		const breakdown = threadTokenBreakdownOf([
			withTimeline([{ type: 'text', timestamp: 100, content: 'First' }], { id: 'e-1', ...usage }),
			withTimeline([toolCallEvent({ endTime: 200, success: true })], { id: 'e-2', ...usage }),
			withTimeline([{ type: 'text', timestamp: 300, content: 'No usage' }], { id: 'e-3' }),
		]);

		expect(breakdown).toEqual({
			inputTokens: 2000,
			cacheReadTokens: 1500,
			cacheWriteTokens: 400,
			outputTokens: 100,
			totalTokens: 2100,
			turns: 2,
		});
	});

	it('has no cache counts when no turn reported cache data', () => {
		const breakdown = threadTokenBreakdownOf([
			withTimeline([], {
				...usage,
				cacheReadTokens: null,
				cacheWriteTokens: null,
			}),
		]);

		expect(breakdown.cacheReadTokens).toBeNull();
		expect(breakdown.cacheWriteTokens).toBeNull();
	});

	it('has no cache counts when one turn reported no cache data', () => {
		const breakdown = threadTokenBreakdownOf([
			withTimeline([], { id: 'e-1', ...usage }),
			withTimeline([], {
				id: 'e-2',
				...usage,
				cacheReadTokens: null,
				cacheWriteTokens: null,
			}),
		]);

		expect(breakdown).toMatchObject({
			inputTokens: 2000,
			cacheReadTokens: null,
			cacheWriteTokens: null,
			turns: 2,
		});
	});
});

describe('timeline identity', () => {
	it('distinguishes events with the same kind and timestamp across refreshes', () => {
		const execution = withTimeline([
			{ type: 'text', timestamp: 100, content: 'First' },
			{ type: 'text', timestamp: 100, content: 'Second' },
		]);
		const keys = flattenExecutionsToTimelineItems([execution]).map(timelineItemKey);
		expect(new Set(keys).size).toBe(2);
		expect(flattenExecutionsToTimelineItems([execution]).map(timelineItemKey)).toEqual(keys);
	});
});

describe('session timeline reasoning', () => {
	it('keeps reasoning with the next response across tool calls', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{ type: 'reasoning', content: 'Check the source.', timestamp: 10, endTime: 20 },
				toolCallEvent(),
				{ type: 'reasoning', content: 'Use the result.', timestamp: 200, endTime: 220 },
				{ type: 'text', content: 'The answer.', timestamp: 230, endTime: 250 },
			]),
		]);
		expect(items.map(({ kind }) => kind)).toEqual(['tool', 'agent']);
		expect(items[1]).toMatchObject({
			content: 'The answer.',
			timestamp: 230,
			endTimestamp: 250,
			thinkingSegments: [
				{ content: 'Check the source.', startTime: 10, endTime: 20 },
				{ content: 'Use the result.', startTime: 200, endTime: 220 },
			],
		});
	});

	it('keeps separate reasoning for each response and skips empty traces', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{ type: 'reasoning', content: 'First thought.', timestamp: 10 },
				{ type: 'text', content: 'First response.', timestamp: 20 },
				{ type: 'reasoning', content: '  ', timestamp: 25 },
				{ type: 'reasoning', content: 'Second thought.', timestamp: 30 },
				{ type: 'text', content: 'Second response.', timestamp: 40 },
				{ type: 'text', content: 'No reasoning.', timestamp: 50 },
			]),
		]);
		expect(items[0].thinkingSegments?.map(({ content }) => content)).toEqual(['First thought.']);
		expect(items[1].thinkingSegments?.map(({ content }) => content)).toEqual(['Second thought.']);
		expect(items[2].thinkingSegments).toBeUndefined();
	});

	it('keeps partial reasoning when a run fails before producing text', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'reasoning', content: 'Partial thought.', timestamp: 10 }], {
				status: 'error',
				error: 'Run failed',
			}),
		]);
		expect(items[0]).toMatchObject({
			kind: 'agent',
			content: '',
			timestamp: 10,
			thinkingSegments: [{ content: 'Partial thought.', startTime: 10 }],
		});
		expect(items[1].kind).toBe('execution-error');
	});

	it('keeps reasoning-only messages in order before tool calls', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{ type: 'reasoning', content: 'Check the source.', timestamp: 10, endTime: 20 },
				toolCallEvent(),
			]),
		]);
		expect(items.map(({ kind, timestamp }) => ({ kind, timestamp }))).toEqual([
			{ kind: 'agent', timestamp: 10 },
			{ kind: 'tool', timestamp: 100 },
		]);
	});

	it('keeps reasoning within its execution and steering segment', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{ type: 'reasoning', content: 'Before steering.', timestamp: 10 },
				{ type: 'input', messageId: 'steer', timestamp: 20 },
				{ type: 'reasoning', content: 'After steering.', timestamp: 30 },
			]),
			withTimeline([{ type: 'text', content: 'Next execution.', timestamp: 40 }], { id: 'e-2' }),
		]);
		expect(items.map(({ thinkingSegments }) => thinkingSegments?.[0].content)).toEqual([
			'Before steering.',
			'After steering.',
			undefined,
		]);
	});
});

function suspensionEvent(overrides: Record<string, unknown> = {}): AgentExecutionTimelineEvent {
	return {
		type: 'suspension',
		toolName: 'protected_action',
		toolCallId: 'tc-1',
		timestamp: 110,
		...overrides,
	};
}

function hitlResponseEvent(overrides: Record<string, unknown> = {}): AgentExecutionTimelineEvent {
	return { type: 'hitl-response', toolCallId: 'tc-1', timestamp: 190, ...overrides };
}

describe('timeline activity status', () => {
	it.each(['tool', 'skill', 'node', 'workflow'] as const)(
		'updates a running %s call when its result arrives',
		(kind) => {
			const call = toolCallEvent({ kind });
			const running = flattenExecutionsToTimelineItems([
				withTimeline([call], { status: 'running' }),
			]);
			const completed = flattenExecutionsToTimelineItems([
				withTimeline([{ ...call, endTime: 200, success: true }], { status: 'running' }),
			]);
			expect(running[0]).toMatchObject({ activityStatus: 'running', endTimestamp: undefined });
			expect(completed[0]).toMatchObject({
				activityStatus: 'completed',
				endTimestamp: 200,
				toolOutput: undefined,
			});
		},
	);

	it('marks a finished call with an error as failed', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([toolCallEvent({ endTime: 200, success: false })]),
		]);
		expect(items[0].activityStatus).toBe('failed');
	});

	it.each(['success', 'error', 'cancelled', 'interrupted'] as const)(
		'marks an unfinished call as interrupted when the execution is %s',
		(status) => {
			const items = flattenExecutionsToTimelineItems([withTimeline([toolCallEvent()], { status })]);
			expect(items[0].activityStatus).toBe('interrupted');
		},
	);

	it('marks a suspended call as waiting', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([toolCallEvent(), suspensionEvent()], { hitlStatus: 'suspended' }),
		]);
		expect(items[0].activityStatus).toBe('waiting');
	});

	it('updates a waiting call after resume', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([toolCallEvent(), suspensionEvent()], { hitlStatus: 'suspended' }),
			withTimeline([toolCallEvent({ endTime: 300, success: true })], {
				id: 'e-2',
				hitlStatus: 'resumed',
			}),
		]);
		expect(items[0]).toMatchObject({ activityStatus: 'completed', endTimestamp: 300 });
	});

	it('keeps completed calls complete when a later call is interrupted', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({ endTime: 200, success: true }),
					toolCallEvent({ toolCallId: 'tc-2', startTime: 210 }),
				],
				{ status: 'interrupted' },
			),
		]);
		expect(items[0].activityStatus).toBe('completed');
		expect(items[1].activityStatus).toBe('interrupted');
	});
});

describe('flattenExecutionsToTimelineItems', () => {
	const attachment = { id: 'att-1', fileName: 'photo.png', mimeType: 'image/png', sizeBytes: 33 };

	it.each([
		['structured output', { name: 'Structured skill' }, {}, 'Structured skill'],
		['text output', { value: [{ text: '[Skill: "Text skill"]\nInstructions' }] }, {}, 'Text skill'],
		['input name', undefined, { name: 'Input skill' }, 'Input skill'],
		['input skill ID', undefined, { skillId: 'skill-123' }, 'skill-123'],
		[
			'malformed text output',
			{ value: [{ text: '[Skill: "Malformed skill]\nInstructions' }] },
			{},
			'Malformed skill',
		],
	] as const)('maps a skill call using its %s', (_source, output, input, expectedName) => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent({
					name: 'load_skill',
					input,
					output,
					endTime: 200,
					success: true,
				}),
			]),
		]);

		expect(items[0]).toMatchObject({
			kind: 'skill',
			skillName: expectedName,
			toolName: 'load_skill',
			toolOutcome: 'success',
		});
	});

	it('maps an explicitly typed skill call', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent({ kind: 'skill', name: 'custom_skill', input: { name: 'Triage' } }),
			]),
		]);

		expect(items[0]).toMatchObject({ kind: 'skill', skillName: 'Triage' });
	});

	it('maps a tool catalog call_tool call as the tool it runs', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent({
					name: 'call_tool',
					input: { tool: 'list_workflows', arguments: { limit: 5 } },
					endTime: 200,
					success: true,
				}),
			]),
		]);

		expect(items[0]).toMatchObject({
			kind: 'tool',
			toolName: 'list_workflows',
			toolInput: { limit: 5 },
		});
	});

	it('maps a suspended tool catalog call_tool call as the tool it runs', () => {
		const catalogCall = {
			name: 'call_tool',
			input: { tool: 'delete_workflow', arguments: { id: 'wf-1' } },
		};
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent(catalogCall),
				suspensionEvent({ toolName: 'call_tool', input: catalogCall.input }),
				hitlResponseEvent({ response: { approved: true } }),
			]),
		]);

		expect(items.map(({ kind, toolName }) => ({ kind, toolName }))).toEqual([
			{ kind: 'tool', toolName: 'delete_workflow' },
			{ kind: 'suspension', toolName: 'delete_workflow' },
			{ kind: 'hitl-response', toolName: 'delete_workflow' },
		]);
		expect(items[1].hitlRequest).toEqual({ id: 'wf-1' });
	});

	it.each([
		['recall_memory', true, 200, { kind: 'memory', memoryAction: 'recall' }],
		['flag_memory', true, 200, { kind: 'memory', memoryAction: 'flag' }],
		['flag_memory', false, 200, { kind: 'tool', memoryAction: undefined }],
		['recall_memory', true, 0, { kind: 'tool', memoryAction: undefined }],
	] as const)(
		'maps a %s call with success %s and endTime %s',
		(name, success, endTime, expected) => {
			const items = flattenExecutionsToTimelineItems([
				withTimeline([toolCallEvent({ name, success, endTime })]),
			]);

			expect(items[0]).toMatchObject(expected);
		},
	);

	it('carries attachments on the user item', () => {
		const items = flattenExecutionsToTimelineItems([
			exec({ userMessage: 'look at this', attachments: [attachment] }),
		]);

		expect(items).toHaveLength(1);
		expect(items[0].kind).toBe('user');
		expect(items[0].content).toBe('look at this');
		expect(items[0].attachments).toEqual([attachment]);
	});

	it('emits a user item for attachment-only turns without text', () => {
		const items = flattenExecutionsToTimelineItems([exec({ attachments: [attachment] })]);

		expect(items).toHaveLength(1);
		expect(items[0].kind).toBe('user');
		expect(items[0].content).toBe('');
		expect(items[0].attachments).toEqual([attachment]);
	});

	it('emits no user item when there is neither text nor attachments', () => {
		const items = flattenExecutionsToTimelineItems([exec()]);
		expect(items).toHaveLength(0);
	});

	it.each([
		['error', 'Model failed'],
		['interrupted', 'Agent execution was interrupted'],
	] as const)('adds a selectable synthetic item for an %s execution', (status, error) => {
		const items = flattenExecutionsToTimelineItems([
			exec({
				status,
				error,
				stoppedAt: '2026-04-24T10:00:05Z',
			}),
		]);

		expect(items).toEqual([
			{
				kind: 'execution-error',
				id: 'e-1:execution-error:1777024805000:0',
				executionId: 'e-1',
				executionStatus: status,
				content: error,
				timestamp: Date.parse('2026-04-24T10:00:05Z'),
			},
		]);
	});

	it('adds a stop item at the guardrail event', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'guardrail', code: 'budget.session', timestamp: 500 }], {
				finishReason: 'guardrail',
				guardrailCode: 'budget.session',
			}),
		]);

		expect(items).toEqual([
			{
				kind: 'execution-error',
				id: 'e-1:execution-error:500:0',
				executionId: 'e-1',
				guardrailCode: 'budget.session',
				timestamp: 500,
			},
		]);
	});

	it.each(['success', 'cancelled'] as const)(
		'does not add a synthetic item for a %s execution',
		(status) => {
			expect(flattenExecutionsToTimelineItems([exec({ status })])).toEqual([]);
		},
	);

	it.each([
		['useSavedLogin', 'approved'],
		['withoutSavedLogin', 'approved'],
		['deny', 'declined'],
	])('labels the saved-login decision %s as %s', (decision, status) => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				suspensionEvent({
					toolName: 'browser_start_session',
					suspendPayload: { type: 'approval', toolName: 'browser_start_session' },
				}),
				hitlResponseEvent({ response: { decision } }),
			]),
		]);

		expect(items.find((item) => item.kind === 'hitl-response')).toMatchObject({
			hitlResponseStatus: status,
			hitlResponse: { decision },
		});
	});

	it('maps a generic HITL flow to tool call, request, and user response items', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({
						name: 'chat_action',
						input: { action: 'respond' },
					}),
					suspensionEvent({ toolName: 'chat_action' }),
				],
				{ id: 'e-suspended', hitlStatus: 'suspended' },
			),
			withTimeline(
				[
					hitlResponseEvent({
						response: { approved: false },
					}),
					toolCallEvent({
						name: 'chat_action',
						output: { actionRecorded: true },
						startTime: 200,
						endTime: 200,
						success: true,
					}),
				],
				{ id: 'e-resumed', hitlStatus: 'resumed' },
			),
		]);

		expect(items.map((item) => item.kind)).toEqual(['tool', 'suspension', 'hitl-response']);
		expect(items[0]).toMatchObject({
			toolInput: { action: 'respond' },
			toolOutput: { actionRecorded: true },
			toolOutcome: 'success',
		});
		expect(items[1]).toMatchObject({
			hitlRequestType: 'interaction',
			hitlRequest: { action: 'respond' },
		});
		expect(items[2]).toMatchObject({
			hitlResponseStatus: 'responded',
			hitlResponse: { approved: false },
		});
	});

	it.each(['tool', 'node', 'workflow'] as const)(
		'maps a legacy declined %s call to a normal tool, approval request, and declined response',
		(kind) => {
			const items = flattenExecutionsToTimelineItems([
				withTimeline(
					[
						toolCallEvent({
							kind,
							toolCallId: 'tc-declined',
							input: { recordId: '1' },
						}),
						suspensionEvent({
							toolCallId: 'tc-declined',
						}),
					],
					{ id: 'e-suspended', hitlStatus: 'suspended' },
				),
				withTimeline(
					[
						toolCallEvent({
							kind,
							toolCallId: 'tc-declined',
							output: {
								declined: true,
								message: 'Tool "protected_action" was not approved',
							},
							startTime: 200,
							endTime: 200,
							success: true,
						}),
					],
					{ id: 'e-resumed', hitlStatus: 'resumed' },
				),
			]);

			expect(items.map((item) => item.kind)).toEqual([kind, 'suspension', 'hitl-response']);
			expect(items[0]).toMatchObject({
				toolInput: { recordId: '1' },
				toolOutput: undefined,
				toolOutcome: undefined,
			});
			expect(items[1]).toMatchObject({
				hitlRequestType: 'approval',
				hitlRequest: {
					type: 'approval',
					toolName: 'protected_action',
					args: { recordId: '1' },
				},
			});
			expect(items[2]).toMatchObject({
				kind: 'hitl-response',
				hitlResponseStatus: 'declined',
				hitlResponse: {
					declined: true,
					message: 'Tool "protected_action" was not approved',
				},
			});
		},
	);

	// A workflow tool parked on a Wait node is not asking for anything: nobody has
	// to respond, so it must not read as an approval or a user-input request.
	it('classifies a Wait-node suspension as a wait', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({ kind: 'workflow', toolCallId: 'tc-wait' }),
					suspensionEvent({
						toolCallId: 'tc-wait',
						suspendPayload: {
							type: 'workflow_wait',
							title: 'Waiting on "Approval workflow"',
							components: [{ type: 'section', text: 'The workflow is paused.' }],
						},
					}),
				],
				{ id: 'e-suspended', hitlStatus: 'suspended' },
			),
		]);

		const suspension = items.find((item) => item.kind === 'suspension');
		expect(suspension).toMatchObject({ hitlRequestType: 'wait' });
	});

	// A workflow tool parking with any other payload is not asking for approval;
	// the tool kind must not override a payload that says otherwise.
	it('treats a non-approval payload on a workflow tool as an interaction', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({ kind: 'workflow', toolCallId: 'tc-wait' }),
					suspensionEvent({
						toolCallId: 'tc-wait',
						suspendPayload: {
							title: 'Waiting on "Approval workflow"',
							components: [{ type: 'section', text: 'The workflow is paused.' }],
						},
					}),
				],
				{ id: 'e-suspended', hitlStatus: 'suspended' },
			),
		]);

		const suspension = items.find((item) => item.kind === 'suspension');
		expect(suspension).toMatchObject({ hitlRequestType: 'interaction' });
	});

	// Older records persisted no payload, where tool kind is the only signal left.
	it('still infers approval from tool kind when no payload was persisted', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({ kind: 'workflow', toolCallId: 'tc-legacy' }),
					suspensionEvent({ toolCallId: 'tc-legacy' }),
				],
				{ id: 'e-suspended', hitlStatus: 'suspended' },
			),
		]);

		const suspension = items.find((item) => item.kind === 'suspension');
		expect(suspension).toMatchObject({ hitlRequestType: 'approval' });
	});

	it('keeps each review request and response for one tool call in sequence', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent(),
				suspensionEvent({
					timestamp: 110,
					suspendPayload: {
						type: 'approval',
						workflowId: 'first',
						workflowExecutionId: 'first-run',
					},
				}),
				hitlResponseEvent({ timestamp: 120, response: { approved: true } }),
				suspensionEvent({
					timestamp: 130,
					suspendPayload: {
						type: 'approval',
						workflowId: 'second',
						workflowExecutionId: 'second-run',
					},
				}),
				hitlResponseEvent({ timestamp: 140, response: { approved: false } }),
			]),
		]);
		expect(items.map(({ kind }) => kind)).toEqual([
			'tool',
			'suspension',
			'hitl-response',
			'suspension',
			'hitl-response',
		]);
		expect(
			items
				.filter(({ kind }) => kind === 'hitl-response')
				.map(({ approvalWorkflowExecutionId, hitlResponseStatus }) => ({
					approvalWorkflowExecutionId,
					hitlResponseStatus,
				})),
		).toEqual([
			{ approvalWorkflowExecutionId: 'first-run', hitlResponseStatus: 'approved' },
			{ approvalWorkflowExecutionId: 'second-run', hitlResponseStatus: 'declined' },
		]);
		expect(new Set(items.map(({ id }) => id)).size).toBe(items.length);
	});

	it('uses the persisted approval request and maps its result to an approved response', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					toolCallEvent({
						toolCallId: 'tc-approved',
					}),
					suspensionEvent({
						toolCallId: 'tc-approved',
						suspendPayload: {
							type: 'approval',
							toolName: 'protected_action',
							displayName: 'Protected action',
							args: { recordId: '1' },
						},
					}),
				],
				{ id: 'e-suspended', hitlStatus: 'suspended' },
			),
			withTimeline(
				[
					hitlResponseEvent({
						toolCallId: 'tc-approved',
						response: { approved: true },
					}),
					toolCallEvent({
						toolCallId: 'tc-approved',
						output: { updated: true },
						startTime: 200,
						endTime: 200,
						success: true,
					}),
				],
				{ id: 'e-resumed', hitlStatus: 'resumed' },
			),
		]);

		expect(items.map((item) => item.kind)).toEqual(['tool', 'suspension', 'hitl-response']);
		expect(items[1]).toMatchObject({
			hitlRequestType: 'approval',
			hitlToolDisplayName: 'Protected action',
			hitlRequest: {
				type: 'approval',
				toolName: 'protected_action',
				displayName: 'Protected action',
				args: { recordId: '1' },
			},
		});
		expect(items[0]).toMatchObject({
			toolOutput: { updated: true },
			toolOutcome: 'success',
		});
		expect(items[2]).toMatchObject({
			hitlResponseStatus: 'approved',
			hitlResponse: { approved: true },
			hitlToolDisplayName: 'Protected action',
		});
	});

	it.each([true, false])(
		'maps an immediate external decision of %s to approval rows with its execution link',
		(approved) => {
			const items = flattenExecutionsToTimelineItems([
				withTimeline([
					toolCallEvent({
						toolCallId: 'external',
						kind: 'workflow',
						endTime: 200,
						success: true,
						workflowId: 'tool',
						workflowExecutionId: '99',
					}),
					suspensionEvent({
						toolCallId: 'external',
						suspendPayload: {
							type: 'approval',
							displayName: 'Protected action',
							workflowId: 'decision',
							workflowExecutionId: '42',
						},
					}),
					hitlResponseEvent({ toolCallId: 'external', response: { approved } }),
				]),
			]);
			expect(items.map((item) => item.kind)).toEqual(['workflow', 'suspension', 'hitl-response']);
			expect(items[0]).toMatchObject({
				workflowId: 'tool',
				workflowExecutionId: '99',
				activityStatus: 'completed',
			});
			for (const item of items.slice(1))
				expect(item).toMatchObject({
					hitlRequestType: 'approval',
					approvalWorkflowId: 'decision',
					approvalWorkflowExecutionId: '42',
				});
			expect(items[2].hitlResponseStatus).toBe(approved ? 'approved' : 'declined');
		},
	);

	it('keeps a restored external workflow wait classified as an approval', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent(),
				suspensionEvent({
					suspendPayload: {
						type: 'workflow_wait',
						approval: true,
						workflowId: 'decision',
						workflowExecutionId: '42',
					},
				}),
			]),
		]);
		expect(items[1]).toMatchObject({
			hitlRequestType: 'approval',
			approvalWorkflowId: 'decision',
			approvalWorkflowExecutionId: '42',
		});
	});

	it('keeps a pending approval as a two-item tool and request sequence', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				toolCallEvent({
					kind: 'node',
					name: 'check_ledger',
					toolCallId: 'tc-pending',
					input: {},
					nodeDisplayName: 'Check ledger',
				}),
				suspensionEvent({
					toolName: 'check_ledger',
					toolCallId: 'tc-pending',
					suspendPayload: {
						type: 'approval',
						toolName: 'check_ledger',
						args: {},
					},
				}),
			]),
		]);

		expect(items.map((item) => item.kind)).toEqual(['node', 'suspension']);
		expect(items[1]).toMatchObject({
			hitlRequestType: 'approval',
			nodeDisplayName: 'Check ledger',
		});
	});

	it('emits a user item from userMessage using execution startedAt', () => {
		const items = flattenExecutionsToTimelineItems([exec({ userMessage: 'hello' })]);
		expect(items[0]).toMatchObject({
			kind: 'user',
			content: 'hello',
			timestamp: new Date('2026-04-24T10:00:00Z').getTime(),
		});
		expect(items[0]).not.toHaveProperty('authorName');
	});

	it('carries the integration author name on the user item', () => {
		const items = flattenExecutionsToTimelineItems([
			exec({ userMessage: 'hello', author: { id: 'U1', name: 'alice' } }),
		]);
		expect(items[0]).toMatchObject({ kind: 'user', authorName: 'alice' });
	});

	it('maps a text timeline event to an agent item', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'text', content: 'hi there', timestamp: 1234 }]),
		]);
		expect(items[0]).toMatchObject({ kind: 'agent', content: 'hi there', timestamp: 1234 });
	});

	it.each([
		{
			label: 'text and attachments',
			text: [{ type: 'text', text: 'Use this image' }],
			content: 'Use this image',
		},
		{ label: 'attachments only', text: [], content: '' },
	])('maps steered $label between agent output', ({ text, content }) => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					{ type: 'text', content: 'Before steering', timestamp: 100 },
					{
						type: 'input',
						timestamp: 200,
						messageId: 'steered-user-message',
					},
					{ type: 'text', content: 'After steering', timestamp: 300 },
				],
				{
					userMessage: `Original request\n${content}`,
					inputMessages: [
						{
							id: 'original-input',
							role: 'user',
							content: [{ type: 'text', text: 'Original request' }],
						},
						{
							id: 'steered-user-message',
							role: 'user',
							content: [
								...text,
								{
									type: 'file',
									fileId: attachment.id,
									fileName: attachment.fileName,
									mimeType: attachment.mimeType,
									sizeBytes: attachment.sizeBytes,
								},
							],
						},
					],
				},
			),
		]);

		expect(items).toMatchObject([
			{ kind: 'user', content: 'Original request', executionId: 'e-1' },
			{ kind: 'agent', content: 'Before steering', timestamp: 100 },
			{ kind: 'user', content, executionId: 'e-1', timestamp: 200, attachments: [attachment] },
			{ kind: 'agent', content: 'After steering', timestamp: 300 },
		]);
	});

	it('maps a workflow tool-call timeline event to kind:workflow with metadata', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{
					type: 'tool-call',
					kind: 'workflow',
					name: 'run-wf',
					toolCallId: 'tc-1',
					input: {},
					output: { executionId: 'exec-42', status: 'success' },
					startTime: 1000,
					endTime: 1500,
					success: true,
					workflowId: 'wf-1',
					workflowName: 'Run WF',
					workflowExecutionId: 'exec-42',
					triggerType: 'manual',
				},
			]),
		]);
		const wf = items.find((i) => i.kind === 'workflow');
		expect(wf).toMatchObject({
			workflowId: 'wf-1',
			workflowName: 'Run WF',
			workflowExecutionId: 'exec-42',
			workflowTriggerType: 'manual',
			timestamp: 1000,
			endTimestamp: 1500,
			toolOutcome: 'success',
			toolSuccess: true,
		});
	});

	it('maps a running tool-call without marking it failed', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					{
						type: 'tool-call',
						kind: 'tool',
						name: 'http',
						toolCallId: 'tc-1',
						input: { method: 'GET' },
						output: undefined,
						startTime: 1000,
						endTime: 0,
						success: false,
					},
				],
				{ status: 'running' },
			),
		]);
		const tool = items.find((i) => i.kind === 'tool');
		expect(tool).toMatchObject({
			toolName: 'http',
			activityStatus: 'running',
			timestamp: 1000,
			endTimestamp: undefined,
			toolInput: { method: 'GET' },
			toolOutput: undefined,
			toolOutcome: undefined,
			toolSuccess: undefined,
		});
		expect(tool?.workflowId).toBeUndefined();
	});

	it('maps workflow and tool timeline calls from the same execution', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{
					type: 'tool-call',
					kind: 'workflow',
					name: 'giphy-gif-search',
					toolCallId: 'tc-workflow',
					input: { search: 'shopping cart fun' },
					output: { executionId: '234', status: 'success' },
					startTime: 1000,
					endTime: 1500,
					success: true,
					workflowId: 'wf-1',
					workflowName: 'Giphy GIF Search',
					workflowExecutionId: '234',
				},
				{
					type: 'tool-call',
					kind: 'tool',
					name: 'card_sender',
					toolCallId: 'tc-tool',
					input: {
						card: { components: [{ type: 'image', url: 'https://example.com/giphy.gif' }] },
					},
					output: { ok: true },
					startTime: 1600,
					endTime: 1700,
					success: true,
				},
			]),
		]);

		expect(items.filter((i) => i.toolName === 'giphy-gif-search')).toHaveLength(1);
		expect(items.filter((i) => i.toolName === 'card_sender')).toHaveLength(1);
		expect(items.find((i) => i.toolName === 'giphy-gif-search')).toMatchObject({
			kind: 'workflow',
			workflowName: 'Giphy GIF Search',
			workflowExecutionId: '234',
		});
	});

	it('treats tool-call events without a kind field as kind:tool (defensive)', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{
					type: 'tool-call',
					name: 'http',
					toolCallId: 'tc-1',
					input: {},
					output: { ok: true },
					startTime: 0,
					endTime: 100,
					success: true,
				},
			]),
		]);
		expect(items[0]?.kind).toBe('tool');
	});

	it('maps a suspension timeline event', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([
				{ type: 'suspension', toolName: 'approval-tool', toolCallId: 'tc-1', timestamp: 3000 },
			]),
		]);
		expect(items[0]).toMatchObject({
			kind: 'suspension',
			toolName: 'approval-tool',
			timestamp: 3000,
		});
	});

	it('tags resumed:true on the first text event of a resumed execution only', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline(
				[
					{ type: 'text', content: 'first', timestamp: 100 },
					{ type: 'text', content: 'second', timestamp: 200 },
				],
				{ hitlStatus: 'resumed' },
			),
		]);
		expect(items[0]?.resumed).toBe(true);
		expect(items[1]?.resumed).toBeFalsy();
	});

	it('returns [] when execution has no timeline events', () => {
		const items = flattenExecutionsToTimelineItems([exec({ timeline: null })]);
		expect(items).toEqual([]);
	});

	it('preserves chronological order across multiple executions', () => {
		const items = flattenExecutionsToTimelineItems([
			withTimeline([{ type: 'text', content: 'a', timestamp: 100 }], { id: 'e-a' }),
			withTimeline([{ type: 'text', content: 'b', timestamp: 200 }], { id: 'e-b' }),
		]);
		expect(items.map((i) => i.content)).toEqual(['a', 'b']);
	});
});

describe('isErroredToolCallTimelineItem', () => {
	it.each([
		['runtime hard failure', { kind: 'tool', toolSuccess: false }],
		['toolOutcome error', { kind: 'tool', toolOutcome: 'error' }],
		['generic error string', { kind: 'tool', toolSuccess: true, toolOutput: { error: 'boom' } }],
		[
			'integration error object',
			{
				kind: 'tool',
				toolSuccess: true,
				toolOutput: { ok: false, error: { code: 'ACTION_FAILED', message: 'Action failed' } },
			},
		],
		[
			'workflow error status',
			{ kind: 'workflow', toolSuccess: true, toolOutput: { status: 'error' } },
		],
		[
			'delegate failed status',
			{ kind: 'tool', toolSuccess: true, toolOutput: { status: 'failed' } },
		],
		[
			'workspace success false',
			{ kind: 'tool', toolSuccess: true, toolOutput: { success: false } },
		],
		['integration ok false', { kind: 'tool', toolSuccess: true, toolOutput: { ok: false } }],
		['MCP isError true', { kind: 'tool', toolSuccess: true, toolOutput: { isError: true } }],
	] satisfies Array<[string, Partial<TimelineItem>]>)('flags %s', (_label, partial) => {
		expect(isErroredToolCallTimelineItem(item(partial))).toBe(true);
	});

	it.each([
		['empty error string', { toolOutput: { error: '' } }],
		['empty nested error message', { toolOutput: { error: { message: '' } } }],
		['success status', { toolOutput: { status: 'success' } }],
		['success true', { toolOutput: { success: true } }],
		['ok true', { toolOutput: { ok: true } }],
		['isError false', { toolOutput: { isError: false } }],
		['non-record output', { toolOutput: 'failed' }],
		['in-flight call', { toolSuccess: undefined, toolOutput: undefined }],
	] satisfies Array<[string, Partial<TimelineItem>]>)('does not flag %s', (_label, partial) => {
		expect(
			isErroredToolCallTimelineItem(item({ kind: 'tool', toolSuccess: true, ...partial })),
		).toBe(false);
	});

	it('does not flag user/agent/suspension kinds', () => {
		expect(isErroredToolCallTimelineItem(item({ kind: 'user', toolSuccess: false }))).toBe(false);
		expect(isErroredToolCallTimelineItem(item({ kind: 'agent', toolSuccess: false }))).toBe(false);
		expect(isErroredToolCallTimelineItem(item({ kind: 'suspension', toolSuccess: false }))).toBe(
			false,
		);
	});
});

describe('timelineItemErrorMessage', () => {
	it('extracts the error message from a thrown tool call', () => {
		expect(
			timelineItemErrorMessage(
				item({ kind: 'tool', toolSuccess: false, toolOutput: { error: 'timed out' } }),
			),
		).toBe('timed out');
	});

	it('extracts the error message from a workflow soft-failure', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'workflow',
					toolSuccess: true,
					toolOutput: { status: 'error', error: 'node X failed' },
				}),
			),
		).toBe('node X failed');
	});

	it('extracts a nested integration error message', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: {
						ok: false,
						error: { code: 'NO_MESSAGE_CONTEXT', message: 'No message context' },
					},
				}),
			),
		).toBe('No message context');
	});

	it('extracts MCP structuredContent.error', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: {
						isError: true,
						content: [{ type: 'text', text: '{"error":"Workflow not found"}' }],
						structuredContent: { error: 'Workflow not found' },
					},
				}),
			),
		).toBe('Workflow not found');
	});

	it('extracts MCP structuredContent.error.message', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: {
						isError: true,
						content: [{ type: 'text', text: 'ignored' }],
						structuredContent: { error: { message: 'Tool execution failed' } },
					},
				}),
			),
		).toBe('Tool execution failed');
	});

	it('extracts MCP text content when structuredContent has no error', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: {
						isError: true,
						content: [{ type: 'text', text: 'Access denied by user' }],
					},
				}),
			),
		).toBe('Access denied by user');
	});

	it('extracts MCP JSON text envelopes without dumping extra payload fields', () => {
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: {
						isError: true,
						content: [
							{
								type: 'text',
								text: JSON.stringify({ error: 'Selector not found', snapshot: '<huge>' }),
							},
						],
					},
				}),
			),
		).toBe('Selector not found');
	});

	it('returns empty string when no error message is present', () => {
		expect(
			timelineItemErrorMessage(item({ kind: 'tool', toolSuccess: false, toolOutput: {} })),
		).toBe('');
		expect(
			timelineItemErrorMessage(
				item({ kind: 'workflow', toolSuccess: true, toolOutput: { status: 'error' } }),
			),
		).toBe('');
		expect(
			timelineItemErrorMessage(
				item({
					kind: 'tool',
					toolSuccess: true,
					toolOutput: { isError: true, content: [{ type: 'image', data: 'abc' }] },
				}),
			),
		).toBe('');
	});

	it('returns empty string for non-failed items', () => {
		expect(
			timelineItemErrorMessage(item({ kind: 'tool', toolSuccess: true, toolOutput: { ok: true } })),
		).toBe('');
	});
});

describe('hitlRequestLabelKey', () => {
	// A wait resumes on its own, so borrowing the interaction wording ("User
	// input requested") would tell the user to do something that isn't needed.
	it('gives a wait its own label rather than the interaction wording', () => {
		expect(hitlRequestLabelKey('wait')).toBe('agentSessions.timeline.waitRequested');
		expect(hitlRequestLabelKey('approval')).toBe('agentSessions.timeline.approvalRequested');
		expect(hitlRequestLabelKey('interaction')).toBe('agentSessions.timeline.hitlRequested');
	});

	it('falls back to the interaction label for records with no request type', () => {
		expect(hitlRequestLabelKey(undefined)).toBe('agentSessions.timeline.hitlRequested');
	});
});

describe('background task signals', () => {
	const signal = {
		tasks: [
			{ id: 'job-1', title: 'Check invoices', kind: 'subagent', status: 'completed' },
			{ id: 'job-2', title: 'Wait for reply', kind: 'workflow', status: 'cancelled' },
		],
	} as const;

	it('keeps the signal before the reply with its execution and timestamp', () => {
		const items = flattenExecutionsToTimelineItems([
			exec({
				timeline: [
					{ type: 'background-task-signal', timestamp: 1000, signal: { tasks: [...signal.tasks] } },
					{ type: 'text', timestamp: 2000, content: 'Done' },
				],
			}),
		]);
		expect(items).toEqual([
			{
				kind: 'background-task-signal',
				id: 'e-1:background-task-signal:1000:0',
				executionId: 'e-1',
				timestamp: 1000,
				backgroundJobSignal: signal,
			},
			expect.objectContaining({ kind: 'agent', content: 'Done' }),
		]);
	});

	it('filters signals and searches task titles and translated statuses', () => {
		const event = item({
			kind: 'background-task-signal',
			backgroundJobSignal: { tasks: [...signal.tasks] },
		});
		const labels: Record<string, string> = {
			'background-task-signal': 'Background task results received',
			'background-task-completed': 'Completed',
			'background-task-cancelled': 'Canceled',
		};
		const labelForKey = (key: string) => labels[key] ?? key;
		expect(matchesTimelineFilters(event, new Set(['background-task-signal']))).toBe(true);
		expect(matchesTimelineFilters(event, new Set(['agent']))).toBe(false);
		for (const query of ['results received', 'invoices', 'canceled', 'completed']) {
			expect(matchesSearch(event, query, labelForKey)).toBe(true);
		}
	});
});

describe('guardrail stop copy', () => {
	const i18n = { baseText: (key: string) => key } as Parameters<typeof executionErrorLabel>[1];

	it.each([
		['budget.session', 'agentSessions.timeline.guardrailStop.session'],
		['budget.monthly', 'agentSessions.timeline.guardrailStop.monthly'],
		['budget.credits', 'agentSessions.timeline.guardrailStop.credits'],
		['budget.freeCredits', 'agentSessions.timeline.guardrailStop.freeCredits'],
		['budget.misconfigured', 'agentSessions.timeline.guardrailStop.fallback'],
	])('labels a %s stop', (guardrailCode, messageKey) => {
		const stop = item({ kind: 'execution-error', guardrailCode });

		expect(executionErrorLabel(stop, i18n)).toBe('agentSessions.timeline.guardrailStop.label');
		expect(executionErrorMessage(stop, i18n)).toBe(messageKey);
	});
});

describe('sessionAlertsOf', () => {
	const i18n = { baseText: (key: string) => key } as Parameters<typeof sessionAlertsOf>[1];

	const failedExecution: TimelineItem = item({
		kind: 'execution-error',
		executionStatus: 'error',
		timestamp: 100,
	});
	const failedTool: TimelineItem = item({
		kind: 'tool',
		toolName: 'send_email',
		toolCallId: 'tc-error',
		toolOutcome: 'error',
		timestamp: 50,
	});
	const request = (toolCallId: string, overrides: Partial<TimelineItem> = {}): TimelineItem =>
		item({
			kind: 'suspension',
			toolCallId,
			hitlRequestType: 'approval',
			hitlToolDisplayName: 'Delete row',
			timestamp: 200,
			...overrides,
		});
	const approved: TimelineItem = item({
		kind: 'hitl-response',
		toolCallId: 'tc-approved',
		hitlRequestType: 'approval',
		hitlResponseStatus: 'approved',
		timestamp: 300,
	});

	it('lists errors and requests to a person in timeline order', () => {
		const alerts = sessionAlertsOf(
			[failedTool, failedExecution, request('tc-approved'), approved, request('tc-pending')],
			i18n,
		);

		expect(alerts.map(({ kind, label, status }) => ({ kind, label, status }))).toEqual([
			{ kind: 'error', label: 'Send email', status: undefined },
			{ kind: 'error', label: 'agentSessions.timeline.executionFailed', status: undefined },
			{
				kind: 'approval',
				label: 'agentSessions.timeline.approvalRequestForTool',
				status: 'agentSessions.timeline.approved',
			},
			{
				kind: 'approval',
				label: 'agentSessions.timeline.approvalRequestForTool',
				status: 'agentSessions.details.pending',
			},
		]);
	});

	it('gives guardrail stops and interrupted turns their own kind', () => {
		const alerts = sessionAlertsOf(
			[
				{ ...failedExecution, guardrailCode: 'budget.session' },
				{ ...failedExecution, executionStatus: 'interrupted' },
			],
			i18n,
		);

		expect(alerts.map(({ kind, label }) => ({ kind, label }))).toEqual([
			{ kind: 'guardrail', label: 'agentSessions.timeline.guardrailStop.session' },
			{ kind: 'interrupted', label: 'agentSessions.timeline.executionInterrupted' },
		]);
	});

	it('leaves out requests that wait for a workflow, not a person', () => {
		expect(sessionAlertsOf([request('tc-wait', { hitlRequestType: 'wait' })], i18n)).toEqual([]);
	});

	it('counts a request without a type as a request to a person', () => {
		const alerts = sessionAlertsOf([request('tc-legacy', { hitlRequestType: undefined })], i18n);

		expect(alerts.map(({ kind }) => kind)).toEqual(['approval']);
	});

	it('shows failed and suspended background tasks', () => {
		const task = (status: AgentBackgroundJobDto['status']): TimelineItem =>
			item({
				kind: 'background-task',
				backgroundTask: { title: `Task ${status}`, status } as AgentBackgroundJobDto,
			});

		const alerts = sessionAlertsOf([task('failed'), task('suspended'), task('completed')], i18n);

		expect(alerts.map(({ kind, label, status }) => ({ kind, label, status }))).toEqual([
			{ kind: 'error', label: 'Task failed', status: undefined },
			{ kind: 'approval', label: 'Task suspended', status: 'agentSessions.details.pending' },
		]);
	});
});
