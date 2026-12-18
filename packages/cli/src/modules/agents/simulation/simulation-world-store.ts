import { randomUUID } from 'node:crypto';

/**
 * A store that the mains of an instance share, for the saved worlds of test chats. After each
 * turn, the main that ran the turn saves the world of the chat. A main that does not hold the
 * world, or holds an older revision of it, restores it before the next turn.
 *
 * A single main needs no store: it keeps its worlds in memory.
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
	 * Claims the replay of a held action for this main, for `ttlMs`. Returns a token for the
	 * claim, or `undefined` when a main claimed it before, so no two mains replay one action. The
	 * claim of an action that ran stays.
	 */
	claimAction(key: string, actionId: string, ttlMs: number): Promise<string | undefined>;

	/**
	 * Gives a claim back. Only for a replay that did not start, so nothing was sent. Does nothing
	 * when the claim of `token` expired and another main claimed the action since.
	 */
	releaseAction(key: string, actionId: string, token: string): Promise<void>;
}

/**
 * A store in the memory of one process, for mains that share a process (tests) and as the
 * reference for other stores. Its revisions never repeat, also after a delete, so a main that
 * holds an old revision never matches a new world.
 */
export class InMemorySimulationWorldStore implements SimulationWorldStore {
	private readonly entries = new Map<
		string,
		{ revision: number; data: string; expiresAt: number }
	>();

	private readonly claims = new Map<string, { token: string; until: number }>();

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
		const now = this.now();
		for (const [other, entry] of this.entries)
			if (entry.expiresAt <= now) this.entries.delete(other);
		this.entries.set(key, { revision, data, expiresAt: now + ttlMs });
		return revision;
	}

	async delete(key: string, expected?: number): Promise<void> {
		if (expected !== undefined && this.live(key)?.revision !== expected) return;
		this.entries.delete(key);
	}

	async claimAction(key: string, actionId: string, ttlMs: number): Promise<string | undefined> {
		const claimKey = claimKeyOf(key, actionId);
		const claim = this.claims.get(claimKey);
		if (claim && claim.until > this.now()) return undefined;
		const token = randomUUID();
		this.claims.set(claimKey, { token, until: this.now() + ttlMs });
		this.dropExpiredClaims();
		return token;
	}

	async releaseAction(key: string, actionId: string, token: string): Promise<void> {
		const claimKey = claimKeyOf(key, actionId);
		if (this.claims.get(claimKey)?.token === token) this.claims.delete(claimKey);
	}

	private live(key: string) {
		const entry = this.entries.get(key);
		if (entry && entry.expiresAt <= this.now()) {
			this.entries.delete(key);
			return undefined;
		}
		return entry;
	}

	private dropExpiredClaims(): void {
		const now = this.now();
		for (const [claimKey, { until }] of this.claims) {
			if (until <= now) this.claims.delete(claimKey);
		}
	}
}

function claimKeyOf(key: string, actionId: string): string {
	return `${key}\u0000${actionId}`;
}
