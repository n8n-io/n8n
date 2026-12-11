import { LICENSE_FEATURES } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import { LicenseState } from '../license-state';
import type { LicenseProvider } from '../types';

describe('LicenseState', () => {
	describe('isExecutionLimitsLicensed', () => {
		it.each([true, false])('returns %s when the provider returns %s', (licensed) => {
			const provider = mock<LicenseProvider>();
			provider.isLicensed.mockReturnValue(licensed);
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			expect(licenseState.isExecutionLimitsLicensed()).toBe(licensed);
			expect(provider.isLicensed).toHaveBeenCalledWith(LICENSE_FEATURES.EXECUTION_LIMITS);
		});
	});

	describe('isEnterprisePlan', () => {
		it.each([true, false])('returns %s when the provider returns %s', (enterprise) => {
			const provider = mock<LicenseProvider>();
			provider.isEnterprisePlan.mockReturnValue(enterprise);
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			expect(licenseState.isEnterprisePlan()).toBe(enterprise);
		});
	});

	describe('onCertRefresh', () => {
		it('delegates to the provider and returns its unsubscribe function', () => {
			const unsubscribe = vi.fn();
			const onCertRefresh = vi.fn().mockReturnValue(unsubscribe);
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
				onCertRefresh,
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);
			const refreshCallback = vi.fn();

			const result = licenseState.onCertRefresh(refreshCallback);

			expect(onCertRefresh).toHaveBeenCalledWith(refreshCallback);
			expect(result).toBe(unsubscribe);
		});

		it('returns a no-op unsubscribe function when the provider does not support cert refresh', () => {
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			const unsubscribe = licenseState.onCertRefresh(vi.fn());

			expect(() => unsubscribe()).not.toThrow();
		});
	});
});
