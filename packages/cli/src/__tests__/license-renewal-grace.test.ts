import { mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { Settings, SettingsRepository } from '@n8n/db';
vi.unmock('@n8n_io/license-sdk');

import { LicenseManager, type RenewalErrorKind, type TLicenseCertObj } from '@n8n_io/license-sdk';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import { SETTINGS_LICENSE_RENEWAL_HEALTH_KEY } from '@/constants';
import { License } from '@/license';

const BASE_TIME = new Date('2026-12-14T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const INSTANCE_ID = 'a'.repeat(32);

function createInMemorySettingsRepo() {
	const store = new Map<string, string>();
	const repo = mock<SettingsRepository>();
	repo.findByKey.mockImplementation(async (key: string) => {
		const value = store.get(key);
		return value !== undefined ? mock<Settings>({ key, value, loadOnStartup: false }) : null;
	});
	repo.findOne.mockResolvedValue(null);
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

function makeExpiredCert(hoursPastExpiry: number): TLicenseCertObj {
	const nowMs = BASE_TIME.getTime();
	const expiresAt = new Date(nowMs - hoursPastExpiry * HOUR_MS);
	return {
		version: 1,
		renewalToken: 'renewal-token-1',
		deviceFingerprint: INSTANCE_ID,
		deviceLock: true,
		createdAt: new Date(nowMs - 7 * 24 * HOUR_MS),
		issuedAt: new Date(nowMs - 7 * 24 * HOUR_MS),
		expiresAt,
		terminatesAt: new Date(nowMs + 30 * 24 * HOUR_MS),
		tenantId: 1,
		consumerId: 'consumer-1',
		managementJwt: 'jwt',
		isEphemeral: false,
		isAirgapped: false,
		detachedEntitlementsCount: 0,
		entitlements: [
			{
				id: 'ent-1',
				productId: 'enterprise',
				productMetadata: {},
				features: {
					planName: 'Enterprise',
					[LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES]: true,
					[LICENSE_FEATURES.SHARING]: true,
				},
				featureOverrides: {},
				validFrom: new Date(nowMs - 30 * 24 * HOUR_MS),
				validTo: new Date(nowMs + 30 * 24 * HOUR_MS),
				isFloatable: false,
			},
		],
	};
}

function stubLoadedCert(certRef: { current: TLicenseCertObj }, loadedHashRef: { current: string }) {
	return vi
		.spyOn(LicenseManager.prototype as unknown as { initCert: () => Promise<void> }, 'initCert')
		.mockImplementation(async function (this: Record<string, unknown>) {
			this.licenseCert = certRef.current;
			this.loadedCertHash = loadedHashRef.current;
		});
}

async function startInstance({
	repo,
	instanceType,
	isLeader,
}: {
	repo: SettingsRepository;
	instanceType: InstanceSettings['instanceType'];
	isLeader: boolean;
}) {
	const globalConfig = mock<GlobalConfig>({
		license: {
			serverUrl: 'https://license.example.com/v1',
			autoRenewalEnabled: false,
			detachFloatingOnShutdown: false,
			activationKey: '',
			tenantId: 1,
			cert: '',
		},
		multiMainSetup: { enabled: true },
		executions: { mode: 'queue' },
	});
	const license = new License(
		mockLogger(),
		mock<InstanceSettings>({
			instanceId: INSTANCE_ID,
			derivedInstanceId: INSTANCE_ID,
			installId: 'install-1',
			instanceType,
			isLeader,
			isMultiMain: true,
		}),
		repo,
		mock(),
		globalConfig,
	);
	await license.init();
	return license;
}

describe('License renewal grace synchronization with real LicenseManager', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(BASE_TIME);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	function seedRenewalHealth(
		store: Map<string, string>,
		lastRenewalErrorKind: RenewalErrorKind | null,
	) {
		store.set(
			SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
			JSON.stringify({
				lastRenewalAttemptAt: BASE_TIME.toISOString(),
				lastRenewalSuccessAt: null,
				lastRenewalError: lastRenewalErrorKind ? `renewal failed (${lastRenewalErrorKind})` : null,
				lastRenewalErrorKind,
				renewalFailingSince: lastRenewalErrorKind ? BASE_TIME.toISOString() : null,
				lastErrorLoggedAt: null,
			}),
		);
	}

	it('keeps multi-main and licensed features enabled on follower main startup during a transient outage past expiresAt', async () => {
		const { repo, store } = createInMemorySettingsRepo();
		seedRenewalHealth(store, 'network');
		stubLoadedCert({ current: makeExpiredCert(24) }, { current: 'hash-expired' });

		const follower = await startInstance({ repo, instanceType: 'main', isLeader: false });

		expect(follower.isCertValid()).toBe(true);
		expect(follower.isMultiMainLicensed()).toBe(true);
		expect(follower.isLicensed(LICENSE_FEATURES.SHARING)).toBe(true);
	});

	it('keeps licensed features enabled on worker startup during a transient outage past expiresAt', async () => {
		const { repo, store } = createInMemorySettingsRepo();
		seedRenewalHealth(store, 'server');
		stubLoadedCert({ current: makeExpiredCert(24) }, { current: 'hash-expired' });

		const worker = await startInstance({ repo, instanceType: 'worker', isLeader: false });

		expect(worker.isCertValid()).toBe(true);
		expect(worker.isLicensed(LICENSE_FEATURES.SHARING)).toBe(true);
	});

	it('does not grant grace on restart after a refused failure past expiresAt', async () => {
		const { repo, store } = createInMemorySettingsRepo();
		seedRenewalHealth(store, 'refused');
		stubLoadedCert({ current: makeExpiredCert(1) }, { current: 'hash-expired' });

		const leader = await startInstance({ repo, instanceType: 'main', isLeader: true });

		expect(leader.isCertValid()).toBe(false);
		expect(leader.getInvalidReasons()).toEqual(['expired']);
		expect(leader.isLicensed(LICENSE_FEATURES.SHARING)).toBe(false);
	});

	it('clears grace on reload() after another instance renews the certificate', async () => {
		const { repo, store } = createInMemorySettingsRepo();
		seedRenewalHealth(store, 'network');
		const certRef = { current: makeExpiredCert(24) };
		stubLoadedCert(certRef, { current: 'hash-expired' });

		const follower = await startInstance({ repo, instanceType: 'main', isLeader: false });
		expect(follower.isCertValid()).toBe(true);

		// Another instance renews: renewalHealth resets lastRenewalErrorKind to null.
		// Even if the cert reload leaves the expired cert in place, refreshing the
		// failure kind clears grace immediately.
		vi.spyOn(LicenseManager.prototype, 'reloadStoredCert').mockResolvedValueOnce(undefined);
		seedRenewalHealth(store, null);

		await follower.reload();

		expect(follower.isCertValid()).toBe(false);
		expect(follower.getInvalidReasons()).toEqual(['expired']);
		expect(follower.isLicensed(LICENSE_FEATURES.SHARING)).toBe(false);
	});
});
