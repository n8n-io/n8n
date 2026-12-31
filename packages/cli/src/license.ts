import type { LicenseProvider } from '@n8n/backend-common';
import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import {
	DEFAULT_WORKFLOW_HISTORY_PRUNE_LIMIT,
	LICENSE_FEATURES,
	LICENSE_QUOTAS,
	Time,
	UNLIMITED_LICENSE_QUOTA,
	type BooleanLicenseFeature,
	type NumericLicenseFeature,
} from '@n8n/constants';
import { SettingsRepository } from '@n8n/db';
import { OnPubSubEvent, OnShutdown } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type {
	InvalidCertReason,
	RenewalErrorKind,
	TEntitlement,
	TLicenseBlock,
} from '@n8n_io/license-sdk';
import { getRenewalErrorKind, LicenseManager } from '@n8n_io/license-sdk';
import { InstanceSettings } from 'n8n-core';

import { LicenseMetricsService } from '@/metrics/license-metrics.service';

import {
	N8N_VERSION,
	SETTINGS_LICENSE_CERT_KEY,
	SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
} from './constants';

const LICENSE_RENEWAL_DISABLED_WARNING =
	'Automatic license renewal is disabled. The license will not renew automatically, and access to licensed features may be lost!';

/** The license server rejects device fingerprints shorter than this. */
const MIN_DEVICE_FINGERPRINT_LENGTH = 32;

const RENEWAL_FAILURE_ERROR_LOG_INTERVAL_MS = 24 * Time.hours.toMilliseconds;

const MAX_RENEWAL_ERROR_LENGTH = 1000;

export type FeatureReturnType = Partial<
	{
		planName: string;
		planGroup: string;
	} & { [K in NumericLicenseFeature]: number } & { [K in BooleanLicenseFeature]: boolean }
>;

type PersistedRenewalHealth = {
	lastRenewalAttemptAt: string | null;
	lastRenewalSuccessAt: string | null;
	lastRenewalError: string | null;
	lastRenewalErrorKind: RenewalErrorKind | null;
	renewalFailingSince: string | null;
	lastErrorLoggedAt: string | null;
};

export type LicenseRenewalHealth = Omit<
	PersistedRenewalHealth,
	'lastErrorLoggedAt' | 'lastRenewalErrorKind'
> & {
	expiresAt: string | null;
};

const EMPTY_RENEWAL_HEALTH: PersistedRenewalHealth = {
	lastRenewalAttemptAt: null,
	lastRenewalSuccessAt: null,
	lastRenewalError: null,
	lastRenewalErrorKind: null,
	renewalFailingSince: null,
	lastErrorLoggedAt: null,
};

type LicenseRefreshCallback = (cert: string) => void;
type LicenseRenewalFailureCallback = (kind: RenewalErrorKind | undefined) => void;

/** A free add-on that can be activated next to a paid plan. Lowercased, as the frontend compares it. */
const REGISTERED_COMMUNITY_PLAN_NAME = 'registered community';

/** Same precedence as the SDK's merge for a single entitlement: overrides win over features. */
function entitlementPlanName(entitlement: TEntitlement): string | undefined {
	const planName = entitlement.featureOverrides?.planName ?? entitlement.features?.planName;
	return typeof planName === 'string' ? planName : undefined;
}

function isMainPlanFlag(entitlement: TEntitlement): boolean | undefined {
	const terms = entitlement.productMetadata?.terms;
	if (typeof terms !== 'object' || terms === null || !('isMainPlan' in terms)) return undefined;
	return typeof terms.isMainPlan === 'boolean' ? terms.isMainPlan : undefined;
}

@Service()
export class License implements LicenseProvider {
	private manager: LicenseManager | undefined;

	private isShuttingDown = false;

	private refreshCallbacks: LicenseRefreshCallback[] = [];

	private renewalFailureCallbacks: LicenseRenewalFailureCallback[] = [];

	private renewalHealth: PersistedRenewalHealth = { ...EMPTY_RENEWAL_HEALTH };

	private hasWarnedShortDeviceFingerprint = false;

	/** The SDK does not report superseded attempts, or errors from before it sends the request. */
	private readonly reportedRenewalFailures = new WeakSet<Error>();

	private readonly loggedPlanNameMismatches = new Set<string>();

	constructor(
		private readonly logger: Logger,
		private readonly instanceSettings: InstanceSettings,
		private readonly settingsRepository: SettingsRepository,
		private readonly licenseMetricsService: LicenseMetricsService,
		private readonly globalConfig: GlobalConfig,
	) {
		this.logger = this.logger.scoped('license');
	}

