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
	AssistantBundleSourceError,
	buildAssistantSharedVolumeName,
	type AcquiredAssistantBundle,
	type AssistantBundleSource,
} from './assistant-bundle-source';
import { GitHubReleaseAssistantBundleSource } from './github-release-bundle-source';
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
 * The API key cannot publish (403), or the service has no shared volumes
 * (501, or 404 and 400 from a service version without the route).
 */
const PUBLISH_UNSUPPORTED_STATUSES = new Set([400, 403, 404, 501]);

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
		| 'sandboxSharedVolumeAutoPublish'
	>;
	deploymentType: string;
	logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
	resolveN8nSandboxConfig: () => Promise<{ serviceUrl?: string; apiKey?: string }>;
	source: AssistantBundleSource;
	createVolumeClient?: (options: { baseUrl: string; apiKey?: string }) => SharedVolumeClient;
	getCurrentVersion?: () => string;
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

	private readonly now: () => number;

	private shuttingDown = false;

	constructor(private readonly options: AssistantBundlePublisherOptions) {
		this.createVolumeClient =
			options.createVolumeClient ??
			((clientOptions) =>
				new SandboxClient({ ...clientOptions, requestTimeoutMs: SERVICE_REQUEST_TIMEOUT_MS }));
		this.getCurrentVersion = options.getCurrentVersion ?? getN8nVersion;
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
			config.sandboxSharedVolumeAutoPublish &&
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
		let bundle: AcquiredAssistantBundle | undefined;
		try {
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

			bundle = await this.options.source.acquire(target.n8nVersion.trim(), shutdownSignal);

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
			this.handleFailure(key, volumeName, previousFailures + 1, error);
		} finally {
			if (bundle) {
				await bundle.cleanup().catch(() => {});
			}
		}
	}

	/** Skips this key and service for the life of the process, or backs off and retries later. */
	private handleFailure(key: string, volumeName: string, failures: number, error: unknown): void {
		const { logger } = this.options;

		if (error instanceof SandboxServiceError && PUBLISH_UNSUPPORTED_STATUSES.has(error.status)) {
			this.entries.set(key, { status: 'disabled' });
			logger.info(
				'Sandbox service or API key cannot publish shared volumes; skipping automatic publish',
				{ volumeName, status: error.status },
			);
			return;
		}

		const backoffMs = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1];
		this.entries.set(key, { status: 'backoff', nextRetryAt: this.now() + backoffMs, failures });

		const meta = { volumeName, error: getErrorMessage(error) };
		if (failures > 1) {
			logger.debug('Assistant shared volume publish retry failed', { ...meta, failures });
		} else if (error instanceof AssistantBundleSourceError && error.kind === 'integrity') {
			logger.error('Assistant bundle failed verification; refusing to publish', meta);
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
			source: new GitHubReleaseAssistantBundleSource({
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
