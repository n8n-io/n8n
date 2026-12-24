import type { Logger } from '@n8n/backend-common';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import type { Settings, SettingsRepository } from '@n8n/db';
import type { InvalidCertReason, RenewalErrorKind, TEntitlement } from '@n8n_io/license-sdk';
import { LicenseManager } from '@n8n_io/license-sdk';
import type { InstanceSettings } from 'n8n-core';
import type { MockedClass } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { N8N_VERSION, SETTINGS_LICENSE_RENEWAL_HEALTH_KEY } from '@/constants';
import { License } from '@/license';

vi.mock('@n8n_io/license-sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n_io/license-sdk')>();
	return {
		...vi.mockObject(actual),
		getRenewalErrorKind: actual.getRenewalErrorKind,
	};
});

const MOCK_SERVER_URL = 'https://server.com/v1';
const MOCK_RENEW_OFFSET = 259200;
const MOCK_INSTANCE_ID = 'instance-id';
const MOCK_ACTIVATION_KEY = 'activation-key';
const MOCK_FEATURE_FLAG = 'feat:sharing';
const MOCK_MAIN_PLAN_ID = '1b765dc4-d39d-4ffe-9885-c56dd67c4b26';

function makeDateWithHourOffset(offsetInHours: number): Date {
	return new Date(Date.now() + offsetInHours * 60 * 60 * 1000);
}

function makePlan(
	id: string,
	planName: string | undefined,
	startedHoursAgo: number,
	isMainPlan: boolean | undefined,
): TEntitlement {
	return {
		id,
		productId: `${id}-product`,
		productMetadata: isMainPlan === undefined ? {} : { terms: { isMainPlan } },
		features: planName ? { planName } : {},
		featureOverrides: {},
		validFrom: makeDateWithHourOffset(startedHoursAgo),
		validTo: makeDateWithHourOffset(1),
		isFloatable: false,
	};
}

// Shaped like production: neither product carries `terms`.
const enterprise = makePlan('enterprise', 'Enterprise', -2, undefined);
const registeredCommunity = makePlan('registered-community', 'Registered Community', -1, undefined);

/** Mocks the active entitlements and the SDK's merged feature value, where the newest entitlement wins. */
function mockEntitlements(license: License, entitlements: TEntitlement[]) {
	vi.spyOn(license, 'getCurrentEntitlements').mockImplementation(() => [...entitlements]);
	const merged = [...entitlements]
		.sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime())
		.reduce<Record<string, unknown>>(
			(features, e) => ({ ...features, ...e.features, ...e.featureOverrides }),
			{},
		);
	vi.spyOn(license, 'getValue').mockImplementation(
		(feature) => merged[feature] as ReturnType<License['getValue']>,
	);
}

const licenseConfig: GlobalConfig['license'] = {
	serverUrl: MOCK_SERVER_URL,
	autoRenewalEnabled: true,
	detachFloatingOnShutdown: true,
	activationKey: MOCK_ACTIVATION_KEY,
	tenantId: 1,
	cert: '',
};