	async init({
		forceRecreate = false,
		isCli = false,
	}: { forceRecreate?: boolean; isCli?: boolean } = {}) {
		if (this.manager && !forceRecreate) {
			this.logger.warn('License manager already initialized or shutting down');
			return;
		}
		if (this.isShuttingDown) {
			this.logger.warn('License manager already shutting down');
			return;
		}

		const { instanceType } = this.instanceSettings;
		const isMainInstance = instanceType === 'main';
		const server = this.globalConfig.license.serverUrl;
		const offlineMode = !isMainInstance;
		const autoRenewOffset = 72 * Time.hours.toSeconds;
		const saveCertStr = isMainInstance
			? async (value: TLicenseBlock) => await this.saveCertStr(value)
			: async () => {};
		const onFeatureChange = isMainInstance
			? async () => await this.onFeatureChange()
			: async () => {};
		const onLicenseRenewed = isMainInstance
			? async () => await this.onLicenseRenewed()
			: async () => {};
		const collectUsageMetrics = isMainInstance
			? async () => await this.licenseMetricsService.collectUsageMetrics()
			: async () => [];
		const collectPassthroughData = isMainInstance
			? async () => await this.licenseMetricsService.collectPassthroughData()
			: async () => ({});
		const onExpirySoon = !this.instanceSettings.isLeader ? () => this.onExpirySoon() : undefined;
		const expirySoonOffsetMins = !this.instanceSettings.isLeader ? 120 : undefined;

		const { isLeader } = this.instanceSettings;
		const { autoRenewalEnabled } = this.globalConfig.license;
		const eligibleToRenew = isCli || isLeader;

		const shouldRenew = eligibleToRenew && autoRenewalEnabled;

		if (eligibleToRenew && !autoRenewalEnabled) {
			this.logger.warn(LICENSE_RENEWAL_DISABLED_WARNING);
		}

		// The SDK catches startup failures. renewIfDue() and renew() record the later ones.
		let initializing = true;
		try {
			const health = await this.loadPersistedRenewalHealth();
			this.manager = new LicenseManager({
				server,
				tenantId: this.globalConfig.license.tenantId,
				productIdentifier: `n8n-${N8N_VERSION}`,
				autoRenewEnabled: autoRenewalEnabled,
				autoRenewTimer: false,
				renewOnInit: shouldRenew,
				initialLastRenewalFailureKind: health.lastRenewalErrorKind ?? undefined,
				autoRenewOffset,
				detachFloatingOnShutdown:
					this.globalConfig.license.detachFloatingOnShutdown && !this.instanceSettings.isMultiMain,
				offlineMode,
				logger: this.logger,
				loadCertStr: async () => await this.loadCertStr(),
				saveCertStr,
				deviceFingerprint: () => this.deviceFingerprint(),
				installId: this.instanceSettings.installId,
				collectUsageMetrics,
				collectPassthroughData,
				onFeatureChange,
				onLicenseRenewed,
				onRenewalFailure: isMainInstance
					? async (error, kind) => {
							this.reportedRenewalFailures.add(error);
							if (initializing) await this.recordRenewalFailure(new Date(), error, kind);
						}
					: undefined,
				onExpirySoon,
				expirySoonOffsetMins,
			});

			await this.manager.initialize();

			this.logger.debug('License initialized');
		} catch (error: unknown) {
			if (error instanceof Error) {
				this.logger.error('Could not initialize license manager sdk', { error });
			}
		} finally {
			initializing = false;
		}
	}

	/**
	 * `instanceId` can be pinned to an arbitrary value via `N8N_INSTANCE_ID` or
	 * the `instance.id` deployment-key row, but the license server rejects
	 * fingerprints shorter than 32 characters. Fall back to the
	 * encryption-key-derived id — the fingerprint every instance used before
	 * pinning existed — so activation and renewal keep working.
	 */
	private deviceFingerprint(): string {
		const { instanceId, derivedInstanceId } = this.instanceSettings;
		if (instanceId.length >= MIN_DEVICE_FINGERPRINT_LENGTH) return instanceId;

		if (!this.hasWarnedShortDeviceFingerprint) {
			this.hasWarnedShortDeviceFingerprint = true;
			this.logger.warn(
				`Instance ID is shorter than ${MIN_DEVICE_FINGERPRINT_LENGTH} characters, so it cannot be used as the license device fingerprint. Falling back to the encryption-key-derived ID. Check the N8N_INSTANCE_ID env var and the 'instance.id' deployment key.`,
			);
		}

		return derivedInstanceId;
	}

