import { createHash } from 'crypto';
import type { Logger } from 'n8n-workflow';
import { OperationalError } from '@n8n/errors';

let instance: ConnectionPoolManager;

// 5 minutes
const ttl = 5 * 60 * 1000;

// 1 minute
const cleanUpInterval = 60 * 1000;

type RegistrationOptions = {
	credentials: unknown;
	nodeType: string;
	nodeVersion?: string;
	/** Additional data to include in the pool cache key, for options that affect how data is read */
	poolKeyExtras?: Record<string, unknown>;
};

type GetConnectionOption<Pool> = RegistrationOptions & {
	/**
	 * When a node requests for a connection pool, but none is available, this
	 * handler is called to create new instance of the pool, which is then cached
	 * and re-used until it goes stale.
	 */
	fallBackHandler: (abortController: AbortController) => Promise<Pool>;

	/**
	 * Returns whether the pool can be safely cleaned up. If omitted, stale pools
	 * are assumed to be idle.
	 */
	isIdle?: (pool: Pool) => boolean;

	wasUsed: (pool: Pool) => void;
};

type Registration<Pool> = {
	/** This is an instance of a Connection Pool class, that gets reused across multiple executions */
	pool: Pool;

	abortController: AbortController;

	isIdle?: (pool: Pool) => boolean;
	/** We keep this timestamp to check if a pool hasn't been used in a while, and if it needs to be closed */
	lastUsed: number;
};

export class ConnectionPoolManager {
	/**
	 * Gets the singleton instance of the ConnectionPoolManager.
	 * Creates a new instance if one doesn't exist.
	 */
	static getInstance(logger: Logger): ConnectionPoolManager {
		if (!instance) {
			instance = new ConnectionPoolManager(logger);
		}
		return instance;
	}

	private map = new Map<string, Registration<unknown>>();

	private pending = new Map<string, Promise<Registration<unknown>>>();

	/**
	 * Private constructor that initializes the connection pool manager.
	 * Sets up cleanup handlers for process exit and stale connections.
	 */
	private constructor(private readonly logger: Logger) {
		// Close all open pools when the process exits
		process.on('exit', () => {
			this.logger.debug('ConnectionPoolManager: Shutting down. Cleaning up all pools');
			this.purgeConnections();
		});

		// Regularly close stale pools
		setInterval(() => this.cleanupStaleConnections(), cleanUpInterval);
	}

	/**
	 * Generates a unique key for connection pool identification.
	 * Hashes the credentials and node information for security.
	 */
	private makeKey({
		credentials,
		nodeType,
		nodeVersion,
		poolKeyExtras,
	}: RegistrationOptions): string {
		// The credential contains decrypted secrets, that's why we hash it.
		return createHash('sha1')
			.update(
				JSON.stringify({
					credentials,
					nodeType,
					nodeVersion,
					poolKeyExtras,
				}),
			)
			.digest('base64');
	}

	/**
	 * Gets or creates a connection pool for the given options.
	 * Updates the last used timestamp for existing connections.
	 */
	async getConnection<T>(options: GetConnectionOption<T>): Promise<T> {
		const key = this.makeKey(options);

		const existing = this.map.get(key);

		if (existing) {
			existing.lastUsed = Date.now();
			options.wasUsed(existing.pool as T);
			return existing.pool as T;
		}

		const inFlight = this.pending.get(key);
		if (inFlight) {
			const registration = await inFlight;
			registration.lastUsed = Date.now();
			options.wasUsed(registration.pool as T);
			return registration.pool as T;
		}

		const creationPromise = (async (): Promise<Registration<unknown>> => {
			const abortController = new AbortController();
			const pool = await options.fallBackHandler(abortController);

			// It's possible that `options.fallBackHandler` already called the abort
			// function. If that's the case let's not continue.
			if (abortController.signal.aborted) {
				throw new OperationalError('Could not create pool. Connection attempt was aborted.', {
					cause: abortController.signal.reason,
				});
			}

			const isIdle = options.isIdle;
			const registration: Registration<unknown> = {
				pool,
				abortController,
				isIdle: isIdle ? (p) => isIdle(p as T) : undefined,
				lastUsed: Date.now(),
			};

			this.map.set(key, registration);
			abortController.signal.addEventListener('abort', () => {
				this.logger.debug('ConnectionPoolManager: Got abort signal, cleaning up pool.');
				this.cleanupConnection(key, registration);
			});

			return registration;
		})();

		this.pending.set(key, creationPromise);

		try {
			const registration = await creationPromise;
			return registration.pool as T;
		} finally {
			if (this.pending.get(key) === creationPromise) {
				this.pending.delete(key);
			}
		}
	}

	private cleanupConnection(key: string, expectedRegistration?: Registration<unknown>) {
		const registration = this.map.get(key);

		if (registration && (!expectedRegistration || registration === expectedRegistration)) {
			this.map.delete(key);
			registration.abortController.abort();
		}
	}

	/**
	 * Removes and cleans up connection pools that haven't been used within the
	 * TTL.
	 */
	private cleanupStaleConnections() {
		const now = Date.now();
		for (const [key, registration] of this.map.entries()) {
			const { isIdle, lastUsed, pool } = registration;
			if (now - lastUsed > ttl) {
				if (isIdle && !isIdle(pool)) {
					registration.lastUsed = now;
					this.logger.debug('ConnectionPoolManager: Found stale pool, but it is still in use.');
					continue;
				}
				this.logger.debug('ConnectionPoolManager: Found stale pool. Cleaning it up.');
				void this.cleanupConnection(key);
			}
		}
	}

	/**
	 * Removes and cleans up all existing connection pools.
	 * Connections are closed in the background.
	 */
	purgeConnections(): void {
		for (const key of this.map.keys()) {
			this.cleanupConnection(key);
		}
	}
}
