import { CHAT_MESSAGE_STATUS, TOOL_CALL_STATE } from '../constants';
import type { ChatMessage, ToolCall } from '../types';
import { settleRejectedToolInputs } from '../toolInputValidation';

function rejectedCall(): ToolCall {
	return {
		tool: 'search_text',
		toolCallId: 'tc-bad',
		state: TOOL_CALL_STATE.DONE,
		inputRejected: true,
	};
}

function assistant(
	id: string,
	status: ChatMessage['status'],
	toolCalls: ToolCall[] = [],
): ChatMessage {
	return { id, role: 'assistant', content: '', status, toolCalls };
}

function user(id: string, continuesRun?: boolean): ChatMessage {
	return {
		id,
		role: 'user',
		content: 'text',
		status: CHAT_MESSAGE_STATUS.SUCCESS,
		...(continuesRun && { continuesRun }),
	};
}

describe('settleRejectedToolInputs', () => {
	it('keeps a rejected call quiet while a message after a steering message streams', () => {
		const rejected = rejectedCall();
		const chat = [
			user('u1'),
			assistant('a1', CHAT_MESSAGE_STATUS.SUCCESS, [rejected]),
			user('u2', true),
			assistant('a2', CHAT_MESSAGE_STATUS.STREAMING),
		];

		settleRejectedToolInputs(chat);

		expect(rejected.state).toBe(TOOL_CALL_STATE.DONE);
	});

	it('keeps a rejected call quiet while a call after a steering message is suspended', () => {
		const rejected = rejectedCall();
		const suspended: ToolCall = {
			tool: 'calculator',
			toolCallId: 'tc-approval',
			state: TOOL_CALL_STATE.SUSPENDED,
		};
		const chat = [
			user('u1'),
			assistant('a1', CHAT_MESSAGE_STATUS.SUCCESS, [rejected]),
			user('u2', true),
			assistant('a2', CHAT_MESSAGE_STATUS.SUCCESS, [suspended]),
		];

		settleRejectedToolInputs(chat);

		expect(rejected.state).toBe(TOOL_CALL_STATE.DONE);
	});

	it('ends the open turn at a user message that starts a new turn', () => {
		const rejected = rejectedCall();
		const chat = [
			user('u1'),
			assistant('a1', CHAT_MESSAGE_STATUS.SUCCESS, [rejected]),
			user('u2'),
			assistant('a2', CHAT_MESSAGE_STATUS.STREAMING),
		];

		settleRejectedToolInputs(chat);

		expect(rejected.state).toBe(TOOL_CALL_STATE.ERROR);
	});

	it('shows an error when the run ends after a steering message without a retry', () => {
		const rejected = rejectedCall();
		const chat = [
			user('u1'),
			assistant('a1', CHAT_MESSAGE_STATUS.SUCCESS, [rejected]),
			user('u2', true),
			assistant('a2', CHAT_MESSAGE_STATUS.SUCCESS),
		];

		settleRejectedToolInputs(chat);

		expect(rejected.state).toBe(TOOL_CALL_STATE.ERROR);
	});
});
