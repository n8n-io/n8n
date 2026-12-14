import type { LicenseState } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { PrometheusLicenseMetricsService } from '../license-metrics.service';

describe('PrometheusLicenseMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, { prefix: 'n8n_' });
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });
	type FailureListener = () => void;
	let licenseState: ReturnType<typeof mock<LicenseState>>;
	let failureListeners: FailureListener[];
	let service: PrometheusLicenseMetricsService;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
		promClient.register.clear();

		Object.assign(config, { prefix: 'n8n_' });
		Object.assign(instanceSettings, { instanceType: 'main' });

		failureListeners = [];
		licenseState = mock<LicenseState>();
		licenseState.getExpiryDate.mockReturnValue(null);
		licenseState.onRenewalFailure.mockImplementation((onFailure) => {
			failureListeners.push(onFailure);
			return () => {
				failureListeners = failureListeners.filter((listener) => listener !== onFailure);
			};
		});

		service = new PrometheusLicenseMetricsService(config, instanceSettings, licenseState);
	});

	afterEach(() => {
		promClient.register.clear();
		vi.useRealTimers();
	});

	describe('enabled', () => {
		it.each([
			{ instanceType: 'main' as const, expected: true },
			{ instanceType: 'worker' as const, expected: false },
			{ instanceType: 'webhook' as const, expected: false },
		])('is $expected for $instanceType instances', ({ instanceType, expected }) => {
			Object.assign(instanceSettings, { instanceType });
			expect(service.enabled).toBe(expected);
		});
	});

	describe('exposition', () => {
		it('omits expiry gauge when unlicensed and exports 0 failed renewals initially', async () => {
			licenseState.getExpiryDate.mockReturnValue(null);
			service.init();

			const output = await promClient.register.metrics();

			expect(output).not.toMatch(/^n8n_license_expiry_seconds /m);
			expect(output).toContain('n8n_license_renewal_failures_total 0');
		});

		it('exports remaining seconds until expiry and clamps to 0 once expired', async () => {
			licenseState.getExpiryDate.mockReturnValue(new Date('2026-12-14T13:00:00.000Z'));
			service.init();

			const activeOutput = await promClient.register.metrics();
			expect(activeOutput).toMatch(/^n8n_license_expiry_seconds 3600$/m);

			// Advance past expiry: clamped to 0, never negative
			vi.advanceTimersByTime(2 * 60 * 60 * 1000);
			const expiredOutput = await promClient.register.metrics();
			expect(expiredOutput).toMatch(/^n8n_license_expiry_seconds 0$/m);

			// Clearing the license omits the gauge sample again
			licenseState.getExpiryDate.mockReturnValue(null);
			const clearedOutput = await promClient.register.metrics();
			expect(clearedOutput).not.toMatch(/^n8n_license_expiry_seconds /m);
		});

		it('increments failed renewals counter on background renewal failures', async () => {
			service.init();

			failureListeners.forEach((listener) => listener());
			failureListeners.forEach((listener) => listener());

			const output = await promClient.register.metrics();
			expect(output).toContain('n8n_license_renewal_failures_total 2');
		});

		it('applies custom metric prefix', async () => {
			config.prefix = 'custom_';
			licenseState.getExpiryDate.mockReturnValue(new Date('2026-12-14T12:10:00.000Z'));
			service.init();
			failureListeners.forEach((listener) => listener());

			const output = await promClient.register.metrics();
			expect(output).toMatch(/^custom_license_expiry_seconds 600$/m);
			expect(output).toContain('custom_license_renewal_failures_total 1');
		});
	});
});
