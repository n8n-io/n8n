import { Logger } from '@n8n/backend-common';
import { RedisClientService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { Cluster, Redis } from 'ioredis';
import { InstanceSettings } from 'n8n-core';

import { AgentExecutionLiveness } from '../agent-execution-liveness';
import { SimulationSessionService } from './simulation-session.service';
import type { SimulationWorldStore } from './simulation-world-store';

/**
 * Saves when the stored revision is still ARGV[1] ('' for nothing saved), and returns the new
 * revision. The revision is the server time in microseconds, and always above the stored one, so
 * it does not repeat after a delete. The script touches one key, so it runs on Redis Cluster.
 */
const SAVE_SCRIPT = `
local current = redis.call('HGET', KEYS[1], 'revision')
if (current or '') ~= ARGV[1] then return false end
local time = redis.call('TIME')
local revision = tonumber(time[1]) * 1000000 + tonumber(time[2])
if current and tonumber(current) >= revision then revision = tonumber(current) + 1 end
local text = string.format('%.0f', revision)
redis.call('HSET', KEYS[1], 'revision', text, 'data', ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return text
`;

/** Deletes when ARGV[1] is '' or the stored revision. */
const DELETE_SCRIPT = `
if ARGV[1] ~= '' and redis.call('HGET', KEYS[1], 'revision') ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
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
	) {}

	/** The Redis key of a saved world. `key` is the session key of the test chat. */
	worldKey(key: string): string {
		return `${this.prefix}:agent-test-world:{${key}}`;
	}

	/** The Redis key of the claim of a held action. */
	claimKey(key: string, actionId: string): string {
		return `${this.prefix}:agent-test-world-claim:{${key}}:${actionId}`;
	}

	async revision(key: string): Promise<number | undefined> {
		const revision = await this.client.hget(this.worldKey(key), 'revision');
		return revision === null ? undefined : Number(revision);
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
	): Promise<number | undefined> {
		const revision = await this.client.eval(
			SAVE_SCRIPT,
			1,
			this.worldKey(key),
			expected === undefined ? '' : String(expected),
			data,
			String(toPositiveMs(ttlMs)),
		);
		return typeof revision === 'string' ? Number(revision) : undefined;
	}

	async delete(key: string, expected?: number): Promise<void> {
		await this.client.eval(
			DELETE_SCRIPT,
			1,
			this.worldKey(key),
			expected === undefined ? '' : String(expected),
		);
	}

	/** Sets the claim only when it is absent (`SET NX`), with its own expiry. */
	async claimAction(key: string, actionId: string, ttlMs: number): Promise<boolean> {
		const claimed = await this.client.set(
			this.claimKey(key, actionId),
			'1',
			'PX',
			toPositiveMs(ttlMs),
			'NX',
		);
		return claimed === 'OK';
	}

	async releaseAction(key: string, actionId: string): Promise<void> {
		await this.client.del(this.claimKey(key, actionId));
	}
}

function toPositiveMs(ms: number): number {
	return Math.max(1, Math.round(ms));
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
	const redis = Container.get(RedisClientService);
	const store = new RedisSimulationWorldStore(
		redis.createClient({ type: 'cache(n8n)' }),
		Container.get(GlobalConfig).redis.prefix,
	);
	Container.get(SimulationSessionService).useWorldStore(store);
	Container.get(Logger).debug('[SafeTesting] Test chat worlds are saved in Redis after each turn');
	return true;
}
