import { Config, Env } from '../decorators';
import { jitterRatioSchema, positiveIntSchema } from '../schemas';

// Timers take at most 2147483647 ms, so a value in seconds must stay below that once multiplied by 1000.
const leaseSecondsSchema = positiveIntSchema.max(2_147_483);

@Config
export class LeasesConfig {
	/**
	 * How long an instance holds a lease before it expires, in seconds, as a whole number from 8 to 2147483. The lease length must be at least three times the renewal interval plus the margin, and at most `N8N_LEASES_HANDOVER_SECONDS`. n8n checks these rules when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break it.
	 */
	@Env('N8N_LEASES_LEASE_SECONDS', leaseSecondsSchema.min(8))
	leaseSeconds: number = 20;

	/**
	 * How often an instance renews the leases it holds, in seconds, as a whole number from 1 to 2147483. The renewal interval must be at most the lease length minus the margin, divided by three. n8n checks this rule when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break it.
	 */
	@Env('N8N_LEASES_RENEW_SECONDS', leaseSecondsSchema)
	renewSeconds: number = 5;

	/**
	 * The fraction by which each wait between renewals varies at random in either direction, as a number from 0 up to but not including 1. For example, 0.1 turns a 5 second interval into a wait between 4.5 and 5.5 seconds, so instances don't renew at the same time. Set to 0 to renew at exact intervals.
	 */
	@Env('N8N_LEASES_RENEW_JITTER_RATIO', jitterRatioSchema)
	renewJitterRatio: number = 0.1;

	/**
	 * How long before a lease expires, in seconds, that an instance treats it as lost, as a whole number from 1 to 2147483. The lease length must be at least three times the renewal interval plus this margin. n8n checks this rule when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break it.
	 */
	@Env('N8N_LEASES_MARGIN_SECONDS', leaseSecondsSchema)
	marginSeconds: number = 5;

	/**
	 * How often an instance looks for unclaimed leases to take, in milliseconds, as a whole number from 1 to 1000000000. The actual wait varies at random by `N8N_LEASES_CLAIM_POLL_JITTER_RATIO`. If you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`), n8n doesn't start when the longest claim poll wait is longer than the shortest renewal wait.
	 */
	@Env('N8N_LEASES_CLAIM_POLL_MS', positiveIntSchema.max(1_000_000_000))
	claimPollMs: number = 2000;

	/**
	 * The fraction by which each wait between claim polls varies at random in either direction, as a number from 0 up to but not including 1. For example, 0.2 turns a 2000 ms interval into a wait between 1600 and 2400 ms, so instances don't poll at the same time. Set to 0 to poll at exact intervals.
	 */
	@Env('N8N_LEASES_CLAIM_POLL_JITTER_RATIO', jitterRatioSchema)
	claimPollJitterRatio: number = 0.2;

	/**
	 * The most leases one instance claims in one round, as a whole number from 1 to 1000.
	 */
	@Env('N8N_LEASES_CLAIM_BATCH', positiveIntSchema.max(1000))
	claimBatch: number = 25;

	/**
	 * How long an instance waits for the database when it checks which leases it still holds, in milliseconds, as a whole number from 1 to 2147483647. If the check takes longer, the instance gives up on it and checks again at a later renewal. The same limit applies when an instance releases a lease. If the release takes longer, the instance gives up on it and can take the lease again. It also applies when an instance takes leases. If that takes longer, the instance gives up on it and tries again at a later poll. If unset, it defaults to the shortest renewal wait: `N8N_LEASES_RENEW_SECONDS` times 1000 times one minus `N8N_LEASES_RENEW_JITTER_RATIO`, which is 4500 with the default values. If you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`), n8n doesn't start when this value is longer than the shortest renewal wait.
	 */
	@Env('N8N_LEASES_HELD_CHECK_TIMEOUT_MS', positiveIntSchema.max(2_147_483_647))
	heldLeaseCheckTimeoutMs: number;

	/**
	 * How long an instance waits before it retries a lease that failed to start, in seconds, as a whole number from 1 to 2147483. The wait doubles after each later failure, up to `N8N_LEASES_BACKOFF_MAX_SECONDS`. If you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`), n8n doesn't start when this value is greater than `N8N_LEASES_BACKOFF_MAX_SECONDS`.
	 */
	@Env('N8N_LEASES_BACKOFF_BASE_SECONDS', leaseSecondsSchema)
	backoffBaseSeconds: number = 5;

	/**
	 * The longest an instance waits between retries of a lease that failed to start, in seconds, as a whole number from 1 to 2147483. The base wait must not exceed this value. n8n checks this rule when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break it.
	 */
	@Env('N8N_LEASES_BACKOFF_MAX_SECONDS', leaseSecondsSchema)
	backoffMaxSeconds: number = 300;

	/**
	 * How long an instance waits before it retries a lease that failed after it started, in seconds, as a whole number from 1 to 2147483. The actual wait varies at random by up to 20 percent in either direction, so instances don't retry at the same time.
	 */
	@Env('N8N_LEASES_RUNTIME_BACKOFF_SECONDS', leaseSecondsSchema)
	runtimeBackoffSeconds: number = 5;

	/**
	 * How long a lease whose data changed or that is no longer wanted stays with its current holder before another instance may take it over, in seconds, as a whole number from 1 to 2147483. It must be at least three times the longest renewal wait, which is `N8N_LEASES_RENEW_SECONDS` times one plus `N8N_LEASES_RENEW_JITTER_RATIO`, plus `N8N_LEASES_HELD_CHECK_TIMEOUT_MS` in seconds, plus `N8N_LEASES_MARGIN_SECONDS`. With the default values, that's 26 seconds. It must also be at least `N8N_LEASES_LEASE_SECONDS` and at least `N8N_LEASES_DISARM_GRACE_SECONDS`. n8n checks these rules when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break them.
	 */
	@Env('N8N_LEASES_HANDOVER_SECONDS', leaseSecondsSchema)
	handoverSeconds: number = 30;

	/**
	 * How long a lease holder may keep running after its lease ends before n8n logs a warning, in seconds, as a whole number from 1 to 2147483. It must be at most `N8N_LEASES_HANDOVER_SECONDS`. n8n checks this rule when you enable the `durable-leases` module (`N8N_ENABLED_MODULES=durable-leases`) and doesn't start if the values break it.
	 */
	@Env('N8N_LEASES_DISARM_GRACE_SECONDS', leaseSecondsSchema)
	disarmGraceSeconds: number = 10;

	/**
	 * How long n8n waits for the lease holders of one lease kind to stop when n8n shuts down, in seconds, as a whole number from 1 to 2147483. After this time, n8n logs a warning for each holder that is still running and releases the leases of the instance.
	 */
	@Env('N8N_LEASES_SHUTDOWN_GRACE_SECONDS', leaseSecondsSchema)
	shutdownGraceSeconds: number = 10;

	/**
	 * How long one sync round of a lease kind may hold that kind's sync lock before another round may take it, in seconds, as a whole number from 1 to 2147483.
	 */
	@Env('N8N_LEASES_SYNC_LOCK_SECONDS', leaseSecondsSchema)
	syncLockSeconds: number = 30;

	/**
	 * How often one instance compares every lease of a kind with its source and corrects any differences, in seconds, as a whole number from 1 to 2147483.
	 */
	@Env('N8N_LEASES_FULL_PASS_SECONDS', leaseSecondsSchema)
	fullPassSeconds: number = 300;

	sanitize() {
		this.heldLeaseCheckTimeoutMs ??= Math.floor(
			this.renewSeconds * 1000 * (1 - this.renewJitterRatio),
		);
	}
}
