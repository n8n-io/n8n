import { randomUUID } from 'node:crypto';

import { type ILockService, InProcessLockService, LockNamespace } from '@n8n/backend-common';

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
	 * The reset generation of the chat: `0` until the first reset, then a new value after each
	 * reset. A session reads it when it opens and gives it to each save.
	 */
	generation(key: string): Promise<number>;

	/**
	 * Saves the data when the stored revision is still `expected` (`undefined`: nothing saved)
	 * and the reset generation is still `generation`. Both checks and the write are one atomic
	 * step, so a save from before a reset never writes after it. The saved world expires `ttlMs`
	 * after this save. Returns the new revision, or `undefined` when another main saved first or
	 * the chat was reset.
	 *
	 * `pendingActionIds` are the held actions that the saved world lists as pending. A claim of
	 * one of them that exists does not expire before this saved world, so a world that missed
	 * the end of a replay cannot replay the action again. The save starts no new claim.
	 */
	save(
		key: string,
		data: string,
		expected: number | undefined,
		ttlMs: number,
		generation: number,
		pendingActionIds?: readonly string[],
	): Promise<number | undefined>;

	/** Deletes the saved world. With `expected`, only when the stored revision is still that. */
	delete(key: string, expected?: number): Promise<void>;

	/**
	 * Deletes the saved world and starts a new reset generation, in one atomic step. A save of a
	 * session that opened before the reset then fails. The generation lives at least `ttlMs`,
	 * and at least as long as each saved world of the new generation.
	 */
	reset(key: string, ttlMs: number): Promise<void>;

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

	/**
	 * Runs `fn` while this main holds the lock of the chat. A turn and a Run of held actions
	 * hold it, so only one of them works on the saved world at a time. Fails with a
	 * `LockAcquisitionTimeoutError` when the lock stays held for `waitTimeoutMs`. The lock
	 * of a main that stops expires `leaseTtlMs` after its last renewal. The signal of `fn` aborts
	 * when this main loses the lock while `fn` runs.
	 */
	withChatLock<T>(
		key: string,
		fn: (signal: AbortSignal) => Promise<T>,
		options: { waitTimeoutMs: number; leaseTtlMs: number },
	): Promise<T>;

	/**
	 * Records that a main dropped its save of the chat, for `ttlMs`. The mark stays until a turn
	 * of the chat, on any main, tells the user, and at least as long as each world saved after
	 * it. It belongs to the reset generation of the dropped world. When the chat was reset since,
	 * nothing is recorded: the check and the write are one atomic step.
	 */
	markSaveLost(key: string, generation: number, ttlMs: number): Promise<void>;

	/** True while the mark of a dropped save is there. */
	hasSaveLost(key: string, generation: number): Promise<boolean>;

	/** Removes the mark of a dropped save, after a turn told the user. */
	clearSaveLost(key: string, generation: number): Promise<void>;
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

	private readonly generations = new Map<string, { value: number; expiresAt: number }>();

	private readonly lostSaves = new Map<string, number>();

	private lastRevision = 0;

	/** The mains of one process share this store, so a lock in this process is enough. */
	private readonly locks: ILockService = new InProcessLockService();

	constructor(private readonly now: () => number = Date.now) {}

	async revision(key: string): Promise<number | undefined> {
		return this.live(key)?.revision;
	}

	async load(key: string): Promise<{ revision: number; data: string } | undefined> {
		const entry = this.live(key);
		return entry ? { revision: entry.revision, data: entry.data } : undefined;
	}

	async generation(key: string): Promise<number> {
		return this.liveGeneration(key)?.value ?? 0;
	}

	async save(
		key: string,
		data: string,
		expected: number | undefined,
		ttlMs: number,
		generation: number,
		pendingActionIds: readonly string[] = [],
	): Promise<number | undefined> {
		if (this.live(key)?.revision !== expected) return undefined;
		const current = this.liveGeneration(key);
		if ((current?.value ?? 0) !== generation) return undefined;
		const revision = ++this.lastRevision;
		const now = this.now();
		for (const [other, entry] of this.entries)
			if (entry.expiresAt <= now) this.entries.delete(other);
		const expiresAt = now + ttlMs;
		this.entries.set(key, { revision, data, expiresAt });
		// The generation must not expire before a world saved in it.
		if (current && current.expiresAt < expiresAt) current.expiresAt = expiresAt;
		// A world must not live longer than the message about a save that was dropped before it.
		const lostKey = saveLostKeyOf(key, generation);
		const lostUntil = this.lostSaves.get(lostKey);
		if (lostUntil !== undefined && lostUntil > now && lostUntil < expiresAt)
			this.lostSaves.set(lostKey, expiresAt);
		// A claim must not expire before a world that still lists its action as pending.
		for (const actionId of pendingActionIds) {
			const claim = this.claims.get(claimKeyOf(key, actionId));
			if (claim && claim.until > now && claim.until < expiresAt) claim.until = expiresAt;
		}
		return revision;
	}

	async delete(key: string, expected?: number): Promise<void> {
		if (expected !== undefined && this.live(key)?.revision !== expected) return;
		this.entries.delete(key);
	}

	async reset(key: string, ttlMs: number): Promise<void> {
		this.entries.delete(key);
		// Unique like the revisions, so an expired generation never comes back.
		const now = this.now();
		for (const [other, { expiresAt }] of this.generations)
			if (expiresAt <= now) this.generations.delete(other);
		this.generations.set(key, { value: ++this.lastRevision, expiresAt: now + ttlMs });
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

	async withChatLock<T>(
		key: string,
		fn: (signal: AbortSignal) => Promise<T>,
		options: { waitTimeoutMs: number; leaseTtlMs: number },
	): Promise<T> {
		return await this.locks.withLease(LockNamespace.AGENT_TEST_CHAT, key, fn, options);
	}

	async markSaveLost(key: string, generation: number, ttlMs: number): Promise<void> {
		if ((this.liveGeneration(key)?.value ?? 0) !== generation) return;
		const now = this.now();
		for (const [other, until] of this.lostSaves) if (until <= now) this.lostSaves.delete(other);
		this.lostSaves.set(saveLostKeyOf(key, generation), now + ttlMs);
	}

	async hasSaveLost(key: string, generation: number): Promise<boolean> {
		const until = this.lostSaves.get(saveLostKeyOf(key, generation));
		return until !== undefined && until > this.now();
	}

	async clearSaveLost(key: string, generation: number): Promise<void> {
		this.lostSaves.delete(saveLostKeyOf(key, generation));
	}

	private live(key: string) {
		const entry = this.entries.get(key);
		if (entry && entry.expiresAt <= this.now()) {
			this.entries.delete(key);
			return undefined;
		}
		return entry;
	}

	private liveGeneration(key: string) {
		const generation = this.generations.get(key);
		if (generation && generation.expiresAt <= this.now()) {
			this.generations.delete(key);
			return undefined;
		}
		return generation;
	}

	private dropExpiredClaims(): void {
		const now = this.now();
		for (const [claimKey, { until }] of this.claims) {
			if (until <= now) this.claims.delete(claimKey);
		}
	}
}

function saveLostKeyOf(key: string, generation: number): string {
	return `${key}\u0000${generation}`;
}

function claimKeyOf(key: string, actionId: string): string {
	return `${key}\u0000${actionId}`;
}
