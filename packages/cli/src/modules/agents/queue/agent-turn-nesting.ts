import { AsyncLocalStorage } from 'node:async_hooks';

interface Nesting {
	/** How many agent turns enclose the code that runs now. */
	depth: number;
	/** True when the enclosing turn waits for this code, so a turn here can use its place. */
	inParentPlace: boolean;
}

/**
 * How many agent turns enclose the code that runs now, in this process. A
 * workflow tool that runs a sub-workflow adds one. A Message an Agent node in
 * that sub-workflow then starts a nested turn.
 */
const nesting = new AsyncLocalStorage<Nesting>();

/** Agent turns that may enclose each other. Deeper chains stop with an error. */
export const MAX_TURN_DEPTH = 3;

/**
 * How many agent turns enclose the code that runs now. 0 outside of any turn.
 * Also counts turns that started this code without waiting for it, so that a
 * loop through detached work stops too.
 */
export function turnDepth(): number {
	return nesting.getStore()?.depth ?? 0;
}

/**
 * True when an enclosing agent turn waits for the code that runs now. A turn
 * that starts here runs inside the place of that parent and never waits for
 * room, see `AgentTurnGate`.
 */
export function runsInParentPlace(): boolean {
	return nesting.getStore()?.inParentPlace ?? false;
}

/** Run `fn` one level deeper. Use it where an agent turn starts work that can start another turn. */
export async function runNested<T>(fn: () => Promise<T>): Promise<T> {
	return await nesting.run({ depth: turnDepth() + 1, inParentPlace: true }, fn);
}

/**
 * Run `fn` one level deeper, outside of the place of the current turn. Use it
 * for work that an agent turn starts but does not wait for. A turn that the
 * work starts may outlive its parent, so it waits for room of its own. It
 * still counts toward `MAX_TURN_DEPTH`.
 */
export async function runDetached<T>(fn: () => Promise<T>): Promise<T> {
	return await nesting.run({ depth: turnDepth() + 1, inParentPlace: false }, fn);
}
