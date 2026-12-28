import type {
	AgentUserContext,
	AgentUserProxy,
	AgentUserReply,
	AgentUserTurn,
} from '@n8n/instance-ai/simulated-user';
import { UnexpectedError } from '@n8n/errors';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

export type StopReason =
	| 'goal_reached'
	| 'turn_limit'
	| 'stuck'
	| 'agent_error'
	| 'setup_error'
	| 'needs_approval'
	| 'user_error';

export interface ConversationLimits {
	/** The most turns (one user message and one agent reply) that a conversation runs. */
	maxTurns: number;
	/** The same agent reply this many times in a row means the agent is stuck. Two or more. */
	maxRepeats: number;
}

export const DEFAULT_CONVERSATION_LIMITS: ConversationLimits = { maxTurns: 8, maxRepeats: 2 };

/** What one turn of the agent gave back. */
export type TurnOutcome =
	| { kind: 'reply'; response: string; executionId: string }
	/**
	 * `agent`: the agent or its model failed at the task. `setup`: the turn could not be measured, for
	 * example because the provider, the session or the configuration failed.
	 */
	| { kind: 'error'; source: 'agent' | 'setup'; message: string }
	| { kind: 'needs_approval' };

export type ExecuteTurn = (message: string) => Promise<TurnOutcome>;

export interface GoldCaseSeed {
	/** What the user wanted. The simulated user works toward it. */
	goal: string;
	/** The messages of the original conversation. The first one opens the replay as it was. */
	userMessages: string[];
}

export interface ConversationTurn {
	userMessage: string;
	response: string;
	executionId: string;
}

export interface ConversationResult {
	/** The turns that got a reply. A turn that failed is not in this list. */
	turns: ConversationTurn[];
	stopReason: StopReason;
	/** The reason of a stop that is an error. */
	error?: string;
}

const GOLD_CASE_WORLD =
	'The conversation is with a business AI agent. It works with the same real data as in the original conversation.';

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

// The agent gave the same reply `maxRepeats` times in a row. An empty reply counts as a reply.
function agentIsStuck(turns: ConversationTurn[], maxRepeats: number): boolean {
	const repeats = Math.max(2, maxRepeats);
	if (turns.length < repeats) return false;
	const last = normalize(turns[turns.length - 1].response);
	return turns.slice(-repeats).every((turn) => normalize(turn.response) === last);
}

function transcriptOf(turns: ConversationTurn[]): AgentUserTurn[] {
	return turns.flatMap(({ userMessage, response }): AgentUserTurn[] => [
		{ role: 'user', text: userMessage },
		...(response.trim() ? [{ role: 'assistant' as const, text: response }] : []),
	]);
}

async function askUser(user: AgentUserProxy, context: AgentUserContext): Promise<AgentUserReply> {
	try {
		return await user.nextMessage(context);
	} catch (error) {
		return { kind: 'error', error: getErrorMessage(error) };
	}
}

/** Returns the first user message of a gold case. A gold case without one cannot be replayed. */
export function assertGoldCaseSeed(goldCase: GoldCaseSeed): string {
	const [first] = goldCase.userMessages;
	if (first === undefined || first.trim() === '') {
		throw new UnexpectedError('a gold case needs a first user message');
	}
	return first;
}

/**
 * Replays a gold case: the original first message opens the conversation, then a simulated user
 * answers the agent until it is done, the agent is stuck, or the turn limit is hit. The simulated
 * user gets the original messages as guidance. A failure of the agent or of the simulated user is
 * returned as a stop reason and never thrown.
 */
export async function runSimulatedConversation(input: {
	user: AgentUserProxy;
	executeTurn: ExecuteTurn;
	goldCase: GoldCaseSeed;
	limits?: Partial<ConversationLimits>;
}): Promise<ConversationResult> {
	const { user, executeTurn, goldCase } = input;
	const { maxTurns, maxRepeats } = { ...DEFAULT_CONVERSATION_LIMITS, ...input.limits };
	const first = assertGoldCaseSeed(goldCase);

	const turns: ConversationTurn[] = [];
	let message = first;
	for (;;) {
		let outcome: TurnOutcome;
		try {
			outcome = await executeTurn(message);
		} catch (error) {
			return { turns, stopReason: 'setup_error', error: getErrorMessage(error) };
		}
		if (outcome.kind === 'error') {
			return {
				turns,
				stopReason: outcome.source === 'agent' ? 'agent_error' : 'setup_error',
				error: outcome.message,
			};
		}
		if (outcome.kind === 'needs_approval') return { turns, stopReason: 'needs_approval' };

		turns.push({
			userMessage: message,
			response: outcome.response,
			executionId: outcome.executionId,
		});
		if (agentIsStuck(turns, maxRepeats)) return { turns, stopReason: 'stuck' };
		if (turns.length >= maxTurns) return { turns, stopReason: 'turn_limit' };

		const reply = await askUser(user, {
			goal: goldCase.goal,
			dataSetup: GOLD_CASE_WORLD,
			transcript: transcriptOf(turns),
			earlierSessions: [],
			guidance: goldCase.userMessages,
		});
		if (reply.kind === 'error') return { turns, stopReason: 'user_error', error: reply.error };
		if (reply.kind === 'done') return { turns, stopReason: 'goal_reached' };
		// A user who says the same thing again gets the same answer again.
		if (normalize(reply.message) === normalize(message)) return { turns, stopReason: 'stuck' };
		message = reply.message;
	}
}
