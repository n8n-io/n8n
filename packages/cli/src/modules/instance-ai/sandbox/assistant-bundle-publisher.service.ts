import { createHash } from 'node:crypto';

import { getN8nVersion, Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig, type InstanceAiConfig } from '@n8n/config';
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
	type AssistantBundleSource,
} from './assistant-bundle-source';
import { GitHubReleaseAssistantBundleSource } from './github-release-bundle-source';
import { normalizeSandboxProvider } from '../sandbox-provider';

/** Small JSON list from a local or nearby sandbox service. */
const LIST_TIMEOUT_MS = 15_000;
/** Covers the API's 5 min runner wait plus 5 min ext4 build budget. */
const PUBLISH_TIMEOUT_MS = 10 * 60_000;
/** Minimum interval between re-checks when a create reports `not_found`. */
const RECHECK_MIN_INTERVAL_MS = 60 * 60_000;
/** Exponential backoff for transient network, timeout, or 5xx failures. */
const TRANSIENT_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** Backoff for a missing tag (allows a newly cut release's bundle to finish building). */
const NOT_FOUND_BACKOFF_MS = [15 * 60_000, 60 * 60_000] as const;
/** Short re-check wait when another process is still publishing the same digest. */
const IN_PROGRESS_BACKOFF_MS = 60_000;
/** Long backoff for integrity failures or a full shared-volume store. */
const LONG_BACKOFF_MS = 60 * 60_000;

export interface AssistantBundlePublishTarget {
	serviceUrl: string;
	apiKey?: string;
	n8nVersion: string;
}

export interface SharedVolumeClient {
	listSharedVolumes(options?: ListSharedVolumesOptions): Promise<SharedVolume[]>;
	publishSharedVolume(options: PublishSharedVolumeOptions): Promise<PublishedSharedVolume>;
}

export interface AssistantBundlePublisherLogger {
	debug(message: string, meta?: Record<string, unknown>): void;
	info(message: string, meta?: Record<string, unknown>): void;
	warn(message: string, meta?: Record<string, unknown>): void;
	error(message: string, meta?: Record<string, unknown>): void;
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
	logger: AssistantBundlePublisherLogger;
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

function buildTargetKey(target: AssistantBundlePublishTarget, volumeName: string): string {
	const apiKeyHash = target.apiKey
		? createHash('sha256').update(target.apiKey).digest('hex').slice(0, 16)
		: '';
	return `${target.serviceUrl.trim()}\0${apiKeyHash}\0${volumeName}`;
}

function pickBackoffMs(schedule: readonly number[], failureCount: number): number {
	const index = Math.min(Math.max(0, failureCount - 1), schedule.length - 1);
	return schedule[index];
}

function isAbortError(error: unknown): boolean {
	return (
		(error instanceof Error && error.name === 'AbortError') ||
		(error instanceof DOMException && error.name === 'AbortError')
	);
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

async function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		promise.catch(() => {});
		throw signal.reason instanceof Error ? signal.reason : new Error('Operation aborted');
	}
	return await new Promise<T>((resolve, reject) => {
		const onAbort = () => {
			reject(signal.reason instanceof Error ? signal.reason : new Error('Operation aborted'));
		};
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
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
				new SandboxClient({ baseUrl: clientOptions.baseUrl, apiKey: clientOptions.apiKey }));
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
		if (!this.isAutoPublishEligible()) return;

		const serviceUrl = normalizeServiceUrl(target.serviceUrl);
		const volumeName = buildAssistantSharedVolumeName(target.n8nVersion);
		if (!serviceUrl || !volumeName) return;

		const key = buildTargetKey({ ...target, serviceUrl }, volumeName);
		const existing = this.entries.get(key);
		if (
			existing?.status === 'running' ||
			existing?.status === 'published' ||
			existing?.status === 'disabled'
		) {
			return;
		}
		if (existing?.status === 'backoff' && this.now() < existing.nextRetryAt) {
			return;
		}

		const previousFailures = existing?.status === 'backoff' ? existing.failures : 0;
		this.startPublish(key, { ...target, serviceUrl }, volumeName, previousFailures);
	}

	/**
	 * Re-checks and republishes a previously published volume when a sandbox create
	 * reports `not_found`, throttled to at most once per hour.
	 */
	notifyVolumeNotFound(target: AssistantBundlePublishTarget): void {
		if (!this.isAutoPublishEligible()) return;

		const serviceUrl = normalizeServiceUrl(target.serviceUrl);
		const volumeName = buildAssistantSharedVolumeName(target.n8nVersion);
		if (!serviceUrl || !volumeName) return;

		const key = buildTargetKey({ ...target, serviceUrl }, volumeName);
		const existing = this.entries.get(key);
		if (existing?.status !== 'published') return;
		if (this.now() - existing.lastCheckedAt < RECHECK_MIN_INTERVAL_MS) return;

		this.startPublish(key, { ...target, serviceUrl }, volumeName, 0);
	}

	shutdown(): void {
		this.shuttingDown = true;
		for (const entry of this.entries.values()) {
			if (entry.status === 'running') {
				entry.controller.abort(new Error('Assistant bundle publisher shutting down'));
			}
		}
	}

	/** Wait for all currently running background publishes to settle (used in tests). */
	async waitForIdle(): Promise<void> {
		const running: Promise<void>[] = [];
		for (const entry of this.entries.values()) {
			if (entry.status === 'running') running.push(entry.promise);
		}
		if (running.length > 0) {
			await Promise.allSettled(running);
		}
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

	private startPublish(
		key: string,
		target: AssistantBundlePublishTarget,
		volumeName: string,
		previousFailures: number,
	): void {
		const controller = new AbortController();
		// Deferred, so a failure before the first await cannot settle before the entry below is stored.
		const promise = Promise.resolve().then(
			async () =>
				await this.runPublish(key, target, volumeName, previousFailures, controller.signal),
		);
		this.entries.set(key, { status: 'running', promise, controller });
	}

	private async runPublish(
		key: string,
		target: AssistantBundlePublishTarget,
		volumeName: string,
		previousFailures: number,
		shutdownSignal: AbortSignal,
	): Promise<void> {
		let bundle: Awaited<ReturnType<AssistantBundleSource['acquire']>> | undefined;
		try {
			const client = this.createVolumeClient({
				baseUrl: target.serviceUrl,
				apiKey: target.apiKey,
			});
			if (shutdownSignal.aborted) {
				this.entries.delete(key);
				return;
			}
			const listSignal = AbortSignal.any([shutdownSignal, AbortSignal.timeout(LIST_TIMEOUT_MS)]);
			const existingVolumes = await raceWithSignal(
				client.listSharedVolumes({ name: volumeName }),
				listSignal,
			);
			if (existingVolumes.some((volume) => volume.name === volumeName)) {
				this.entries.set(key, { status: 'published', lastCheckedAt: this.now() });
				this.options.logger.debug('Assistant shared volume is already published', { volumeName });
				return;
			}

			bundle = await this.options.source.acquire(target.n8nVersion.trim(), shutdownSignal);

			const publishSignal = AbortSignal.any([
				shutdownSignal,
				AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
			]);
			const result = await client.publishSharedVolume({
				tarPath: bundle.filePath,
				digest: bundle.digest,
				name: volumeName,
				signal: publishSignal,
			});

			this.entries.set(key, { status: 'published', lastCheckedAt: this.now() });
			this.options.logger.info('Published Assistant shared volume', {
				volumeName,
				digest: result.volume.digest,
				bytes: result.volume.bytes,
				created: result.created,
			});
		} catch (error: unknown) {
			if (this.shuttingDown || (shutdownSignal.aborted && isAbortError(error))) {
				this.entries.delete(key);
				return;
			}
			this.handleFailure(key, volumeName, bundle?.digest, previousFailures, error);
		} finally {
			if (bundle) {
				await bundle.cleanup().catch(() => {});
			}
		}
	}

	private handleFailure(
		key: string,
		volumeName: string,
		digest: string | undefined,
		previousFailures: number,
		error: unknown,
	): void {
		const { logger } = this.options;
		const message = getErrorMessage(error);
		const failures = previousFailures + 1;

		if (error instanceof SandboxServiceError) {
			if (error.status === 403) {
				this.entries.set(key, { status: 'disabled' });
				logger.info('Sandbox API key cannot publish shared volumes; skipping automatic publish', {
					volumeName,
				});
				return;
			}
			if (error.status === 501 && error.reason === 'volume_store_disabled') {
				this.entries.set(key, { status: 'disabled' });
				logger.info('Sandbox service volume store is disabled; skipping automatic publish', {
					volumeName,
				});
				return;
			}
			if (error.status === 404 || error.status === 400) {
				this.entries.set(key, { status: 'disabled' });
				logger.info('Sandbox service does not support shared volumes; skipping automatic publish', {
					volumeName,
					status: error.status,
				});
				return;
			}
			if (
				error.status === 409 &&
				(error.reason === 'name_taken' || error.reason === 'name_mismatch')
			) {
				this.entries.set(key, { status: 'disabled' });
				logger.warn(
					'Assistant shared volume conflicts with an existing volume; skipping automatic publish',
					{
						volumeName,
						digest,
						reason: error.reason,
					},
				);
				return;
			}
			if (error.status === 409 && error.reason === 'publish_in_progress') {
				this.entries.set(key, {
					status: 'backoff',
					nextRetryAt: this.now() + IN_PROGRESS_BACKOFF_MS,
					failures,
				});
				logger.debug('Assistant shared volume publish already in progress; will re-check', {
					volumeName,
				});
				return;
			}
			if (error.status === 409 && error.reason === 'shared_volume_limit') {
				this.entries.set(key, {
					status: 'backoff',
					nextRetryAt: this.now() + LONG_BACKOFF_MS,
					failures,
				});
				if (failures === 1) {
					logger.warn('Sandbox service reached its shared volume limit; skipping publish for now', {
						volumeName,
					});
				}
				return;
			}
		}

		if (error instanceof AssistantBundleSourceError) {
			if (error.kind === 'not_found') {
				const delayMs = pickBackoffMs(NOT_FOUND_BACKOFF_MS, failures);
				this.entries.set(key, { status: 'backoff', nextRetryAt: this.now() + delayMs, failures });
				if (failures === 1) {
					logger.info(
						'No Assistant bundle found for this n8n version; using standard sandbox setup',
						{
							volumeName,
						},
					);
				}
				return;
			}
			if (error.kind === 'integrity') {
				this.entries.set(key, {
					status: 'backoff',
					nextRetryAt: this.now() + LONG_BACKOFF_MS,
					failures,
				});
				if (failures === 1) {
					logger.error('Assistant bundle failed verification; refusing to publish', {
						volumeName,
						error: message,
					});
				}
				return;
			}
		}

		const defaultDelayMs = pickBackoffMs(TRANSIENT_BACKOFF_MS, failures);
		const delayMs =
			error instanceof AssistantBundleSourceError && error.retryAfterMs !== undefined
				? Math.min(Math.max(defaultDelayMs, error.retryAfterMs), LONG_BACKOFF_MS)
				: defaultDelayMs;
		this.entries.set(key, { status: 'backoff', nextRetryAt: this.now() + delayMs, failures });
		if (failures === 1) {
			logger.warn('Failed to publish Assistant shared volume; sandboxes will use standard setup', {
				volumeName,
				error: message,
			});
		} else {
			logger.debug('Assistant shared volume publish retry failed', {
				volumeName,
				failures,
				error: message,
			});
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
}
