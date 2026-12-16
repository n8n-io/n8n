import { UserError } from '@n8n/errors';

import type { CodeRuntimeRef } from '../code-runtime';
import { toVolumeVersion } from './runtime-volume-name';

const RELEASE_DOWNLOAD_URL = 'https://github.com/n8n-io/n8n/releases/download';

const RELEASE_ARCHITECTURES: Partial<Record<NodeJS.Architecture, string>> = {
	x64: 'amd64',
	arm64: 'arm64',
};

export class NoRuntimeArchiveForArchitectureError extends UserError {
	constructor(architecture: NodeJS.Architecture) {
		super(
			'n8n has no code runtime archive for this CPU architecture. Set `N8N_CODE_SANDBOX_JS_RUNTIME_VOLUME_URL`.',
			{ extra: { architecture } },
		);
	}
}

/**
 * The architecture name in the release archives.
 *
 * @throws {NoRuntimeArchiveForArchitectureError} when the releases have no archive for the architecture
 */
function toReleaseArchitecture(architecture: NodeJS.Architecture): string {
	const releaseArchitecture = RELEASE_ARCHITECTURES[architecture];
	if (releaseArchitecture === undefined) {
		throw new NoRuntimeArchiveForArchitectureError(architecture);
	}
	return releaseArchitecture;
}

/** The name of the runtime archive on a GitHub Release, without `.tar.gz`. */
function releaseArchiveName(
	{ runtime, runtimeVersion }: CodeRuntimeRef,
	releaseArchitecture: string,
): string {
	const language = runtime.replace(/^n8n-/, '');
	return `n8n-code-runtime-${language}-${toVolumeVersion(runtimeVersion)}-${releaseArchitecture}`;
}

/**
 * The archive of the runtime on the GitHub Release of its n8n version.
 *
 * @throws {NoRuntimeArchiveForArchitectureError} when the releases have no archive for the architecture
 */
export function releaseArchiveUrl(runtime: CodeRuntimeRef, architecture: NodeJS.Architecture): URL {
	const tag = encodeURIComponent(`n8n@${runtime.runtimeVersion}`);
	const asset = `${releaseArchiveName(runtime, toReleaseArchitecture(architecture))}.tar.gz`;
	return new URL(`${RELEASE_DOWNLOAD_URL}/${tag}/${asset}`);
}

/**
 * Where to get the archive of the runtime: `configuredUrl`, or the release archive
 * for `architecture` when `configuredUrl` is empty.
 *
 * @throws {NoRuntimeArchiveForArchitectureError} when it needs a release archive and the releases have none for the architecture
 */
export function runtimeArchiveUrl(
	configuredUrl: string,
	runtime: CodeRuntimeRef,
	architecture: NodeJS.Architecture,
): URL {
	return configuredUrl === '' ? releaseArchiveUrl(runtime, architecture) : new URL(configuredUrl);
}

/** The URL in a form that is safe to log: the path of a file URL, the origin of any other URL. */
export function toLoggableUrl(url: URL): string {
	return url.protocol === 'file:' ? `file://${url.pathname}` : url.origin;
}
