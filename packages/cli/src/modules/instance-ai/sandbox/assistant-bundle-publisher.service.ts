import { createHash } from 'node:crypto';

import { getN8nVersion, Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig, type InstanceAiConfig } from '@n8n/config';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import {
	SandboxClient,
	SandboxServiceError,
	type ListSharedVolumesOptions,
	type PublishSharedVolumeOptions,
	type PublishedSharedVolume,
	type SharedVolume,
} from '@n8n/sandbox-client';
import { getErrorMessage } from '@n8n/utils/errors/get-error-message';

import { SandboxSettingsService } from '@/services/sandbox-settings.service';

import {
	buildAssistantBundleArchiveName,
	buildAssistantSharedVolumeName,
	listAssistantBundleArchiveNames,
} from './assistant-bundle-source';
import {
	ReleaseArchiveSource,
	ReleaseArchiveVerificationError,
	buildN8nReleaseAssetUrl,
	type AcquiredReleaseArchive,
} from './github-release-bundle-source';
import { normalizeSandboxProvider } from '../sandbox-provider';

/** Small JSON requests (volume list, digest lookup) to a local or nearby sandbox service. */
const SERVICE_REQUEST_TIMEOUT_MS = 15_000;
/** Covers the API's 5 min runner wait plus 5 min ext4 build budget. */
const PUBLISH_TIMEOUT_MS = 10 * 60_000;
/** Minimum interval between re-checks when a create reports `not_found`. */
const RECHECK_MIN_INTERVAL_MS = 60 * 60_000;
/** Wait after the first, second, and each later failure of a streak. */
const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000];
/**
 * The API key cannot publish (403), or the service has no shared volumes (501, or 404 from a
 * service version without the routes). Any other status, such as 400, is retried.
 */
const PUBLISH_UNSUPPORTED_STATUSES = new Set([403, 404, 501]);
const LOCATION_SETTING = 'N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING_LOCATION';

export interface AssistantBundlePublishTarget {
	serviceUrl: string;
	apiKey?: string;
	n8nVersion: string;
}

export interface SharedVolumeClient {
	listSharedVolumes(options?: ListSharedVolumesOptions): Promise<SharedVolume[]>;
	publishSharedVolume(options: PublishSharedVolumeOptions): Promise<PublishedSharedVolume>;
}

export interface AssistantBundlePublisherOptions {
	config: Pick<
		InstanceAiConfig,
		| 'sandboxEnabled'
		| 'sandboxProvider'
		| 'sandboxSharedVolumeEnabled'
		| 'sandboxSharedVolumeAutoProvisioning'
		| 'sandboxSharedVolumeAutoProvisioningLocation'
	>;
	deploymentType: string;
	logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
	resolveN8nSandboxConfig: () => Promise<{ serviceUrl?: string; apiKey?: string }>;
	source: Pick<ReleaseArchiveSource, 'acquire'>;
	createVolumeClient?: (options: { baseUrl: string; apiKey?: string }) => SharedVolumeClient;
	getCurrentVersion?: () => string;
	/** A `process.arch` value. */
	arch?: string;
	now?: () => number;
}

type PublishEntry =
	| { status: 'running'; promise: Promise<void>; controller: AbortController }
	| { status: 'published'; lastCheckedAt: number }
	| { status: 'disabled' }
	| { status: 'backoff'; nextRetryAt: number; failures: number };

interface ResolvedPublishTarget {
	key: string;
	target: AssistantBundlePublishTarget;
	volumeName: string;
}

function normalizeServiceUrl(rawUrl: string): string | undefined {
	const trimmed = rawUrl.trim();
	if (!trimmed) return undefined;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return trimmed;
		}
	} catch {
		// Invalid URL; skip publishing without throwing.
	}
	return undefined;
}

export class AssistantBundlePublisher {
	private readonly entries = new Map<string, PublishEntry>();

	private readonly createVolumeClient: (options: {
		baseUrl: string;
		apiKey?: string;
	}) => SharedVolumeClient;

	private readonly getCurrentVersion: () => string;

	private readonly arch: string;

	private readonly now: () => number;

	private shuttingDown = false;

	constructor(private readonly options: AssistantBundlePublisherOptions) {
		this.createVolumeClient =
			options.createVolumeClient ??
			((clientOptions) =>
				new SandboxClient({ ...clientOptions, requestTimeoutMs: SERVICE_REQUEST_TIMEOUT_MS }));
		this.getCurrentVersion = options.getCurrentVersion ?? getN8nVersion;
		this.arch = options.arch ?? process.arch;
		this.now = options.now ?? (() => Date.now());
	}

