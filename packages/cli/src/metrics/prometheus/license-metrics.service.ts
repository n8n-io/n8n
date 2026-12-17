import { LicenseState } from '@n8n/backend-common';
import { PrometheusMetricsConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';

import type { PrometheusMetricsCollector } from './base';

/**
 * Exposes license renewal health metrics on main instances whenever Prometheus
 * metrics are enabled:
 * - `n8n_license_expiry_seconds`: seconds until license expiry (clamped to 0 once
 *   expired, omitted when unlicensed).
 * - `n8n_license_renewal_failures_total`: total failed background renewal attempts.
 */
@Service()
export class PrometheusLicenseMetricsService implements PrometheusMetricsCollector {
	constructor(
		private readonly config: PrometheusMetricsConfig,
		private readonly instanceSettings: InstanceSettings,
		private readonly licenseState: LicenseState,
	) {}

	get enabled(): boolean {
		return this.instanceSettings.instanceType === 'main';
	}

	init() {
		const prefix = this.config.prefix;
		const licenseState = this.licenseState;

		new promClient.Gauge({
			name: `${prefix}license_expiry_seconds`,
			help: 'Seconds until the current license expires. Clamped to 0 once expired; omitted when unlicensed.',
			collect() {
				const expiryDate = licenseState.getExpiryDate();
				if (!expiryDate || Number.isNaN(expiryDate.getTime())) {
					this.remove();
					return;
				}
				const remainingSeconds = Math.max(
					0,
					(expiryDate.getTime() - Date.now()) * Time.milliseconds.toSeconds,
				);
				this.set(remainingSeconds);
			},
		});

		const renewalFailures = new promClient.Counter({
			name: `${prefix}license_renewal_failures_total`,
			help: 'Total number of failed automatic license renewal attempts.',
		});

		this.licenseState.onRenewalFailure(() => {
			renewalFailures.inc();
		});
	}
}