	async loadCertStr(): Promise<TLicenseBlock> {
		// if we have an ephemeral license, we don't want to load it from the database
		const ephemeralLicense = this.globalConfig.license.cert;
		if (ephemeralLicense) {
			return ephemeralLicense;
		}
		const databaseSettings = await this.settingsRepository.findOne({
			where: {
				key: SETTINGS_LICENSE_CERT_KEY,
			},
		});

		return databaseSettings?.value ?? '';
	}

	private async onFeatureChange() {
		// The entitlement timer fires on every main at once, so without this check each main publishes the same reload.
		// `onLicenseRenewed` has no check, because the renewal runs on any main and only that main stored the new cert.
		// TODO(leaderless): Remove this publish. Each process already updates its own features on this timer.
		if (this.instanceSettings.isLeader) {
			void this.broadcastReloadLicenseCommand();
		}
		await this.notifyRefreshCallbacks();
	}

	private async onLicenseRenewed() {
		await this.recordRenewalSuccess(new Date());
		void this.broadcastReloadLicenseCommand();
		await this.notifyRefreshCallbacks();
	}

	private async broadcastReloadLicenseCommand() {
		if (this.globalConfig.executions.mode === 'queue') {
			const { Publisher } = await import('@n8n/backend-services');
			await Container.get(Publisher).publishCommand({ command: 'reload-license' });
		}
	}

	async saveCertStr(value: TLicenseBlock): Promise<void> {
		// if we have an ephemeral license, we don't want to save it to the database
		if (this.globalConfig.license.cert) return;
		await this.settingsRepository.upsert(
			{
				key: SETTINGS_LICENSE_CERT_KEY,
				value,
				loadOnStartup: false,
			},
			['key'],
		);
	}

	/**
	 * Register a callback to be notified when license certificate is refreshed.
	 * Returns an unsubscribe function.
	 */
	onCertRefresh(refreshCallback: LicenseRefreshCallback): () => void {
		this.refreshCallbacks.push(refreshCallback);
		return () => {
			const index = this.refreshCallbacks.indexOf(refreshCallback);
			if (index > -1) {
				this.refreshCallbacks.splice(index, 1);
			}
		};
	}

	private async notifyRefreshCallbacks(): Promise<void> {
		const cert = await this.loadCertStr();
		for (const refreshCallback of this.refreshCallbacks) {
			try {
				refreshCallback(cert);
			} catch (error) {
				this.logger.error('Error in license refresh callback', { error });
			}
		}
	}

	/**
	 * Register a handler to be notified when a background license renewal fails.
	 * Returns an unsubscribe function.
	 */
	onRenewalFailure(onFailure: LicenseRenewalFailureCallback): () => void {
		this.renewalFailureCallbacks.push(onFailure);
		return () => {
			const index = this.renewalFailureCallbacks.indexOf(onFailure);
			if (index > -1) {
				this.renewalFailureCallbacks.splice(index, 1);
			}
		};
	}

	private notifyRenewalFailureCallbacks(kind: RenewalErrorKind | undefined): void {
		for (const onFailure of this.renewalFailureCallbacks) {
			try {
				onFailure(kind);
			} catch (error) {
				this.logger.error('Error in license renewal failure callback', { error });
			}
		}
	}

	private getExpiryDateIso(): string | null {
		const expiryDate = this.getExpiryDate();
		if (!expiryDate || Number.isNaN(expiryDate.getTime())) {
			return null;
		}
		return expiryDate.toISOString();
	}

	private parseRenewalHealth(value: string | undefined): PersistedRenewalHealth {
		if (!value) return { ...EMPTY_RENEWAL_HEALTH };
		return {
			...EMPTY_RENEWAL_HEALTH,
			...(JSON.parse(value) as Partial<PersistedRenewalHealth>),
		};
	}

	private async loadPersistedRenewalHealth(): Promise<PersistedRenewalHealth> {
		try {
			const setting = await this.settingsRepository.findByKey(SETTINGS_LICENSE_RENEWAL_HEALTH_KEY);
			if (setting?.value) {
				this.renewalHealth = this.parseRenewalHealth(setting.value);
			}
		} catch (error: unknown) {
			this.logger.warn('Failed to load license renewal health', {
				error: ensureError(error).message,
			});
		}

		return this.renewalHealth;
	}

