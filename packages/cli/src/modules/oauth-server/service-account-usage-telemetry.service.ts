import { TelemetryProxy } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import type { SurfaceId } from '@n8n/inbound-auth';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type { ServiceAccountLoginFailureReason } from '@/events/maps/relay.event-map';

interface ServiceAccountUsage {
	logins: number;
	loginsBySurface: Partial<Record<SurfaceId, number>>;
	failedLogins: Partial<Record<ServiceAccountLoginFailureReason, number>>;
	acceptedRequests: Partial<Record<SurfaceId, number>>;
}

/**
 * Counts the logins, failed logins and accepted requests of each service account in this
 * process and sends one aggregate event for each account when the telemetry buffers flush.
 */
@Service()
export class ServiceAccountUsageTelemetryService {
	private usage = new Map<string, ServiceAccountUsage>();

	constructor(private readonly telemetry: TelemetryProxy) {
		telemetry.addBufferFlusher(() => this.flush());
	}

	recordLogin(serviceAccountId: string, surface: SurfaceId): void {
		// Checked at call time: the telemetry provider can register after this service is built.
		if (!this.telemetry.isEnabled()) return;

		const usage = this.usageOf(serviceAccountId);
		usage.logins++;
		usage.loginsBySurface[surface] = (usage.loginsBySurface[surface] ?? 0) + 1;
	}

	recordFailure(serviceAccountId: string, reason: ServiceAccountLoginFailureReason): void {
		if (!this.telemetry.isEnabled()) return;

		const usage = this.usageOf(serviceAccountId);
		usage.failedLogins[reason] = (usage.failedLogins[reason] ?? 0) + 1;
	}

	recordAcceptedRequest(serviceAccountId: string, surface: SurfaceId): void {
		if (!this.telemetry.isEnabled()) return;

		const usage = this.usageOf(serviceAccountId);
		usage.acceptedRequests[surface] = (usage.acceptedRequests[surface] ?? 0) + 1;
	}

	flush(): void {
		const pending = this.usage;
		this.usage = new Map();

		for (const [
			serviceAccountId,
			{ logins, loginsBySurface, failedLogins, acceptedRequests },
		] of pending) {
			this.telemetry.track(TELEMETRY_EVENT.SERVICE_ACCOUNTS.SERVICE_ACCOUNT_USAGE, {
				service_account_id: serviceAccountId,
				logins,
				logins_by_surface: JSON.stringify(loginsBySurface),
				failed_logins: JSON.stringify(failedLogins),
				accepted_requests: JSON.stringify(acceptedRequests),
			});
		}
	}

	private usageOf(serviceAccountId: string): ServiceAccountUsage {
		const existing = this.usage.get(serviceAccountId);
		if (existing) return existing;

		const created: ServiceAccountUsage = {
			logins: 0,
			loginsBySurface: {},
			failedLogins: {},
			acceptedRequests: {},
		};
		this.usage.set(serviceAccountId, created);
		return created;
	}
}
