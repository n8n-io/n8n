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
 * Saves when the stored revision is still ARGV[1] ('' for nothing saved). Returns the new one.
 * The revision comes from the server time in microseconds, and is always above the stored one,
 * so it does not repeat after a delete. The script touches one key, so it runs on Redis Cluster.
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

const DELETE_SCRIPT = `
if ARGV[1] ~= '' and redis.call('HGET', KEYS[1], 'revision') ~= ARGV[1] then return 0 end
return redis.call('DEL', KEYS[1])
`;

/**
 * A `SimulationWorldStore` in Redis. One hash for each test chat holds the JSON envelope (`data`)
 * and its `revision`. A Lua script compares and sets the revision. Each claim of a held action is
 * a key of its own.
 */
export class RedisSimulationWorldStore implements SimulationWorldStore {
	constructor(
		private readonly client: Redis | Cluster,
		private readonly prefix: string,
	) {}

	/** The Redis key of a saved world. `key` is the session key of the test chat. */
	redisKey(key: string): string {
		return `${this.prefix}:agent-test-world:${key}`;
	}

	async revision(key: string): Promise<number | undefined> {
		const revision = await this.client.hget(this.redisKey(key), 'revision');
		return revision === null ? undefined : Number(revision);
	}

	async load(key: string): Promise<{ revision: number; data: string } | undefined> {
		const [revision, data] = await this.client.hmget(this.redisKey(key), 'revision', 'data');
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
			this.redisKey(key),
			expected === undefined ? '' : String(expected),
			data,
			String(Math.max(1, Math.round(ttlMs))),
		);
		return typeof revision === 'string' ? Number(revision) : undefined;
	}

	/** Set only when absent (`SET NX`), with its own expiry. */
	async claimAction(key: string, actionId: string, ttlMs: number): Promise<boolean> {
		const claimed = await this.client.set(
			this.claimKey(key, actionId),
			'1',
			'PX',
			Math.max(1, Math.round(ttlMs)),
			'NX',
		);
		return claimed === 'OK';
	}

	async releaseAction(key: string, actionId: string): Promise<void> {
		await this.client.del(this.claimKey(key, actionId));
	}

	private claimKey(key: string, actionId: string): string {
		return `${this.prefix}:agent-test-world-claim:${key}:${actionId}`;
	}

	async delete(key: string, expected?: number): Promise<void> {
		await this.client.eval(
			DELETE_SCRIPT,
			1,
			this.redisKey(key),
			expected === undefined ? '' : String(expected),
		);
	}
}

/**
 * In queue mode and in multi-main, another main can run the next turn of a test chat. Each main
 * then saves the world of a chat after each turn in the Redis of n8n, and restores it when it
 * runs a turn of a chat that it does not hold. A single main keeps its worlds in its memory.
 */
export function shareTestChatWorldsInScaling(): boolean {
	if (Container.get(InstanceSettings).instanceType !== 'main') return false;
	if (Container.get(AgentExecutionLiveness).isSingleProcess()) return false;
	const redis = Container.get(RedisClientService);
	const prefix = redis.toValidPrefix(Container.get(GlobalConfig).redis.prefix);
	const store = new RedisSimulationWorldStore(redis.createClient({ type: 'cache(n8n)' }), prefix);
	Container.get(SimulationSessionService).useWorldStore(store);
	Container.get(Logger).debug('[SafeTesting] Test chat worlds are saved in Redis after each turn');
	return true;
}
