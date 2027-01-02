import type { BuiltTool, StreamChunk } from '@n8n/agents';
import { OperationalError } from '@n8n/errors';

import { buildApprovalArgs, ExecutionRecorder, type TimelineEvent } from '../execution-recorder';
import { buildToolRegistry } from '../tool-registry';
import { executionToMessagesDto } from '../utils/execution-to-message-mapper';

function makeToolCallChunk(toolName: string, input: unknown, toolCallId = 'tc1'): StreamChunk {
	return { type: 'tool-call', toolCallId, toolName, input } satisfies StreamChunk;
}

function makeToolResultChunk(toolName: string, output: unknown, toolCallId = 'tc1'): StreamChunk {
	return { type: 'tool-result', toolCallId, toolName, output } satisfies StreamChunk;
}

describe('ExecutionRecorder', () => {
	it('closes an open tool call from before a restart', () => {
		const recorder = new ExecutionRecorder(undefined, undefined, undefined, new Date(1_000), [
			{
				type: 'tool-call',
				kind: 'tool',
				name: 'Search',
				toolCallId: 'tc-1',
				input: { q: 'a' },
				output: null,
				startTime: 1,
				endTime: 0,
				success: false,
			},
			{ type: 'text', content: 'Before', timestamp: 2 },
		]);

		const timeline = recorder.getMessageRecord().timeline;
		expect(timeline[0]).toMatchObject({
			type: 'tool-call',
			toolCallId: 'tc-1',
			success: false,
			output: 'n8n restarted before this step finished.',
		});
		expect(timeline[0]).toMatchObject({ endTime: expect.any(Number) });
		expect((timeline[0] as { endTime: number }).endTime).toBeGreaterThan(0);
		expect(timeline[1]).toEqual({ type: 'text', content: 'Before', timestamp: 2 });
	});

	it.each([true, false])(
		'records an immediate approval decision of %s without suspending',
		(approved) => {
			const recorder = new ExecutionRecorder();
			recorder.record(makeToolCallChunk('write', { value: 1 }));
			recorder.record({
				type: 'tool-approval',
				phase: 'requested',
				toolCallId: 'tc1',
				toolName: 'write',
				request: {
					type: 'approval',
					workflowId: 'decision',
					workflowExecutionId: '42',
					args: { password: 'secret' },
				},
			});
			recorder.record({
				type: 'tool-approval',
				phase: 'resolved',
				toolCallId: 'tc1',
				toolName: 'write',
				response: { approved },
			});
			expect(recorder.suspended).toBe(false);
			expect(recorder.getMessageRecord().timeline).toMatchObject([
				{ type: 'tool-call' },
				{
					type: 'suspension',
					suspendPayload: {
						type: 'approval',
						workflowId: 'decision',
						workflowExecutionId: '42',
						args: { password: '[REDACTED]' },
					},
				},
				{ type: 'hitl-response', response: { approved } },
			]);
		},
	);

	it('keeps one approval request when its workflow parks', () => {
		const recorder = new ExecutionRecorder();
		recorder.record({
			type: 'tool-approval',
			phase: 'requested',
			toolCallId: 'call',
			toolName: 'write',
			request: { type: 'approval' },
		});
		recorder.record({
			type: 'tool-call-suspended',
			runId: 'run',
			toolCallId: 'call',
			toolName: 'write',
			suspendPayload: { type: 'workflow_wait' },
		});
		expect(recorder.suspended).toBe(true);
		expect(recorder.getMessageRecord().timeline).toHaveLength(1);
	});

	it('replaces the workflow wake-up with the saved decision and retains later tool waits', () => {
		const recorder = new ExecutionRecorder();
		recorder.record({
			type: 'tool-approval',
			phase: 'requested',
			toolCallId: 'call',
			toolName: 'write',
			request: { type: 'approval' },
		});
		recorder.recordHitlResponse('call', { type: 'workflow_finished' });
		recorder.record({
			type: 'tool-approval',
			phase: 'resolved',
			toolCallId: 'call',
			toolName: 'write',
			response: { approved: false },
		});
		expect(recorder.getMessageRecord().timeline).toMatchObject([
			{ type: 'suspension' },
			{ type: 'hitl-response', response: { approved: false } },
		]);
		recorder.record({
			type: 'tool-call-suspended',
			runId: 'run',
			toolCallId: 'call',
			toolName: 'write',
			suspendPayload: { type: 'workflow_wait' },
		});
		expect(recorder.getMessageRecord().timeline).toHaveLength(3);
	});

	it.each([true, false])(
		'keeps cumulative usage when final usage is absent (finish: %s)',
		(finish) => {
			const recorder = new ExecutionRecorder();
			recorder.record({
				type: 'usage',
				model: 'openai/test',
				usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cost: 0.01 },
			});
			recorder.record({
				type: 'usage',
				model: 'openai/test',
				usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30, cost: 0.02 },
			});
			if (finish) recorder.record({ type: 'finish', finishReason: 'error' });
			expect(recorder.getMessageRecord()).toMatchObject({
				model: 'openai/test',
				usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
				totalCost: 0.02,
			});
		},
	);

	it.each([true, false])('keeps tool trace output on the timeline (started: %s)', (started) => {
		const recorder = new ExecutionRecorder();
		if (started) recorder.record(makeToolCallChunk('recall_memory', {}, 'tc-recall'));
		recorder.record({
			type: 'tool-result',
			toolCallId: 'tc-recall',
			toolName: 'recall_memory',
			output: { entries: [] },
			traceOutput: { entryIds: ['entry-1'] },
		});

		expect(recorder.getMessageRecord().timeline[0]).toMatchObject({
			type: 'tool-call',
			toolCallId: 'tc-recall',
			traceOutput: { entryIds: ['entry-1'] },
		});
	});

	it.each([true, false])(
		'keeps canceled tool state in saved chat messages (started: %s)',
		(started) => {
			const recorder = new ExecutionRecorder();
			if (started) recorder.record(makeToolCallChunk('update_plan', {}, 'tc-canceled'));
			recorder.record({
				type: 'tool-result',
				toolCallId: 'tc-canceled',
				toolName: 'update_plan',
				output: 'Tool call canceled',
				canceled: true,
			});
			const { timeline } = recorder.getMessageRecord();
			expect(timeline[0]).toMatchObject({ type: 'tool-call', canceled: true, success: true });
			const messages = executionToMessagesDto({
				id: 'execution-1',
				userMessage: 'Update the comparison',
				author: null,
				timeline,
				attachments: null,
				status: 'cancelled',
				error: null,
				createdAt: new Date(),
			});
			expect(messages.find((message) => message.role === 'assistant')?.content).toEqual([
				expect.objectContaining({
					type: 'tool-call',
					toolCallId: 'tc-canceled',
					state: 'resolved',
					canceled: true,
				}),
			]);
		},
	);

	it('scrubs titles and file names in the initial signal', () => {
		const recorder = new ExecutionRecorder(undefined, undefined, {
			tasks: [
				{
					id: 'job-1',
					title: 'Check api_key=example-value',
					kind: 'subagent',
					status: 'completed',
					files: [
						{
							fileId: 'f-1',
							fileName: 'api_key=example-value',
							mimeType: 'text/plain',
							sizeBytes: 9,
						},
					],
				},
			],
		});
		expect(recorder.getMessageRecord().timeline[0]).toMatchObject({
			signal: {
				tasks: [{ title: 'Check [REDACTED]', files: [{ fileId: 'f-1', fileName: '[REDACTED]' }] }],
			},
		});
	});

	it('keeps the initial background signal in snapshots and final storage', () => {
		const onSnapshot = vi.fn();
		const file = { fileId: 'f-1', fileName: 'chart.png', mimeType: 'image/png', sizeBytes: 9 };
		const recorder = new ExecutionRecorder(undefined, onSnapshot, {
			isFinal: true,
			tasks: [
				{ id: 'job-1', title: 'Research', kind: 'subagent', status: 'completed', files: [file] },
			],
		});
		const initial = structuredClone(recorder.getMessageRecord().timeline);

		expect(initial).toEqual([
			{
				type: 'background-task-signal',
				timestamp: recorder.startedAt.getTime(),
				signal: {
					isFinal: true,
					tasks: [
						{
							id: 'job-1',
							title: 'Research',
							kind: 'subagent',
							status: 'completed',
							files: [file],
						},
					],
				},
			},
		]);

		recorder.record({ type: 'text-delta', id: 'text-1', delta: 'Done' });
		recorder.record({ type: 'finish', finishReason: 'stop' });
		expect(onSnapshot.mock.lastCall?.[0][0]).toEqual(initial[0]);
		expect(recorder.getMessageRecord().timeline).toEqual([
			...initial,
			expect.objectContaining({ type: 'text', content: 'Done' }),
		]);
	});

	describe('per-tool execution timing', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it('records distinct per-tool end times from tool-execution-end for concurrent tools', () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000);
			const recorder = new ExecutionRecorder();

			// Two concurrent tool calls emitted together by the model.
			recorder.record(makeToolCallChunk('a', {}, 'tc-1'));
			recorder.record(makeToolCallChunk('b', {}, 'tc-2'));

			// Both start executing together (server-stamped on the chunk).
			recorder.record({
				type: 'tool-execution-start',
				toolCallId: 'tc-1',
				toolName: 'a',
				startTime: 1_100,
			});
			recorder.record({
				type: 'tool-execution-start',
				toolCallId: 'tc-2',
				toolName: 'b',
				startTime: 1_100,
			});

			// They finish at different real times (server-stamped on the chunk).
			recorder.record({
				type: 'tool-execution-end',
				toolCallId: 'tc-1',
				toolName: 'a',
				isError: false,
				endTime: 1_500,
			});
			recorder.record({
				type: 'tool-execution-end',
				toolCallId: 'tc-2',
				toolName: 'b',
				isError: false,
				endTime: 3_000,
			});

			// The batched tool-results arrive together, after the slowest finished.
			vi.setSystemTime(3_001);
			recorder.record(makeToolResultChunk('a', 'ra', 'tc-1'));
			recorder.record(makeToolResultChunk('b', 'rb', 'tc-2'));
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const { timeline } = recorder.getMessageRecord();
			const a = timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-1');
			const b = timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-2');

			// startTime from tool-execution-start, endTime from tool-execution-end —
			// NOT the shared batched tool-result timestamp (3001).
			expect(a).toMatchObject({ startTime: 1_100, endTime: 1_500, output: 'ra', success: true });
			expect(b).toMatchObject({ startTime: 1_100, endTime: 3_000, output: 'rb', success: true });
		});

		it('falls back to the tool-result time when tool-execution-end is absent', () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000);
			const recorder = new ExecutionRecorder();

			recorder.record(makeToolCallChunk('a', {}, 'tc-1'));
			vi.setSystemTime(2_000);
			recorder.record(makeToolResultChunk('a', 'ra', 'tc-1'));
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const { timeline } = recorder.getMessageRecord();
			const a = timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-1');
			expect(a).toMatchObject({ endTime: 2_000, output: 'ra', success: true });
		});
	});

	describe('timeline ordering', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it('records reasoning with timing without adding it to the assistant response', () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000);
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'reasoning-start', id: 'r1' });
			recorder.record({ type: 'reasoning-delta', id: 'r1', delta: 'Check the inputs. ' });
			vi.setSystemTime(1_500);
			recorder.record({ type: 'reasoning-delta', id: 'r1', delta: 'Then answer.' });
			vi.setSystemTime(2_000);
			recorder.record({ type: 'reasoning-end', id: 'r1' });
			recorder.record({ type: 'text-delta', id: 't1', delta: 'Done' });
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const record = recorder.getMessageRecord();

			expect(record.timeline).toEqual([
				{
					type: 'reasoning',
					content: 'Check the inputs. Then answer.',
					timestamp: 1_000,
					endTime: 2_000,
				},
				{ type: 'text', content: 'Done', timestamp: 2_000, endTime: 2_000 },
			]);
			expect(record.assistantResponse).toBe('Done');
		});

		it('keeps partial reasoning when the stream errors', () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000);
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'reasoning-start', id: 'r1' });
			recorder.record({ type: 'reasoning-delta', id: 'r1', delta: 'Partial analysis' });
			vi.setSystemTime(2_000);
			recorder.record({ type: 'error', error: new Error('Stream failed') });

			expect(recorder.getMessageRecord()).toEqual(
				expect.objectContaining({
					assistantResponse: '',
					error: 'Stream failed',
					timeline: [
						{
							type: 'reasoning',
							content: 'Partial analysis',
							timestamp: 1_000,
							endTime: 2_000,
						},
					],
				}),
			);
		});

		it('keeps the first stream error when a later wrapper error arrives', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'error', error: new Error('Thinking blocks cannot be modified') });
			recorder.record({
				type: 'error',
				error: new Error('No output generated. Check the stream for errors.'),
			});

			expect(recorder.getMessageRecord().error).toBe('Thinking blocks cannot be modified');
		});

		it('saves the message of a provider response body, as the chat stream shows it', () => {
			const recorder = new ExecutionRecorder();
			const responseBody = JSON.stringify({
				error: { message: 'Switch to using your own credential to continue.' },
			});

			recorder.record({
				type: 'error',
				error: Object.assign(new Error('Bad Request'), { responseBody }),
			});

			expect(recorder.getMessageRecord().error).toBe(
				'Switch to using your own credential to continue.',
			);
		});

		it('saves the message of the workflow wrapper, not the provider body under it', () => {
			const recorder = new ExecutionRecorder();
			const responseBody = JSON.stringify({
				error: { message: 'Invalid schema for response_format' },
			});
			const providerError = Object.assign(new Error('Bad Request'), { responseBody });

			recorder.record({
				type: 'error',
				error: new OperationalError("Couldn't get structured output matching the schema", {
					cause: providerError,
				}),
			});

			expect(recorder.getMessageRecord().error).toBe(
				"Couldn't get structured output matching the schema",
			);
		});

		it('saves the provider body message under a workflow wrapper that copies its message', () => {
			const recorder = new ExecutionRecorder();
			const responseBody = JSON.stringify({
				error: { message: 'Switch to using your own credential to continue.' },
			});
			const providerError = Object.assign(new Error('Bad Request'), { responseBody });

			recorder.record({
				type: 'error',
				error: new OperationalError('Bad Request', { cause: providerError }),
			});

			expect(recorder.getMessageRecord().error).toBe(
				'Switch to using your own credential to continue.',
			);
		});

		it('saves the error message when the provider body message is not text', () => {
			const recorder = new ExecutionRecorder();
			const responseBody = JSON.stringify({
				statusCode: 400,
				message: ['field x invalid'],
				error: 'Bad Request',
			});

			recorder.record({
				type: 'error',
				error: Object.assign(new Error('Bad Request'), { responseBody }),
			});

			expect(recorder.getMessageRecord().error).toBe('Bad Request');
		});

		it('captures text → tool call → text in order', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Let me check' });
			recorder.record(makeToolCallChunk('lookup', { query: 'test' }));
			recorder.record(makeToolResultChunk('lookup', { found: true }));
			recorder.record({ type: 'text-delta', id: 't2', delta: 'Here are the results' });
			recorder.record({
				type: 'finish',
				finishReason: 'stop',
			} as StreamChunk);

			const record = recorder.getMessageRecord();

			expect(record.timeline).toHaveLength(3);
			expect(record.timeline[0].type).toBe('text');
			expect(record.timeline[1].type).toBe('tool-call');
			expect(record.timeline[2].type).toBe('text');

			if (record.timeline[0].type === 'text') {
				expect(record.timeline[0].content).toBe('Let me check');
			}
			if (record.timeline[1].type === 'tool-call') {
				expect(record.timeline[1].name).toBe('lookup');
				expect(record.timeline[1].output).toEqual({ found: true });
				expect(record.timeline[1].success).toBe(true);
			}
			if (record.timeline[2].type === 'text') {
				expect(record.timeline[2].content).toBe('Here are the results');
			}
		});

		it('captures multiple tool calls between text segments', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Checking...' });
			recorder.record(makeToolCallChunk('tool_a', {}, 'a1'));
			recorder.record(makeToolResultChunk('tool_a', 'result_a', 'a1'));
			recorder.record(makeToolCallChunk('tool_b', {}, 'b1'));
			recorder.record(makeToolResultChunk('tool_b', 'result_b', 'b1'));
			recorder.record({ type: 'text-delta', id: 't2', delta: 'Done' });
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const record = recorder.getMessageRecord();

			expect(record.timeline).toHaveLength(4);
			expect(record.timeline.map((e) => e.type)).toEqual([
				'text',
				'tool-call',
				'tool-call',
				'text',
			]);
		});

		it('keeps committed inputs in order when restored markers repeat', () => {
			vi.useFakeTimers();
			vi.setSystemTime(1_000);
			const recorder = new ExecutionRecorder();
			const inputC = {
				type: 'input',
				messageId: 'c',
				timestamp: 2_000,
			} satisfies TimelineEvent;
			const inputD = {
				type: 'input',
				messageId: 'd',
				timestamp: 3_000,
			} satisfies TimelineEvent;

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Before C' });
			vi.setSystemTime(2_000);
			recorder.recordInputs([inputC]);
			recorder.record({ type: 'text-delta', id: 't2', delta: 'After C' });
			vi.setSystemTime(3_000);
			recorder.recordInputs([structuredClone(inputC), inputD]);
			recorder.record({ type: 'text-delta', id: 't3', delta: 'After D' });
			recorder.record({ type: 'finish', finishReason: 'stop' });

			expect(recorder.getMessageRecord().timeline).toEqual([
				{ type: 'text', content: 'Before C', timestamp: 1_000, endTime: 2_000 },
				inputC,
				{ type: 'text', content: 'After C', timestamp: 2_000, endTime: 3_000 },
				inputD,
				{ type: 'text', content: 'After D', timestamp: 3_000, endTime: 3_000 },
			]);
		});

		it('does not create empty text events for whitespace-only segments', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: '   ' });
			recorder.record(makeToolCallChunk('lookup', {}));
			recorder.record(makeToolResultChunk('lookup', {}));
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const record = recorder.getMessageRecord();
			const textEvents = record.timeline.filter((e) => e.type === 'text');
			expect(textEvents).toHaveLength(0);
		});
	});

	describe('suspension', () => {
		it('records sanitized HITL request details on the suspension event', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Choose an option' });
			recorder.record({
				type: 'tool-call-suspended',
				toolName: 'slack_action',
				toolCallId: 'tc1',
				input: { channel: 'approvals', apiKey: 'secret-key' },
				suspendPayload: {
					type: 'approval',
					toolName: 'slack_action',
					args: { channel: 'approvals', password: 'secret-password' },
				},
			} as StreamChunk);

			const record = recorder.getMessageRecord();

			expect(recorder.suspended).toBe(true);
			expect(record.timeline.find((event) => event.type === 'suspension')).toMatchObject({
				type: 'suspension',
				toolName: 'slack_action',
				toolCallId: 'tc1',
				input: { channel: 'approvals', apiKey: '[REDACTED]' },
				suspendPayload: {
					type: 'approval',
					toolName: 'slack_action',
					args: { channel: 'approvals', password: '[REDACTED]' },
				},
			});
		});

		it('records a sanitized HITL response as a distinct event', () => {
			const recorder = new ExecutionRecorder();

			recorder.recordHitlResponse('tc1', {
				approved: true,
				credentials: { apiKey: 'secret-key' },
			});

			expect(recorder.getMessageRecord().timeline).toEqual([
				expect.objectContaining({
					type: 'hitl-response',
					toolCallId: 'tc1',
					response: {
						approved: true,
						credentials: '[REDACTED]',
					},
				}),
			]);
		});
	});

	describe('message record', () => {
		it('concatenates assistantResponse from all text deltas', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Hello ' });
			recorder.record(makeToolCallChunk('tool', {}));
			recorder.record(makeToolResultChunk('tool', {}));
			recorder.record({ type: 'text-delta', id: 't2', delta: 'world' });
			recorder.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

			const record = recorder.getMessageRecord();
			expect(record.assistantResponse).toBe('Hello world');
		});

		it('records a guardrail stop after the final text', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'Partial' });
			recorder.record({
				type: 'finish',
				finishReason: 'guardrail',
				guardrail: { code: 'budget.session' },
			});

			const record = recorder.getMessageRecord();
			expect(record.guardrailCode).toBe('budget.session');
			expect(record.timeline.map((event) => event.type)).toEqual(['text', 'guardrail']);
			expect(record.timeline[1]).toMatchObject({ type: 'guardrail', code: 'budget.session' });
		});

		it('records no guardrail stop for a normal finish', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'finish', finishReason: 'stop' });

			const record = recorder.getMessageRecord();
			expect(record.guardrailCode).toBeNull();
			expect(record.timeline).toEqual([]);
		});
	});

	describe('prompt-cache tokens', () => {
		it('stores the prompt-cache tokens of the finish usage as subsets of the prompt tokens', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({
				type: 'finish',
				finishReason: 'stop',
				usage: {
					promptTokens: 1000,
					completionTokens: 40,
					totalTokens: 1040,
					cost: 0.1,
					inputTokenDetails: { noCache: 100, cacheRead: 800, cacheWrite: 100 },
				},
			});

			const record = recorder.getMessageRecord();
			expect(record.usage).toEqual({
				promptTokens: 1000,
				completionTokens: 40,
				totalTokens: 1040,
			});
			expect(record.cacheReadTokens).toBe(800);
			expect(record.cacheWriteTokens).toBe(100);
		});

		it('keeps zero cache reads apart from a missing value', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({
				type: 'finish',
				finishReason: 'stop',
				usage: {
					promptTokens: 10,
					completionTokens: 1,
					totalTokens: 11,
					inputTokenDetails: { cacheRead: 0 },
				},
			});

			const record = recorder.getMessageRecord();
			expect(record.cacheReadTokens).toBe(0);
			expect(record.cacheWriteTokens).toBeNull();
		});

		it('has no cache tokens when the turn reports none', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({
				type: 'finish',
				finishReason: 'stop',
				usage: { promptTokens: 10, completionTokens: 1, totalTokens: 11 },
			});

			const record = recorder.getMessageRecord();
			expect(record.cacheReadTokens).toBeNull();
			expect(record.cacheWriteTokens).toBeNull();
		});

		it('does not add sub-agent usage to the turn', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({
				type: 'subagent-completed',
				taskName: 'builder',
				taskPath: 'builder',
				parentToolCallId: 'tc1',
				status: 'completed',
				startedAt: 0,
				finishedAt: 1,
				durationMs: 1,
				usage: { promptTokens: 300, completionTokens: 30, totalTokens: 330, cost: 0.03 },
			});
			recorder.record({
				type: 'finish',
				finishReason: 'stop',
				usage: {
					promptTokens: 1000,
					completionTokens: 40,
					totalTokens: 1040,
					cost: 0.1,
					inputTokenDetails: { cacheRead: 900 },
				},
			});

			// The child records its own execution, linked to this one.
			const record = recorder.getMessageRecord();
			expect(record.usage).toEqual({ promptTokens: 1000, completionTokens: 40, totalTokens: 1040 });
			expect(record.totalCost).toBe(0.1);
			expect(record.cacheReadTokens).toBe(900);
		});
	});

	describe('secret scrubbing', () => {
		it('sanitizes tool inputs and outputs in timeline entries', () => {
			const recorder = new ExecutionRecorder();

			recorder.record(
				makeToolCallChunk('lookup', {
					query: 'project status',
					password: 'plain-secret-password',
					nested: { apiKey: 'secret-api-key' },
				}),
			);
			recorder.record(
				makeToolResultChunk('lookup', {
					result: 'password=hunter2',
					authorization: 'Bearer secret-token-value',
				}),
			);

			const record = recorder.getMessageRecord();
			const timelineEntry = record.timeline.find((e) => e.type === 'tool-call');

			expect(timelineEntry).toMatchObject({
				input: {
					query: 'project status',
					password: '[REDACTED]',
					nested: { apiKey: '[REDACTED]' },
				},
				output: {
					result: '[REDACTED]',
					authorization: '[REDACTED]',
				},
			});
		});

		it('sanitizes error outputs before recording them', () => {
			const recorder = new ExecutionRecorder();

			recorder.record(makeToolCallChunk('lookup', { query: 'project status' }));
			recorder.record({
				type: 'tool-result',
				toolCallId: 'tc1',
				toolName: 'lookup',
				output: new Error('password=hunter2'),
				isError: true,
			});

			const record = recorder.getMessageRecord();
			const timelineEntry = record.timeline.find((e) => e.type === 'tool-call');

			expect(timelineEntry).toMatchObject({ output: { error: '[REDACTED]' } });
		});
	});

	describe('host events', () => {
		it('records a host event between the text segments around it', () => {
			const recorder = new ExecutionRecorder();

			recorder.record({ type: 'text-delta', id: 't1', delta: 'before' });
			recorder.recordHostEvent('test.notice', { level: 'info' });
			recorder.record({ type: 'text-delta', id: 't2', delta: 'after' });

			const { timeline } = recorder.getMessageRecord();
			expect(timeline.map((event) => event.type)).toEqual(['text', 'host-event', 'text']);
			expect(timeline[1]).toMatchObject({
				type: 'host-event',
				name: 'test.notice',
				payload: { level: 'info' },
			});
		});

		it('stores the payload as the host sent it and returns the recorded event', () => {
			const recorder = new ExecutionRecorder();
			const payload = {
				workflowId: 'wf-1',
				items: [
					{
						id: 'wf-1:credential:slackApi',
						kind: 'credential',
						credentialType: 'slackApi',
						nodeBindings: [{ nodeName: 'Post message' }],
					},
				],
			};

			const recorded = recorder.recordHostEvent('setup-items', payload, 'workflow:wf-1');

			expect(recorded.payload).toEqual(payload);
			expect(recorder.getMessageRecord().timeline).toEqual([recorded]);
		});

		it('records a copy, so a later change to the payload does not change the record', () => {
			const recorder = new ExecutionRecorder();
			const payload = { items: [{ id: 'a' }] };

			recorder.recordHostEvent('test.progress', payload, 'build');
			payload.items.push({ id: 'b' });
			recorder.recordHostEvent('test.other', payload);
			payload.items.push({ id: 'c' });

			expect(
				recorder
					.getMessageRecord()
					.timeline.map((event) => (event.type === 'host-event' ? event.payload : event.type)),
			).toEqual([{ items: [{ id: 'a' }] }, { items: [{ id: 'a' }, { id: 'b' }] }]);
		});

		it('replaces a keyed event in its position and keeps its timestamp', () => {
			const recorder = new ExecutionRecorder();

			const first = recorder.recordHostEvent('test.progress', { done: 0 }, 'build');
			recorder.record({ type: 'text-delta', id: 't1', delta: 'working' });
			const replaced = recorder.recordHostEvent('test.progress', { done: 1 }, 'build');
			recorder.record({ type: 'text-delta', id: 't1', delta: ' more' });

			const { timeline } = recorder.getMessageRecord();
			expect(timeline).toEqual([
				{
					type: 'host-event',
					name: 'test.progress',
					key: 'build',
					payload: { done: 1 },
					timestamp: first.timestamp,
				},
				expect.objectContaining({ type: 'text', content: 'working more' }),
			]);
			expect(replaced).toEqual(timeline[0]);
		});

		it('keeps streaming text in the snapshot of a keyed replacement', () => {
			const onTimelineSnapshot = vi.fn();
			const recorder = new ExecutionRecorder(undefined, onTimelineSnapshot);

			recorder.recordHostEvent('test.progress', { done: 0 }, 'build');
			recorder.record({ type: 'text-delta', id: 't1', delta: 'working' });
			recorder.recordHostEvent('test.progress', { done: 1 }, 'build');

			expect(onTimelineSnapshot).toHaveBeenLastCalledWith([
				expect.objectContaining({ type: 'host-event', payload: { done: 1 } }),
				expect.objectContaining({ type: 'text', content: 'working' }),
			]);
		});

		it('appends events without a key, or with another name or key', () => {
			const recorder = new ExecutionRecorder();

			recorder.recordHostEvent('test.progress', { done: 0 });
			recorder.recordHostEvent('test.progress', { done: 1 });
			recorder.recordHostEvent('test.progress', { done: 2 }, 'a');
			recorder.recordHostEvent('test.progress', { done: 3 }, 'b');
			recorder.recordHostEvent('test.other', { done: 4 }, 'a');

			expect(
				recorder
					.getMessageRecord()
					.timeline.map((event) => (event.type === 'host-event' ? event.payload : event.type)),
			).toEqual([{ done: 0 }, { done: 1 }, { done: 2 }, { done: 3 }, { done: 4 }]);
		});
	});
});

