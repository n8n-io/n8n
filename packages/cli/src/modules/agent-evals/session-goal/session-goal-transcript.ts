import type {
	AgentSessionDetail,
	AgentSessionTurn,
} from '@/modules/agents/agent-context.contracts';
import { COMPACT_LIMITS, formatExecution } from '@/modules/agents/format-agent-session-context';

/** The most characters of transcript that the check sends to the model. */
export const SESSION_TRANSCRIPT_MAX_CHARS = 60_000;

const SEPARATOR = '\n\n';
const MIDDLE_MARKER = '\n… [truncated] …\n';
// Room for the line that names how many turns were left out.
const OMITTED_MARKER_RESERVE = 60;
// Tool values get shorter step by step. At 0 a tool call shows its name and status only.
const TOOL_VALUE_STEPS = [COMPACT_LIMITS.toolValue, 500, 0];

const omittedMarker = (count: number) => `[${count} earlier turns omitted]`;

function hasUserInput(turn: AgentSessionTurn): boolean {
	if (turn.userMessage?.trim()) return true;
	return (
		turn.inputMessages?.some((message) =>
			message.content.some((part) => part.type === 'text' && !!part.text?.trim()),
		) ?? false
	);
}

// Keeps the start of the text (the user message) and the end (the final answer).
function keepEnds(value: string, max: number): string {
	if (value.length <= max) return value;
	const room = Math.max(0, max - MIDDLE_MARKER.length);
	const head = Math.floor(room / 4);
	return value.slice(0, head) + MIDDLE_MARKER + value.slice(value.length - (room - head));
}

// Shortens the tool values of one turn until it fits. The tool results of a long turn are the
// largest part, and the final answer after them must stay.
function fitTurn(turn: AgentSessionTurn, budget: number): string {
	let text = '';
	for (const toolValue of TOOL_VALUE_STEPS) {
		text = formatExecution(turn, { ...COMPACT_LIMITS, toolValue });
		if (text.length <= budget) return text;
	}
	return keepEnds(text, budget);
}

/**
 * Turns a session into the text that the goal check reads: every turn with the user input, the
 * assistant text and the tool calls with their status. Returns `null` when no turn has user input,
 * because then there is no goal to find. A session where the agent gave no answer still gets a
 * transcript: that is a failed session, not an unknown one.
 *
 * A session over `maxChars` keeps its first turn (it usually states the goal) and its newest turn
 * (it shows how the session ended), then as many turns before the newest as fit, and marks how many
 * turns were left out. A turn that is too long loses tool values first, then its middle.
 */
export function buildSessionTranscript(
	session: AgentSessionDetail,
	maxChars = SESSION_TRANSCRIPT_MAX_CHARS,
): string | null {
	const { executions } = session;
	if (!executions.some(hasUserInput)) return null;

	const turns = executions.map((turn) => formatExecution(turn, COMPACT_LIMITS));
	const whole = turns.join(SEPARATOR);
	if (whole.length <= maxChars) return whole;

	const lastIndex = executions.length - 1;
	if (lastIndex === 0) return fitTurn(executions[0], maxChars);

	const budget = maxChars - OMITTED_MARKER_RESERVE;
	const first = fitTurn(executions[0], Math.floor(budget / 2));
	const last = fitTurn(executions[lastIndex], budget - first.length - SEPARATOR.length);
	let used = first.length + last.length + 2 * SEPARATOR.length;
	const middle: string[] = [];
	for (let i = lastIndex - 1; i >= 1; i--) {
		const next = turns[i].length + SEPARATOR.length;
		if (used + next > budget) break;
		middle.unshift(turns[i]);
		used += next;
	}

	const omitted = lastIndex - 1 - middle.length;
	const marker = omitted > 0 ? [omittedMarker(omitted)] : [];
	return [first, ...marker, ...middle, last].join(SEPARATOR).slice(0, maxChars);
}
