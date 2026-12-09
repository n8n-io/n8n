export const ASSISTANT_SHARED_VOLUME_MOUNT_PATH = '/mnt/assistant';
export const ASSISTANT_SHARED_VOLUME_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?$/;

export function buildAssistantSharedVolumeName(n8nVersion: string): string | undefined {
	const trimmed = n8nVersion.trim();
	if (!trimmed) return undefined;
	const volumeName = `n8n-assistant-${trimmed}`;
	return ASSISTANT_SHARED_VOLUME_NAME_PATTERN.test(volumeName) ? volumeName : undefined;
}

export interface AcquiredAssistantBundle {
	filePath: string;
	digest: string;
	size: number;
	cleanup: () => Promise<void>;
}

export type AssistantBundleSourceErrorKind = 'not_found' | 'integrity' | 'transient';

export class AssistantBundleSourceError extends Error {
	readonly retryAfterMs?: number;

	constructor(
		readonly kind: AssistantBundleSourceErrorKind,
		message: string,
		options?: { cause?: unknown; retryAfterMs?: number },
	) {
		super(message, options);
		this.name = 'AssistantBundleSourceError';
		this.retryAfterMs = options?.retryAfterMs;
	}
}

export interface AssistantBundleSource {
	acquire(n8nVersion: string, signal: AbortSignal): Promise<AcquiredAssistantBundle>;
}
