import { UnexpectedError } from '@n8n/errors';

const RUNTIME_BACKOFF_JITTER_RATIO = 0.2;

export function backoffSeconds(
	failedStartAttempts: number,
	baseSeconds: number,
	maxSeconds: number,
): number {
	if (!Number.isInteger(failedStartAttempts) || failedStartAttempts < 1) {
		throw new UnexpectedError(
			`Failed start attempts must be a positive integer, got ${failedStartAttempts}`,
		);
	}
	return Math.min(maxSeconds, baseSeconds * 2 ** (failedStartAttempts - 1));
}

export function jitteredRuntimeBackoffSeconds(baseSeconds: number, random: number): number {
	return baseSeconds * (1 + (random * 2 - 1) * RUNTIME_BACKOFF_JITTER_RATIO);
}
