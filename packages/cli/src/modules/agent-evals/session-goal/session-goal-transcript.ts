import type {
	AgentSessionDetail,
	AgentSessionTurn,
} from '@/modules/agents/agent-context.contracts';
import { COMPACT_LIMITS, formatExecution } from '@/modules/agents/format-agent-session-context';

/** The most characters of transcript that the check sends to the model. */
export const SESSION_TRANSCRIPT_MAX_CHARS = 60_000;

const SEPARATOR = '\n\n';
const TRUNCATION_FOOTER = '… [truncated]';
// Room for the line that names how many turns were left out.
const OMITTED_MARKER_RESERVE = 60;

const omittedMarker = (count: number) => `[${count} earlier turns omitted]`;

function hasUserInput(turn: AgentSessionTurn): boolean {
	if (turn.userMessage?.trim()) return true;
	return (
		turn.inputMessages?.some((message) =>
			message.content.some((part) => part.type === 'text' && !!part.text?.trim()),
		) ?? false
	);
}

function cut(value: string, max: number): string {
	if (value.length <= max) return value;
	return value.slice(0, Math.max(0, max - TRUNCATION_FOOTER.length)) + TRUNCATION_FOOTER;
}

/**
 * Turns a session into the text that the goal check reads: every turn with the user input, the
 * assistant text and the tool calls with their status. Returns `null` when no turn has user input,
 * because then there is no goal to find. A session where the agent gave no answer still gets a
 * transcript: that is a failed session, not an unknown one.
 *
 * A session over `maxChars` keeps its first turn (it usually states the goal) and the newest turns,
 * and marks how many turns were left out.
 */
export function buildSessionTranscript(
	session: AgentSessionDetail,
	maxChars = SESSION_TRANSCRIPT_MAX_CHARS,
): string | null {
	if (!session.executions.some(hasUserInput)) return null;

	const turns = session.executions.map((turn) => formatExecution(turn, COMPACT_LIMITS));
	const whole = turns.join(SEPARATOR);
	if (whole.length <= maxChars) return whole;

	const budget = maxChars - OMITTED_MARKER_RESERVE;
	const first = cut(turns[0], budget);
	const newest: string[] = [];
	let used = first.length;
	for (let i = turns.length - 1; i >= 1; i--) {
		const next = turns[i].length + SEPARATOR.length;
		if (used + next > budget) break;
		newest.unshift(turns[i]);
		used += next;
	}
	// The newest turn is the one that shows how the session ended, so it is always present.
	if (newest.length === 0 && turns.length > 1) {
		newest.push(cut(turns[turns.length - 1], budget - used - SEPARATOR.length));
	}

	const omitted = turns.length - 1 - newest.length;
	const marker = omitted > 0 ? [omittedMarker(omitted)] : [];
	return [first, ...marker, ...newest].join(SEPARATOR).slice(0, maxChars);
}
