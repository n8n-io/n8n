import type {
	AgentSessionDetail,
	AgentSessionTurn,
} from '@/modules/agents/agent-context.contracts';

import { buildSessionTranscript } from '../session-goal-transcript';

const turn = (overrides: Partial<AgentSessionTurn> = {}): AgentSessionTurn => ({
	id: 'turn-1',
	status: 'success',
	userMessage: null,
	model: null,
	duration: 100,
	totalTokens: null,
	error: null,
	timeline: null,
	...overrides,
});

const session = (executions: AgentSessionTurn[]): AgentSessionDetail => ({
	thread: {
		id: 'thread-1',
		agentId: 'agent-1',
		agentName: 'Agent',
		title: null,
		sessionNumber: 1,
		createdAt: new Date(0),
		updatedAt: new Date(0),
	},
	executions,
});

const text = (content: string) => ({ type: 'text' as const, content, timestamp: 1 });

describe('buildSessionTranscript', () => {
	it('returns null for a session with no executions', () => {
		expect(buildSessionTranscript(session([]))).toBeNull();
	});

	it('returns null when no turn has a user message', () => {
		const transcript = buildSessionTranscript(session([turn({ timeline: [text('Hello')] })]));
		expect(transcript).toBeNull();
	});

	it('still returns a transcript when the agent gave no answer', () => {
		const transcript = buildSessionTranscript(
			session([turn({ userMessage: 'Book a room', status: 'error', error: 'model failed' })]),
		);
		expect(transcript).toContain('User: Book a room');
		expect(transcript).toContain('error=model failed');
	});

	it('shows the user message, the assistant text and a failed tool call with its status', () => {
		const transcript = buildSessionTranscript(
			session([
				turn({
					userMessage: 'Find the invoice',
					timeline: [
						{
							type: 'tool-call',
							kind: 'tool',
							name: 'search',
							toolCallId: 'c1',
							input: { q: 'invoice' },
							output: { error: 'not found' },
							startTime: 1,
							endTime: 2,
							success: false,
						},
						text('Done, I found it.'),
					],
				}),
			]),
		);
		expect(transcript).toContain('User: Find the invoice');
		expect(transcript).toContain('Assistant: Done, I found it.');
		expect(transcript).toContain('Tool call: search');
		expect(transcript).toContain('failed');
		expect(transcript).toContain('not found');
	});

	it('keeps the first turn and the newest turns, and marks the omitted middle', () => {
		const pad = 'x'.repeat(3_000);
		const turns = Array.from({ length: 30 }, (_, i) =>
			turn({
				id: `turn-${i}`,
				userMessage: `${i === 0 ? 'FIRST-TURN' : i === 29 ? 'LAST-TURN' : `middle-${i}`} ${pad}`,
			}),
		);

		const transcript = buildSessionTranscript(session(turns), 20_000) ?? '';

		expect(transcript).toContain('FIRST-TURN');
		expect(transcript).toContain('LAST-TURN');
		expect(transcript).toContain('earlier turns omitted');
		expect(transcript).not.toContain('middle-1 ');
		expect(transcript.length).toBeLessThanOrEqual(20_000);
	});

	it('cuts a single turn that is over the limit', () => {
		const transcript = buildSessionTranscript(
			session([turn({ userMessage: 'y'.repeat(3_900), timeline: [text('z'.repeat(3_900))] })]),
			2_000,
		);
		expect(transcript?.length).toBeLessThanOrEqual(2_000);
		expect(transcript).toContain('[truncated]');
	});
});
