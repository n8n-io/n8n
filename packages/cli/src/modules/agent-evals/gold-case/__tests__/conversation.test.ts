import type {
	AgentUserContext,
	AgentUserProxy,
	AgentUserReply,
} from '@n8n/instance-ai/simulated-user';

import {
	DEFAULT_CONVERSATION_LIMITS,
	runSimulatedConversation,
	type GoldCaseSeed,
	type TurnOutcome,
} from '../conversation';

// A simulated user that answers from a queue, and keeps what it was asked.
const scriptedUser = (replies: AgentUserReply[]) => {
	const asked: AgentUserContext[] = [];
	const user: AgentUserProxy = {
		nextMessage: vi.fn(async (context: AgentUserContext): Promise<AgentUserReply> => {
			asked.push(structuredClone(context));
			return replies.shift() ?? { kind: 'done' };
		}),
	};
	return { user, asked };
};

// An agent that answers from a queue. After the queue it gives a new reply each time.
const replyingAgent = (...responses: string[]) => {
	let count = 0;
	return vi.fn(async (_message: string): Promise<TurnOutcome> => {
		count++;
		return {
			kind: 'reply',
			response: responses.shift() ?? `reply ${count}`,
			executionId: `exec-${count}`,
		};
	});
};

const goldCase: GoldCaseSeed = {
	goal: 'Get the order sent express',
	userMessages: ['Where is my order?'],
};