	/**
	 * Runs a read-check-write on the renewal health row under one write lock so a late
	 * failure cannot overwrite a concurrent success or refusal from another instance.
	 */
	private async updatePersistedRenewalHealth(
		compute: (current: PersistedRenewalHealth) => PersistedRenewalHealth | null,
	): Promise<{ current: PersistedRenewalHealth; next: PersistedRenewalHealth | null }> {
		let current = this.renewalHealth;
		let next: PersistedRenewalHealth | null = null;
		try {
			await this.settingsRepository.runInTransaction({}, async (_tx, ctx) => {
				const row = await this.settingsRepository.getOrCreateWithWriteLock(
					SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
					JSON.stringify(EMPTY_RENEWAL_HEALTH),
					false,
					ctx,
				);
				current = this.parseRenewalHealth(row.value);
				this.renewalHealth = current;
				next = compute(current);
				if (!next) return;
				this.renewalHealth = next;
				await this.settingsRepository.upsertByKey(
					SETTINGS_LICENSE_RENEWAL_HEALTH_KEY,
					JSON.stringify(next),
					false,
					ctx,
				);
			});
		} catch (error: unknown) {
			if (!next) {
				next = compute(current);
				if (next) this.renewalHealth = next;
			}
			this.logger.warn('Failed to persist license renewal health', {
				error: ensureError(error).message,
			});
		}

		return { current, next };
	}

	private async recordRenewalFailure(
		attemptAt: Date,
		error: Error,
		kind: RenewalErrorKind | undefined,
		before?: PersistedRenewalHealth,
	): Promise<void> {
		const attemptIso = attemptAt.toISOString();
		const errorMessage = error.message.slice(0, MAX_RENEWAL_ERROR_LENGTH);
		let logDetails = null as {
			expiresAt: string | null;
			lastRenewalSuccessAt: string | null;
			renewalFailingSince: string;
		} | null;

		const { current, next } = await this.updatePersistedRenewalHealth((persisted) => {
			logDetails = null;
			if (before && this.wasSuperseded(persisted, before)) return null;

			const renewalFailingSince = persisted.renewalFailingSince ?? attemptIso;
			const updated: PersistedRenewalHealth = {
				lastRenewalAttemptAt: attemptIso,
				lastRenewalSuccessAt: persisted.lastRenewalSuccessAt,
				lastRenewalError: errorMessage,
				lastRenewalErrorKind: kind ?? null,
				renewalFailingSince,
				lastErrorLoggedAt: persisted.lastErrorLoggedAt,
			};

			const failingDurationMs = attemptAt.getTime() - Date.parse(renewalFailingSince);
			const lastLoggedMs = updated.lastErrorLoggedAt ? Date.parse(updated.lastErrorLoggedAt) : NaN;
			const shouldLogError = Number.isNaN(lastLoggedMs)
				? failingDurationMs > RENEWAL_FAILURE_ERROR_LOG_INTERVAL_MS
				: attemptAt.getTime() - lastLoggedMs >= RENEWAL_FAILURE_ERROR_LOG_INTERVAL_MS;

			if (shouldLogError) {
				logDetails = {
					expiresAt: this.getExpiryDateIso(),
					lastRenewalSuccessAt: updated.lastRenewalSuccessAt,
					renewalFailingSince,
				};
				updated.lastErrorLoggedAt = attemptIso;
			}

			return updated;
		});

		if (!next) {
			this.manager?.setLastRenewalFailureKind(current.lastRenewalErrorKind ?? undefined);
			return;
		}

		if (logDetails) {
			const { expiresAt, lastRenewalSuccessAt, renewalFailingSince } = logDetails;
			this.logger.error(
				`License renewal has been failing for over 24 hours (expiresAt=${expiresAt ?? 'unknown'}, lastRenewalSuccessAt=${lastRenewalSuccessAt ?? 'never'}): ${error.message}`,
				{
					expiresAt,
					lastRenewalSuccessAt,
					renewalFailingSince,
					error: error.message,
				},
			);
		}

		if (current.lastRenewalErrorKind !== next.lastRenewalErrorKind) {
			void this.broadcastReloadLicenseCommand();
		}
		this.notifyRenewalFailureCallbacks(kind);
	}

