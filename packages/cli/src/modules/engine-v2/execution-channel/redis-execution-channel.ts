import type { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type { ExecutionChannelTopic } from '@n8n/engine';
import { z } from 'zod/v3';

import type { FinishedExecution } from '../engine-finish-events';
import {
	SHUTDOWN_DRAIN_TIMEOUT_MS,
	type RedisChannelPublisher,
} from './redis-execution-channel-publisher';

export type RedisExecutionChannelNameGenerator = (
	topic: ExecutionChannelTopic,
	executionId: string,
) => string;

async function getChannelPrefix(): Promise<string> {
	const { RedisClientService } = await import('@n8n/backend-services');
	return Container.get(RedisClientService).toValidPrefix(Container.get(GlobalConfig).redis.prefix);
}

/** Both planes must derive the same channel name, so they share this helper. */
async function createChannelNameGenerator(): Promise<RedisExecutionChannelNameGenerator> {
	const prefix = await getChannelPrefix();

	return (topic, executionId) => `${prefix}:engine-v2-${topic}:${executionId}`;
}

/** The most finished executions the list keeps when no main takes them. */
export const FINISHED_EXECUTION_LIST_MAX_LENGTH = 10_000;

/** How often (in ms) a main takes finished executions from the list. */
export const FINISHED_EXECUTION_POLL_INTERVAL_MS = 5_000;

/** The most finished executions that one poll takes. */
export const FINISHED_EXECUTION_POLL_BATCH_SIZE = 1_000;

/** Adds a finished execution at the head of the list and removes the oldest items above the limit. */
const PUSH_FINISHED_EXECUTION_SCRIPT = `
redis.call('LPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], 0, tonumber(ARGV[2]) - 1)
`;

/** Removes and returns the oldest items at the tail of the list, at most ARGV[1]. */
const TAKE_FINISHED_EXECUTIONS_SCRIPT = `
local items = redis.call('LRANGE', KEYS[1], -tonumber(ARGV[1]), -1)
if #items > 0 then redis.call('LTRIM', KEYS[1], 0, -#items - 1) end
return items
`;

/** The command that runs the Lua scripts. ioredis `Redis` and `Cluster` have it. */
export interface RedisScriptClient {
	eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/**
 * One list for the whole instance: the control plane does not know in advance
 * which executions finish, so it cannot use the channel of an execution.
 */
async function getFinishedExecutionListKey(): Promise<string> {
	return `${await getChannelPrefix()}:engine-v2-finished-executions`;
}

const finishedExecutionSchema = z.object({
	workflowId: z.string(),
	mode: z.enum(['production', 'manual']),
	status: z.enum(['completed', 'failed', 'cancelled']),
});

/**
 * Creates the data plane end of the finished execution list. The push does
 * not wait, so a failed push loses one count and not the execution.
 */
export interface FinishedExecutionReporter {
	report: (finished: FinishedExecution) => void;
	/** Gives pending writes a bounded time to reach Redis, before the connection closes. */
	drain(): Promise<void>;
}

export async function createFinishedExecutionReporter(
	client: RedisScriptClient,
	logger: Logger,
): Promise<FinishedExecutionReporter> {
	const key = await getFinishedExecutionListKey();
	const pendingWrites = new Set<Promise<void>>();

	return {
		report: (finished) => {
			const write = (async () => {
				try {
					await client.eval(
						PUSH_FINISHED_EXECUTION_SCRIPT,
						1,
						key,
						JSON.stringify(finished),
						FINISHED_EXECUTION_LIST_MAX_LENGTH,
					);
				} catch (error) {
					logger.warn('Failed to report a finished execution', { error });
				}
			})();
			pendingWrites.add(write);
			void write.finally(() => pendingWrites.delete(write));
		},

		async drain() {
			if (pendingWrites.size === 0) return;

			let timer: NodeJS.Timeout | undefined;
			const timeout = new Promise<void>((resolve) => {
				timer = setTimeout(resolve, SHUTDOWN_DRAIN_TIMEOUT_MS);
			});
			try {
				await Promise.race([Promise.allSettled(pendingWrites), timeout]);
			} finally {
				clearTimeout(timer);
			}

			if (pendingWrites.size > 0) {
				logger.warn('Finished executions were still being reported at shutdown', {
					count: pendingWrites.size,
				});
			}
		},
	};
}

/**
 * Starts the control plane end of the finished execution list, on a
 * connection of its own. Each poll removes the items it takes, so each
 * finished execution goes to one main only. Items that stay in the list at
 * shutdown go to another main or to the next start. At shutdown, a poll that
 * is in progress gets a bounded time to complete, so the items it removed
 * are counted.
 */
export async function startFinishedExecutionCounter(
	logger: Logger,
	onFinished: (finished: FinishedExecution) => void,
): Promise<{ stop(): Promise<void> }> {
	const { RedisClientService } = await import('@n8n/backend-services');
	const key = await getFinishedExecutionListKey();
	// Telemetry is best effort: if Redis stays unreachable, this connection must not stop the main.
	const client = Container.get(RedisClientService).createClient({
		type: 'work-queue-consumer(n8n)',
		exitOnUnreachable: false,
	});
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let activePoll: Promise<void> | undefined;

	const count = (item: unknown) => {
		try {
			const parsed = finishedExecutionSchema.safeParse(JSON.parse(String(item)));
			if (parsed.success) onFinished(parsed.data);
			else logger.debug('Discarding an unreadable finished execution', { item });
		} catch (error) {
			logger.debug('Discarding an unreadable finished execution', { error });
		}
	};

	const poll = async () => {
		let delayMs = FINISHED_EXECUTION_POLL_INTERVAL_MS;
		try {
			const items: unknown = await client.eval(
				TAKE_FINISHED_EXECUTIONS_SCRIPT,
				1,
				key,
				FINISHED_EXECUTION_POLL_BATCH_SIZE,
			);
			if (Array.isArray(items)) {
				// The script returns the newest item first.
				for (const item of items.reverse()) count(item);
				// A full batch can mean that more items wait, so take them now.
				if (items.length >= FINISHED_EXECUTION_POLL_BATCH_SIZE) delayMs = 0;
			}
		} catch (error) {
			if (!stopped) logger.warn('Failed to take finished executions from Redis', { error });
		}
		schedule(delayMs);
	};

	// One poll at a time: the next poll starts only after the last one ends.
	const schedule = (delayMs: number) => {
		if (stopped) return;
		timer = setTimeout(() => {
			activePoll = poll().finally(() => (activePoll = undefined));
		}, delayMs);
		timer.unref();
	};
	schedule(FINISHED_EXECUTION_POLL_INTERVAL_MS);

	return {
		stop: async () => {
			stopped = true;
			clearTimeout(timer);
			if (activePoll) {
				let drainTimer: NodeJS.Timeout | undefined;
				const timeout = new Promise<void>((resolve) => {
					drainTimer = setTimeout(resolve, SHUTDOWN_DRAIN_TIMEOUT_MS);
				});
				try {
					await Promise.race([activePoll, timeout]);
				} finally {
					clearTimeout(drainTimer);
				}
			}
			client.disconnect();
		},
	};
}

/**
 * Creates the data plane end of the Redis execution channel. It disconnects
 * `client` when it stops.
 */
export async function createRedisExecutionChannelPublisher(
	client: RedisChannelPublisher,
	logger: Logger,
) {
	const { RedisExecutionChannelPublisher } = await import('./redis-execution-channel-publisher.js');

	return new RedisExecutionChannelPublisher(client, await createChannelNameGenerator(), logger);
}

/** Creates and starts the control plane end of the Redis execution channel. */
export async function startRedisExecutionChannelSubscriber(logger: Logger) {
	const { RedisClientService } = await import('@n8n/backend-services');
	const { RedisExecutionChannelSubscriber } = await import(
		'./redis-execution-channel-subscriber.js'
	);

	const subscriber = new RedisExecutionChannelSubscriber(
		Container.get(RedisClientService).createClient({ type: 'subscriber(n8n)' }),
		await createChannelNameGenerator(),
		logger,
	);
	try {
		await subscriber.start();
	} catch (error) {
		await subscriber.stop();
		throw error;
	}

	return subscriber;
}