describe('License', () => {
	let license: License;
	const instanceSettings = mock<InstanceSettings>({
		instanceId: MOCK_INSTANCE_ID,
		installId: 'test-install-id',
		instanceType: 'main',
		isLeader: true,
	});

	beforeEach(async () => {
		const globalConfig = mock<GlobalConfig>({
			license: licenseConfig,
			multiMainSetup: { enabled: false },
		});
		license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
		await license.init();
	});

	test('initializes license manager', async () => {
		expect(LicenseManager).toHaveBeenCalledWith(
			expect.objectContaining({
				autoRenewEnabled: true,
				autoRenewOffset: MOCK_RENEW_OFFSET,
				autoRenewTimer: false,
				offlineMode: false,
				renewOnInit: true,
				deviceFingerprint: expect.any(Function),
				installId: 'test-install-id',
				productIdentifier: `n8n-${N8N_VERSION}`,
				loadCertStr: expect.any(Function),
				saveCertStr: expect.any(Function),
				onFeatureChange: expect.any(Function),
				onLicenseRenewed: expect.any(Function),
				collectUsageMetrics: expect.any(Function),
				collectPassthroughData: expect.any(Function),
				server: MOCK_SERVER_URL,
				tenantId: 1,
			}),
		);
	});

	test('initializes license manager for worker', async () => {
		const logger = mockLogger();

		license = new License(
			logger,
			mock<InstanceSettings>({ instanceType: 'worker', isLeader: false }),
			mock(),
			mock(),
			mock<GlobalConfig>({ license: licenseConfig }),
		);
		await license.init();
		expect(LicenseManager).toHaveBeenCalledWith(
			expect.objectContaining({
				autoRenewEnabled: true,
				autoRenewOffset: MOCK_RENEW_OFFSET,
				autoRenewTimer: false,
				offlineMode: true,
				renewOnInit: false,
				deviceFingerprint: expect.any(Function),
				productIdentifier: `n8n-${N8N_VERSION}`,
				loadCertStr: expect.any(Function),
				saveCertStr: expect.any(Function),
				onFeatureChange: expect.any(Function),
				onLicenseRenewed: expect.any(Function),
				collectUsageMetrics: expect.any(Function),
				collectPassthroughData: expect.any(Function),
				server: MOCK_SERVER_URL,
				tenantId: 1,
			}),
		);
	});

	test('passes detachFloatingOnShutdown from config in single-main', async () => {
		license = new License(
			mockLogger(),
			mock<InstanceSettings>({ instanceType: 'main', isLeader: true, isMultiMain: false }),
			mock(),
			mock(),
			mock<GlobalConfig>({ license: licenseConfig }),
		);
		await license.init();

		const calls = (LicenseManager as MockedClass<typeof LicenseManager>).mock.calls;
		expect(calls[calls.length - 1][0].detachFloatingOnShutdown).toBe(true);
	});

	test('does not detach floating entitlements on shutdown in multi-main', async () => {
		license = new License(
			mockLogger(),
			mock<InstanceSettings>({ instanceType: 'main', isLeader: true, isMultiMain: true }),
			mock(),
			mock(),
			mock<GlobalConfig>({ license: licenseConfig }),
		);
		await license.init();

		const calls = (LicenseManager as MockedClass<typeof LicenseManager>).mock.calls;
		expect(calls[calls.length - 1][0].detachFloatingOnShutdown).toBe(false);
	});

	test('attempts to activate license with provided key (initial activation)', async () => {
		await license.activate(MOCK_ACTIVATION_KEY);

		expect(LicenseManager.prototype.activate).toHaveBeenCalledWith(MOCK_ACTIVATION_KEY, {
			eulaUri: undefined,
			email: undefined,
		});
	});

	test('attempts to activate license with eulaUri and userEmail (EULA acceptance)', async () => {
		const eulaUri = 'https://n8n.io/legal/eula/';
		const userEmail = 'user@example.com';
		await license.activate(MOCK_ACTIVATION_KEY, eulaUri, userEmail);

		expect(LicenseManager.prototype.activate).toHaveBeenCalledWith(MOCK_ACTIVATION_KEY, {
			eulaUri,
			email: userEmail,
		});
	});

	test('renews license', async () => {
		await license.renew();

		expect(LicenseManager.prototype.renew).toHaveBeenCalled();
	});

	test('runs one auto-renewal pass through the SDK', async () => {
		await license.renewIfDue();

		expect(LicenseManager.prototype.renewIfDue).toHaveBeenCalledTimes(1);
	});

	test('check if feature is enabled', () => {
		license.isLicensed(MOCK_FEATURE_FLAG);

		expect(LicenseManager.prototype.hasFeatureEnabled).toHaveBeenCalledWith(MOCK_FEATURE_FLAG);
	});

	test('check if sharing feature is enabled', () => {
		license.isLicensed(MOCK_FEATURE_FLAG);

		expect(LicenseManager.prototype.hasFeatureEnabled).toHaveBeenCalledWith(MOCK_FEATURE_FLAG);
	});

	test('check fetching entitlements', () => {
		license.getCurrentEntitlements();

		expect(LicenseManager.prototype.getCurrentEntitlements).toHaveBeenCalled();
	});

	test('check fetching feature values', async () => {
		license.getValue(MOCK_FEATURE_FLAG);

		expect(LicenseManager.prototype.getFeatureValue).toHaveBeenCalledWith(MOCK_FEATURE_FLAG);
	});

	test('check management jwt', async () => {
		license.getManagementJwt();

		expect(LicenseManager.prototype.getManagementJwt).toHaveBeenCalled();
	});

	test('returns the ephemeral flag and device fingerprint from the license manager', () => {
		vi.mocked(LicenseManager.prototype.isEphemeral).mockReturnValueOnce(true);
		vi.mocked(LicenseManager.prototype.getDeviceFingerprint).mockReturnValueOnce('fingerprint');

		expect(license.isEphemeral()).toBe(true);
		expect(license.getDeviceFingerprint()).toBe('fingerprint');
	});

	test('returns not ephemeral and no device fingerprint before init', () => {
		const uninitialized = new License(mockLogger(), instanceSettings, mock(), mock(), mock());

		expect(uninitialized.isEphemeral()).toBe(false);
		expect(uninitialized.getDeviceFingerprint()).toBeUndefined();
	});

	describe('isCertOnlyExpired', () => {
		it.each([
			{ reasons: ['expired'] as InvalidCertReason[], expected: true },
			{ reasons: ['expired', 'fingerprint'] as InvalidCertReason[], expected: false },
			{ reasons: ['fingerprint'] as InvalidCertReason[], expected: false },
			{ reasons: ['missing'] as InvalidCertReason[], expected: false },
			{ reasons: [] as InvalidCertReason[], expected: false },
		])('returns $expected when invalid reasons are $reasons', ({ reasons, expected }) => {
			vi.mocked(LicenseManager.prototype.getInvalidReasons).mockReturnValueOnce(reasons);

			expect(license.isCertOnlyExpired()).toBe(expected);
		});

		it('returns invalid reasons from the license manager', () => {
			vi.mocked(LicenseManager.prototype.getInvalidReasons).mockReturnValueOnce([
				'expired',
				'fingerprint',
			]);

			expect(license.getInvalidReasons()).toEqual(['expired', 'fingerprint']);
		});

		it('returns false and empty invalid reasons before init', () => {
			const uninitialized = new License(mockLogger(), instanceSettings, mock(), mock(), mock());

			expect(uninitialized.getInvalidReasons()).toEqual([]);
			expect(uninitialized.isCertOnlyExpired()).toBe(false);
		});
	});

	test('getMainPlan() returns the latest main entitlement', async () => {
		// mock entitlements response
		License.prototype.getCurrentEntitlements = vi.fn().mockReturnValue([
			{
				id: '84a9c852-1349-478d-9ad1-b3f55510e477',
				productId: '670650f2-72d8-4397-898c-c249906e2cc2',
				productMetadata: {},
				features: {},
				featureOverrides: {},
				validFrom: makeDateWithHourOffset(-3),
				validTo: makeDateWithHourOffset(1),
			},
			{
				id: '95b9c852-1349-478d-9ad1-b3f55510e488',
				productId: '670650f2-72d8-4397-898c-c249906e2cc2',
				productMetadata: {
					terms: {
						isMainPlan: true,
					},
				},
				features: {},
				featureOverrides: {},
				validFrom: makeDateWithHourOffset(-2),
				validTo: makeDateWithHourOffset(1),
			},
			{
				id: MOCK_MAIN_PLAN_ID,
				productId: '670650f2-72d8-4397-898c-c249906e2cc2',
				productMetadata: {
					terms: {
						isMainPlan: true,
					},
				},
				features: {},
				featureOverrides: {},
				validFrom: makeDateWithHourOffset(-1), // this is the LATEST / newest plan
				validTo: makeDateWithHourOffset(1),
			},
		]);
		vi.fn(license.getMainPlan).mockReset();

		const mainPlan = license.getMainPlan();
		expect(mainPlan?.id).toBe(MOCK_MAIN_PLAN_ID);
	});

	test('getMainPlan() returns undefined if there is no main plan', async () => {
		// mock entitlements response
		License.prototype.getCurrentEntitlements = vi.fn().mockReturnValue([
			{
				id: '84a9c852-1349-478d-9ad1-b3f55510e477',
				productId: '670650f2-72d8-4397-898c-c249906e2cc2',
				productMetadata: {}, // has no `productMetadata.terms.isMainPlan`!
				features: {},
				featureOverrides: {},
				validFrom: makeDateWithHourOffset(-1),
				validTo: makeDateWithHourOffset(1),
			},
			{
				id: 'c1aae471-c24e-4874-ad88-b97107de486c',
				productId: '670650f2-72d8-4397-898c-c249906e2cc2',
				productMetadata: {}, // has no `productMetadata.terms.isMainPlan`!
				features: {},
				featureOverrides: {},
				validFrom: makeDateWithHourOffset(-1),
				validTo: makeDateWithHourOffset(1),
			},
		]);
		vi.fn(license.getMainPlan).mockReset();

		const mainPlan = license.getMainPlan();
		expect(mainPlan).toBeUndefined();
	});

	describe('isEnterprisePlan', () => {
		it.each([
			{ planName: 'Enterprise', expected: true },
			{ planName: 'Business', expected: false },
		])('returns $expected when the plan is $planName', ({ planName, expected }) => {
			vi.spyOn(license, 'getPlanName').mockReturnValue(planName);

			expect(license.isEnterprisePlan()).toBe(expected);
		});

		it('returns false when the license has no plan', () => {
			expect(license.isEnterprisePlan()).toBe(false);
		});

		it('returns true for Enterprise with a newer Registered Community entitlement', () => {
			mockEntitlements(license, [enterprise, registeredCommunity]);

			expect(license.isEnterprisePlan()).toBe(true);
		});
	});

	describe('getPlanName', () => {
		it('uses the paid plan over a newer Registered Community entitlement', () => {
			mockEntitlements(license, [enterprise, registeredCommunity]);

			expect(license.getPlanName()).toBe('Enterprise');
		});

		it('uses the newest paid plan when there are several', () => {
			const business = makePlan('business', 'Business', -3, undefined);
			mockEntitlements(license, [business, enterprise, registeredCommunity]);

			expect(license.getPlanName()).toBe('Enterprise');
		});

		it('uses a newer unmarked paid plan over an older marked main plan', () => {
			const startup = makePlan('startup', 'Startup', -3, true);
			mockEntitlements(license, [startup, enterprise, registeredCommunity]);

			expect(license.getPlanName()).toBe('Enterprise');
		});

		it('uses the only entitlement when it is marked as a main plan', () => {
			mockEntitlements(license, [makePlan('business', 'Business', -1, true)]);

			expect(license.getPlanName()).toBe('Business');
		});

		it('matches Registered Community regardless of case', () => {
			const lowercase = makePlan('rc', 'registered community', -1, undefined);
			mockEntitlements(license, [enterprise, lowercase]);

			expect(license.getPlanName()).toBe('Enterprise');
		});

		it('ignores a newer add-on that is explicitly not a main plan', () => {
			const ldapBeta = makePlan('ldap-beta', 'LDAP beta', -1, false);
			mockEntitlements(license, [enterprise, ldapBeta]);

			expect(license.getPlanName()).toBe('Enterprise');
		});

		it('skips an entitlement that names no plan', () => {
			mockEntitlements(license, [makePlan('unnamed', undefined, -2, true), registeredCommunity]);

			expect(license.getPlanName()).toBe('Registered Community');
		});

		it('falls back to the merged plan name when only Registered Community is active', () => {
			mockEntitlements(license, [registeredCommunity]);

			expect(license.getPlanName()).toBe('Registered Community');
		});

		it('prefers the feature override of the plan entitlement', () => {
			const overridden = { ...enterprise, featureOverrides: { planName: 'Enterprise Trial' } };
			mockEntitlements(license, [overridden, registeredCommunity]);

			expect(license.getPlanName()).toBe('Enterprise Trial');
		});

		it('returns Community when there are no entitlements', () => {
			mockEntitlements(license, []);

			expect(license.getPlanName()).toBe('Community');
		});

		it('returns Community when the license manager is not initialized', () => {
			const uninitialized = new License(mockLogger(), instanceSettings, mock(), mock(), mock());

			expect(uninitialized.getPlanName()).toBe('Community');
		});

		it('returns Community when the cert is invalid even though entitlements are in date', () => {
			mockEntitlements(license, [enterprise]);
			vi.spyOn(license, 'getValue').mockReturnValue(undefined);

			expect(license.getPlanName()).toBe('Community');
			expect(license.isEnterprisePlan()).toBe(false);
		});

		describe('plan name mismatch log', () => {
			let logger: ReturnType<typeof mock<Logger>>;

			beforeEach(async () => {
				logger = mock<Logger>();
				logger.scoped.mockReturnValue(logger);
				license = new License(
					logger,
					instanceSettings,
					mock(),
					mock(),
					mock<GlobalConfig>({ license: licenseConfig, multiMainSetup: { enabled: false } }),
				);
				await license.init();
			});

			it('logs a disagreement once with both plans and entitlement ids', () => {
				mockEntitlements(license, [enterprise, registeredCommunity]);

				license.getPlanName();
				license.getPlanName();
				license.getPlanName();

				expect(logger.info).toHaveBeenCalledTimes(1);
				expect(logger.info).toHaveBeenCalledWith(
					'License has another active entitlement that names a different plan',
					{
						planName: 'Enterprise',
						mergedPlanName: 'Registered Community',
						planEntitlementId: 'enterprise',
						overridingEntitlementIds: ['registered-community'],
					},
				);
			});

			it('does not log when the plans agree', () => {
				mockEntitlements(license, [enterprise]);

				license.getPlanName();

				expect(logger.info).not.toHaveBeenCalled();
			});
		});
	});

	describe('onExpirySoon', () => {
		it.each([
			{
				instanceType: 'main' as const,
				isLeader: true,
				shouldReload: false,
				description: 'Leader main should not reload',
			},
			{
				instanceType: 'main' as const,
				isLeader: false,
				shouldReload: true,
				description: 'Follower main should reload',
			},
			{
				instanceType: 'worker' as const,
				isLeader: false,
				shouldReload: true,
				description: 'Worker should reload',
			},
			{
				instanceType: 'webhook' as const,
				isLeader: false,
				shouldReload: true,
				description: 'Webhook should reload',
			},
		])('$description', async ({ instanceType, isLeader, shouldReload }) => {
			const logger = mockLogger();
			const reloadSpy = vi.spyOn(License.prototype, 'reload').mockResolvedValueOnce();
			const instanceSettings = mock<InstanceSettings>({ instanceType });
			Object.defineProperty(instanceSettings, 'isLeader', { get: () => isLeader });

			license = new License(
				logger,
				instanceSettings,
				mock(),
				mock(),
				mock<GlobalConfig>({ license: licenseConfig }),
			);

			await license.init();

			const licenseManager = LicenseManager as MockedClass<typeof LicenseManager>;
			const calls = licenseManager.mock.calls;
			const licenseManagerCall = calls[calls.length - 1][0];
			const onExpirySoon = licenseManagerCall.onExpirySoon;

			if (shouldReload) {
				expect(onExpirySoon).toBeDefined();
				onExpirySoon!();
				expect(reloadSpy).toHaveBeenCalled();
			} else {
				expect(onExpirySoon).toBeUndefined();
				expect(reloadSpy).not.toHaveBeenCalled();
			}
		});
	});

	describe('reload-license broadcast', () => {
		const lastManagerConfig = () => {
			const { calls } = (LicenseManager as MockedClass<typeof LicenseManager>).mock;
			return calls[calls.length - 1][0];
		};

		it.each([
			{ hook: 'onLicenseRenewed', isLeader: false, mode: 'queue', publishes: true },
			{ hook: 'onLicenseRenewed', isLeader: true, mode: 'queue', publishes: true },
			{ hook: 'onLicenseRenewed', isLeader: false, mode: 'regular', publishes: false },
			{ hook: 'onFeatureChange', isLeader: true, mode: 'queue', publishes: true },
			{ hook: 'onFeatureChange', isLeader: false, mode: 'queue', publishes: false },
		] as const)(
			'$hook on a main with isLeader=$isLeader in $mode mode publishes=$publishes',
			async ({ hook, isLeader, mode, publishes }) => {
				const { Publisher } = await import('@n8n/backend-services');
				const publisher = mockInstance(Publisher, { publishCommand: vi.fn() });
				license = new License(
					mockLogger(),
					mock<InstanceSettings>({ instanceType: 'main', isLeader }),
					mock(),
					mock(),
					mock<GlobalConfig>({ license: licenseConfig, executions: { mode } }),
				);
				await license.init();

				await lastManagerConfig()[hook]!({});
				await new Promise(setImmediate);

				if (publishes) {
					expect(publisher.publishCommand).toHaveBeenCalledWith({ command: 'reload-license' });
				} else {
					expect(publisher.publishCommand).not.toHaveBeenCalled();
				}
			},
		);
	});

	describe('reload', () => {
		const lastManager = () => {
			const { instances } = (LicenseManager as MockedClass<typeof LicenseManager>).mock;
			return instances[instances.length - 1];
		};

		it('loads the stored cert and never starts the manager over', async () => {
			const callback = vi.fn();
			license.onCertRefresh(callback);

			await license.reload();

			expect(lastManager().reloadStoredCert).toHaveBeenCalledTimes(1);
			expect(lastManager().reload).not.toHaveBeenCalled();
			expect(callback).toHaveBeenCalledTimes(1);
		});

		it('warns and skips the refresh callbacks when the stored cert cannot be read', async () => {
			const logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			license = new License(
				logger,
				instanceSettings,
				mock(),
				mock(),
				mock<GlobalConfig>({ license: licenseConfig, multiMainSetup: { enabled: false } }),
			);
			await license.init();
			vi.mocked(lastManager().reloadStoredCert).mockRejectedValueOnce(new Error('db down'));
			const callback = vi.fn();
			license.onCertRefresh(callback);

			await expect(license.reload()).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith('Failed to reload the stored license cert', {
				error: 'db down',
			});
			expect(callback).not.toHaveBeenCalled();
		});
	});

	describe('device fingerprint', () => {
		const getDeviceFingerprint = () => {
			const licenseManager = LicenseManager as MockedClass<typeof LicenseManager>;
			const calls = licenseManager.mock.calls;
			return calls[calls.length - 1][0].deviceFingerprint as () => string;
		};

		const globalConfig = mock<GlobalConfig>({
			license: licenseConfig,
			multiMainSetup: { enabled: false },
		});

		it('should use instanceId when it is at least 32 characters long', async () => {
			const longInstanceId = 'a'.repeat(64);
			const instanceSettings = mock<InstanceSettings>({
				instanceId: longInstanceId,
				derivedInstanceId: 'b'.repeat(64),
				instanceType: 'main',
				isLeader: true,
			});
			license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
			await license.init();

			expect(getDeviceFingerprint()()).toEqual(longInstanceId);
		});

		it('should fall back to derivedInstanceId and warn once when instanceId is too short', async () => {
			const derivedInstanceId = 'b'.repeat(64);
			const instanceSettings = mock<InstanceSettings>({
				instanceId: 'short-id',
				derivedInstanceId,
				instanceType: 'main',
				isLeader: true,
			});
			const logger = mock<Logger>();
			logger.scoped.mockReturnValue(logger);
			license = new License(logger, instanceSettings, mock(), mock(), globalConfig);
			await license.init();

			const deviceFingerprint = getDeviceFingerprint();
			expect(deviceFingerprint()).toEqual(derivedInstanceId);
			expect(deviceFingerprint()).toEqual(derivedInstanceId);
			expect(logger.warn).toHaveBeenCalledTimes(1);
		});
	});

	describe('renewal health tracking', () => {
		const EXPIRY_ISO = '2026-12-20T12:00:00.000Z';
		const BASE_TIME = new Date('2026-12-14T12:00:00.000Z');
		const HOUR_MS = 60 * 60 * 1000;

		function createInMemorySettingsRepo() {
			const store = new Map<string, string>();
			const repo = mock<SettingsRepository>();
			repo.findByKey.mockImplementation(async (key: string) => {
				const value = store.get(key);
				return value !== undefined ? mock<Settings>({ key, value, loadOnStartup: false }) : null;
			});
			repo.upsert.mockImplementation(async (entity) => {
				if (
					!Array.isArray(entity) &&
					typeof entity.key === 'string' &&
					typeof entity.value === 'string'
				) {
					store.set(entity.key, entity.value);
				}
				return await Promise.resolve(mock());
			});
			return { repo, store };
		}

		async function createLicenseInstance(
			repo: SettingsRepository,
			loggerInstance?: ReturnType<typeof mock<Logger>>,
			isLeader = true,
			instanceType: InstanceSettings['instanceType'] = 'main',
		) {
			const scopedLogger = loggerInstance ?? mock<Logger>();
			scopedLogger.scoped.mockReturnValue(scopedLogger);
			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			const instance = new License(
				scopedLogger,
				mock<InstanceSettings>({
					instanceId: MOCK_INSTANCE_ID,
					installId: 'test-install-id',
					instanceType,
					isLeader,
				}),
				repo,
				mock(),
				globalConfig,
			);
			await instance.init();
			const { instances, calls } = (LicenseManager as MockedClass<typeof LicenseManager>).mock;
			const config = calls[calls.length - 1][0];
			const { onLicenseRenewed, onRenewalFailure } = config;
			return {
				license: instance,
				logger: scopedLogger,
				manager: instances[instances.length - 1],
				config,
				/** Stands in for the SDK, which calls `onLicenseRenewed` after every successful renewal. */
				renewSuccessfully: async () => await Promise.resolve(onLicenseRenewed?.()),
				/** Stands in for the SDK, which calls `onRenewalFailure` on every failed renewal. */
				failRenewal: async (error: Error, kind: RenewalErrorKind | undefined) =>
					await Promise.resolve(onRenewalFailure?.(error, kind)),
			};
		}

		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime(BASE_TIME);
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('records failure state, rethrows errors, and logs ERROR once after >24h and daily thereafter', async () => {
			const { repo } = createInMemorySettingsRepo();
			const {
				license: lic,
				logger,
				manager,
				renewSuccessfully,
			} = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);

			// Seed an initial successful renewal so lastRenewalSuccessAt is populated
			vi.mocked(manager.renewIfDue).mockImplementationOnce(renewSuccessfully);
			await lic.renewIfDue();
			const initialSuccessIso = BASE_TIME.toISOString();

			// First failure 1 hour later starts the failure streak
			vi.advanceTimersByTime(HOUR_MS);
			const firstFailureIso = new Date().toISOString();
			const failureCallbacks = vi.fn();
			lic.onRenewalFailure(failureCallbacks);

			vi.mocked(manager.renewIfDue).mockRejectedValue(new Error('license server timeout'));
			await expect(lic.renewIfDue()).rejects.toThrow('license server timeout');

			expect(logger.error).not.toHaveBeenCalled();
			expect(failureCallbacks).toHaveBeenCalledTimes(1);
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: firstFailureIso,
				lastRenewalSuccessAt: initialSuccessIso,
				lastRenewalError: 'license server timeout',
				renewalFailingSince: firstFailureIso,
			});

			// Exactly 24h after first failure: threshold is >24h, so still no ERROR log
			vi.advanceTimersByTime(24 * HOUR_MS);
			await expect(lic.renewIfDue()).rejects.toThrow('license server timeout');
			expect(logger.error).not.toHaveBeenCalled();

			// 15 minutes past 24h: emits one ERROR log with expiresAt, lastRenewalSuccessAt, and error message
			vi.advanceTimersByTime(15 * 60 * 1000);
			await expect(lic.renewIfDue()).rejects.toThrow('license server timeout');
			expect(logger.error).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith(
				`License renewal has been failing for over 24 hours (expiresAt=${EXPIRY_ISO}, lastRenewalSuccessAt=${initialSuccessIso}): license server timeout`,
				{
					expiresAt: EXPIRY_ISO,
					lastRenewalSuccessAt: initialSuccessIso,
					renewalFailingSince: firstFailureIso,
					error: 'license server timeout',
				},
			);

			// 23h 45m later: still within 24h of the first ERROR log, so no repeat
			vi.advanceTimersByTime(23 * HOUR_MS + 45 * 60 * 1000);
			await expect(lic.renewIfDue()).rejects.toThrow('license server timeout');
			expect(logger.error).toHaveBeenCalledTimes(1);

			// 15 minutes later (24h after the first ERROR log): logs again daily
			vi.advanceTimersByTime(15 * 60 * 1000);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('503 Service Unavailable'));
			await expect(lic.renewIfDue()).rejects.toThrow('503 Service Unavailable');
			expect(logger.error).toHaveBeenCalledTimes(2);
			expect(logger.error).toHaveBeenLastCalledWith(
				`License renewal has been failing for over 24 hours (expiresAt=${EXPIRY_ISO}, lastRenewalSuccessAt=${initialSuccessIso}): 503 Service Unavailable`,
				{
					expiresAt: EXPIRY_ISO,
					lastRenewalSuccessAt: initialSuccessIso,
					renewalFailingSince: firstFailureIso,
					error: '503 Service Unavailable',
				},
			);

			// Oversized error messages are truncated to 1000 characters when stored,
			// while the daily ERROR log retains the full error message
			vi.advanceTimersByTime(24 * HOUR_MS);
			const longErrorMessage = 'e'.repeat(1200);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error(longErrorMessage));
			await expect(lic.renewIfDue()).rejects.toThrow(longErrorMessage);
			expect((await lic.getRenewalHealth()).lastRenewalError).toBe('e'.repeat(1000));
			expect(logger.error).toHaveBeenCalledTimes(3);
			expect(logger.error).toHaveBeenLastCalledWith(
				`License renewal has been failing for over 24 hours (expiresAt=${EXPIRY_ISO}, lastRenewalSuccessAt=${initialSuccessIso}): ${longErrorMessage}`,
				{
					expiresAt: EXPIRY_ISO,
					lastRenewalSuccessAt: initialSuccessIso,
					renewalFailingSince: firstFailureIso,
					error: longErrorMessage,
				},
			);
		});

		it.each([
			{
				description: 'network failure',
				error: Object.assign(new Error('Connection Error: ECONNREFUSED'), { kind: 'network' }),
				expectedKind: 'network',
			},
			{
				description: 'TLS failure',
				error: Object.assign(new Error('Connection Error: SELF_SIGNED_CERT'), { kind: 'tls' }),
				expectedKind: 'tls',
			},
			{
				description: 'license refusal',
				error: Object.assign(new Error('License renewal failed (403 Forbidden)'), {
					kind: 'refused',
				}),
				expectedKind: 'refused',
			},
			{
				description: 'HTTP 5xx server error',
				error: Object.assign(new Error('License renewal failed (503 Service Unavailable)'), {
					kind: 'server',
				}),
				expectedKind: 'server',
			},
			{
				description: 'error without kind (does not infer from message)',
				error: new Error('Connection Error: ECONNREFUSED'),
				expectedKind: undefined,
			},
			{
				description: 'error with unrecognized kind',
				error: Object.assign(new Error('Unexpected renewal error'), { kind: 'other' }),
				expectedKind: undefined,
			},
		])(
			'passes $expectedKind to renewal failure callbacks for $description',
			async ({ error, expectedKind }) => {
				const { repo } = createInMemorySettingsRepo();
				const { license: lic, manager } = await createLicenseInstance(repo);
				vi.mocked(manager.isRenewalDue).mockReturnValue(true);
				const onFailure = vi.fn();
				lic.onRenewalFailure(onFailure);

				vi.mocked(manager.renewIfDue).mockRejectedValueOnce(error);
				await expect(lic.renewIfDue()).rejects.toThrow(error.message);

				expect(onFailure).toHaveBeenCalledTimes(1);
				expect(onFailure).toHaveBeenCalledWith(expectedKind);
			},
		);

		it('persists failure state across restarts and shares it across multi-main instances', async () => {
			const { repo } = createInMemorySettingsRepo();
			const leader = await createLicenseInstance(repo, undefined, true);
			vi.mocked(leader.manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(leader.manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(leader.manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));

			await expect(leader.license.renewIfDue()).rejects.toThrow('ECONNREFUSED');
			const firstFailureIso = BASE_TIME.toISOString();
			expect(repo.upsert).toHaveBeenCalledWith(
				expect.objectContaining({
					key: SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
					loadOnStartup: false,
				}),
				['key'],
			);

			// Follower reads the same persisted failure status
			const follower = await createLicenseInstance(repo, undefined, false);
			vi.mocked(follower.manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			expect(await follower.license.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: firstFailureIso,
				lastRenewalSuccessAt: null,
				lastRenewalError: 'ECONNREFUSED',
				renewalFailingSince: firstFailureIso,
			});

			// After restart 25h later, a fresh instance keeps the original 24h clock and logs ERROR
			vi.advanceTimersByTime(25 * HOUR_MS);
			const restarted = await createLicenseInstance(repo, undefined, true);
			vi.mocked(restarted.manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(restarted.manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(restarted.manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));

			await expect(restarted.license.renewIfDue()).rejects.toThrow('ECONNREFUSED');
			expect(restarted.logger.error).toHaveBeenCalledTimes(1);
			expect(restarted.logger.error).toHaveBeenCalledWith(
				`License renewal has been failing for over 24 hours (expiresAt=${EXPIRY_ISO}, lastRenewalSuccessAt=never): ECONNREFUSED`,
				{
					expiresAt: EXPIRY_ISO,
					lastRenewalSuccessAt: null,
					renewalFailingSince: firstFailureIso,
					error: 'ECONNREFUSED',
				},
			);

			// Another restart 1h later does not emit a duplicate ERROR log within the 24h window
			vi.advanceTimersByTime(HOUR_MS);
			const restartedAgain = await createLicenseInstance(repo, undefined, true);
			vi.mocked(restartedAgain.manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(restartedAgain.manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(restartedAgain.manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));

			await expect(restartedAgain.license.renewIfDue()).rejects.toThrow('ECONNREFUSED');
			expect(restartedAgain.logger.error).not.toHaveBeenCalled();
		});

		it('does not record an attempt or error when renewal is not due', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(manager.isRenewalDue).mockReturnValue(false);
			vi.mocked(manager.renewIfDue).mockResolvedValueOnce(undefined);

			await lic.renewIfDue();

			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				renewalFailingSince: null,
			});
			expect(repo.upsert).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('ends the failure streak and its daily ERROR window when renewal stops being due without a success', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));

			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));
			await expect(lic.renewIfDue()).rejects.toThrow('ECONNREFUSED');

			// While renewal is still due, a pass that resolves without renewing keeps the failure streak
			vi.mocked(manager.renewIfDue).mockResolvedValueOnce(undefined);
			await lic.renewIfDue();
			expect((await lic.getRenewalHealth()).renewalFailingSince).toBe(BASE_TIME.toISOString());

			// The streak passes 24h and logs its ERROR before the window closes
			vi.advanceTimersByTime(25 * HOUR_MS);
			const lastFailureIso = new Date().toISOString();
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));
			await expect(lic.renewIfDue()).rejects.toThrow('ECONNREFUSED');
			expect(logger.error).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(15 * 60 * 1000);
			vi.mocked(manager.isRenewalDue).mockReturnValue(false);
			vi.mocked(manager.renewIfDue).mockResolvedValueOnce(undefined);
			await lic.renewIfDue();

			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: lastFailureIso,
				lastRenewalSuccessAt: null,
				lastRenewalError: 'ECONNREFUSED',
				renewalFailingSince: null,
			});

			// The next failure, over 24h after that ERROR, starts a new streak and does not log at once
			vi.advanceTimersByTime(48 * HOUR_MS);
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('ECONNREFUSED'));
			await expect(lic.renewIfDue()).rejects.toThrow('ECONNREFUSED');

			expect(logger.error).toHaveBeenCalledTimes(1);
			expect((await lic.getRenewalHealth()).renewalFailingSince).toBe(new Date().toISOString());
		});

		it('ignores manual renewal failures and clears failure state on manual renewal success', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, manager, renewSuccessfully } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			const failureCallbacks = vi.fn();
			lic.onRenewalFailure(failureCallbacks);

			// Manual renewal failure does not start a failure streak or increment failure callbacks
			vi.mocked(manager.renew).mockRejectedValueOnce(new Error('manual error'));
			await expect(lic.renew()).rejects.toThrow('manual error');
			expect(failureCallbacks).not.toHaveBeenCalled();
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				renewalFailingSince: null,
			});

			// Background failure records failure state
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('background error'));
			await expect(lic.renewIfDue()).rejects.toThrow('background error');
			expect(failureCallbacks).toHaveBeenCalledTimes(1);

			// Manual renewal success clears the failure state
			vi.advanceTimersByTime(HOUR_MS);
			const successIso = new Date().toISOString();
			vi.mocked(manager.renew).mockImplementationOnce(renewSuccessfully);
			await lic.renew();

			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: successIso,
				lastRenewalSuccessAt: successIso,
				lastRenewalError: null,
				renewalFailingSince: null,
			});
		});

		it('clears failure state on background renewal success, activation, and license clear', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			const { license: lic, manager, renewSuccessfully } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);

			// 1. Background success clears failure state
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('boom'));
			await expect(lic.renewIfDue()).rejects.toThrow('boom');

			vi.advanceTimersByTime(HOUR_MS);
			const bgSuccessIso = new Date().toISOString();
			vi.mocked(manager.renewIfDue).mockImplementationOnce(renewSuccessfully);
			await lic.renewIfDue();
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: bgSuccessIso,
				lastRenewalSuccessAt: bgSuccessIso,
				lastRenewalError: null,
				renewalFailingSince: null,
			});

			// 2. Activation resets failure state
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('boom 2'));
			await expect(lic.renewIfDue()).rejects.toThrow('boom 2');
			vi.mocked(manager.activate).mockResolvedValueOnce(undefined);
			await lic.activate('new-key');
			expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toEqual({
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				lastRenewalErrorKind: null,
				renewalFailingSince: null,
				lastErrorLoggedAt: null,
			});
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				renewalFailingSince: null,
			});

			// 3. Clear resets failure state
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('boom 3'));
			await expect(lic.renewIfDue()).rejects.toThrow('boom 3');
			vi.mocked(manager.clear).mockResolvedValueOnce(undefined);
			vi.mocked(manager.getExpiryDate).mockImplementation(() => {
				throw new Error('Cert is not initialized');
			});
			await lic.clear();
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: null,
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				renewalFailingSince: null,
			});
		});

		it('stops notifying an unsubscribed renewal failure callback without removing other listeners', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValue(new Error('network error'));

			const first = vi.fn();
			const second = vi.fn();
			const unsubscribeFirst = lic.onRenewalFailure(first);
			lic.onRenewalFailure(second);

			await expect(lic.renewIfDue()).rejects.toThrow('network error');
			expect(first).toHaveBeenCalledTimes(1);
			expect(second).toHaveBeenCalledTimes(1);

			// Unsubscribing twice must not splice another listener via index -1
			unsubscribeFirst();
			unsubscribeFirst();

			await expect(lic.renewIfDue()).rejects.toThrow('network error');
			expect(first).toHaveBeenCalledTimes(1);
			expect(second).toHaveBeenCalledTimes(2);
		});

		it('logs an error and still notifies remaining callbacks when a renewal failure callback throws', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('network error'));

			const callbackError = new Error('metrics callback failed');
			const throwingCallback = vi.fn().mockImplementation(() => {
				throw callbackError;
			});
			const secondCallback = vi.fn();
			lic.onRenewalFailure(throwingCallback);
			lic.onRenewalFailure(secondCallback);

			await expect(lic.renewIfDue()).rejects.toThrow('network error');

			expect(throwingCallback).toHaveBeenCalledTimes(1);
			expect(secondCallback).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalledWith('Error in license renewal failure callback', {
				error: callbackError,
			});
		});

		it('returns without recording a failure when renewIfDue is called before init', async () => {
			const { repo } = createInMemorySettingsRepo();
			const scopedLogger = mock<Logger>();
			scopedLogger.scoped.mockReturnValue(scopedLogger);
			const uninitializedLicense = new License(
				scopedLogger,
				mock<InstanceSettings>({
					instanceId: MOCK_INSTANCE_ID,
					installId: 'test-install-id',
					instanceType: 'main',
					isLeader: true,
				}),
				repo,
				mock(),
				mock<GlobalConfig>({
					license: licenseConfig,
					multiMainSetup: { enabled: false },
				}),
			);

			await expect(uninitializedLicense.renewIfDue()).resolves.toBeUndefined();
			expect(repo.upsert).not.toHaveBeenCalled();
			expect(await uninitializedLicense.getRenewalHealth()).toEqual({
				expiresAt: null,
				lastRenewalAttemptAt: null,
				lastRenewalSuccessAt: null,
				lastRenewalError: null,
				renewalFailingSince: null,
			});
		});

		it('logs unknown expiry in the >24h ERROR log when the license has no expiry date', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(undefined as unknown as Date);
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValue(new Error('ETIMEDOUT'));

			const firstFailureIso = BASE_TIME.toISOString();
			await expect(lic.renewIfDue()).rejects.toThrow('ETIMEDOUT');

			vi.advanceTimersByTime(25 * HOUR_MS);
			await expect(lic.renewIfDue()).rejects.toThrow('ETIMEDOUT');

			expect(logger.error).toHaveBeenCalledWith(
				'License renewal has been failing for over 24 hours (expiresAt=unknown, lastRenewalSuccessAt=never): ETIMEDOUT',
				{
					expiresAt: null,
					lastRenewalSuccessAt: null,
					renewalFailingSince: firstFailureIso,
					error: 'ETIMEDOUT',
				},
			);
		});

		it('warns and falls back to in-memory renewal health when loading persisted state fails', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('initial failure'));

			await expect(lic.renewIfDue()).rejects.toThrow('initial failure');
			const firstFailureIso = BASE_TIME.toISOString();

			repo.findByKey.mockRejectedValueOnce(new Error('db read error'));

			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: firstFailureIso,
				lastRenewalSuccessAt: null,
				lastRenewalError: 'initial failure',
				renewalFailingSince: firstFailureIso,
			});
			expect(logger.warn).toHaveBeenCalledWith('Failed to load license renewal health', {
				error: 'db read error',
			});
		});

		it('warns and keeps in-memory renewal health when persisting state fails', async () => {
			const { repo } = createInMemorySettingsRepo();
			const { license: lic, logger, manager } = await createLicenseInstance(repo);
			vi.mocked(manager.getExpiryDate).mockReturnValue(new Date(EXPIRY_ISO));
			vi.mocked(manager.isRenewalDue).mockReturnValue(true);
			vi.mocked(manager.renewIfDue).mockRejectedValueOnce(new Error('upstream timeout'));
			repo.upsert.mockRejectedValueOnce(new Error('db write error'));

			await expect(lic.renewIfDue()).rejects.toThrow('upstream timeout');

			expect(logger.warn).toHaveBeenCalledWith('Failed to persist license renewal health', {
				error: 'db write error',
			});
			expect(await lic.getRenewalHealth()).toEqual({
				expiresAt: EXPIRY_ISO,
				lastRenewalAttemptAt: BASE_TIME.toISOString(),
				lastRenewalSuccessAt: null,
				lastRenewalError: 'upstream timeout',
				renewalFailingSince: BASE_TIME.toISOString(),
			});
		});

		it.each([
			{
				description: 'network failure',
				error: Object.assign(new Error('Connection Error: ECONNREFUSED'), { kind: 'network' }),
				expectedKind: 'network' as const,
			},
			{
				description: 'TLS failure',
				error: Object.assign(new Error('Connection Error: SELF_SIGNED_CERT'), { kind: 'tls' }),
				expectedKind: 'tls' as const,
			},
			{
				description: 'HTTP 5xx server failure',
				error: Object.assign(new Error('503 Service Unavailable'), { kind: 'server' }),
				expectedKind: 'server' as const,
			},
			{
				description: '4xx refusal',
				error: Object.assign(new Error('403 Forbidden'), { kind: 'refused' }),
				expectedKind: 'refused' as const,
			},
			{
				description: 'error without kind',
				error: new Error('Unexpected renewal error'),
				expectedKind: null,
			},
		])(
			'persists lastRenewalErrorKind=$expectedKind on scheduled renewal failure ($description) and clears it on success, activation, and clear',
			async ({ error, expectedKind }) => {
				const { repo, store } = createInMemorySettingsRepo();
				const { license: lic, manager, renewSuccessfully } = await createLicenseInstance(repo);
				vi.mocked(manager.isRenewalDue).mockReturnValue(true);

				vi.mocked(manager.renewIfDue).mockRejectedValueOnce(error);
				await expect(lic.renewIfDue()).rejects.toThrow(error.message);
				expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toMatchObject({
					lastRenewalErrorKind: expectedKind,
				});

				// Renewal success resets lastRenewalErrorKind to null
				vi.mocked(manager.renewIfDue).mockImplementationOnce(renewSuccessfully);
				await lic.renewIfDue();
				expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toMatchObject({
					lastRenewalErrorKind: null,
				});

				// Activation resets lastRenewalErrorKind to null
				vi.mocked(manager.renewIfDue).mockRejectedValueOnce(error);
				await expect(lic.renewIfDue()).rejects.toThrow(error.message);
				vi.mocked(manager.activate).mockResolvedValueOnce(undefined);
				await lic.activate('new-key');
				expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toMatchObject({
					lastRenewalErrorKind: null,
				});

				// Clear resets lastRenewalErrorKind to null
				vi.mocked(manager.renewIfDue).mockRejectedValueOnce(error);
				await expect(lic.renewIfDue()).rejects.toThrow(error.message);
				vi.mocked(manager.clear).mockResolvedValueOnce(undefined);
				await lic.clear();
				expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toMatchObject({
					lastRenewalErrorKind: null,
				});
			},
		);

		it('persists lastRenewalErrorKind when renewOnInit fails via onRenewalFailure and avoids duplicate DB writes in renewIfDue', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			const networkError = Object.assign(new Error('ECONNREFUSED'), { kind: 'network' as const });

			// Simulate SDK invoking onRenewalFailure during initialize() (renewOnInit)
			vi.mocked(LicenseManager).mockImplementationOnce(function (
				this: LicenseManager,
				config: ConstructorParameters<typeof LicenseManager>[0],
			) {
				this.initialize = vi.fn().mockImplementation(async () => {
					await config.onRenewalFailure?.(networkError, 'network');
				});
				this.isRenewalDue = vi.fn().mockReturnValue(true);
				this.renewIfDue = vi.fn().mockImplementation(async () => {
					await config.onRenewalFailure?.(networkError, 'network');
					throw networkError;
				});
				this.renew = vi.fn().mockImplementation(async () => {
					await config.onRenewalFailure?.(networkError, 'network');
					throw networkError;
				});
				return this;
			} as unknown as typeof LicenseManager);

			const { license: lic } = await createLicenseInstance(repo);
			expect(JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '')).toMatchObject({
				lastRenewalAttemptAt: BASE_TIME.toISOString(),
				lastRenewalError: 'ECONNREFUSED',
				lastRenewalErrorKind: 'network',
				renewalFailingSince: BASE_TIME.toISOString(),
			});
			expect(repo.upsert).toHaveBeenCalledTimes(1);

			// Scheduled renewIfDue() where SDK invokes onRenewalFailure before throwing writes once, not twice
			repo.upsert.mockClear();
			await expect(lic.renewIfDue()).rejects.toThrow('ECONNREFUSED');
			expect(repo.upsert).toHaveBeenCalledTimes(1);

			// Manual renew() failure does not persist failure health even when SDK invokes onRenewalFailure
			repo.upsert.mockClear();
			await expect(lic.renew()).rejects.toThrow('ECONNREFUSED');
			expect(repo.upsert).not.toHaveBeenCalled();
		});

		it('passes persisted lastRenewalErrorKind into LicenseManager on follower and worker startup', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			store.set(
				SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
				JSON.stringify({
					lastRenewalAttemptAt: BASE_TIME.toISOString(),
					lastRenewalSuccessAt: null,
					lastRenewalError: '503 Service Unavailable',
					lastRenewalErrorKind: 'server',
					renewalFailingSince: BASE_TIME.toISOString(),
					lastErrorLoggedAt: null,
				}),
			);

			const follower = await createLicenseInstance(repo, undefined, false, 'main');
			expect(follower.config.initialLastRenewalFailureKind).toBe('server');
			expect(follower.config.onRenewalFailure).toEqual(expect.any(Function));

			const worker = await createLicenseInstance(repo, undefined, false, 'worker');
			expect(worker.config.initialLastRenewalFailureKind).toBe('server');
			expect(worker.config.onRenewalFailure).toBeUndefined();
		});

		it('loads legacy license.renewalHealth rows without lastRenewalErrorKind cleanly as null', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			store.set(
				SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
				JSON.stringify({
					lastRenewalAttemptAt: BASE_TIME.toISOString(),
					lastRenewalSuccessAt: null,
					lastRenewalError: 'legacy timeout',
					renewalFailingSince: BASE_TIME.toISOString(),
					lastErrorLoggedAt: null,
				}),
			);

			const follower = await createLicenseInstance(repo, undefined, false, 'main');
			expect(follower.config.initialLastRenewalFailureKind).toBeUndefined();
			expect(follower.logger.warn).not.toHaveBeenCalled();
		});

		it('refreshes lastRenewalErrorKind on reload() and clears grace when another instance renews', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			store.set(
				SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
				JSON.stringify({
					lastRenewalAttemptAt: BASE_TIME.toISOString(),
					lastRenewalSuccessAt: null,
					lastRenewalError: 'ECONNREFUSED',
					lastRenewalErrorKind: 'network',
					renewalFailingSince: BASE_TIME.toISOString(),
					lastErrorLoggedAt: null,
				}),
			);

			const follower = await createLicenseInstance(repo, undefined, false, 'main');
			expect(follower.config.initialLastRenewalFailureKind).toBe('network');

			// Another instance renews and clears lastRenewalErrorKind in shared settings
			store.set(
				SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
				JSON.stringify({
					lastRenewalAttemptAt: BASE_TIME.toISOString(),
					lastRenewalSuccessAt: BASE_TIME.toISOString(),
					lastRenewalError: null,
					lastRenewalErrorKind: null,
					renewalFailingSince: null,
					lastErrorLoggedAt: null,
				}),
			);

			await follower.license.reload();
			expect(follower.manager.setLastRenewalFailureKind).toHaveBeenCalledWith(undefined);
		});
	});
});