describe('runSimulatedConversation', () => {
	it('has the limits that the plan names', () => {
		expect(DEFAULT_CONVERSATION_LIMITS).toEqual({ maxTurns: 8, maxRepeats: 2 });
	});

	it('sends the first original message as it was', async () => {
		const executeTurn = replyingAgent('Here it is.');
		const { user } = scriptedUser([{ kind: 'done' }]);

		await runSimulatedConversation({
			user,
			executeTurn,
			goldCase: { goal: 'g', userMessages: ['  Where is my order?  ', 'later'] },
		});

		expect(executeTurn.mock.calls[0][0]).toBe('  Where is my order?  ');
	});

	it.each([[[]], [['']], [['   ']]])(
		'rejects a gold case with the first message %j, and calls nothing',
		async (userMessages) => {
			const executeTurn = replyingAgent();
			const { user } = scriptedUser([]);

			await expect(
				runSimulatedConversation({ user, executeTurn, goldCase: { goal: 'g', userMessages } }),
			).rejects.toThrow('a gold case needs a first user message');
			expect(executeTurn).not.toHaveBeenCalled();
			expect(user.nextMessage).not.toHaveBeenCalled();
		},
	);

	it('stops with goal_reached when the simulated user is done, also after the first reply', async () => {
		const { user } = scriptedUser([{ kind: 'done' }]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent('Shipped.'),
			goldCase,
		});

		expect(result.stopReason).toBe('goal_reached');
		expect(result.turns).toEqual([
			{ userMessage: 'Where is my order?', response: 'Shipped.', executionId: 'exec-1' },
		]);
	});

	it('asks the simulated user with the goal, the transcript so far and the original messages', async () => {
		const { user, asked } = scriptedUser([
			{ kind: 'message', message: 'Make it express' },
			{ kind: 'done' },
		]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent('It ships tomorrow.', 'Done, express it is.'),
			goldCase: {
				goal: 'Get the order sent express',
				userMessages: ['Where is my order?', 'Make it express'],
			},
		});

		expect(result.turns.map((turn) => turn.userMessage)).toEqual([
			'Where is my order?',
			'Make it express',
		]);
		expect(asked).toHaveLength(2);
		expect(asked[0]).toMatchObject({
			goal: 'Get the order sent express',
			transcript: [
				{ role: 'user', text: 'Where is my order?' },
				{ role: 'assistant', text: 'It ships tomorrow.' },
			],
			earlierSessions: [],
			guidance: ['Where is my order?', 'Make it express'],
		});
		expect(asked[0].dataSetup).toEqual(expect.any(String));
		expect(asked[1].transcript).toHaveLength(4);
	});

	it('stops with turn_limit and does not ask the user after the last turn', async () => {
		const { user } = scriptedUser([
			{ kind: 'message', message: 'one' },
			{ kind: 'message', message: 'two' },
			{ kind: 'message', message: 'three' },
		]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent(),
			goldCase,
			limits: { maxTurns: 3 },
		});

		expect(result.stopReason).toBe('turn_limit');
		expect(result.turns).toHaveLength(3);
		expect(user.nextMessage).toHaveBeenCalledTimes(2);
	});

	it('stops with stuck when the agent gives the same reply twice in a row, ignoring case and spacing', async () => {
		const { user } = scriptedUser([
			{ kind: 'message', message: 'please' },
			{ kind: 'message', message: 'again' },
		]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent('Sorry, I can not help.', '  SORRY, I can not   help. '),
			goldCase,
		});

		expect(result.stopReason).toBe('stuck');
		expect(result.turns).toHaveLength(2);
		expect(user.nextMessage).toHaveBeenCalledTimes(1);
	});

	it('counts two empty replies as the same reply', async () => {
		const { user } = scriptedUser([{ kind: 'message', message: 'hello?' }]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent('', ''),
			goldCase,
		});

		expect(result.stopReason).toBe('stuck');
	});

	it('uses maxRepeats for the stuck check', async () => {
		const { user } = scriptedUser([
			{ kind: 'message', message: 'a' },
			{ kind: 'message', message: 'b' },
			{ kind: 'message', message: 'c' },
		]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: replyingAgent('same', 'same', 'same'),
			goldCase,
			limits: { maxRepeats: 3 },
		});

		expect(result.stopReason).toBe('stuck');
		expect(result.turns).toHaveLength(3);
	});

	it('stops with stuck when the simulated user repeats its last message', async () => {
		const { user } = scriptedUser([
			{ kind: 'message', message: 'Make it express' },
			{ kind: 'message', message: ' make it EXPRESS ' },
		]);

		const result = await runSimulatedConversation({ user, executeTurn: replyingAgent(), goldCase });

		expect(result.stopReason).toBe('stuck');
		expect(result.turns).toHaveLength(2);
	});

	it('stops with agent_error, keeps the error text and the turns before it', async () => {
		const outcomes: TurnOutcome[] = [
			{ kind: 'reply', response: 'ok', executionId: 'exec-1' },
			{ kind: 'error', source: 'agent', message: 'model failed' },
		];
		const { user } = scriptedUser([{ kind: 'message', message: 'next' }]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: async () =>
				outcomes.shift() ?? { kind: 'error', source: 'setup', message: 'none' },
			goldCase,
		});

		expect(result).toMatchObject({ stopReason: 'agent_error', error: 'model failed' });
		expect(result.turns).toHaveLength(1);
	});

	it('stops with setup_error when the turn could not be measured', async () => {
		const { user } = scriptedUser([]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: async () => ({ kind: 'error', source: 'setup', message: 'overloaded' }),
			goldCase,
		});

		expect(result).toMatchObject({ stopReason: 'setup_error', error: 'overloaded' });
	});

	it('treats a throwing turn executor as setup_error', async () => {
		const { user } = scriptedUser([]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: async () => await Promise.reject(new Error('socket closed')),
			goldCase,
		});

		expect(result).toMatchObject({ stopReason: 'setup_error', error: 'socket closed' });
		expect(result.turns).toEqual([]);
	});

	it('stops with needs_approval', async () => {
		const { user } = scriptedUser([]);

		const result = await runSimulatedConversation({
			user,
			executeTurn: async () => ({ kind: 'needs_approval' }),
			goldCase,
		});

		expect(result).toMatchObject({ stopReason: 'needs_approval', turns: [] });
	});

	it('stops with user_error when the simulated user fails or throws', async () => {
		const failing = scriptedUser([{ kind: 'error', error: 'model down' }]);
		expect(
			await runSimulatedConversation({
				user: failing.user,
				executeTurn: replyingAgent(),
				goldCase,
			}),
		).toMatchObject({ stopReason: 'user_error', error: 'model down' });

		const throwing: AgentUserProxy = {
			nextMessage: async () => await Promise.reject(new Error('boom')),
		};
		expect(
			await runSimulatedConversation({ user: throwing, executeTurn: replyingAgent(), goldCase }),
		).toMatchObject({ stopReason: 'user_error', error: 'boom' });
	});
});
