/** What the result cell of a row shows for one column. */
/** `unchecked`: the run ended, but its goal check could not run or the run failed. Not a miss. */
export type RunCellStatus = 'idle' | 'running' | 'ok' | 'failed' | 'unchecked';

/** One result column: one model in a comparison, the agent in a single run. */
export interface RunRowsColumn {
	id: string;
	/** The small label over the chip, for example "Now" or "Trying". */
	label?: string;
	/** The model name in the chip, and in the chip of the live line. */
	model: string;
}

export interface RunRowCell {
	columnId: string;
	status: RunCellStatus;
	/** When this column started the row. The timer counts from here. */
	startedAt?: number;
	/** When this column finished the row. The timer stops here. */
	endedAt?: number;
	/** A known duration, for a row that ended before the page opened. */
	durationMs?: number;
	/** The session to open in the side pane. */
	sessionId?: string;
}

/** The one text line under the goal. */
export interface RunRowLine {
	text: string;
	/** The column that is talking. A comparison shows its chip in front of the text. */
	columnId?: string;
	/** Thinking breathes. */
	thinking?: boolean;
	/** The text is the whole line: no "Missed:" in front of it. */
	plain?: boolean;
	/** The line ends with an "Open replay" link to the session of its column. */
	replay?: boolean;
}

export interface RunRow {
	id: string;
	goal: string;
	cells: RunRowCell[];
	/** The live line while the row runs, or the verdict reason when it is done. */
	line?: RunRowLine;
	/** Every cell has ended. */
	done: boolean;
	/** The page saw it run, so its finish animates. A row that ended before stays quiet. */
	watched?: boolean;
	/** Comparison only: the column that missed the goal while the other reached it. */
	missedColumnId?: string;
	/** A failed goal keeps a fix action on its row. */
	canFix?: boolean;
	/** A finished chat can be added to Examples from its row. */
	canMark?: boolean;
}

export interface RunRowsTotal {
	id: string;
	label: string;
	values: Array<{ columnId: string; text: string; better?: boolean }>;
}