	/** Shares the failure kind with other instances, which use it to decide on grace. */
	private async saveRenewalErrorKind(
		kind: RenewalErrorKind | null,
		before: PersistedRenewalHealth,
	): Promise<void> {
		let superseded = false;
		const { current, next } = await this.updatePersistedRenewalHealth((persisted) => {
			superseded = false;
			if (this.wasSuperseded(persisted, before)) {
				superseded = true;
				return null;
			}
			if (persisted.lastRenewalErrorKind === kind) return null;
			return { ...persisted, lastRenewalErrorKind: kind };
		});

		if (superseded) {
			this.manager?.setLastRenewalFailureKind(current.lastRenewalErrorKind ?? undefined);
			return;
		}
		if (next) void this.broadcastReloadLicenseCommand();
	}

	private async recordRenewalSuccess(attemptAt: Date): Promise<void> {
		const attemptIso = attemptAt.toISOString();
		await this.updatePersistedRenewalHealth(() => ({
			...EMPTY_RENEWAL_HEALTH,
			lastRenewalAttemptAt: attemptIso,
			lastRenewalSuccessAt: attemptIso,
		}));
	}

	private async resetRenewalHealth(): Promise<void> {
		await this.updatePersistedRenewalHealth(() => ({ ...EMPTY_RENEWAL_HEALTH }));
	}

	async getRenewalHealth(): Promise<LicenseRenewalHealth> {
		const persisted = await this.loadPersistedRenewalHealth();
		return {
			expiresAt: this.getExpiryDateIso(),
			lastRenewalAttemptAt: persisted.lastRenewalAttemptAt,
			lastRenewalSuccessAt: persisted.lastRenewalSuccessAt,
			lastRenewalError: persisted.lastRenewalError,
			renewalFailingSince: persisted.renewalFailingSince,
		};
	}

	async activate(activationKey: string): Promise<void>;
	async activate(activationKey: string, eulaUri: string, userEmail: string): Promise<void>;
	async activate(activationKey: string, eulaUri?: string, userEmail?: string): Promise<void> {
		if (!this.manager) {
			return;
		}

		await this.manager.activate(activationKey, { eulaUri, email: userEmail });
		await this.resetRenewalHealth();
		this.logger.debug('License activated');
	}

	/** Loads the cert another instance stored. Never renews. */
	@OnPubSubEvent('reload-license')
	async reload(): Promise<void> {
		if (!this.manager) {
			return;
		}
		try {
			await this.manager.reloadStoredCert();
			const health = await this.loadPersistedRenewalHealth();
			this.manager.setLastRenewalFailureKind(health.lastRenewalErrorKind ?? undefined);
		} catch (error: unknown) {
			this.logger.warn('Failed to reload the stored license cert', {
				error: ensureError(error).message,
			});
			return;
		}
		await this.notifyRefreshCallbacks();
		this.logger.debug('License reloaded');
	}

	/** Runs one auto-renewal pass. */
	async renewIfDue(): Promise<void> {
		if (!this.manager) {
			return;
		}

		// Success is recorded in `onLicenseRenewed`, which the SDK calls on every successful renewal.
		const attemptAt = new Date();
		const before = await this.loadPersistedRenewalHealth();
		const wasDue = this.manager.isRenewalDue();
		try {
			await this.manager.renewIfDue();
		} catch (error: unknown) {
			if (error instanceof Error && this.reportedRenewalFailures.has(error)) {
				await this.recordRenewalFailure(attemptAt, error, getRenewalErrorKind(error), before);
			}
			throw error;
		}

		// A renewal that stops being due (an entitlement-end window closed) never reaches `onLicenseRenewed`.
		if (!wasDue) await this.endFailureStreak();
	}

	/**
	 * The SDK cannot see what another instance recorded during this attempt. A newer success
	 * or refusal from there must stay.
	 */
	private wasSuperseded(now: PersistedRenewalHealth, before: PersistedRenewalHealth): boolean {
		const renewed = now.lastRenewalSuccessAt !== before.lastRenewalSuccessAt;
		const refused =
			now.lastRenewalErrorKind === 'refused' && before.lastRenewalErrorKind !== 'refused';
		return renewed || refused;
	}

	private async endFailureStreak(): Promise<void> {
		await this.updatePersistedRenewalHealth((current) => {
			if (!current.renewalFailingSince) return null;
			return {
				...current,
				renewalFailingSince: null,
				lastErrorLoggedAt: null,
			};
		});
	}

