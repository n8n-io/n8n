import type { AgentMessage } from '@n8n/agents';

// ---------------------------------------------------------------------------
// Eval threads for multi-turn Agent runs.
//
// With memory stripped (the default), the Agent runtime keeps no history of
// its own: the eval service keeps each thread's messages here and replays them
// on the next turn. With memory kept (`agentRun.keepMemory`), the runtime's
// own thread memory holds the history instead (see `planThreadTurn`).
//
// A "world" is what one simulated user (resource id) shares across its
// threads: the generated seed and the tool mocks it steers, so a later session
// sees the same orders, tickets, and tool catalog.
//
// In process, main mode only (the service refuses queue mode). Entries idle
// for IDLE_TTL_MS are dropped, each map is capped by entry count, and thread
// history by total size, so a harness that never finishes its threads cannot
// grow memory without bound.
// ---------------------------------------------------------------------------

const IDLE_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;
/** Total serialized size of all thread histories (UTF-16 chars, ~100 MB). */
const MAX_HISTORY_CHARS = 50_000_000;

export interface EvalAgentThread {
	resourceId: string;
	/** The Agent and n8n user the thread was opened for. */
	agentId: string;
	userId: string;
	messages: AgentMessage[];
	/** User messages so far. */
	turns: number;
}

interface Entry<T> {
	value: T;
	lastUsedAt: number;
	size: number;
}

/** A map whose entries expire when idle; when full (by count or by total size),
 *  the least recently used goes first. */
class IdleMap<T> {
	private readonly entries = new Map<string, Entry<T>>();

	private totalSize = 0;

	constructor(
		private readonly sizeOf: (value: T) => number = () => 0,
		private readonly maxSize = Number.POSITIVE_INFINITY,
		private readonly onEvict?: (value: T, key: string) => void,
	) {}

	get(key: string, now: number): T | undefined {
		this.evict(now);
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		// Re-insert so iteration order is least recently used first.
		this.entries.delete(key);
		this.entries.set(key, { ...entry, lastUsedAt: now });
		return entry.value;
	}

	deleteWhere(matches: (value: T, key: string) => boolean): void {
		for (const [key, entry] of this.entries) {
			if (matches(entry.value, key)) this.remove(key);
		}
	}

	set(key: string, value: T, now: number): void {
		this.remove(key);
		const size = this.sizeOf(value);
		this.entries.set(key, { value, lastUsedAt: now, size });
		this.totalSize += size;
		this.evict(now);
	}

	private remove(key: string): Entry<T> | undefined {
		const entry = this.entries.get(key);
		if (!entry) return undefined;
		this.entries.delete(key);
		this.totalSize -= entry.size;
		return entry;
	}

	private evict(now: number): void {
		for (const [key, entry] of this.entries) {
			if (now - entry.lastUsedAt > IDLE_TTL_MS) {
				const removed = this.remove(key);
				if (removed) this.onEvict?.(removed.value, key);
			}
		}
		while (this.entries.size > MAX_ENTRIES || this.totalSize > this.maxSize) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) break;
			const removed = this.remove(oldest);
			if (removed) this.onEvict?.(removed.value, oldest);
		}
	}
}

export class EvalAgentThreadStore<World> {
	private readonly worlds: IdleMap<World>;

	private readonly threads: IdleMap<EvalAgentThread>;

	constructor(
		private readonly now: () => number = Date.now,
		options: { maxHistoryChars?: number; onEvictWorld?: (world: World) => void } = {},
	) {
		this.worlds = new IdleMap<World>(
			() => 0,
			Number.POSITIVE_INFINITY,
			options.onEvictWorld ? (world) => options.onEvictWorld?.(world) : undefined,
		);
		this.threads = new IdleMap<EvalAgentThread>(
			(thread) => JSON.stringify(thread.messages).length,
			options.maxHistoryChars ?? MAX_HISTORY_CHARS,
		);
	}

	world(resourceId: string): World | undefined {
		return this.worlds.get(resourceId, this.now());
	}

	saveWorld(resourceId: string, world: World): void {
		this.worlds.set(resourceId, world, this.now());
	}

	thread(threadId: string): EvalAgentThread | undefined {
		return this.threads.get(threadId, this.now());
	}

	saveThread(threadId: string, thread: EvalAgentThread): void {
		this.threads.set(threadId, thread, this.now());
	}

	/** Forget a simulated user: its world and every thread it has. */
	dropResource(resourceId: string): void {
		this.worlds.deleteWhere((_world, key) => key === resourceId);
		this.threads.deleteWhere((thread) => thread.resourceId === resourceId);
	}
}

/** What a thread turn sends the Agent, and whether the eval keeps the history. */
export interface ThreadTurnPlan {
	input: AgentMessage[];
	/** Set when memory is on: the runtime loads and stores the thread itself. */
	persistence?: { threadId: string; resourceId: string };
	/** False when memory is on: replaying would duplicate history and hide compaction. */
	keepsHistory: boolean;
}

/**
 * Memory off: replay the thread's stored messages before the new one. Memory
 * on: send only the new message, with the thread and resource ids, so the
 * runtime's own memory (history, observations, episodic recall) is what the
 * Agent sees, as in a real chat.
 */
export function planThreadTurn(args: {
	memoryOn: boolean;
	threadId: string;
	resourceId: string;
	history: AgentMessage[];
	userMessage: string;
}): ThreadTurnPlan {
	const message: AgentMessage = {
		role: 'user',
		content: [{ type: 'text', text: args.userMessage }],
	};
	if (!args.memoryOn) return { input: [...args.history, message], keepsHistory: true };
	const { threadId, resourceId } = args;
	return { input: [message], persistence: { threadId, resourceId }, keepsHistory: false };
}
