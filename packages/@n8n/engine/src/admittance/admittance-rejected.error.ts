import type { AdmittanceHttpStatus, AdmittanceRejectionCode } from './admittance.types';

export interface AdmittanceRejectedOptions {
	code?: AdmittanceRejectionCode;
	httpStatus?: AdmittanceHttpStatus;
	retryAfterSeconds?: number;
}

/**
 * Thrown when the admittance gate rejects an execution (e.g. backpressure).
 * The HTTP layer maps this to `httpStatus` (429, 503, or 413) with `Retry-After`.
 */
export class AdmittanceRejectedError extends Error {
	readonly code?: AdmittanceRejectionCode;
	readonly httpStatus: AdmittanceHttpStatus;
	readonly retryAfterSeconds?: number;

	constructor(
		readonly reason: string,
		options?: AdmittanceRejectedOptions,
	) {
		super(`Execution admittance rejected: ${reason}`);
		this.name = 'AdmittanceRejectedError';
		this.code = options?.code;
		this.httpStatus = options?.httpStatus ?? 429;
		this.retryAfterSeconds = options?.retryAfterSeconds;
	}
}
