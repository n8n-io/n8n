import type { AgentPersistedMessageDto } from '@n8n/api-types';

import { convertDbMessages } from '../messageMappers';

describe('convertDbMessages — execution errors', () => {
	it('renders the recorded run error as its own error bubble after the transcript', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [{ type: 'text', text: 'partial output' }],
				executionId: 'exec-1',
				executionStatus: 'error',
				executionError: 'The model stream stalled: no data received for 90 seconds.',
			},
		];

		const messages = convertDbMessages(dbMessages);

		expect(messages).toHaveLength(2);
		expect(messages[0]).toMatchObject({ content: 'partial output', status: 'error' });
		expect(messages[0].errorNotice).toBeUndefined();
		expect(messages[1]).toMatchObject({
			role: 'assistant',
			content: 'The model stream stalled: no data received for 90 seconds.',
			status: 'error',
			errorNotice: true,
			executionId: 'exec-1',
		});
	});

	it('gives a message without an id the same id on every load', () => {
		const dbMessages = [
			{ role: 'user', content: [{ type: 'text', text: 'Hi' }], executionId: 'exec-1' },
			{
				role: 'assistant',
				content: [{ type: 'text', text: 'Hello' }],
				executionId: 'exec-1',
				executionStatus: 'error',
				executionError: 'Failed.',
			},
		] as AgentPersistedMessageDto[];

		const ids = convertDbMessages(dbMessages).map(({ id }) => id);

		expect(ids).toEqual(['exec-1:0', 'exec-1:1', 'exec-1:1:error']);
		expect(convertDbMessages(dbMessages).map(({ id }) => id)).toEqual(ids);
	});

	it('keeps a model guardrail stop code on the assistant message', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [],
				executionId: 'exec-1',
				executionStatus: 'success',
				guardrailStopCode: 'guardrail.pii.pii_1',
			},
		];

		const messages = convertDbMessages(dbMessages);

		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			role: 'assistant',
			content: '',
			guardrailStopCode: 'guardrail.pii.pii_1',
			executionId: 'exec-1',
		});
		expect(messages[0]?.errorNotice).toBeUndefined();
	});

	it('renders an error bubble even when the errored turn produced no content', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [],
				executionId: 'exec-1',
				executionStatus: 'error',
				executionError: 'fetch failed',
			},
		];

		const messages = convertDbMessages(dbMessages);

		// Only the error bubble, as the live stream shows it: an empty reply bubble
		// above it would move the error down after the reload.
		expect(messages).toHaveLength(1);
		expect(messages[0]).toMatchObject({
			role: 'assistant',
			content: 'fetch failed',
			status: 'error',
			errorNotice: true,
			executionId: 'exec-1',
		});
	});

	it('keeps the empty reply of a failed turn that carries a background job signal', () => {
		const backgroundTaskSignal = {
			kind: 'received',
			tasks: [{ taskId: 'task-1', title: 'Check the inbox', status: 'completed' }],
		} as unknown as AgentPersistedMessageDto['backgroundTaskSignal'];
		const messages = convertDbMessages([
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [],
				executionId: 'exec-1',
				executionStatus: 'error',
				executionError: 'fetch failed',
				backgroundTaskSignal,
			},
		]);

		// The signal draws the job card, so the reply stays above the error bubble.
		expect(messages).toHaveLength(2);
		expect(messages[0]).toMatchObject({ backgroundJobSignal: backgroundTaskSignal });
		expect(messages[1]).toMatchObject({ content: 'fetch failed', errorNotice: true });
	});

	it('adds no error bubble to successful turns', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [{ type: 'text', text: 'all done' }],
				executionId: 'exec-1',
				executionStatus: 'success',
			},
		];

		expect(convertDbMessages(dbMessages)).toHaveLength(1);
	});
});

describe('convertDbMessages — stopped executions', () => {
	it('shows one stop notice after all partial output from the execution', () => {
		const dbMessages: AgentPersistedMessageDto[] = [
			{
				id: 'input',
				role: 'user',
				content: [{ type: 'text', text: 'Start' }],
				executionId: 'exec-1',
				executionStatus: 'cancelled',
			},
			{
				id: 'partial-1',
				role: 'assistant',
				content: [{ type: 'text', text: 'Working' }],
				executionId: 'exec-1',
				executionStatus: 'cancelled',
			},
			{
				id: 'partial-2',
				role: 'assistant',
				content: [{ type: 'text', text: 'More work' }],
				executionId: 'exec-1',
				executionStatus: 'cancelled',
			},
		];

		const messages = convertDbMessages(dbMessages);

		expect(messages.map(({ content }) => content)).toEqual(['Start', 'Working', 'More work', '']);
		expect(messages.at(-1)).toMatchObject({
			id: 'exec-1:stopped',
			role: 'assistant',
			executionId: 'exec-1',
		});
	});

	it('shows a notice when the execution stopped before any assistant output', () => {
		const messages = convertDbMessages([
			{
				id: 'input',
				role: 'user',
				content: [{ type: 'text', text: 'Start' }],
				executionId: 'exec-1',
			},
			{
				id: 'exec-1:assistant',
				role: 'assistant',
				content: [],
				executionId: 'exec-1',
				executionStatus: 'cancelled',
			},
		]);

		expect(messages.at(-1)).toMatchObject({
			id: 'exec-1:stopped',
			content: '',
			executionId: 'exec-1',
		});
	});

	it('settles unfinished tool steps while preserving completed work', () => {
		const messages = convertDbMessages([
			{
				id: 'output',
				role: 'assistant',
				executionId: 'exec-1',
				executionStatus: 'cancelled',
				content: [
					{
						type: 'tool-call',
						toolCallId: 'completed',
						toolName: 'work',
						state: 'resolved',
						output: 'Done',
					},
					{ type: 'tool-call', toolCallId: 'unfinished', toolName: 'work', input: {} },
				],
			},
		]);

		expect(messages[0].toolCalls).toEqual([
			expect.objectContaining({ toolCallId: 'completed', state: 'done' }),
			expect.objectContaining({ toolCallId: 'unfinished', state: 'cancelled' }),
		]);
	});

	it('keeps the notice with the stopped execution when a later turn succeeds', () => {
		const messages = convertDbMessages([
			{
				id: 'partial',
				role: 'assistant',
				content: [],
				executionId: 'exec-1',
				executionStatus: 'cancelled',
			},
			{
				id: 'later',
				role: 'assistant',
				content: [{ type: 'text', text: 'Done' }],
				executionId: 'exec-2',
				executionStatus: 'success',
			},
		]);

		expect(messages.map(({ id }) => id)).toEqual(['partial', 'exec-1:stopped', 'later']);
	});
});
