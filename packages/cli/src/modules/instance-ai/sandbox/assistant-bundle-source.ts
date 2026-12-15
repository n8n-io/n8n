export const ASSISTANT_SHARED_VOLUME_MOUNT_PATH = '/mnt/assistant';
const ASSISTANT_SHARED_VOLUME_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

export function buildAssistantSharedVolumeName(n8nVersion: string): string | undefined {
	const trimmed = n8nVersion.trim();
	if (!trimmed) return undefined;
	const volumeName = `n8n-assistant-${trimmed}`;
	return ASSISTANT_SHARED_VOLUME_NAME_PATTERN.test(volumeName) ? volumeName : undefined;
}

/** Every release attaches one Assistant bundle for each of these `process.arch` values. */
const ARCHIVE_NAME_SUFFIX_BY_ARCH = new Map([
	['x64', ''],
	['arm64', '-linux-arm64'],
]);

const buildArchiveName = (n8nVersion: string, suffix: string) =>
	`n8n-assistant-${n8nVersion}${suffix}.tar.gz`;

/** The release asset of the Assistant bundle for a `process.arch` value, or `undefined` when releases have none. */
export function buildAssistantBundleArchiveName(
	n8nVersion: string,
	arch: string,
): string | undefined {
	const suffix = ARCHIVE_NAME_SUFFIX_BY_ARCH.get(arch);
	return suffix === undefined ? undefined : buildArchiveName(n8nVersion, suffix);
}

/** The subject names that the attestation of an Assistant bundle of this version can sign. */
export function listAssistantBundleArchiveNames(n8nVersion: string): string[] {
	return [...ARCHIVE_NAME_SUFFIX_BY_ARCH.values()].map((suffix) =>
		buildArchiveName(n8nVersion, suffix),
	);
}
