/**
 * A store that the mains of an instance share, for the saved worlds of test chats. After each
 * turn, the main that ran the turn saves the world of the chat. A main that does not hold the
 * world, or holds an older revision of it, restores it before the next turn.
 *
 * In queue mode and multi-main the store is Redis (`RedisSimulationWorldStore`). A single main
 * has no store and keeps its worlds in memory.
 */
export interface SimulationWorldStore {
	/** The revision of the saved world, without its data. `undefined` when nothing is saved. */
	revision(key: string): Promise<number | undefined>;

	load(key: string): Promise<{ revision: number; data: string } | undefined>;

	/**
	 * Saves the data when the stored revision is still `expected` (`undefined`: nothing saved).
	 * The saved world expires `ttlMs` after this save. Returns the new revision, or `undefined`
	 * when another main saved first.
	 */
	save(
		key: string,
		data: string,
		expected: number | undefined,
		ttlMs: number,
	): Promise<number | undefined>;

	/** Deletes the saved world. With `expected`, only when the stored revision is still that. */
	delete(key: string, expected?: number): Promise<void>;

	/**
	 * Claims the replay of a held action for this main, for `ttlMs`. Returns `false` when a main
	 * claimed it before, so no two mains replay one action. The claim of an action that ran stays.
	 */
	claimAction(key: string, actionId: string, ttlMs: number): Promise<boolean>;

	/** Gives a claim back. Only for a replay that did not start, so nothing was sent. */
	releaseAction(key: string, actionId: string): Promise<void>;
}

/** For tests: the mains of one process share it. Its revisions never repeat, as in Redis. */
export class InMemorySimulationWorldStore implements SimulationWorldStore {
	private readonly entries = new Map<
		string,
		{ revision: number; data: string; expiresAt: number }
	>();

	private readonly claims = new Map<string, number>();

	/** Revisions never repeat, also after a delete, so a stale main cannot match a new world. */
	private lastRevision = 0;

	constructor(private readonly now: () => number = Date.now) {}

	async revision(key: string): Promise<number | undefined> {
		return this.live(key)?.revision;
	}

	async load(key: string): Promise<{ revision: number; data: string } | undefined> {
		const entry = this.live(key);
		return entry ? { revision: entry.revision, data: entry.data } : undefined;
	}

	async save(
		key: string,
		data: string,
		expected: number | undefined,
		ttlMs: number,
	): Promise<number | undefined> {
		if (this.live(key)?.revision !== expected) return undefined;
		const revision = ++this.lastRevision;
		this.entries.set(key, { revision, data, expiresAt: this.now() + ttlMs });
		return revision;
	}

	async delete(key: string, expected?: number): Promise<void> {
		if (expected !== undefined && this.live(key)?.revision !== expected) return;
		this.entries.delete(key);
	}

	async claimAction(key: string, actionId: string, ttlMs: number): Promise<boolean> {
		// A real store answers later, so two claims can overlap as they do across mains.
		await new Promise((resolve) => setImmediate(resolve));
		const claimKey = `${key}\u0000${actionId}`;
		const until = this.claims.get(claimKey);
		if (until !== undefined && until > this.now()) return false;
		this.claims.set(claimKey, this.now() + ttlMs);
		return true;
	}

	async releaseAction(key: string, actionId: string): Promise<void> {
		this.claims.delete(`${key}\u0000${actionId}`);
	}

	/** The bytes of the saved data, for measurements. */
	size(key: string): number {
		return Buffer.byteLength(this.live(key)?.data ?? '');
	}

	/** The keys of the saved worlds, for tests. */
	keys(): string[] {
		return [...this.entries.keys()].filter((key) => this.live(key) !== undefined);
	}

	/** When the saved world expires, in ms since the epoch, for tests. */
	expiresAt(key: string): number | undefined {
		return this.live(key)?.expiresAt;
	}

	private live(key: string) {
		const entry = this.entries.get(key);
		if (entry && entry.expiresAt <= this.now()) {
			this.entries.delete(key);
			return undefined;
		}
		return entry;
	}
}
