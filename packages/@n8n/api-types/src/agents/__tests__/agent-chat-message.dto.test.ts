import { MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE } from '../agent-chat-attachments.constants';
import { AgentChatMessageDto, AgentPreviewChatMessageDto, SystemAgentChatMessageDto } from '../dto';

describe('AgentChatMessageDto', () => {
	const attachment = {
		fileName: 'photo.png',
		mimeType: 'image/png',
		data: Buffer.from([1, 2, 3]).toString('base64'),
	};

	it('accepts a message with attachments', () => {
		const result = AgentChatMessageDto.safeParse({
			message: 'look',
			attachments: [attachment],
		});
		expect(result.success).toBe(true);
	});

	it('accepts an attachment-only payload with empty message text', () => {
		const result = AgentChatMessageDto.safeParse({ message: '', attachments: [attachment] });
		expect(result.success).toBe(true);
	});

	it('requires a session when a valid client message UUID is supplied', () => {
		const messageId = 'C4B02D7B-2088-41CE-9C6B-FAF8C7B83D8A';
		const payload = { message: 'Hello', sessionId: 'session-1', messageId };
		expect(AgentChatMessageDto.parse(payload)).toEqual(payload);
		expect(new AgentChatMessageDto(payload)).toMatchObject(payload);
		for (const invalid of [
			{ ...payload, sessionId: undefined },
			{ ...payload, sessionId: '' },
			{ ...payload, messageId: 'invalid' },
			{ ...payload, messageId: '' },
		]) {
			expect(AgentChatMessageDto.safeParse(invalid).success).toBe(false);
			expect(() => AgentChatMessageDto.parse(invalid)).toThrow();
		}
	});

	it('rejects a payload with neither message text nor attachments', () => {
		expect(AgentChatMessageDto.safeParse({ message: '' }).success).toBe(false);
		expect(AgentChatMessageDto.safeParse({ message: '   ' }).success).toBe(false);
		expect(AgentChatMessageDto.safeParse({ message: '   ', attachments: [] }).success).toBe(false);
	});

	it('rejects base64 data above the 10 MB cap', () => {
		const result = AgentChatMessageDto.safeParse({
			message: '',
			attachments: [{ ...attachment, data: 'a'.repeat(14_000_001) }],
		});
		expect(result.success).toBe(false);
	});

	it('rejects more attachments than the per-message cap', () => {
		const result = AgentChatMessageDto.safeParse({
			message: '',
			attachments: Array.from(
				{ length: MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE + 1 },
				() => attachment,
			),
		});
		expect(result.success).toBe(false);
	});

	it('accepts an object client context and keeps it in the parsed payload', () => {
		const clientContext = { timeZone: 'Europe/Helsinki', nested: { ids: ['a', 'b'] }, flag: null };
		const payload = { message: 'hello', clientContext };
		expect(AgentChatMessageDto.parse(payload)).toEqual(payload);
		expect(AgentChatMessageDto.safeParse({ message: 'hello', clientContext: {} }).success).toBe(
			true,
		);
	});

	it('accepts a payload without a client context', () => {
		const parsed = AgentChatMessageDto.parse({ message: 'hello' });
		expect(parsed).not.toHaveProperty('clientContext');
	});

	it.each([
		['null', null],
		['an array', [{ timeZone: 'UTC' }]],
		['a string', 'UTC'],
		['a number', 1],
		['a boolean', true],
	])('rejects a client context that is %s', (_label, clientContext) => {
		expect(AgentChatMessageDto.safeParse({ message: 'hello', clientContext }).success).toBe(false);
	});

	it('rejects attachments with empty fileName or mimeType', () => {
		expect(
			AgentChatMessageDto.safeParse({
				message: '',
				attachments: [{ ...attachment, fileName: '' }],
			}).success,
		).toBe(false);
		expect(
			AgentChatMessageDto.safeParse({
				message: '',
				attachments: [{ ...attachment, mimeType: '' }],
			}).success,
		).toBe(false);
	});
});

describe('schedule test fields', () => {
	const attachment = {
		fileName: 'photo.png',
		mimeType: 'image/png',
		data: Buffer.from([1, 2, 3]).toString('base64'),
	};

	it('accepts a task id only on the first message of a new session', () => {
		expect(
			AgentPreviewChatMessageDto.safeParse({
				message: 'Summarize',
				newSession: true,
				testTaskId: 'task-1',
			}).success,
		).toBe(true);
		expect(
			AgentPreviewChatMessageDto.safeParse({ message: 'Summarize', testTaskId: 'task-1' }).success,
		).toBe(false);
		expect(
			AgentPreviewChatMessageDto.safeParse({
				message: 'Summarize',
				newSession: true,
				testTaskId: '',
			}).success,
		).toBe(false);
	});

	it('accepts only the schedule objective with a task id', () => {
		const test = { newSession: true, testTaskId: 'task-1' };
		expect(AgentPreviewChatMessageDto.safeParse({ ...test, message: '  ' }).success).toBe(false);
		expect(
			AgentPreviewChatMessageDto.safeParse({ ...test, message: '', attachments: [attachment] })
				.success,
		).toBe(false);
		expect(
			AgentPreviewChatMessageDto.safeParse({
				...test,
				message: 'Summarize',
				attachments: [attachment],
			}).success,
		).toBe(false);
	});

	it('accepts a valid task timezone only with a task id', () => {
		const test = { message: 'Summarize', newSession: true, testTaskId: 'task-1' };
		const parsed = AgentPreviewChatMessageDto.safeParse({ ...test, taskTimezone: 'Europe/Berlin' });
		expect(parsed.success && parsed.data.taskTimezone).toBe('Europe/Berlin');
		expect(AgentPreviewChatMessageDto.safeParse({ ...test, taskTimezone: null }).success).toBe(
			true,
		);
		expect(
			AgentPreviewChatMessageDto.safeParse({ ...test, taskTimezone: 'Not/AZone' }).success,
		).toBe(false);
		expect(
			AgentPreviewChatMessageDto.safeParse({ message: 'Hi', taskTimezone: 'Europe/Berlin' })
				.success,
		).toBe(false);
	});

	it('drops the schedule test fields from an n8n Chat message', () => {
		const parsed = AgentChatMessageDto.parse({
			message: 'Summarize',
			newSession: true,
			testTaskId: 'task-1',
			taskTimezone: 'Europe/Berlin',
		});
		expect(parsed).not.toHaveProperty('testTaskId');
		expect(parsed).not.toHaveProperty('taskTimezone');
	});
});

describe('chat message mode', () => {
	it('accepts a test run only in the preview chat', () => {
		expect(AgentPreviewChatMessageDto.parse({ message: 'Hi', mode: 'test' })).toMatchObject({
			mode: 'test',
		});
		expect(AgentPreviewChatMessageDto.safeParse({ message: 'Hi', mode: 'live' }).success).toBe(
			true,
		);
	});

	it.each([
		['n8n Chat', AgentChatMessageDto],
		['a system agent', SystemAgentChatMessageDto],
	])('rejects a test run in %s instead of running it live', (_surface, dto) => {
		const payload = { message: 'Hi', sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e' };
		expect(dto.safeParse({ ...payload, mode: 'test' }).success).toBe(false);
		expect(dto.safeParse({ ...payload, mode: 'live' }).success).toBe(true);
		expect(dto.safeParse(payload).success).toBe(true);
	});

	it('keeps the message rules in the preview chat', () => {
		expect(AgentPreviewChatMessageDto.safeParse({ message: '  ', mode: 'test' }).success).toBe(
			false,
		);
	});
});