	/** Fire-and-forget boot trigger. Never throws or blocks module init. */
	ensurePublishedAtBoot(): void {
		if (!this.isAutoPublishEligible()) return;

		void this.options
			.resolveN8nSandboxConfig()
			.then((resolved) => {
				const serviceUrl = resolved.serviceUrl?.trim();
				if (!serviceUrl) return;
				this.ensurePublishedInBackground({
					serviceUrl,
					apiKey: resolved.apiKey,
					n8nVersion: this.getCurrentVersion(),
				});
			})
			.catch((error: unknown) => {
				this.options.logger.debug('Skipped boot-time Assistant shared volume publish', {
					error: getErrorMessage(error),
				});
			});
	}

	/** Fire-and-forget trigger on sandbox creation. Never throws or blocks. */
	ensurePublishedInBackground(target: AssistantBundlePublishTarget): void {
		const resolved = this.resolveTarget(target);
		if (!resolved) return;

		const existing = this.entries.get(resolved.key);
		if (existing && existing.status !== 'backoff') return;
		if (existing && this.now() < existing.nextRetryAt) return;

		this.startPublish(resolved, existing?.failures ?? 0);
	}

	/**
	 * Re-checks and republishes a previously published volume when a sandbox create
	 * reports `not_found`, throttled to at most once per hour.
	 */
	notifyVolumeNotFound(target: AssistantBundlePublishTarget): void {
		const resolved = this.resolveTarget(target);
		if (!resolved) return;

		const existing = this.entries.get(resolved.key);
		if (existing?.status !== 'published') return;
		if (this.now() - existing.lastCheckedAt < RECHECK_MIN_INTERVAL_MS) return;

		this.startPublish(resolved, 0);
	}

	shutdown(): void {
		this.shuttingDown = true;
		for (const entry of this.entries.values()) {
			if (entry.status === 'running') {
				entry.controller.abort(new Error('Assistant bundle publisher shutting down'));
			}
		}
	}

	/** Waits for all currently running background publishes to settle. */
	async waitForIdle(): Promise<void> {
		const running: Promise<void>[] = [];
		for (const entry of this.entries.values()) {
			if (entry.status === 'running') running.push(entry.promise);
		}
		await Promise.allSettled(running);
	}

	private isAutoPublishEligible(): boolean {
		if (this.shuttingDown) return false;
		if (this.options.deploymentType === 'cloud') return false;
		const { config } = this.options;
		return (
			config.sandboxEnabled &&
			config.sandboxSharedVolumeEnabled &&
			config.sandboxSharedVolumeAutoProvisioning &&
			normalizeSandboxProvider(config.sandboxProvider) === 'n8n-sandbox'
		);
	}

	/** State is keyed by service, API key hash and volume, so a settings change starts fresh. */
	private resolveTarget(target: AssistantBundlePublishTarget): ResolvedPublishTarget | undefined {
		if (!this.isAutoPublishEligible()) return undefined;

		const serviceUrl = normalizeServiceUrl(target.serviceUrl);
		const volumeName = buildAssistantSharedVolumeName(target.n8nVersion);
		if (!serviceUrl || !volumeName) return undefined;

		const apiKeyHash = target.apiKey
			? createHash('sha256').update(target.apiKey).digest('hex').slice(0, 16)
			: '';
		return {
			key: `${serviceUrl}\0${apiKeyHash}\0${volumeName}`,
			target: { ...target, serviceUrl },
			volumeName,
		};
	}

	private startPublish(resolved: ResolvedPublishTarget, previousFailures: number): void {
		const controller = new AbortController();
		// Deferred, so a failure before the first await cannot settle before the entry below is stored.
		const promise = Promise.resolve().then(
			async () => await this.runPublish(resolved, previousFailures, controller.signal),
		);
		this.entries.set(resolved.key, { status: 'running', promise, controller });
	}

