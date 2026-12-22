import type { AgentExecutionThread } from '../composables/useAgentThreadsApi';

/** One flat row of the session tree, ready to render in the list. */
export interface SessionTreeRow {
	thread: AgentExecutionThread;
	/** 0 for a root session. */
	depth: number;
	/** True when this row is the last child of its parent. */
	isLast: boolean;
	/** True when this row has children below it. */
	hasChildren: boolean;
	/**
	 * One entry for each ancestor level (length is `depth - 1`).
	 * True when the ancestor at that level has more siblings below, so the rail must continue.
	 */
	guides: boolean[];
}
