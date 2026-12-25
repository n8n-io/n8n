import { Logger } from '@n8n/backend-common';
import { CodeSandboxConfig } from '@n8n/config';
import { Service } from '@n8n/di';

import { jsRuntime } from '../code-runtime';
import { isPublishRefusal, PublishRefusalMemory } from './publish-refusal-memory';
import { RuntimeArchiveSource } from './runtime-archive-source';
import { runtimeArchiveUrl, toLoggableUrl } from './runtime-archive-url';
import { RuntimeVolumeClient, type PublishOutcome } from './runtime-volume-client';
import { runtimeVolumeName } from './runtime-volume-name';

@Service()
export class RuntimeVolumeProvisioner {
	private readonly refusals = new PublishRefusalMemory();

	constructor(
		private readonly config: CodeSandboxConfig,
		private readonly client: RuntimeVolumeClient,
		private readonly archiveSource: RuntimeArchiveSource,
		private readonly logger: Logger,
	) {}

	/**
	 * Publishes the volume of the JavaScript runtime of this n8n version, when
	 * the sandbox service has no volume with its name. A volume with the name
	 * stays as it is, whatever it holds.
	 *
	 * @throws {SandboxServiceError} the last refusal of the same archive, without a new publish, for one hour
	 */
	async provisionJsRuntime(signal: AbortSignal): Promise<void> {
		const runtime = jsRuntime();
		const name = runtimeVolumeName(runtime);

		if (!(await this.client.isPublished(name, signal))) {
			const url = runtimeArchiveUrl(this.config.jsRuntimeVolumeUrl, runtime, process.arch);
			this.refusals.throwIfRefused(name, url);
			const outcome = await this.publishArchive(name, url, signal);
			this.logger.info('Published the code runtime volume', {
				name,
				source: toLoggableUrl(url),
				outcome,
			});
		}
	}

	/** Gets the archive of `url` and publishes it under `name`. Remembers a refusal of the sandbox service. */
	private async publishArchive(
		name: string,
		url: URL,
		signal: AbortSignal,
	): Promise<PublishOutcome> {
		try {
			return await this.archiveSource.withArchive(
				url,
				signal,
				async (archive) => await this.client.publish(name, archive, signal),
			);
		} catch (error) {
			if (isPublishRefusal(error)) {
				this.refusals.remember(name, url, error);
			}
			throw error;
		}
	}
}
