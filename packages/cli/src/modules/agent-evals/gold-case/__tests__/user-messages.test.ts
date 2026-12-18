import type { AgentSessionDetail } from '@/modules/agents/agent-context.contracts';

import { userMessagesOf } from '../user-messages';

const turn = (userMessage: string | null) => ({
	id: 'e',
	status: 'success' as const,
	userMessage,
	model: null,
	duration: 0,
	totalTokens: null,
	error: null,
	timeline: null,
});

const session = (messages: Array<string | null>): AgentSessionDetail => ({
	thread: {
		id: 't',
		agentId: 'a',
		agentName: 'Agent',
		title: null,
		sessionNumber: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	},
	executions: messages.map(turn),
});

describe('userMessagesOf', () => {
	it('returns the user messages in order', () => {
		expect(userMessagesOf(session(['First', 'Second']))).toEqual(['First', 'Second']);
	});

	it('trims messages and skips null and blank ones', () => {
		expect(userMessagesOf(session(['  First  ', null, '   ', 'Second']))).toEqual([
			'First',
			'Second',
		]);
	});

	it('returns an empty list for a session without user messages', () => {
		expect(userMessagesOf(session([null]))).toEqual([]);
	});
});
