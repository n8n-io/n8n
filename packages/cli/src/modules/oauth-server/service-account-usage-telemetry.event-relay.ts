import { EventRelay, EventService } from '@n8n/backend-services';
import { Service } from '@n8n/di';

import { ServiceAccountUsageTelemetryService } from './service-account-usage-telemetry.service';

/** Counts the logins of service accounts for the usage event. Reads only the account id, surface and reason. */
@Service()
export class ServiceAccountUsageTelemetryEventRelay extends EventRelay {
	constructor(
		readonly eventService: EventService,
		private readonly usage: ServiceAccountUsageTelemetryService,
	) {
		super(eventService);
	}

	init() {
		this.setupListeners({
			'service-account-login-succeeded': ({ serviceAccountId, surface }) =>
				this.usage.recordLogin(serviceAccountId, surface),
			'service-account-login-failed': ({ serviceAccountId, reason }) =>
				this.usage.recordFailure(serviceAccountId, reason),
		});
	}
}
