import { UnexpectedError } from '@n8n/errors';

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
