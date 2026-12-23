import { QueryFailedError } from '@n8n/typeorm';

const CONNECTION_ERROR_CODES = new Set([
	'ECONNREFUSED',
	'ECONNRESET',
	'ECONNABORTED',
	'EPIPE',
	'ETIMEDOUT',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ENOTFOUND',
	'EAI_AGAIN',
	'08000',
	'08001',
	'08003',
	'08004',
	'08006',
	'57P01',
	'57P02',
	'57P03',
]);

const CONNECTION_ERROR_MESSAGE =
	/^Connection terminated|^timeout exceeded when trying to connect$|is not queryable$/;

export function isDatabaseConnectionError(error: unknown): boolean {
	const cause: unknown = error instanceof QueryFailedError ? error.driverError : error;
	if (!(cause instanceof Error)) return false;

	const code = 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;

	return (
		(code !== undefined && CONNECTION_ERROR_CODES.has(code)) ||
		CONNECTION_ERROR_MESSAGE.test(cause.message)
	);
}