	async renew() {
		if (!this.manager) {
			return;
		}

		const before = await this.loadPersistedRenewalHealth();
		try {
			await this.manager.renew();
		} catch (error: unknown) {
			// A manual failure changes the grace state, but not the background failure streak.
			if (error instanceof Error && this.reportedRenewalFailures.has(error)) {
				await this.saveRenewalErrorKind(getRenewalErrorKind(error) ?? null, before);
			}
			throw error;
		}
		this.logger.debug('License renewed');
	}

	async clear() {
		if (!this.manager) {
			return;
		}

		await this.manager.clear();
		await this.resetRenewalHealth();
		this.logger.info('License cleared');
	}

	@OnShutdown()
	async shutdown() {
		// Shut down License manager to unclaim any floating entitlements
		// Note: While this saves a new license cert to DB, the previous entitlements are still kept in memory so that the shutdown process can complete
		this.isShuttingDown = true;

		if (!this.manager) {
			return;
		}

		await this.manager.shutdown();
		this.logger.debug('License shut down');
	}

	isLicensed(feature: BooleanLicenseFeature) {
		return this.manager?.hasFeatureEnabled(feature) ?? false;
	}

	isCertValid(): boolean {
		return this.manager?.isValid(false /* useLogger */) ?? false;
	}

	getInvalidReasons(): InvalidCertReason[] {
		return this.manager?.getInvalidReasons() ?? [];
	}

	getLastRenewalErrorKind(): RenewalErrorKind | null {
		return this.renewalHealth.lastRenewalErrorKind;
	}

	isCertOnlyExpired(): boolean {
		const reasons = this.getInvalidReasons();
		return reasons.length === 1 && reasons[0] === 'expired';
	}

	hasFeatureInCert(feature: BooleanLicenseFeature): boolean {
		return this.manager?.hasFeatureEnabled(feature, false) ?? false;
	}

	/** @deprecated Use `LicenseState.isSharingLicensed` instead. */
	isSharingEnabled() {
		return this.isLicensed(LICENSE_FEATURES.SHARING);
	}

	/** @deprecated Use `LicenseState.isLogStreamingLicensed` instead. */
	isLogStreamingEnabled() {
		return this.isLicensed(LICENSE_FEATURES.LOG_STREAMING);
	}

	/** @deprecated Use `LicenseState.isLdapLicensed` instead. */
	isLdapEnabled() {
		return this.isLicensed(LICENSE_FEATURES.LDAP);
	}

	/** @deprecated Use `LicenseState.isSamlLicensed` instead. */
	isSamlEnabled() {
		return this.isLicensed(LICENSE_FEATURES.SAML);
	}

	/** @deprecated Use `LicenseState.isAiAssistantLicensed` instead. */
	isAiAssistantEnabled() {
		return this.isLicensed(LICENSE_FEATURES.AI_ASSISTANT);
	}

	/** @deprecated Use `LicenseState.isAiCreditsLicensed` instead. */
	isAiCreditsEnabled() {
		return this.isLicensed(LICENSE_FEATURES.AI_CREDITS);
	}

	/** @deprecated Use `LicenseState.isAdvancedExecutionFiltersLicensed` instead. */
	isAdvancedExecutionFiltersEnabled() {
		return this.isLicensed(LICENSE_FEATURES.ADVANCED_EXECUTION_FILTERS);
	}

	/** @deprecated Use `LicenseState.isAdvancedPermissionsLicensed` instead. */
	isAdvancedPermissionsLicensed() {
		return this.isLicensed(LICENSE_FEATURES.ADVANCED_PERMISSIONS);
	}

	/** @deprecated Use `LicenseState.isDebugInEditorLicensed` instead. */
	isDebugInEditorLicensed() {
		return this.isLicensed(LICENSE_FEATURES.DEBUG_IN_EDITOR);
	}

	/** @deprecated Use `LicenseState.isBinaryDataS3Licensed` instead. */
	isBinaryDataS3Licensed() {
		return this.isLicensed(LICENSE_FEATURES.BINARY_DATA_S3);
	}

	/** @deprecated Use `LicenseState.isMultiMainLicensed` instead. */
	isMultiMainLicensed() {
		return this.isLicensed(LICENSE_FEATURES.MULTIPLE_MAIN_INSTANCES);
	}

	/** @deprecated Use `LicenseState.isVariablesLicensed` instead. */
	isVariablesEnabled() {
		return this.isLicensed(LICENSE_FEATURES.VARIABLES);
	}