function wfTool(name: string, id: string, wfName: string, trigger = 'manual'): BuiltTool {
	return {
		name,
		metadata: { kind: 'workflow', workflowId: id, workflowName: wfName, triggerType: trigger },
	} as unknown as BuiltTool;
}

function nodeTool(
	name: string,
	nodeType: string,
	nodeParameters: Record<string, unknown>,
): BuiltTool {
	return {
		name,
		metadata: { kind: 'node', nodeType, nodeTypeVersion: 1, displayName: name, nodeParameters },
	} as unknown as BuiltTool;
}

describe('ExecutionRecorder — node-tool $fromAI resolution', () => {
	it('substitutes a full-string $fromAI expression with the LLM-provided value', () => {
		const registry = buildToolRegistry([
			nodeTool('generate_image', '@n8n/n8n-nodes-langchain.openAi', {
				resource: 'image',
				operation: 'generate',
				prompt: "={{ $fromAI('prompt', 'Image description', 'string') }}",
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'generate_image',
			input: { prompt: 'a rolling landscape' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'generate_image',
			output: { status: 'success' },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.kind).toBe('node');
		expect(tc.nodeParameters).toEqual({
			resource: 'image',
			operation: 'generate',
			prompt: 'a rolling landscape',
		});
	});

	it('falls back to the $fromAI default when the LLM did not provide the key', () => {
		const registry = buildToolRegistry([
			nodeTool('send_message', 'n8n-nodes-base.slack', {
				channel: "={{ $fromAI('channel', 'Channel name', 'string', 'general') }}",
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'send_message',
			input: {},
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'send_message',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect((tc.nodeParameters as Record<string, unknown>).channel).toBe('general');
	});

	it('keeps omitted blank numeric defaults unresolved in approvals and the timeline', () => {
		const limit = "={{ $fromAI('limit', 'Maximum results', 'number', '') }}";
		const summary = "=Limit: {{ $fromAI('summaryLimit', 'Maximum results', 'number', '   ') }}";
		const registry = buildToolRegistry([
			nodeTool('get_rows', 'n8n-nodes-base.googleSheets', {
				limit,
				summary,
				offset: "={{ $fromAI('offset', 'Start at', 'number', '') }}",
				label: "={{ $fromAI('label', 'Label', 'string', '') }}",
			}),
		]);
		const input = { offset: 0 };
		const parameters = { limit, summary, offset: 0, label: '' };

		expect(buildApprovalArgs(input, registry.get('get_rows'))).toEqual({ parameters, input });

		const recorder = new ExecutionRecorder(registry);
		recorder.record(makeToolCallChunk('get_rows', input));
		recorder.record(makeToolResultChunk('get_rows', { ok: true }));
		expect(recorder.getMessageRecord().timeline[0]).toMatchObject({
			type: 'tool-call',
			nodeParameters: parameters,
		});
	});

	it('substitutes $fromAI inside an auto-generated-marker template', () => {
		const registry = buildToolRegistry([
			nodeTool('search', 'n8n-nodes-base.http', {
				url: "={{ /*n8n-auto-generated-fromAI-override*/ $fromAI('query', 'Search term', 'string') }}",
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'search',
			input: { query: 'dragons' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'search',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect((tc.nodeParameters as Record<string, unknown>).url).toBe('dragons');
	});

	it('walks nested objects in nodeParameters and resolves each $fromAI', () => {
		const registry = buildToolRegistry([
			nodeTool('image', '@n8n/n8n-nodes-langchain.openAi', {
				options: {
					size: "={{ $fromAI('size', 'Image size', 'string', '1024x1024') }}",
					nested: { nested2: "={{ $fromAI('quality', 'Quality', 'string', 'medium') }}" },
				},
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'image',
			input: { size: '512x512', quality: 'high' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'image',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		const params = tc.nodeParameters as Record<string, Record<string, unknown>>;
		expect(params.options.size).toBe('512x512');
		expect((params.options.nested as Record<string, unknown>).nested2).toBe('high');
	});

	it('leaves the raw template in place when extraction fails', () => {
		const registry = buildToolRegistry([
			nodeTool('broken', 'n8n-nodes-base.set', {
				field: '={{ $fromAI(unbalanced ',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'broken',
			input: {},
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'broken',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect((tc.nodeParameters as Record<string, unknown>).field).toBe('={{ $fromAI(unbalanced ');
	});

	it('sanitizes resolved node parameters before recording them', () => {
		const registry = buildToolRegistry([
			nodeTool('send_secret', 'n8n-nodes-base.http', {
				password: "={{ $fromAI('password', 'Password', 'string') }}",
				body: {
					apiKey: "={{ $fromAI('apiKey', 'API key', 'string') }}",
					message: "={{ $fromAI('message', 'Message', 'string') }}",
				},
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'send_secret',
			input: {
				password: 'plain-secret-password',
				apiKey: 'secret-api-key',
				message: 'visible',
			},
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'send_secret',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.nodeParameters).toEqual({
			password: '[REDACTED]',
			body: {
				apiKey: '[REDACTED]',
				message: 'visible',
			},
		});
	});

	it('keeps __proto__ keys in recorded input and redacts inside them', () => {
		const registry = buildToolRegistry([nodeTool('send', 'n8n-nodes-base.http', {})]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'send',
			input: JSON.parse('{"__proto__":{"password":"plain-secret-password","note":"hi"}}'),
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(Object.getPrototypeOf(tc.input)).toBe(Object.prototype);
		expect(JSON.stringify(tc.input)).toBe('{"__proto__":{"password":"[REDACTED]","note":"hi"}}');
	});

	it('does not resolve templates to inherited values for keys the LLM did not provide', () => {
		const registry = buildToolRegistry([
			nodeTool('send', 'n8n-nodes-base.http', {
				full: "={{ $fromAI('toString', 'Value', 'string') }}",
				inline: "=Value: {{ $fromAI('constructor', 'Value', 'string') }}",
				json: '={{ $json.constructor }}',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'send', input: {} } as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.nodeParameters).toEqual({
			full: "={{ $fromAI('toString', 'Value', 'string') }}",
			inline: "=Value: {{ $fromAI('constructor', 'Value', 'string') }}",
			json: '={{ $json.constructor }}',
		});
	});
});

describe('ExecutionRecorder — workflow-tool timeline tags', () => {
	it('tags a tool-call entry as kind:tool when no registry is provided', () => {
		const rec = new ExecutionRecorder();
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'http', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'http',
			output: { ok: true },
			isError: false,
		} as never);
		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.kind).toBe('tool');
		expect(tc.workflowId).toBeUndefined();
	});

	it('tags a tool-call as kind:workflow and stores workflowId/Name/triggerType when registry matches', () => {
		const registry = buildToolRegistry([wfTool('run-wf', 'wf-1', 'Run WF')]);
		const rec = new ExecutionRecorder(registry);
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'run-wf', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'run-wf',
			output: { executionId: 'e-42', status: 'success' },
			isError: false,
		} as never);
		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.kind).toBe('workflow');
		expect(tc.workflowId).toBe('wf-1');
		expect(tc.workflowName).toBe('Run WF');
		expect(tc.triggerType).toBe('manual');
		expect(tc.workflowExecutionId).toBe('e-42');
	});

	it('leaves workflowExecutionId undefined for form-trigger workflow tools', () => {
		const registry = buildToolRegistry([wfTool('fill-form', 'wf-2', 'Fill Form', 'form')]);
		const rec = new ExecutionRecorder(registry);
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'fill-form', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'fill-form',
			output: { status: 'form_link_sent', formUrl: 'https://x/form' },
			isError: false,
		} as never);
		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.kind).toBe('workflow');
		expect(tc.triggerType).toBe('form');
		expect(tc.workflowExecutionId).toBeUndefined();
	});

	it('synthesizes a tool-call timeline entry when tool-result arrives without a preceding tool-call', () => {
		const registry = buildToolRegistry([wfTool('run-wf', 'wf-1', 'Run WF')]);
		const rec = new ExecutionRecorder(registry);

		// HITL/approval resume: SDK replays the result without a tool-call chunk
		rec.record({
			type: 'tool-result',
			toolCallId: 't-resume',
			toolName: 'run-wf',
			output: { executionId: 'e-99', status: 'success' },
			isError: false,
		} as never);
		rec.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

		const record = rec.getMessageRecord();
		const tc = record.timeline.find((e) => e.type === 'tool-call');

		expect(tc).toBeDefined();
		expect(tc?.kind).toBe('workflow');
		expect(tc?.name).toBe('run-wf');
		expect(tc?.toolCallId).toBe('t-resume');
		expect(tc?.workflowId).toBe('wf-1');
		expect(tc?.workflowName).toBe('Run WF');
		expect(tc?.workflowExecutionId).toBe('e-99');
		expect(tc?.success).toBe(true);
	});

	it('leaves workflowExecutionId undefined when the output is an error with no executionId', () => {
		const registry = buildToolRegistry([wfTool('run-wf', 'wf-1', 'Run WF')]);
		const rec = new ExecutionRecorder(registry);
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'run-wf', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'run-wf',
			output: { error: 'Kaboom' },
			isError: true,
		} as never);
		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.workflowExecutionId).toBeUndefined();
		expect(tc.success).toBe(false);
	});
});

describe('ExecutionRecorder — tool-result error normalization', () => {
	it('captures the Error message when a tool throws (instead of storing a non-serializable Error)', () => {
		const rec = new ExecutionRecorder();
		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'send_telegram_message',
			input: { chatId: '1', text: 'hi' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'send_telegram_message',
			output: new Error('Credential "Telegram acc" is not accessible or does not exist.'),
			isError: true,
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.success).toBe(false);
		// `tc.output` must be a plain enumerable object — a raw Error would serialize
		// to "{}" via TypeORM's JSON column, losing the diagnostic the UI needs.
		expect(tc.output).toEqual({
			error: 'Credential "Telegram acc" is not accessible or does not exist.',
		});
	});

	it('wraps a string error output in { error } so the shape stays consistent', () => {
		const rec = new ExecutionRecorder();
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'x', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'x',
			output: 'boom',
			isError: true,
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.output).toEqual({ error: 'boom' });
	});

	it('preserves an already-enumerable error object', () => {
		const rec = new ExecutionRecorder();
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'x', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'x',
			output: { error: 'already shaped', code: 'E_BAD' },
			isError: true,
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.output).toEqual({ error: 'already shaped', code: 'E_BAD' });
	});

	it('normalises Error in the synthesised entry path too', () => {
		// HITL/approval resume path: tool-result arrives without a preceding
		// tool-call chunk, so the recorder synthesises a timeline entry. That
		// path must apply the same normalisation.
		const rec = new ExecutionRecorder();
		rec.record({
			type: 'tool-result',
			toolCallId: 't-resume',
			toolName: 'x',
			output: new Error('still bad'),
			isError: true,
		} as never);
		rec.record({ type: 'finish', finishReason: 'stop' } as StreamChunk);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.success).toBe(false);
		expect(tc.output).toEqual({ error: 'still bad' });
	});

	it('leaves a successful tool result untouched', () => {
		const rec = new ExecutionRecorder();
		rec.record({ type: 'tool-call', toolCallId: 't1', toolName: 'x', input: {} } as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'x',
			output: { status: 'ok', data: [1, 2, 3] },
			isError: false,
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.success).toBe(true);
		expect(tc.output).toEqual({ status: 'ok', data: [1, 2, 3] });
	});

	it('preserves object-shaped stream errors in the message record', () => {
		const rec = new ExecutionRecorder();
		rec.record({
			type: 'error',
			error: {
				message: 'Node tool validation failed',
				code: 'NODE_TOOL_VALIDATION',
				details: { nodeType: 'n8n-nodes-base.httpRequestTool' },
			},
		} as never);
		rec.record({ type: 'finish', finishReason: 'error' } as StreamChunk);

		const record = rec.getMessageRecord();

		expect(record.error).toContain('Node tool validation failed');
		expect(record.error).toContain('NODE_TOOL_VALIDATION');
		expect(record.error).toContain('n8n-nodes-base.httpRequestTool');
	});

	it('scrubs secrets from Error-shaped stream errors', () => {
		const rec = new ExecutionRecorder();
		rec.record({
			type: 'error',
			error: new Error('Request failed with apiKey=super-secret-token'),
		} as never);
		rec.record({ type: 'finish', finishReason: 'error' } as StreamChunk);

		const record = rec.getMessageRecord();

		expect(record.error).toBe('Request failed with [REDACTED]');
	});
});

describe('ExecutionRecorder — node-tool {{$json.x}} resolution', () => {
	it('resolves a full-string {{$json.path}} expression using the LLM args', () => {
		const registry = buildToolRegistry([
			nodeTool('send_message', 'n8n-nodes-base.telegramTool', {
				resource: 'message',
				operation: 'sendMessage',
				chatId: '={{$json.chat_id}}',
				text: '={{ $json.text }}',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'send_message',
			input: { chat_id: '12345', text: 'hello there' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'send_message',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.nodeParameters).toEqual({
			resource: 'message',
			operation: 'sendMessage',
			chatId: '12345',
			text: 'hello there',
		});
	});

	it('resolves a nested {{$json.path.sub}} lookup', () => {
		const registry = buildToolRegistry([
			nodeTool('post', 'n8n-nodes-base.http', {
				url: '={{ $json.target.url }}',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'post',
			input: { target: { url: 'https://example.com/api' } },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'post',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect((tc.nodeParameters as Record<string, unknown>).url).toBe('https://example.com/api');
	});

	it('leaves the raw template in place when the path is missing', () => {
		const registry = buildToolRegistry([
			nodeTool('post', 'n8n-nodes-base.http', {
				url: '={{ $json.target.url }}',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'post',
			input: { target: {} },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'post',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect((tc.nodeParameters as Record<string, unknown>).url).toBe('={{ $json.target.url }}');
	});

	it('still resolves $fromAI calls when both styles are mixed', () => {
		const registry = buildToolRegistry([
			nodeTool('post', 'n8n-nodes-base.http', {
				url: "={{ $fromAI('endpoint', 'API endpoint', 'string') }}",
				body: '={{ $json.payload }}',
			}),
		]);
		const rec = new ExecutionRecorder(registry);

		rec.record({
			type: 'tool-call',
			toolCallId: 't1',
			toolName: 'post',
			input: { endpoint: 'https://api/x', payload: 'hi' },
		} as never);
		rec.record({
			type: 'tool-result',
			toolCallId: 't1',
			toolName: 'post',
			output: { ok: true },
		} as never);

		const tc = rec.getMessageRecord().timeline.find((e) => e.type === 'tool-call')!;
		expect(tc.nodeParameters).toEqual({
			url: 'https://api/x',
			body: 'hi',
		});
	});
});

describe('ExecutionRecorder — subagent-chunk', () => {
	it('attaches forwarded child chunks to the open delegate tool-call entry', () => {
		const recorder = new ExecutionRecorder();
		recorder.record(makeToolCallChunk('delegate_subagent', { goal: 'x' }, 'tc-parent'));
		recorder.record({
			type: 'subagent-chunk',
			taskName: 'research',
			taskPath: '/root/research_0',
			parentToolCallId: 'tc-parent',
			chunk: { type: 'text-delta', id: 't-1', delta: 'hello' },
		} as StreamChunk);
		recorder.record({
			type: 'subagent-chunk',
			taskName: 'research',
			taskPath: '/root/research_0',
			parentToolCallId: 'tc-parent',
			chunk: {
				type: 'tool-input-start',
				toolCallId: 'child-tc-1',
				toolName: 'web_search',
			},
		} as StreamChunk);
		recorder.record({
			type: 'tool-execution-end',
			toolCallId: 'tc-parent',
			toolName: 'delegate_subagent',
			isError: false,
			endTime: 2_000,
		});
		recorder.record(makeToolResultChunk('delegate_subagent', { status: 'completed' }, 'tc-parent'));

		const entry = recorder
			.getMessageRecord()
			.timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-parent');
		expect(entry).toMatchObject({
			childTrace: {
				text: 'hello',
				steps: [{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false }],
			},
		});
	});

	it.each(['text-delta', 'reasoning-delta'] as const)(
		'publishes capped child text and %s in snapshots',
		(type) => {
			vi.useFakeTimers();
			const onSnapshot = vi.fn();
			try {
				const recorder = new ExecutionRecorder(undefined, onSnapshot);
				recorder.record(makeToolCallChunk('delegate_subagent', {}, 'tc-parent'));
				// Neither delta lands on the boundary, so the second must be trimmed
				// rather than persisted whole.
				recorder.record({
					type: 'subagent-chunk',
					taskName: 'research',
					taskPath: '/root/research_0',
					parentToolCallId: 'tc-parent',
					chunk: { type: 'text-delta', id: 't-1', delta: 'a'.repeat(3_000) },
				} as StreamChunk);
				recorder.record({
					type: 'subagent-chunk',
					taskName: 'research',
					taskPath: '/root/research_0',
					parentToolCallId: 'tc-parent',
					chunk: { type, id: 't-1', delta: 'b'.repeat(3_000) },
				} as StreamChunk);
				recorder.record({
					type: 'subagent-chunk',
					taskName: 'research',
					taskPath: '/root/research_0',
					parentToolCallId: 'tc-parent',
					chunk: { type: 'text-delta', id: 't-1', delta: 'over budget' },
				} as StreamChunk);
				recorder.record({
					type: 'subagent-chunk',
					taskName: 'research',
					taskPath: '/root/research_0',
					parentToolCallId: 'tc-parent',
					chunk: {
						type: 'tool-input-start',
						toolCallId: 'child-tc-1',
						toolName: 'web_search',
					},
				} as StreamChunk);
				recorder.record({
					type: 'subagent-chunk',
					taskName: 'research',
					taskPath: '/root/research_0',
					parentToolCallId: 'tc-parent',
					chunk: {
						type: 'tool-execution-end',
						toolCallId: 'child-tc-1',
						toolName: 'web_search',
						isError: false,
						endTime: 1,
					},
				} as StreamChunk);

				vi.advanceTimersByTime(1_000);
				expect(onSnapshot).toHaveBeenCalledOnce();
				expect(onSnapshot.mock.lastCall?.[0][0]).toMatchObject({
					type: 'tool-call',
					childTrace: {
						text: type === 'text-delta' ? 'a'.repeat(3_000) + 'b'.repeat(1_000) : 'a'.repeat(3_000),
						reasoningSegments:
							type === 'reasoning-delta'
								? [expect.objectContaining({ id: 't-1', content: 'b'.repeat(1_000) })]
								: [],
						steps: [{ toolCallId: 'child-tc-1', running: false }],
					},
				});
				const entry = recorder
					.getMessageRecord()
					.timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-parent');
				expect(entry?.type).toBe('tool-call');
				if (entry?.type !== 'tool-call') return;
				expect(
					(entry.childTrace?.text ?? '').length +
						(entry.childTrace?.reasoningSegments.reduce(
							(total, segment) => total + segment.content.length,
							0,
						) ?? 0),
				).toBe(4_000);
				expect(entry.childTrace?.steps).toEqual([
					{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false },
				]);
			} finally {
				vi.useRealTimers();
			}
		},
	);

	it('settles child steps when the delegation closes via tool-result alone', () => {
		const recorder = new ExecutionRecorder();
		recorder.record(makeToolCallChunk('delegate_subagent', {}, 'tc-parent'));
		recorder.record({
			type: 'subagent-chunk',
			taskName: 'research',
			taskPath: '/root/research_0',
			parentToolCallId: 'tc-parent',
			chunk: {
				type: 'tool-input-start',
				toolCallId: 'child-tc-1',
				toolName: 'web_search',
			},
		} as StreamChunk);
		// No tool-execution-end for the parent — only the batched tool-result.
		recorder.record(makeToolResultChunk('delegate_subagent', { status: 'completed' }, 'tc-parent'));

		const entry = recorder
			.getMessageRecord()
			.timeline.find((e) => e.type === 'tool-call' && e.toolCallId === 'tc-parent');
		expect(entry?.type).toBe('tool-call');
		if (entry?.type !== 'tool-call') return;
		expect(entry.childTrace?.steps).toEqual([
			{ toolCallId: 'child-tc-1', toolName: 'web_search', running: false },
		]);
	});

	it('ignores a subagent-chunk with no matching open tool-call entry', () => {
		const recorder = new ExecutionRecorder();
		recorder.record({
			type: 'subagent-chunk',
			taskName: 'research',
			taskPath: '/root/research_0',
			parentToolCallId: 'missing',
			chunk: { type: 'text-delta', id: 't-1', delta: 'orphan' },
		} as StreamChunk);

		expect(recorder.getMessageRecord().timeline).toEqual([]);
	});
});

describe('ExecutionRecorder — durable timeline events', () => {
	it('emits replacing live snapshots without splitting the final response', () => {
		vi.useFakeTimers();
		try {
			const snapshots: TimelineEvent[][] = [];
			const recorder = new ExecutionRecorder(undefined, (timeline) => snapshots.push(timeline));
			recorder.record({ type: 'text-delta', id: 'text-1', delta: 'First' });
			vi.advanceTimersByTime(999);
			expect(snapshots).toEqual([]);
			vi.advanceTimersByTime(1);
			expect(snapshots).toEqual([[expect.objectContaining({ type: 'text', content: 'First' })]]);

			recorder.record({ type: 'text-delta', id: 'text-1', delta: ' second' });
			vi.advanceTimersByTime(1_000);

			expect(snapshots).toEqual([
				[expect.objectContaining({ type: 'text', content: 'First' })],
				[expect.objectContaining({ type: 'text', content: 'First second' })],
			]);
			const record = recorder.getMessageRecord();
			expect(record.assistantResponse).toBe('First second');
			expect(record.timeline).toEqual([
				expect.objectContaining({ type: 'text', content: 'First second' }),
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('emits a tool snapshot when execution starts and updates it on completion', () => {
		const snapshots: TimelineEvent[][] = [];
		const recorder = new ExecutionRecorder(undefined, (timeline) => snapshots.push(timeline));

		recorder.record({ type: 'text-delta', id: 'text-1', delta: 'Checking' });
		expect(snapshots).toEqual([]);

		recorder.record({
			type: 'tool-call',
			toolCallId: 'tool-1',
			toolName: 'lookup',
			input: { id: 1 },
		} as StreamChunk);
		expect(snapshots).toEqual([[expect.objectContaining({ type: 'text', content: 'Checking' })]]);

		recorder.record({
			type: 'tool-execution-start',
			toolCallId: 'tool-1',
			toolName: 'lookup',
			startTime: 10,
		});
		expect(snapshots[1]?.[1]).toMatchObject({
			type: 'tool-call',
			startTime: 10,
			endTime: 0,
		});

		recorder.record({
			type: 'tool-execution-end',
			toolCallId: 'tool-1',
			toolName: 'lookup',
			isError: false,
			endTime: 20,
		});
		recorder.record({
			type: 'tool-result',
			toolCallId: 'tool-1',
			toolName: 'lookup',
			output: { name: 'Ada' },
		});

		expect(snapshots).toHaveLength(4);
		expect(snapshots[2]?.[1]).toMatchObject({
			type: 'tool-call',
			endTime: 20,
			output: undefined,
		});
		expect(snapshots[3]?.[1]).toMatchObject({
			type: 'tool-call',
			endTime: 20,
			output: { name: 'Ada' },
		});
	});

	it('unwraps call_tool calls to the target workflow tool name, input, and registry metadata', () => {
		const registry = new Map([
			[
				'notify_team',
				{
					kind: 'workflow' as const,
					workflowId: 'wf-1',
					workflowName: 'Notify Team',
					triggerType: 'executeWorkflowTrigger',
				},
			],
		]);
		const recorder = new ExecutionRecorder(registry);
		recorder.record({
			type: 'tool-call',
			toolCallId: 'tc-catalog',
			toolName: 'call_tool',
			input: { tool: 'notify_team', arguments: { id: '42', data: { reason: 'outage' } } },
		} as StreamChunk);
		recorder.record({
			type: 'tool-result',
			toolCallId: 'tc-catalog',
			toolName: 'call_tool',
			output: { executionId: 'exec-99', ok: true },
		});

		const result = recorder.getMessageRecord();
		expect(result.timeline).toEqual([
			expect.objectContaining({
				type: 'tool-call',
				kind: 'workflow',
				name: 'notify_team',
				toolCallId: 'tc-catalog',
				input: { id: '42', data: { reason: 'outage' } },
				workflowId: 'wf-1',
				workflowName: 'Notify Team',
				workflowExecutionId: 'exec-99',
				success: true,
			}),
		]);
	});
});
