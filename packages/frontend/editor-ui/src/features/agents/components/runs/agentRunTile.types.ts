/** What the icon slot of a line shows. */
export type AgentRunLineKind =
	| 'user'
	| 'agent'
	| 'thinking'
	| 'tool'
	| 'held'
	| 'waiting'
	| 'achieved'
	| 'not_achieved'
	| 'inconclusive'
	| 'failed';

export type AgentRunLineRole = 'user' | 'agent';

/** The goal check verdict of a run that ended. */
export type AgentRunVerdict = 'achieved' | 'not_achieved' | 'inconclusive' | 'failed';

/** One line of a tile: an icon slot and one line of text. */
export interface AgentRunLineData {
	/** Stable key of the line. A tile has one user line and one agent line for each lane. */
	id: string;
	role: AgentRunLineRole;
	kind: AgentRunLineKind;
	text: string;
	/** The lane of an agent line, for example the model of a comparison. */
	label?: string;
	/** The run that the line belongs to. A click sends it back to the parent. */
	runId?: string;
	/** The step of the run that the text comes from. */
	step?: number;
	/** A short note at the end of the line, such as the time of the lane. */
	meta?: string;
}

/**
 * queued, running and checking are live. done is the live finish: the tile tints and pops once.
 * ended is the quiet form of a finished run: no edge light, no tint, no typing.
 */
export type AgentRunPhase = 'queued' | 'running' | 'checking' | 'done' | 'ended';

export type AgentRunDensity = 'regular' | 'compact';

/** stack: lines under each other. columns: the ended comparison, one column for each lane. */
export type AgentRunLayout = 'stack' | 'columns';

/** How the lanes of a finished tile compare with the first lane (the baseline). */
export type AgentRunComparison =
	| { kind: 'single'; verdict: AgentRunVerdict | undefined }
	| { kind: 'same'; verdict: AgentRunVerdict | undefined }
	| { kind: 'better' | 'worse'; label: string; lineId: string };

export interface AgentRunLineSelectEvent {
	lineId: string;
	role: AgentRunLineRole;
	runId?: string;
	step?: number;
}

/** One step of a run, as a stream. The composable folds a stream into tile state. */
export type AgentRunEvent =
	| { type: 'start'; at: number }
	| { type: 'user'; text: string; lane?: string; runId?: string; step?: number }
	| { type: 'thinking'; text?: string; lane?: string; runId?: string; step?: number }
	| { type: 'tool'; text: string; lane?: string; runId?: string; step?: number }
	| { type: 'held'; text: string; lane?: string; runId?: string; step?: number }
	| { type: 'reply'; text: string; lane?: string; runId?: string; step?: number }
	| { type: 'checking' }
	| {
			type: 'verdict';
			verdict: AgentRunVerdict;
			reason: string;
			lane?: string;
			runId?: string;
	  }
	| { type: 'end'; goal?: string };

/** An agent lane of a tile: one per model in a comparison, one in Play all. */
export interface AgentRunLane {
	id: string;
	label?: string;
	runId?: string;
}
