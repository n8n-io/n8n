import type { LicenseRenewalErrorKind, LicenseState } from '@n8n/backend-common';
import { mockInstance } from '@n8n/backend-test-utils';
import { PrometheusMetricsConfig } from '@n8n/config';
import type { InstanceSettings } from 'n8n-core';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { PrometheusLicenseMetricsService } from '../license-metrics.service';

const ALL_FAILURE_KINDS = ['network', 'tls', 'refused', 'server', 'unknown'] as const;

function getFailureMetricLines(output: string, prefix = 'n8n_'): string[] {
	return output
		.split('\n')
		.filter((line) => line.startsWith(`${prefix}license_renewal_failures_total`));
}

describe('PrometheusLicenseMetricsService', () => {
	const config = mockInstance(PrometheusMetricsConfig, { prefix: 'n8n_' });
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });
	type FailureListener = (kind: LicenseRenewalErrorKind | undefined) => void;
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
		it('omits expiry gauge when unlicensed and exports 0 for all five failure kinds initially', async () => {
			licenseState.getExpiryDate.mockReturnValue(null);
			service.init();

			const output = await promClient.register.metrics();

			expect(output).not.toMatch(/^n8n_license_expiry_seconds /m);
			expect(output).not.toMatch(/^n8n_license_renewal_failures_total /m);
			expect(getFailureMetricLines(output)).toEqual([
				'n8n_license_renewal_failures_total{kind="network"} 0',
				'n8n_license_renewal_failures_total{kind="tls"} 0',
				'n8n_license_renewal_failures_total{kind="refused"} 0',
				'n8n_license_renewal_failures_total{kind="server"} 0',
				'n8n_license_renewal_failures_total{kind="unknown"} 0',
			]);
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

		it.each<{
			input: LicenseRenewalErrorKind | undefined;
			expectedLabel: (typeof ALL_FAILURE_KINDS)[number];
		}>([
			{ input: 'network', expectedLabel: 'network' },
			{ input: 'tls', expectedLabel: 'tls' },
			{ input: 'refused', expectedLabel: 'refused' },
			{ input: 'server', expectedLabel: 'server' },
			{ input: undefined, expectedLabel: 'unknown' },
		])(
			'increments only kind="$expectedLabel" when a renewal fails with kind $input',
			async ({ input, expectedLabel }) => {
				service.init();

				failureListeners.forEach((listener) => listener(input));

				const output = await promClient.register.metrics();
				expect(output).not.toMatch(/^n8n_license_renewal_failures_total /m);
				expect(getFailureMetricLines(output)).toEqual(
					ALL_FAILURE_KINDS.map(
						(kind) =>
							`n8n_license_renewal_failures_total{kind="${kind}"} ${kind === expectedLabel ? 1 : 0}`,
					),
				);
			},
		);

		it('accumulates counts per kind independently across multiple failures', async () => {
			service.init();

			failureListeners.forEach((listener) => listener('network'));
			failureListeners.forEach((listener) => listener('network'));
			failureListeners.forEach((listener) => listener(undefined));

			const output = await promClient.register.metrics();
			expect(getFailureMetricLines(output)).toEqual([
				'n8n_license_renewal_failures_total{kind="network"} 2',
				'n8n_license_renewal_failures_total{kind="tls"} 0',
				'n8n_license_renewal_failures_total{kind="refused"} 0',
				'n8n_license_renewal_failures_total{kind="server"} 0',
				'n8n_license_renewal_failures_total{kind="unknown"} 1',
			]);
		});

		it('applies custom metric prefix', async () => {
			config.prefix = 'custom_';
			licenseState.getExpiryDate.mockReturnValue(new Date('2026-12-14T12:10:00.000Z'));
			service.init();
			failureListeners.forEach((listener) => listener('refused'));

			const output = await promClient.register.metrics();
			expect(output).toMatch(/^custom_license_expiry_seconds 600$/m);
			expect(output).not.toMatch(/^custom_license_renewal_failures_total /m);
			expect(getFailureMetricLines(output, 'custom_')).toEqual([
				'custom_license_renewal_failures_total{kind="network"} 0',
				'custom_license_renewal_failures_total{kind="tls"} 0',
				'custom_license_renewal_failures_total{kind="refused"} 1',
				'custom_license_renewal_failures_total{kind="server"} 0',
				'custom_license_renewal_failures_total{kind="unknown"} 0',
			]);
		});
	});
});