describe('License', () => {
	describe('onCertRefresh', () => {
		let license: License;
		const instanceSettings = mock<InstanceSettings>({
			instanceId: 'test-instance',
			instanceType: 'main',
			isLeader: true,
		});

		beforeEach(async () => {
			vi.restoreAllMocks();
			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
			await license.init();
		});

		it('should register callback and call it on license reload', async () => {
			const callback = vi.fn();
			license.onCertRefresh(callback);

			await license.reload();

			expect(callback).toHaveBeenCalledWith('');
		});

		it('should call multiple registered callbacks', async () => {
			const callback1 = vi.fn();
			const callback2 = vi.fn();

			license.onCertRefresh(callback1);
			license.onCertRefresh(callback2);

			await license.reload();

			expect(callback1).toHaveBeenCalledTimes(1);
			expect(callback2).toHaveBeenCalledTimes(1);
		});

		it('should return unsubscribe function that removes callback', async () => {
			const callback = vi.fn();
			const unsubscribe = license.onCertRefresh(callback);

			unsubscribe();
			await license.reload();

			expect(callback).not.toHaveBeenCalled();
		});

		it('should continue calling other callbacks if one throws', async () => {
			const errorCallback = vi.fn().mockImplementation(() => {
				throw new Error('Callback error');
			});
			const callback2 = vi.fn();

			license.onCertRefresh(errorCallback);
			license.onCertRefresh(callback2);

			await license.reload();

			expect(errorCallback).toHaveBeenCalled();
			expect(callback2).toHaveBeenCalled();
		});

		it('should pass the loaded certificate to callbacks', async () => {
			const settingsRepository = mock<SettingsRepository>();
			settingsRepository.findOne.mockResolvedValue({ value: 'test-cert-value' } as any);

			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			license = new License(
				mockLogger(),
				instanceSettings,
				settingsRepository,
				mock(),
				globalConfig,
			);
			await license.init();

			const callback = vi.fn();
			license.onCertRefresh(callback);

			await license.reload();

			expect(callback).toHaveBeenCalledWith('test-cert-value');
		});
	});

	describe('init', () => {
		it('when leader main with N8N_LICENSE_AUTO_RENEW_ENABLED=true, should enable renewal', async () => {
			const globalConfig = mock<GlobalConfig>({
				license: { ...licenseConfig, autoRenewalEnabled: true },
			});

			await new License(
				mockLogger(),
				mock<InstanceSettings>({ instanceType: 'main', isLeader: true }),
				mock(),
				mock(),
				globalConfig,
			).init();

			expect(LicenseManager).toHaveBeenCalledWith(
				expect.objectContaining({ autoRenewEnabled: true, renewOnInit: true }),
			);
		});

		it.each([
			{
				scenario: 'when leader main with N8N_LICENSE_AUTO_RENEW_ENABLED=false',
				isLeader: true,
				autoRenewalEnabled: false,
			},
			{
				scenario: 'when follower main with N8N_LICENSE_AUTO_RENEW_ENABLED=true',
				isLeader: false,
				autoRenewalEnabled: true,
			},
			{
				scenario: 'when follower main with N8N_LICENSE_AUTO_RENEW_ENABLED=false',
				isLeader: false,
				autoRenewalEnabled: false,
			},
		])(
			'$scenario, should renew on init only as leader with auto-renewal on',
			async ({ isLeader, autoRenewalEnabled }) => {
				const globalConfig = mock<GlobalConfig>({
					license: { ...licenseConfig, autoRenewalEnabled },
				});

				await new License(
					mockLogger(),
					mock<InstanceSettings>({ instanceType: 'main', isLeader }),
					mock(),
					mock(),
					globalConfig,
				).init();

				expect(LicenseManager).toHaveBeenCalledWith(
					expect.objectContaining({
						autoRenewEnabled: autoRenewalEnabled,
						renewOnInit: isLeader && autoRenewalEnabled,
					}),
				);
			},
		);

		it('when CLI command with N8N_LICENSE_AUTO_RENEW_ENABLED=true, should enable renewal', async () => {
			const globalConfig = mock<GlobalConfig>({
				license: { ...licenseConfig, autoRenewalEnabled: true },
			});

			await new License(mockLogger(), mock(), mock(), mock(), globalConfig).init({
				isCli: true,
			});

			expect(LicenseManager).toHaveBeenCalledWith(
				expect.objectContaining({ autoRenewEnabled: true, renewOnInit: true }),
			);
		});
	});

	describe('getExpiringInDays', () => {
		let license: License;
		const instanceSettings = mock<InstanceSettings>({
			instanceId: MOCK_INSTANCE_ID,
			instanceType: 'main',
			isLeader: true,
		});

		beforeEach(async () => {
			vi.restoreAllMocks();
			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
			await license.init();
		});

		it('should return number of days until expiry for future date', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(72)); // 3 days

			const result = license.getExpiringInDays();

			expect(result).toBe(3);
		});

		it('should return 0 for already expired licenses', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(-24)); // 1 day ago

			const result = license.getExpiringInDays();

			expect(result).toBe(0);
		});

		it('should return undefined when no expiry date exists', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(null);

			const result = license.getExpiringInDays();

			expect(result).toBeUndefined();
		});

		it('should handle exactly 0 hours remaining', () => {
			const now = new Date();
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(now);

			const result = license.getExpiringInDays();

			expect(result).toBe(0);
		});

		it('should handle dates far in the future', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(365 * 24)); // 1 year

			const result = license.getExpiringInDays();

			expect(result).toBe(365);
		});

		it('should handle fractional days by ceiling', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(37)); // 1.5+ days

			const result = license.getExpiringInDays();

			expect(result).toBe(2); // ceiling of 1.5 is 2
		});

		it('should handle invalid date (NaN)', () => {
			const invalidDate = new Date('invalid');
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(invalidDate);

			const result = license.getExpiringInDays();

			expect(result).toBeUndefined();
		});

		it('should return maximum 0 for negative day differences', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(-100)); // 4+ days ago

			const result = license.getExpiringInDays();

			expect(result).toBe(0);
		});
	});

	describe('getTerminatingInDays', () => {
		let license: License;
		const instanceSettings = mock<InstanceSettings>({
			instanceId: MOCK_INSTANCE_ID,
			instanceType: 'main',
			isLeader: true,
		});

		beforeEach(async () => {
			vi.restoreAllMocks();
			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
			await license.init();
		});

		it('should return number of days until termination for future date', () => {
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(48)); // 2 days

			const result = license.getTerminatingInDays();

			expect(result).toBe(2);
		});

		it('should return 0 for already terminated licenses', () => {
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(-48)); // 2 days ago

			const result = license.getTerminatingInDays();

			expect(result).toBe(0);
		});

		it('should return undefined when no termination date exists', () => {
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(null);

			const result = license.getTerminatingInDays();

			expect(result).toBeUndefined();
		});

		it('should handle exactly 0 hours until termination', () => {
			const now = new Date();
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(now);

			const result = license.getTerminatingInDays();

			expect(result).toBe(0);
		});

		it('should handle termination dates far in the future', () => {
			License.prototype.getTerminationDate = vi
				.fn()
				.mockReturnValue(makeDateWithHourOffset(720 * 24)); // 2 years

			const result = license.getTerminatingInDays();

			expect(result).toBe(720);
		});

		it('should handle fractional days by ceiling', () => {
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(13)); // 0.5+ days

			const result = license.getTerminatingInDays();

			expect(result).toBe(1); // ceiling of 0.5 is 1
		});

		it('should handle invalid date (NaN)', () => {
			const invalidDate = new Date('invalid');
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(invalidDate);

			const result = license.getTerminatingInDays();

			expect(result).toBeUndefined();
		});

		it('should return maximum 0 for negative day differences', () => {
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(-200)); // 8+ days ago

			const result = license.getTerminatingInDays();

			expect(result).toBe(0);
		});
	});

	describe('getExpiringInDays vs getTerminatingInDays', () => {
		let license: License;
		const instanceSettings = mock<InstanceSettings>({
			instanceId: MOCK_INSTANCE_ID,
			instanceType: 'main',
			isLeader: true,
		});

		beforeEach(async () => {
			vi.restoreAllMocks();
			const globalConfig = mock<GlobalConfig>({
				license: licenseConfig,
				multiMainSetup: { enabled: false },
			});
			license = new License(mockLogger(), instanceSettings, mock(), mock(), globalConfig);
			await license.init();
		});

		it('should handle both dates being set independently', () => {
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(72)); // 3 days
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(168)); // 7 days

			const expiringDays = license.getExpiringInDays();
			const terminatingDays = license.getTerminatingInDays();

			expect(expiringDays).toBe(3);
			expect(terminatingDays).toBe(7);
		});

		it('should handle different precisions for dates', () => {
			// Expiry in 2.3 days
			License.prototype.getExpiryDate = vi.fn().mockReturnValue(makeDateWithHourOffset(55));
			// Termination in 5.7 days
			License.prototype.getTerminationDate = vi.fn().mockReturnValue(makeDateWithHourOffset(137));

			const expiringDays = license.getExpiringInDays();
			const terminatingDays = license.getTerminatingInDays();

			expect(expiringDays).toBe(3); // ceiling of 2.3
			expect(terminatingDays).toBe(6); // ceiling of 5.7
		});
	});
});
