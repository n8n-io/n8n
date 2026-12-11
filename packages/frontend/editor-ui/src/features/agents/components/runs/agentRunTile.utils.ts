import type {
	AgentRunComparison,
	AgentRunLineData,
	AgentRunLineKind,
	AgentRunPhase,
	AgentRunVerdict,
} from './agentRunTile.types';

const VERDICT_KINDS: readonly AgentRunLineKind[] = [
	'achieved',
	'not_achieved',
	'inconclusive',
	'failed',
];

export function isVerdictKind(kind: AgentRunLineKind): kind is AgentRunVerdict {
	return VERDICT_KINDS.includes(kind);
}

/** The verdict that an agent line shows, or undefined while the run goes on. */
export function verdictOf(line: AgentRunLineData): AgentRunVerdict | undefined {
	return isVerdictKind(line.kind) ? line.kind : undefined;
}

/**
 * Compares the agent lines of a finished tile with the first one, the baseline. The first lane that
 * ended otherwise decides: better when it reached the goal and the baseline did not, worse when not.
 */
export function compareLanes(agentLines: readonly AgentRunLineData[]): AgentRunComparison {
	const [baseline, ...others] = agentLines;
	if (!baseline) return { kind: 'single', verdict: undefined };
	if (others.length === 0) return { kind: 'single', verdict: verdictOf(baseline) };
	const baseVerdict = verdictOf(baseline);
	const changed = others.find((line) => verdictOf(line) !== baseVerdict);
	if (!changed) return { kind: 'same', verdict: baseVerdict };
	return {
		kind: verdictOf(changed) === 'achieved' ? 'better' : 'worse',
		label: changed.label ?? changed.id,
		lineId: changed.id,
	};
}

/** m:ss, for the elapsed time of a running tile. */
export function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** A finished tile whose lanes all ended the same way. A comparison list moves it to the end. */
export function endedSame(phase: AgentRunPhase, lines: readonly AgentRunLineData[]): boolean {
	if (phase !== 'done' && phase !== 'ended') return false;
	const agents = lines.filter((line) => line.role === 'agent');
	return agents.length > 1 && compareLanes(agents).kind === 'same';
}