	/** @deprecated Use `LicenseState.isSourceControlLicensed` instead. */
	isSourceControlLicensed() {
		return this.isLicensed(LICENSE_FEATURES.SOURCE_CONTROL);
	}

	/** @deprecated Use `LicenseState.isExternalSecretsLicensed` instead. */
	isExternalSecretsEnabled() {
		return this.isLicensed(LICENSE_FEATURES.EXTERNAL_SECRETS);
	}

	/** @deprecated Use `LicenseState.isAPIDisabled` instead. */
	isAPIDisabled() {
		return this.isLicensed(LICENSE_FEATURES.API_DISABLED);
	}

	/** @deprecated Use `LicenseState.isWorkerViewLicensed` instead. */
	isWorkerViewLicensed() {
		return this.isLicensed(LICENSE_FEATURES.WORKER_VIEW);
	}

	/** @deprecated Use `LicenseState.isProjectRoleAdminLicensed` instead. */
	isProjectRoleAdminLicensed() {
		return this.isLicensed(LICENSE_FEATURES.PROJECT_ROLE_ADMIN);
	}

	/** @deprecated Use `LicenseState.isProjectRoleEditorLicensed` instead. */
	isProjectRoleEditorLicensed() {
		return this.isLicensed(LICENSE_FEATURES.PROJECT_ROLE_EDITOR);
	}

	/** @deprecated Use `LicenseState.isProjectRoleViewerLicensed` instead. */
	isProjectRoleViewerLicensed() {
		return this.isLicensed(LICENSE_FEATURES.PROJECT_ROLE_VIEWER);
	}

	/** @deprecated Use `LicenseState.isCustomNpmRegistryLicensed` instead. */
	isCustomNpmRegistryEnabled() {
		return this.isLicensed(LICENSE_FEATURES.COMMUNITY_NODES_CUSTOM_REGISTRY);
	}

	/** @deprecated Use `LicenseState.isFoldersLicensed` instead. */
	isFoldersEnabled() {
		return this.isLicensed(LICENSE_FEATURES.FOLDERS);
	}

	getCurrentEntitlements() {
		return this.manager?.getCurrentEntitlements() ?? [];
	}

	getValue<T extends keyof FeatureReturnType>(feature: T): FeatureReturnType[T] {
		return this.manager?.getFeatureValue(feature) as FeatureReturnType[T];
	}

	getManagementJwt(): string {
		if (!this.manager) {
			return '';
		}
		return this.manager.getManagementJwt();
	}

	/**
	 * Helper function to get the latest main plan for a license
	 */
	getMainPlan(): TEntitlement | undefined {
		if (!this.manager) {
			return undefined;
		}

		const entitlements = this.getCurrentEntitlements();
		if (!entitlements.length) {
			return undefined;
		}

		entitlements.sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime());

