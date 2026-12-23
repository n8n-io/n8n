import type { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import type { Cluster, Redis } from 'ioredis';

/** How often to check that Redis answers a client. */
const CHECK_INTERVAL_MS = 30 * Time.seconds.toMilliseconds;

/** How long to wait for a reply before the connection counts as unresponsive. */
const REPLY_TIMEOUT_MS = 10 * Time.seconds.toMilliseconds;

/** How much longer a connection can take to reply after Redis answers a second connection. */
const GRACE_PERIOD_MS = 5 * Time.seconds.toMilliseconds;

/**
 * Reconnects a Redis client when its connection is dead: the network failed, and Redis could
 * not close the connection. Without this check, commands can wait for a reply for 15 minutes
 * or longer.
 *
 * ioredis sends unanswered commands again after a reconnect. If Redis is only slow, it then
 * runs those commands twice, which can for example enqueue an execution twice. So the monitor
 * reconnects only if Redis answers on a second connection but not on the first one.
 *
 * Do not use it for a client that blocks, because its replies are late by design.
 */
export class RedisConnectionMonitor {
	private readonly checking = new Set<Redis>();

	constructor(
		private readonly client: Redis | Cluster,
		private readonly logger: Logger,
	) {}

	start() {
		const timer = setInterval(() => this.checkConnections(), CHECK_INTERVAL_MS).unref();
		this.client.on('end', () => clearInterval(timer));
	}

	private checkConnections() {
		// A cluster client has one connection for each node
		const connections = 'nodes' in this.client ? this.client.nodes() : [this.client];

		for (const connection of connections) void this.check(connection);
	}

	private async check(connection: Redis) {
		if (connection.status !== 'ready' || this.checking.has(connection)) return;

		this.checking.add(connection);
		try {
			// An error is also a reply, or the client already knows that the connection is closed
			const reply = connection.ping().then(
				() => true,
				() => true,
			);

			if (await this.isTrueWithin(reply, REPLY_TIMEOUT_MS)) return;
			if (!(await this.isRedisAnswering(connection))) return;
			// A slow Redis starts to answer both connections at about the same time
			if (await this.isTrueWithin(reply, GRACE_PERIOD_MS)) return;

			this.logger.warn('Redis connection is unresponsive, reconnecting');
			connection.disconnect(true);
		} finally {
			this.checking.delete(connection);
		}
	}

	private async isRedisAnswering(connection: Redis) {
		// No retries: the retry strategy of the client can exit the process
		const probe = connection.duplicate({ retryStrategy: () => null });
		// Without a listener, ioredis prints connection errors to the console
		probe.on('error', () => {});

		try {
			const reply = probe.ping().then(
				() => true,
				() => false,
			);
			return await this.isTrueWithin(reply, REPLY_TIMEOUT_MS);
		} finally {
			probe.disconnect();
		}
	}

	private async isTrueWithin(result: Promise<boolean>, timeoutMs: number) {
		let timer: NodeJS.Timeout | undefined;
		const timeout = new Promise<false>((resolve) => {
			timer = setTimeout(() => resolve(false), timeoutMs);
		});

		try {
			return await Promise.race([result, timeout]);
		} finally {
			clearTimeout(timer);
		}
	}
}
