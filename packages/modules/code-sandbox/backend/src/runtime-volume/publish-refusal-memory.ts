import { Time } from '@n8n/constants';
import { SandboxServiceError } from '@n8n/sandbox-client';

const REFUSAL_MEMORY_MS = 1 * Time.hours.toMilliseconds;

/** With these answers, the sandbox service can accept the same publish later. */
function isTemporaryAnswer(error: SandboxServiceError): boolean {
	return error.status === 429 || error.reason === 'publish_in_progress';
}

/**
 * A client error status means that the same publish gets the same answer,
 * unless the answer is temporary.
 */
export function isPublishRefusal(error: unknown): error is SandboxServiceError {
	return (
		error instanceof SandboxServiceError &&
		error.status >= 400 &&
		error.status < 500 &&
		!isTemporaryAnswer(error)
	);
}

/**
 * Remembers for one hour that the sandbox service refused the archive of a URL
 * for a volume name, so the publisher does not get the archive again each minute.
 */
export class PublishRefusalMemory {
	private refusal?: { publishKey: string; error: SandboxServiceError; expiresAt: number };

	remember(name: string, url: URL, error: SandboxServiceError): void {
		this.refusal = {
			publishKey: toPublishKey(name, url),
			error,
			expiresAt: Date.now() + REFUSAL_MEMORY_MS,
		};
	}

	/** @throws {SandboxServiceError} the refusal of this publish, when it is less than one hour old */
	throwIfRefused(name: string, url: URL): void {
		const { refusal } = this;
		if (
			refusal !== undefined &&
			refusal.publishKey === toPublishKey(name, url) &&
			Date.now() < refusal.expiresAt
		) {
			throw refusal.error;
		}
	}
}

function toPublishKey(name: string, url: URL): string {
	return JSON.stringify([name, url.href]);
}
