import type {
	AgentSessionDetail,
	AgentSessionTurn,
} from '@/modules/agents/agent-context.contracts';

import { SESSION_TRANSCRIPT_MAX_CHARS, buildSessionTranscript } from '../session-goal-transcript';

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

	describe('a long session with many large tool calls', () => {
		const heavyCalls = () =>
			Array.from({ length: 16 }, (_, i) => ({
				type: 'tool-call' as const,
				kind: 'tool' as const,
				name: `search-${i}`,
				toolCallId: `call-${i}`,
				input: { q: `query ${i} ${'q'.repeat(2_500)}` },
				output: { rows: 'r'.repeat(2_500) },
				startTime: 1,
				endTime: 2,
				success: true,
			}));

		it('keeps the goal and the final answer of a single turn that is over the limit', () => {
			const transcript =
				buildSessionTranscript(
					session([
						turn({
							userMessage: 'GOAL: find the cheapest flight',
							timeline: [...heavyCalls(), text('FINAL ANSWER: flight 12 is the cheapest.')],
						}),
					]),
				) ?? '';

			expect(transcript).toContain('GOAL: find the cheapest flight');
			expect(transcript).toContain('FINAL ANSWER: flight 12 is the cheapest.');
			expect(transcript.length).toBeLessThanOrEqual(SESSION_TRANSCRIPT_MAX_CHARS);
		});

		it('keeps the final answer of the newest turn when the first turn is over the limit', () => {
			const transcript =
				buildSessionTranscript(
					session([
						turn({
							id: 'turn-a',
							userMessage: 'GOAL: find the cheapest flight',
							timeline: heavyCalls(),
						}),
						turn({
							id: 'turn-b',
							userMessage: 'Thanks, now book it.',
							timeline: [text('FINAL ANSWER: booked flight 12.')],
						}),
					]),
				) ?? '';

			expect(transcript).toContain('GOAL: find the cheapest flight');
			expect(transcript).toContain('FINAL ANSWER: booked flight 12.');
			expect(transcript.length).toBeLessThanOrEqual(SESSION_TRANSCRIPT_MAX_CHARS);
		});
	});
});
