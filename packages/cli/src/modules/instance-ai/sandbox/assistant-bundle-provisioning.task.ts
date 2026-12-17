import { getN8nVersion, Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { GlobalConfig } from '@n8n/config';
import { Time } from '@n8n/constants';
import { clusterTarget, intervalFromSeconds, SystemTask } from '@n8n/decorators';
import type { SystemTaskSchedule } from '@n8n/decorators';
import { SandboxClient, SandboxServiceError } from '@n8n/sandbox-client';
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
} from './github-release-bundle-source';
import { normalizeSandboxProvider } from '../sandbox-provider';

/** Small JSON requests (volume list, digest lookup) to a local or nearby sandbox service. */
const SERVICE_REQUEST_TIMEOUT_MS = 15_000;
/** Covers the API's 5 min runner wait plus 5 min ext4 build budget. */
const PUBLISH_TIMEOUT_MS = 10 * Time.minutes.toMilliseconds;
/**
 * The API key cannot publish (403), or the service has no shared volumes (501, or 404 from a
 * service version without the routes).
 */
const PUBLISH_UNSUPPORTED_STATUSES = new Set([403, 404, 501]);
const LOCATION_SETTING = 'N8N_INSTANCE_AI_SANDBOX_SHARED_VOLUME_AUTO_PROVISIONING_LOCATION';

/**
 * Publishes the Assistant shared volume of this n8n version to the `n8n-sandbox` service when
 * the service doesn't have it yet.
 */
@SystemTask()
export class AssistantBundleProvisioningTask implements SystemTask {
	readonly name = 'assistant-bundle-provisioning';

	readonly schedule: SystemTaskSchedule = intervalFromSeconds(15 * Time.minutes.toSeconds);

	readonly target = clusterTarget({
		scheduler: {
			// The next occurrence is the retry, so a failed verification doesn't download again at once.
			retryOnFailure: false,
			// A late run is still useful until the next one is due.
			missedAfterSeconds: 15 * Time.minutes.toSeconds,
			// A 5 min download plus a 10 min publish.
			timeoutSeconds: 20 * Time.minutes.toSeconds,
		},
	});

	private readonly logger: Logger;

	private readonly source: ReleaseArchiveSource;

	constructor(
		private readonly globalConfig: GlobalConfig,
		logger: Logger,
		private readonly sandboxSettingsService: SandboxSettingsService,
		outboundHttp: OutboundHttp,
	) {
		this.logger = logger.scoped('instance-ai');
		this.source = new ReleaseArchiveSource({
			fetch: outboundHttp.transport({ useDefaultSsrfPolicy: 'safe' }).asCustomFetch(),
		});
	}

	/** Logs a failure instead of throwing: the next occurrence is the retry. */
	async run(signal: AbortSignal): Promise<void> {
		if (!this.isEligible()) return;
		const n8nVersion = getN8nVersion().trim();
		const volumeName = buildAssistantSharedVolumeName(n8nVersion);
		if (!volumeName) return;

		try {
			await this.provision(n8nVersion, volumeName, signal);
		} catch (error: unknown) {
			this.logFailure(error, n8nVersion, volumeName, signal);
		}
	}

	private isEligible(): boolean {
		const { deployment, instanceAi } = this.globalConfig;
		return (
			deployment.type !== 'cloud' &&
			instanceAi.sandboxEnabled &&
			instanceAi.sandboxSharedVolumeEnabled &&
			instanceAi.sandboxSharedVolumeAutoProvisioning &&
			normalizeSandboxProvider(instanceAi.sandboxProvider) === 'n8n-sandbox'
		);
	}

	private async provision(n8nVersion: string, volumeName: string, signal: AbortSignal) {
		const location = this.resolveArchiveLocation(n8nVersion);
		if (!location) return;
		// On every run, so a key added in the settings later is picked up.
		const { serviceUrl, apiKey } = await this.sandboxSettingsService.resolveN8nSandboxConfig();
		if (!serviceUrl) return;

		const client = new SandboxClient({
			baseUrl: serviceUrl,
			apiKey,
			requestTimeoutMs: SERVICE_REQUEST_TIMEOUT_MS,
		});
		const existingVolumes = await client.listSharedVolumes({ name: volumeName });
		if (existingVolumes.some((volume) => volume.name === volumeName)) return;
		// The list request cannot take the signal, so check it before the download starts.
		signal.throwIfAborted();

		const archive = await this.source.acquire(
			location,
			{
				releaseVersion: n8nVersion,
				acceptedSubjectNames: listAssistantBundleArchiveNames(n8nVersion),
			},
			signal,
		);
		try {
			// A run that overlaps another one is safe: the service answers 201 or 200 for the
			// same volume, and 409 while another publish of it is in progress.
			const result = await client.publishSharedVolume({
				tarPath: archive.filePath,
				digest: archive.digest,
				name: volumeName,
				signal: AbortSignal.any([signal, AbortSignal.timeout(PUBLISH_TIMEOUT_MS)]),
			});
			this.logger.info('Published Assistant shared volume', {
				volumeName,
				digest: result.volume.digest,
				bytes: result.volume.bytes,
				created: result.created,
			});
		} finally {
			await archive.cleanup().catch((error: unknown) => {
				this.logger.warn('Failed to remove the downloaded Assistant bundle', {
					error: getErrorMessage(error),
				});
			});
		}
	}

	/**
	 * The location setting, or the release asset of `n8nVersion` for the architecture that n8n
	 * runs on. Logs why there is none.
	 */
	private resolveArchiveLocation(n8nVersion: string): URL | undefined {
		const configured = this.globalConfig.instanceAi.sandboxSharedVolumeAutoProvisioningLocation;
		if (configured) {
			const location = URL.canParse(configured) ? new URL(configured) : undefined;
			if (location?.protocol === 'https:' || location?.protocol === 'file:') return location;
			this.logger.error(
				`${LOCATION_SETTING} must be an https: or file: URL; skipping automatic provisioning of the Assistant shared volume`,
			);
			return undefined;
		}

		const archiveName = buildAssistantBundleArchiveName(n8nVersion, process.arch);
		if (archiveName) return buildN8nReleaseAssetUrl(n8nVersion, archiveName);
		this.logger.info(
			`n8n releases have no Assistant shared volume for ${process.arch}; set ${LOCATION_SETTING} to provision one`,
		);
		return undefined;
	}

	private logFailure(
		error: unknown,
		n8nVersion: string,
		volumeName: string,
		signal: AbortSignal,
	): void {
		const meta = { volumeName, error: getErrorMessage(error) };
		if (signal.aborted) {
			this.logger.debug('Stopped provisioning the Assistant shared volume', meta);
		} else if (error instanceof ReleaseArchiveVerificationError) {
			this.logger.error(
				this.globalConfig.instanceAi.sandboxSharedVolumeAutoProvisioningLocation
					? `Assistant bundle failed verification; refusing to publish. Set ${LOCATION_SETTING} to the Assistant bundle of n8n ${n8nVersion}`
					: 'Assistant bundle failed verification; refusing to publish',
				meta,
			);
		} else if (
			error instanceof SandboxServiceError &&
			PUBLISH_UNSUPPORTED_STATUSES.has(error.status)
		) {
			this.logger.warn(
				'The sandbox service has no shared volumes, or its API key needs permission to publish shared volumes, so n8n could not publish the Assistant shared volume',
				{ volumeName, status: error.status },
			);
		} else {
			this.logger.warn(
				'Failed to publish Assistant shared volume; sandboxes will use standard setup',
				meta,
			);
		}
	}
}
