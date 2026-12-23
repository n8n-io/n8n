import { randomUUID } from 'node:crypto';

import { type ILockService, LockNamespace, LockService, Logger } from '@n8n/backend-common';
import { RedisClientService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { LOWEST_SHUTDOWN_PRIORITY, OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { Cluster, Redis } from 'ioredis';
import { InstanceSettings } from 'n8n-core';

import { AgentExecutionLiveness } from '../agent-execution-liveness';
import { SimulationSessionService } from './simulation-session.service';
import type { SimulationWorldStore } from './simulation-world-store';

/**
 * Saves when the saved revision is still ARGV[1] ('' for nothing saved) and the reset generation
 * in KEYS[2] is still ARGV[4] ('0' when the key is absent). Returns the new revision. The
 * revision is the server time in microseconds, and always above the last one in the hash, also
 * after a delete, so a revision never repeats.
 *
 * The generation, the mark of a dropped save in KEYS[3] and each claim in KEYS[4..] then live at
 * least as long as the saved world. A key that is absent stays absent. All keys share the hash
 * tag of the chat, so the script runs on Redis Cluster.
 */
const SAVE_SCRIPT = `
local fields = redis.call('HMGET', KEYS[1], 'revision', 'data')
local last = fields[1]
local saved = fields[2] and last
if (saved or '') ~= ARGV[1] then return false end
if (redis.call('GET', KEYS[2]) or '0') ~= ARGV[4] then return false end
local time = redis.call('TIME')
local revision = tonumber(time[1]) * 1000000 + tonumber(time[2])
if last and tonumber(last) >= revision then revision = tonumber(last) + 1 end
local text = string.format('%.0f', revision)
local ttl = tonumber(ARGV[3])
redis.call('HSET', KEYS[1], 'revision', text, 'data', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ttl)
for index = 2, #KEYS do
	local left = redis.call('PTTL', KEYS[index])
	if left > 0 and left < ttl then redis.call('PEXPIRE', KEYS[index], ttl) end
end
return text
`;

/**
 * Deletes the saved data and sets a new reset generation in KEYS[2] for ARGV[1] ms, in one
 * step. The generation is the server time in microseconds, and always above the last one, so a
 * save from before the reset never matches it. The last revision stays in the hash, as after a
 * delete.
 */
const RESET_SCRIPT = `
redis.call('HDEL', KEYS[1], 'data')
local time = redis.call('TIME')
local generation = tonumber(time[1]) * 1000000 + tonumber(time[2])
local last = tonumber(redis.call('GET', KEYS[2]) or '0')
if last >= generation then generation = last + 1 end
redis.call('SET', KEYS[2], string.format('%.0f', generation), 'PX', ARGV[1])
return 1
`;

/** The saved revision, or nothing when no data is saved. */
const REVISION_SCRIPT = `
if redis.call('HEXISTS', KEYS[1], 'data') == 0 then return false end
return redis.call('HGET', KEYS[1], 'revision')
`;

/**
 * Deletes the data when ARGV[1] is '' or the saved revision. The last revision stays until the
 * key expires, so the next save gets a higher one.
 */
const DELETE_SCRIPT = `
local fields = redis.call('HMGET', KEYS[1], 'revision', 'data')
if not fields[2] then return 0 end
if ARGV[1] ~= '' and fields[1] ~= ARGV[1] then return 0 end
return redis.call('HDEL', KEYS[1], 'data')
`;

/** Deletes a claim only while it holds the token ARGV[1]. */
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

/**
 * Marks a dropped save in KEYS[1] for ARGV[2] ms, only while the reset generation in KEYS[2] is
 * still ARGV[1]. A mark from after a reset could outlive the generation key, and a new world
 * would then find it.
 */
const MARK_SAVE_LOST_SCRIPT = `
if (redis.call('GET', KEYS[2]) or '0') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], '1', 'PX', ARGV[2])
return 1
`;

/**
 * A `SimulationWorldStore` in the Redis of n8n. One hash for each test chat holds the saved data
 * and its revision. Each claim of a held action is a key of its own. The session key of the chat
 * is the hash tag of both, so on Redis Cluster all keys of one chat are in one slot, and the
 * chats spread over the slots.
 */
export class RedisSimulationWorldStore implements SimulationWorldStore {
	constructor(
		private readonly client: Redis | Cluster,
		private readonly prefix: string,
		/** The lock service of n8n. In multi-main and queue mode it holds its locks in Redis. */
		private readonly locks: ILockService,
	) {}

	/** The Redis key of a saved world. `key` is the session key of the test chat. */
	worldKey(key: string): string {
		return `${this.prefix}:agent-test-world:{${key}}`;
	}

	/** The Redis key of the claim of a held action. */
	claimKey(key: string, actionId: string): string {
		return `${this.prefix}:agent-test-world-claim:{${key}}:${actionId}`;
	}

	/** The Redis key of the mark of a dropped save, for one reset generation of the chat. */
	saveLostKey(key: string, generation: number): string {
		return `${this.prefix}:agent-test-world-save-lost:{${key}}:${generation}`;
	}

	/** The Redis key of the reset generation of a chat. Absent until the first reset. */
	generationKey(key: string): string {
		return `${this.prefix}:agent-test-world-generation:{${key}}`;
	}

	async generation(key: string): Promise<number> {
		const generation = await this.client.get(this.generationKey(key));
		return generation === null ? 0 : Number(generation);
	}

	async revision(key: string): Promise<number | undefined> {
		const revision = await this.client.eval(REVISION_SCRIPT, 1, this.worldKey(key));
		return typeof revision === 'string' ? Number(revision) : undefined;
	}

	async load(key: string): Promise<{ revision: number; data: string } | undefined> {
		const [revision, data] = await this.client.hmget(this.worldKey(key), 'revision', 'data');
		if (revision === null || data === null) return undefined;
		return { revision: Number(revision), data };
	}

	async save(
		key: string,
		data: string,
		expected: number | undefined,
		ttlMs: number,
		generation: number,
		pendingActionIds: readonly string[] = [],
	): Promise<number | undefined> {
		const keys = [
			this.worldKey(key),
			this.generationKey(key),
			this.saveLostKey(key, generation),
			...pendingActionIds.map((actionId) => this.claimKey(key, actionId)),
		];
		const revision = await this.client.eval(
			SAVE_SCRIPT,
			keys.length,
			...keys,
			expected === undefined ? '' : String(expected),
			data,
			String(toPositiveMs(ttlMs)),
			String(generation),
		);
		return typeof revision === 'string' ? Number(revision) : undefined;
	}

	async reset(key: string, ttlMs: number): Promise<void> {
		await this.client.eval(
			RESET_SCRIPT,
			2,
			this.worldKey(key),
			this.generationKey(key),
			String(toPositiveMs(ttlMs)),
		);
	}

	async delete(key: string, expected?: number): Promise<void> {
		await this.client.eval(
			DELETE_SCRIPT,
			1,
			this.worldKey(key),
			expected === undefined ? '' : String(expected),
		);
	}

	/**
	 * Sets the claim only when it is absent (`SET NX`), with its own expiry. The value is the
	 * token of this claim, so a release removes only this claim.
	 */
	async claimAction(key: string, actionId: string, ttlMs: number): Promise<string | undefined> {
		const token = randomUUID();
		const claimed = await this.client.set(
			this.claimKey(key, actionId),
			token,
			'PX',
			toPositiveMs(ttlMs),
			'NX',
		);
		return claimed === 'OK' ? token : undefined;
	}

	/** Removes the claim only while it holds `token`. */
	async releaseAction(key: string, actionId: string, token: string): Promise<void> {
		await this.client.eval(RELEASE_SCRIPT, 1, this.claimKey(key, actionId), token);
	}

	async withChatLock<T>(
		key: string,
		fn: (signal: AbortSignal) => Promise<T>,
		options: { waitTimeoutMs: number; leaseTtlMs: number },
	): Promise<T> {
		return await this.locks.withLease(LockNamespace.AGENT_TEST_CHAT, key, fn, options);
	}

	async markSaveLost(key: string, generation: number, ttlMs: number): Promise<void> {
		await this.client.eval(
			MARK_SAVE_LOST_SCRIPT,
			2,
			this.saveLostKey(key, generation),
			this.generationKey(key),
			String(generation),
			String(toPositiveMs(ttlMs)),
		);
	}

	async hasSaveLost(key: string, generation: number): Promise<boolean> {
		return (await this.client.get(this.saveLostKey(key, generation))) !== null;
	}

	async clearSaveLost(key: string, generation: number): Promise<void> {
		await this.client.del(this.saveLostKey(key, generation));
	}
}

function toPositiveMs(ms: number): number {
	return Math.max(1, Math.round(ms));
}

/**
 * The Redis connection of the shared test chat worlds. `RedisClientService` does not close the
 * clients that it creates, so this service closes its own client when n8n shuts down.
 */
@Service()
export class TestChatWorldRedisConnection {
	private client: Redis | Cluster | undefined;

	constructor(private readonly redisClientService: RedisClientService) {}

	/** Connects on the first call, and returns the same client after that. */
	open(): Redis | Cluster {
		this.client ??= this.redisClientService.createClient({ type: 'cache(n8n)' });
		return this.client;
	}

	/** Runs last, after the turns that save worlds have stopped. */
	@OnShutdown(LOWEST_SHUTDOWN_PRIORITY)
	close(): void {
		this.client?.disconnect();
		this.client = undefined;
	}
}

/**
 * In queue mode and in multi-main, another main can run the next turn of a test chat. Then each
 * main saves the world of a chat in the Redis of n8n after each turn, and restores it when it
 * runs a turn of a chat that it does not hold. A single main keeps its worlds in its memory.
 * Returns `true` when the mains share their worlds through Redis.
 */
export function shareTestChatWorldsInScaling(): boolean {
	if (Container.get(InstanceSettings).instanceType !== 'main') return false;
	if (Container.get(AgentExecutionLiveness).isSingleProcess()) return false;
	const store = new RedisSimulationWorldStore(
		Container.get(TestChatWorldRedisConnection).open(),
		Container.get(GlobalConfig).redis.prefix,
		Container.get(LockService),
	);
	Container.get(SimulationSessionService).useWorldStore(store);
	Container.get(Logger).debug('[SafeTesting] Test chat worlds are saved in Redis after each turn');
	return true;
}
