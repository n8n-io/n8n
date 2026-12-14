import { UserError } from '@n8n/errors';

// Timers take at most 2147483647 ms, so a value in seconds must stay below that once multiplied by 1000.
const MAX_TIMER_SECONDS = 2_147_483;

export function assertStartTimeoutSeconds(startTimeoutSeconds: number, name: string): void {
	if (startTimeoutSeconds > MAX_TIMER_SECONDS) {
		throw new UserError(
			`${name} must be at most ${MAX_TIMER_SECONDS} seconds, got ${startTimeoutSeconds}`,
		);
	}
}

export interface LeaseTimings {
	leaseSeconds: number;
	renewSeconds: number;
	marginSeconds: number;
	handoverSeconds: number;
}

export function assertLeaseTimings(
	timings: LeaseTimings,
	leaseName = 'N8N_LEASES_LEASE_SECONDS',
): void {
	const { leaseSeconds, renewSeconds, marginSeconds, handoverSeconds } = timings;

	if (leaseSeconds < 8) {
		throw new UserError(`${leaseName} must be at least 8 seconds, got ${leaseSeconds}`);
	}
	if (leaseSeconds > MAX_TIMER_SECONDS) {
		throw new UserError(
			`${leaseName} must be at most ${MAX_TIMER_SECONDS} seconds, got ${leaseSeconds}`,
		);
	}
	// A holder whose renewals stop aborts at its session deadline, which must come before another instance may claim its revoked leases.
	if (leaseSeconds > handoverSeconds) {
		throw new UserError(
			`${leaseName} must be at most ${handoverSeconds} seconds, which is N8N_LEASES_HANDOVER_SECONDS, got ${leaseSeconds}`,
		);
	}
	const maxRenewSeconds = Math.floor((leaseSeconds - marginSeconds) / 3);
	if (maxRenewSeconds < 1) {
		throw new UserError(
			`N8N_LEASES_MARGIN_SECONDS must be at most ${leaseSeconds - 3} seconds, so that ${leaseName} (${leaseSeconds}) leaves time to renew, got ${marginSeconds}`,
		);
	}
	if (renewSeconds > maxRenewSeconds) {
		throw new UserError(
			`N8N_LEASES_RENEW_SECONDS must be at most ${maxRenewSeconds} seconds, which is ${leaseName} (${leaseSeconds}) minus N8N_LEASES_MARGIN_SECONDS (${marginSeconds}), divided by three, got ${renewSeconds}`,
		);
	}
}

export interface ClaimSettings {
	claimPollMs: number;
	claimPollJitterRatio: number;
	heldLeaseCheckTimeoutMs: number;
	renewSeconds: number;
	renewJitterRatio: number;
	marginSeconds: number;
	backoffBaseSeconds: number;
	backoffMaxSeconds: number;
	handoverSeconds: number;
	disarmGraceSeconds: number;
}

export function assertClaimSettings(settings: ClaimSettings): void {
	const {
		claimPollMs,
		claimPollJitterRatio,
		heldLeaseCheckTimeoutMs,
		renewSeconds,
		renewJitterRatio,
		marginSeconds,
		backoffBaseSeconds,
		backoffMaxSeconds,
		handoverSeconds,
		disarmGraceSeconds,
	} = settings;

	const maxClaimPollMs = Math.floor(
		(renewSeconds * 1000 * (1 - renewJitterRatio)) / (1 + claimPollJitterRatio),
	);
	if (claimPollMs > maxClaimPollMs) {
		throw new UserError(
			`N8N_LEASES_CLAIM_POLL_MS must be at most ${maxClaimPollMs} milliseconds, which is N8N_LEASES_RENEW_SECONDS (${renewSeconds}) times 1000 times one minus N8N_LEASES_RENEW_JITTER_RATIO (${renewJitterRatio}), divided by one plus N8N_LEASES_CLAIM_POLL_JITTER_RATIO (${claimPollJitterRatio}), got ${claimPollMs}`,
		);
	}
	const maxHeldLeaseCheckTimeoutMs = Math.floor(renewSeconds * 1000 * (1 - renewJitterRatio));
	if (heldLeaseCheckTimeoutMs < 1 || heldLeaseCheckTimeoutMs > maxHeldLeaseCheckTimeoutMs) {
		throw new UserError(
			`N8N_LEASES_HELD_CHECK_TIMEOUT_MS must be from 1 to ${maxHeldLeaseCheckTimeoutMs} milliseconds, which is N8N_LEASES_RENEW_SECONDS (${renewSeconds}) times 1000 times one minus N8N_LEASES_RENEW_JITTER_RATIO (${renewJitterRatio}), got ${heldLeaseCheckTimeoutMs}`,
		);
	}
	if (backoffBaseSeconds > backoffMaxSeconds) {
		throw new UserError(
			`N8N_LEASES_BACKOFF_BASE_SECONDS must be at most N8N_LEASES_BACKOFF_MAX_SECONDS (${backoffMaxSeconds}), got ${backoffBaseSeconds}`,
		);
	}
	// The fail-safe threshold, the hand-over minus one beat, one held-lease read and the margin, must outlast two beats, so one failed check aborts no lease.
	const longestBeatMs = Math.round(renewSeconds * 1000 * (1 + renewJitterRatio));
	const minHandoverSeconds =
		Math.ceil((3 * longestBeatMs + heldLeaseCheckTimeoutMs) / 1000) + marginSeconds;
	if (handoverSeconds < minHandoverSeconds) {
		throw new UserError(
			`N8N_LEASES_HANDOVER_SECONDS must be at least ${minHandoverSeconds} seconds, which is three times N8N_LEASES_RENEW_SECONDS (${renewSeconds}) times one plus N8N_LEASES_RENEW_JITTER_RATIO (${renewJitterRatio}), plus N8N_LEASES_HELD_CHECK_TIMEOUT_MS (${heldLeaseCheckTimeoutMs}) in seconds, rounded up, plus N8N_LEASES_MARGIN_SECONDS (${marginSeconds}), got ${handoverSeconds}`,
		);
	}
	if (handoverSeconds < disarmGraceSeconds) {
		throw new UserError(
			`N8N_LEASES_HANDOVER_SECONDS must be at least N8N_LEASES_DISARM_GRACE_SECONDS (${disarmGraceSeconds}), got ${handoverSeconds}`,
		);
	}
}
