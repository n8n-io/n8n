import { Logger } from '@n8n/backend-common';
import { Publisher } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { InstanceSettings } from 'n8n-core';

/** A lease that is not refreshed for this long expires, e.g. when its main dies. */
export const LEASE_TTL_SECONDS = 5 * Time.minutes.toSeconds;

export const LEASE_REFRESH_INTERVAL_MS = 1 * Time.minutes.toMilliseconds;

/**
 * Redis leases for runs that a main keeps in its own process in queue mode (see
 * `runsOnQueueWorker`). These runs have no Bull job, so queue recovery on the leader
 * reads the leases to tell a live run from a dangling one, also for runs on other mains.
 *
 * A main refreshes its leases while its runs are in progress. When a main dies, its
 * leases expire, and the next queue recovery marks its runs as crashed.
 */
@Service()
export class InProcessRunLeases {
	private readonly held = new Set<string>();

	private refreshTimer: NodeJS.Timeout | undefined;

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly publisher: Publisher,
	) {
		this.logger = this.logger.scoped('scaling');
	}

	/**
	 * Take a lease for a run in this process.
	 *
	 * @throws OperationalError when Redis does not save the lease. Without it, queue recovery
	 * marks the live run as crashed, so the caller must not start the run.
	 */
	async acquire(executionId: string) {
		try {
			await this.write(executionId);
		} catch (error) {
			throw new OperationalError('Failed to save the lease of an in-process run', {
				cause: error,
				extra: { executionId },
			});
		}
		this.held.add(executionId);
		this.startRefreshing();
	}

	/** Give back the lease of a run that has ended. */
	async release(executionId: string) {
		this.held.delete(executionId);
		if (this.held.size === 0) this.stopRefreshing();

		try {
			await this.publisher.clear(this.toKey(executionId));
		} catch (error) {
			// The lease expires on its own.
			this.logger.warn('Failed to release the lease of an in-process run', {
				executionId,
				error: ensureError(error).message,
			});
		}
	}

	/** Return the IDs of the executions that have a live lease on any main. */
	async findLeased(executionIds: string[]): Promise<Set<string>> {
		// One key per command, so this also works on Redis Cluster.
		const leases = await Promise.all(
			executionIds.map(async (executionId) => await this.publisher.get(this.toKey(executionId))),
		);

		return new Set(executionIds.filter((_, index) => leases[index] !== null));
	}

	@OnShutdown()
	stopRefreshing() {
		clearInterval(this.refreshTimer);
		this.refreshTimer = undefined;
	}

	private startRefreshing() {
		if (this.refreshTimer) return;

		this.refreshTimer = setInterval(() => {
			// `SET` and not `EXPIRE`, so a refresh also restores a lease that Redis lost.
			void Promise.all([...this.held].map(async (executionId) => await this.refresh(executionId)));
		}, LEASE_REFRESH_INTERVAL_MS);
		this.refreshTimer.unref();
	}

	/** A failed refresh only logs: the next refresh can still save the lease before it expires. */
	private async refresh(executionId: string) {
		try {
			await this.write(executionId);
		} catch (error) {
			this.logger.warn('Failed to refresh the lease of an in-process run', {
				executionId,
				error: ensureError(error).message,
			});
		}
	}

	private async write(executionId: string) {
		await this.publisher.set(
			this.toKey(executionId),
			this.instanceSettings.hostId,
			LEASE_TTL_SECONDS,
		);
	}

	private toKey(executionId: string) {
		return `${this.globalConfig.redis.prefix}:in-process-run:${executionId}`;
	}
}
