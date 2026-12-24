import { Publisher } from '@n8n/backend-services';
import { mockInstance, mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { Settings, SettingsRepository } from '@n8n/db';
vi.unmock('@n8n_io/license-sdk');

import { LicenseManager, type RenewalErrorKind, type TLicenseCertObj } from '@n8n_io/license-sdk';
import type { InstanceSettings } from 'n8n-core';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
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

/** A license server on localhost, so that the real SDK decides which failures it reports. */
async function startLicenseServer() {
	const pending: ServerResponse[] = [];
	const server = createServer((_request, response) => pending.push(response));
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
		/** Waits for the next renewal request, which stays open until the test answers it. */
		nextRequest: async () => {
			await vi.waitFor(() => expect(pending).not.toHaveLength(0));
			return pending.shift()!;
		},
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}

const refuse = (response: ServerResponse) =>
	response.writeHead(403).end(JSON.stringify({ errorId: 'FORBIDDEN', message: 'Forbidden' }));

// The SDK accepts the renewal, then keeps the loaded cert because this one does not parse.
const succeed = (response: ServerResponse) =>
	response.writeHead(200).end(JSON.stringify({ licenseKey: 'key', x509: 'x509' }));

async function startInstance({
	repo,
	instanceType,
	isLeader,
	serverUrl = 'https://license.example.com/v1',
}: {
	serverUrl?: string;
	repo: SettingsRepository;
	instanceType: InstanceSettings['instanceType'];
	isLeader: boolean;
}) {
	const globalConfig = mock<GlobalConfig>({
		license: {
			serverUrl,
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
	const publisher = mockInstance(Publisher);

	beforeEach(() => {
		vi.clearAllMocks();
		// Only the date is fake: the HTTP requests to the local license server need real timers.
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(BASE_TIME);
		vi.stubEnv('NO_PROXY', '127.0.0.1');
		vi.stubEnv('no_proxy', '127.0.0.1');
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
		vi.unstubAllEnvs();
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

	describe('renewals against a license server', () => {
		let server: Awaited<ReturnType<typeof startLicenseServer>>;

		beforeEach(async () => {
			server = await startLicenseServer();
		});

		afterEach(() => server.close());

		async function startLeader(repo: SettingsRepository) {
			stubLoadedCert({ current: makeExpiredCert(24) }, { current: 'hash-expired' });
			// Keep the loaded cert: the in-memory repository stores no cert.
			vi.spyOn(
				LicenseManager.prototype as unknown as { loadStoredCertIfChanged: () => Promise<void> },
				'loadStoredCertIfChanged',
			).mockResolvedValue(undefined);
			return await startInstance({
				repo,
				instanceType: 'main',
				isLeader: true,
				serverUrl: server.url,
			});
		}

		const readHealth = (store: Map<string, string>): unknown =>
			JSON.parse(store.get(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY) ?? '');

		it('persists a manual refusal without changing the background failure state', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			seedRenewalHealth(store, 'network');
			const before = readHealth(store) as Record<string, unknown>;
			const leader = await startLeader(repo);
			const onFailure = vi.fn();
			leader.onRenewalFailure(onFailure);
			vi.setSystemTime(new Date(BASE_TIME.getTime() + HOUR_MS));

			const renewal = expect(leader.renew()).rejects.toThrow('Forbidden');
			refuse(await server.nextRequest());
			await renewal;

			expect(readHealth(store)).toEqual({ ...before, lastRenewalErrorKind: 'refused' });
			expect(onFailure).not.toHaveBeenCalled();
			await vi.waitFor(() =>
				expect(publisher.publishCommand).toHaveBeenCalledWith({ command: 'reload-license' }),
			);
			const worker = await startInstance({ repo, instanceType: 'worker', isLeader: false });
			expect(worker.getInvalidReasons()).toEqual(['expired']);
		});

		it('ignores a scheduled failure that a newer manual renewal superseded', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			const leader = await startLeader(repo);
			const onFailure = vi.fn();
			leader.onRenewalFailure(onFailure);

			const scheduled = expect(leader.renewIfDue()).rejects.toThrow('Connection Error');
			const slowRequest = await server.nextRequest();
			const manual = leader.renew();
			succeed(await server.nextRequest());
			await manual;
			slowRequest.destroy();
			await scheduled;

			expect(readHealth(store)).toMatchObject({
				lastRenewalError: null,
				lastRenewalErrorKind: null,
				renewalFailingSince: null,
			});
			expect(onFailure).not.toHaveBeenCalled();
		});

		it('records a scheduled failure that nothing superseded', async () => {
			const { repo, store } = createInMemorySettingsRepo();
			const leader = await startLeader(repo);
			const onFailure = vi.fn();
			leader.onRenewalFailure(onFailure);

			const scheduled = expect(leader.renewIfDue()).rejects.toThrow('Connection Error');
			(await server.nextRequest()).destroy();
			await scheduled;

			expect(readHealth(store)).toMatchObject({
				lastRenewalErrorKind: 'network',
				renewalFailingSince: BASE_TIME.toISOString(),
			});
			expect(onFailure).toHaveBeenCalledWith('network');
		});
	});
});
