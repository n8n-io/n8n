import { CodeSandboxConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { SandboxClient, SandboxServiceError } from '@n8n/sandbox-client';
import { raceAbort } from '@n8n/utils/race-abort';

import type { RuntimeArchive } from './runtime-archive-source';

/** `existing` means that the name had a volume before this publish ended. */
export type PublishOutcome = 'created' | 'existing';

function isNameTaken(error: unknown) {
	return error instanceof SandboxServiceError && error.reason === 'name_taken';
}

/** Reads and publishes shared volumes of the sandbox service with the volume publisher key. */
@Service()
export class RuntimeVolumeClient {
	private readonly client: SandboxClient;

	constructor(config: CodeSandboxConfig) {
		this.client = new SandboxClient({
			baseUrl: config.url,
			apiKey: config.volumePublisherApiKey,
		});
	}

	/** @throws {OperationalError} when `signal` aborts before the sandbox service answers */
	async isPublished(name: string, signal: AbortSignal): Promise<boolean> {
		// The SDK takes no signal for this request.
		const volumes = await raceAbort(
			this.client.listSharedVolumes({ name }),
			signal,
			() => new OperationalError('The lookup of the code runtime volume was aborted'),
		);
		return volumes.length > 0;
	}

	/**
	 * Publishes the archive under `name`. A name that another publisher took
	 * during the publish is a success, and its volume stays.
	 */
	async publish(
		name: string,
		archive: RuntimeArchive,
		signal: AbortSignal,
	): Promise<PublishOutcome> {
		try {
			const { created } = await this.client.publishSharedVolume({
				name,
				digest: archive.digest,
				tarPath: archive.path,
				signal,
			});
			return created ? 'created' : 'existing';
		} catch (error) {
			if (isNameTaken(error)) {
				return 'existing';
			}
			throw error;
		}
	}
}