		return entitlements.find(
			(entitlement) => (entitlement.productMetadata?.terms as { isMainPlan?: boolean })?.isMainPlan,
		);
	}

	getConsumerId() {
		return this.manager?.getConsumerId() ?? 'unknown';
	}

	isEphemeral() {
		return this.manager?.isEphemeral() ?? false;
	}

	getDeviceFingerprint() {
		return this.manager?.getDeviceFingerprint();
	}

	// Helper functions for computed data

	/** @deprecated Use `LicenseState` instead. */
	getUsersLimit() {
		return this.getValue(LICENSE_QUOTAS.USERS_LIMIT) ?? UNLIMITED_LICENSE_QUOTA;
	}

	/** @deprecated Use `LicenseState` instead. */
	getTriggerLimit() {
		return this.getValue(LICENSE_QUOTAS.TRIGGER_LIMIT) ?? UNLIMITED_LICENSE_QUOTA;
	}

	/** @deprecated Use `LicenseState` instead. */
	getVariablesLimit() {
		return this.getValue(LICENSE_QUOTAS.VARIABLES_LIMIT) ?? UNLIMITED_LICENSE_QUOTA;
	}

	/** @deprecated Use `LicenseState` instead. */
	getAiCredits() {
		return this.getValue(LICENSE_QUOTAS.AI_CREDITS) ?? 0;
	}

	/** @deprecated Use `LicenseState` instead. */
	getWorkflowHistoryPruneLimit() {
		return (
			this.getValue(LICENSE_QUOTAS.WORKFLOW_HISTORY_PRUNE_LIMIT) ??
			DEFAULT_WORKFLOW_HISTORY_PRUNE_LIMIT
		);
	}

	/** @deprecated Use `LicenseState` instead. */
	getTeamProjectLimit() {
		return this.getValue(LICENSE_QUOTAS.TEAM_PROJECT_LIMIT) ?? 0;
	}

	/**
	 * The SDK merges all active entitlements and lets the newest one win, so an add-on that
	 * started later (such as Registered Community) would otherwise rename a paid plan.
	 */
	getPlanName(): string {
		const mergedPlanName = this.getValue('planName');
		// Empty when the cert is missing, invalid or expired; the entitlements alone can't tell.
		if (mergedPlanName === undefined) return 'Community';

		const planEntitlement = this.getPlanEntitlement();
		const planName = planEntitlement && entitlementPlanName(planEntitlement);

		if (planEntitlement && planName && planName !== mergedPlanName) {
			this.logPlanNameMismatch(planEntitlement, planName, mergedPlanName);
		}

		return planName ?? mergedPlanName;
	}

	/**
	 * The newest entitlement that names a plan and is not an add-on. Sales-led products such as
	 * Enterprise are not marked as main plans, so a marked plan must not outrank a newer unmarked one.
	 */
	private getPlanEntitlement(): TEntitlement | undefined {
		return this.getCurrentEntitlements()
			.filter((entitlement) => {
				const planName = entitlementPlanName(entitlement);
				return (
					planName !== undefined &&
					// TODO(LIC-230): Drop the name check once sales-led products are marked as main plans.
					planName.toLowerCase() !== REGISTERED_COMMUNITY_PLAN_NAME &&
					isMainPlanFlag(entitlement) !== false
				);
			})
			.sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime())[0];
	}

	private logPlanNameMismatch(
		planEntitlement: TEntitlement,
		planName: string,
		mergedPlanName: string,
	) {
		const key = `${planName}|${mergedPlanName}`;
		if (this.loggedPlanNameMismatches.has(key)) return;
		this.loggedPlanNameMismatches.add(key);

		this.logger.info('License has another active entitlement that names a different plan', {
			planName,
			mergedPlanName,
			planEntitlementId: planEntitlement.id,
			overridingEntitlementIds: this.getCurrentEntitlements()
				.filter((entitlement) => entitlementPlanName(entitlement) === mergedPlanName)
				.map((entitlement) => entitlement.id),
		});
	}

	/** Uses `getPlanName()` so that overrides of it, such as in E2E mode, also apply. */
	isEnterprisePlan(): boolean {
		return this.getPlanName() === 'Enterprise';
	}

	getExpiryDate(): Date | null {
		try {
			return this.manager?.getExpiryDate() ?? null;
		} catch {
			return null;
		}
	}

	getTerminationDate(): Date | null {
		try {
			return this.manager?.getTerminationDate() ?? null;
		} catch {
			return null;
		}
	}

	getExpiringInDays(): number | undefined {
		const expiryDate = this.getExpiryDate();
		if (!expiryDate) return undefined;

		const expiryTime = expiryDate.getTime();
		if (Number.isNaN(expiryTime)) return undefined;

		const now = new Date();
		const diffMs = expiryTime - now.getTime();
		const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

		// Return 0 for already expired licenses instead of negative values
		return Math.max(0, diffDays);
	}

	getTerminatingInDays(): number | undefined {
		const terminationDate = this.getTerminationDate();
		if (!terminationDate) return undefined;

		const terminationTime = terminationDate.getTime();
		if (Number.isNaN(terminationTime)) return undefined;

		const now = new Date();
		const diffMs = terminationTime - now.getTime();
		const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

		// Return 0 for already terminated licenses instead of negative values
		return Math.max(0, diffDays);
	}

	getInfo(): string {
		if (!this.manager) {
			return 'n/a';
		}

		return this.manager.toString();
	}

	/** @deprecated Use `LicenseState` instead. */
	isWithinUsersLimit() {
		// oxlint-disable-next-line typescript/no-deprecated
		return this.getUsersLimit() === UNLIMITED_LICENSE_QUOTA;
	}

	private onExpirySoon() {
		this.logger.info('License is about to expire soon, reloading license...');

		// reload in background to avoid blocking SDK

		void this.reload()
			.then(() => {
				this.logger.info('Reloaded license on expiry soon');
			})
			.catch((error) => {
				this.logger.error('Failed to reload license on expiry soon', {
					error: error instanceof Error ? error.message : error,
				});
			});
	}
}