	private async runPublish(
		{ key, target, volumeName }: ResolvedPublishTarget,
		previousFailures: number,
		shutdownSignal: AbortSignal,
	): Promise<void> {
		let bundle: AcquiredReleaseArchive | undefined;
		const n8nVersion = target.n8nVersion.trim();
		try {
			const location = this.resolveArchiveLocation(n8nVersion);
			if (!location) {
				this.entries.set(key, { status: 'disabled' });
				return;
			}

			const client = this.createVolumeClient({
				baseUrl: target.serviceUrl,
				apiKey: target.apiKey,
			});
			const existingVolumes = await client.listSharedVolumes({ name: volumeName });
			if (existingVolumes.some((volume) => volume.name === volumeName)) {
				this.entries.set(key, { status: 'published', lastCheckedAt: this.now() });
				this.options.logger.debug('Assistant shared volume is already published', { volumeName });
				return;
			}
			// The list request cannot take the signal, so check it before the download starts.
			shutdownSignal.throwIfAborted();

			bundle = await this.options.source.acquire(
				location,
				{
					releaseVersion: n8nVersion,
					acceptedSubjectNames: listAssistantBundleArchiveNames(n8nVersion),
				},
				shutdownSignal,
			);

			const result = await client.publishSharedVolume({
				tarPath: bundle.filePath,
				digest: bundle.digest,
				name: volumeName,
				signal: AbortSignal.any([shutdownSignal, AbortSignal.timeout(PUBLISH_TIMEOUT_MS)]),
			});

			this.entries.set(key, { status: 'published', lastCheckedAt: this.now() });
			this.options.logger.info('Published Assistant shared volume', {
				volumeName,
				digest: result.volume.digest,
				bytes: result.volume.bytes,
				created: result.created,
			});
		} catch (error: unknown) {
			if (this.shuttingDown) {
				this.entries.delete(key);
				return;
			}
			this.handleFailure(key, volumeName, n8nVersion, previousFailures + 1, error);
		} finally {
			if (bundle) {
				await bundle.cleanup().catch((error: unknown) => {
					this.options.logger.warn('Failed to remove the downloaded Assistant bundle', {
						error: getErrorMessage(error),
					});
				});
			}
		}
	}

	/**
	 * The location setting, or the release asset of `n8nVersion` for the architecture that n8n
	 * runs on. Logs why there is none.
	 */
	private resolveArchiveLocation(n8nVersion: string): URL | undefined {
		const { config, logger } = this.options;
		const configured = config.sandboxSharedVolumeAutoProvisioningLocation;
		if (configured) {
			const location = URL.canParse(configured) ? new URL(configured) : undefined;
			if (location?.protocol === 'https:' || location?.protocol === 'file:') return location;
			logger.error(
				`${LOCATION_SETTING} must be an https: or file: URL; skipping automatic provisioning of the Assistant shared volume`,
			);
			return undefined;
		}

		const archiveName = buildAssistantBundleArchiveName(n8nVersion, this.arch);
		if (archiveName) return buildN8nReleaseAssetUrl(n8nVersion, archiveName);
		logger.info(
			`n8n releases have no Assistant shared volume for ${this.arch}; set ${LOCATION_SETTING} to provision one`,
		);
		return undefined;
	}

	/** Skips this key and service for the life of the process, or backs off and retries later. */
	private handleFailure(
		key: string,
		volumeName: string,
		n8nVersion: string,
		failures: number,
		error: unknown,
	): void {
		const { logger } = this.options;

		if (error instanceof SandboxServiceError && PUBLISH_UNSUPPORTED_STATUSES.has(error.status)) {
			this.entries.set(key, { status: 'disabled' });
			logger.warn(
				'The sandbox service has no shared volumes, or its API key needs permission to publish shared volumes; skipping automatic provisioning of the Assistant shared volume',
				{ volumeName, status: error.status },
			);
			return;
		}

		const backoffMs = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];
		this.entries.set(key, { status: 'backoff', nextRetryAt: this.now() + backoffMs, failures });

		const meta = { volumeName, error: getErrorMessage(error) };
		if (failures > 1) {
			logger.debug('Assistant shared volume publish retry failed', { ...meta, failures });
		} else if (error instanceof ReleaseArchiveVerificationError) {
			logger.error(
				this.options.config.sandboxSharedVolumeAutoProvisioningLocation
					? `Assistant bundle failed verification; refusing to publish. Set ${LOCATION_SETTING} to the Assistant bundle of n8n ${n8nVersion}`
					: 'Assistant bundle failed verification; refusing to publish',
				meta,
			);
		} else {
			logger.warn(
				'Failed to publish Assistant shared volume; sandboxes will use standard setup',
				meta,
			);
		}
	}
}

@Service()
export class AssistantBundlePublisherService extends AssistantBundlePublisher {
	constructor(
		globalConfig: GlobalConfig,
		logger: Logger,
		sandboxSettingsService: SandboxSettingsService,
		outboundHttp: OutboundHttp,
	) {
		super({
			config: globalConfig.instanceAi,
			deploymentType: globalConfig.deployment.type,
			logger: logger.scoped('instance-ai'),
			resolveN8nSandboxConfig: async () => await sandboxSettingsService.resolveN8nSandboxConfig(),
			source: new ReleaseArchiveSource({
				fetch: outboundHttp.transport({ useDefaultSsrfPolicy: 'safe' }).asCustomFetch(),
			}),
		});
	}

	/** Also waits for the aborted runs, so they remove their downloads before the process exits. */
	@OnShutdown()
	override async shutdown(): Promise<void> {
		super.shutdown();
		await this.waitForIdle();
	}
}
