import { LICENSE_FEATURES } from '@n8n/constants';
import { mock } from 'vitest-mock-extended';

import { LicenseState } from '../license-state';
import type { LicenseProvider, LicenseRenewalErrorKind } from '../types';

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

	describe('getExpiryDate', () => {
		it('delegates to the provider and returns its expiry date', () => {
			const expiryDate = new Date('2026-12-20T12:00:00.000Z');
			const getExpiryDate = vi.fn().mockReturnValue(expiryDate);
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
				getExpiryDate,
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			expect(licenseState.getExpiryDate()).toBe(expiryDate);
			expect(getExpiryDate).toHaveBeenCalledTimes(1);
		});

		it('returns null when the provider does not support expiry dates', () => {
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			expect(licenseState.getExpiryDate()).toBeNull();
		});

		it('returns null when no provider is set', () => {
			const licenseState = new LicenseState();

			expect(licenseState.getExpiryDate()).toBeNull();
		});
	});

	describe('onRenewalFailure', () => {
		it('delegates to the provider, forwards the failure kind, and returns its unsubscribe function', () => {
			const unsubscribe = vi.fn();
			let registeredCallback: ((kind: LicenseRenewalErrorKind | undefined) => void) | undefined;
			const onRenewalFailure = vi.fn(
				(listener: (kind: LicenseRenewalErrorKind | undefined) => void) => {
					registeredCallback = listener;
					return unsubscribe;
				},
			);
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
				onRenewalFailure,
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);
			const failureCallback = vi.fn();

			const result = licenseState.onRenewalFailure(failureCallback);
			registeredCallback?.('network');
			registeredCallback?.(undefined);

			expect(onRenewalFailure).toHaveBeenCalledWith(failureCallback);
			expect(failureCallback).toHaveBeenNthCalledWith(1, 'network');
			expect(failureCallback).toHaveBeenNthCalledWith(2, undefined);
			expect(result).toBe(unsubscribe);
		});

		it('returns a no-op unsubscribe function when the provider does not support renewal failure hooks', () => {
			const provider: LicenseProvider = {
				isLicensed: vi.fn(),
				getValue: vi.fn(),
				isEnterprisePlan: vi.fn(),
			};
			const licenseState = new LicenseState();
			licenseState.setLicenseProvider(provider);

			const unsubscribe = licenseState.onRenewalFailure(vi.fn());

			expect(() => unsubscribe()).not.toThrow();
		});

		it('returns a no-op unsubscribe function when no provider is set', () => {
			const licenseState = new LicenseState();

			const unsubscribe = licenseState.onRenewalFailure(vi.fn());

			expect(() => unsubscribe()).not.toThrow();
		});
	});
});
