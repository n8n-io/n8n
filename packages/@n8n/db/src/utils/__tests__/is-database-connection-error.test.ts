import { QueryFailedError } from '@n8n/typeorm';

import { isDatabaseConnectionError } from '../is-database-connection-error';

describe('isDatabaseConnectionError', () => {
	const withCode = (message: string, code: string) => Object.assign(new Error(message), { code });

	const queryFailed = (driverError: Error) => new QueryFailedError('UPDATE', [], driverError);

	describe('returns true when the connection failed or was lost', () => {
		it.each([
			['connect ECONNREFUSED 127.0.0.1:5432', 'ECONNREFUSED'],
			['getaddrinfo ENOTFOUND postgres', 'ENOTFOUND'],
			['getaddrinfo EAI_AGAIN postgres', 'EAI_AGAIN'],
			['connect ETIMEDOUT 10.0.0.5:5432', 'ETIMEDOUT'],
			['connect EHOSTUNREACH 10.0.0.5:5432', 'EHOSTUNREACH'],
			['connect ENETUNREACH 10.0.0.5:5432', 'ENETUNREACH'],
			['the database system is starting up', '57P03'],
			['the database system is shutting down', '57P03'],
			['could not connect to server', '08001'],
			['server rejected the connection', '08004'],
		])('a failed connection attempt: %s', (message, code) => {
			expect(isDatabaseConnectionError(withCode(message, code))).toBe(true);
		});

		it.each([
			['read ECONNRESET', 'ECONNRESET'],
			['write EPIPE', 'EPIPE'],
			['read ECONNABORTED', 'ECONNABORTED'],
			['connection exception', '08000'],
			['connection does not exist', '08003'],
			['terminating connection due to administrator command', '57P01'],
			['terminating connection because of crash of another server process', '57P02'],
			['connection failure', '08006'],
		])('a statement that lost its connection: %s', (message, code) => {
			expect(isDatabaseConnectionError(queryFailed(withCode(message, code)))).toBe(true);
		});

		it.each([
			'Connection terminated unexpectedly',
			'Connection terminated due to connection timeout',
			'Connection terminated',
			'timeout exceeded when trying to connect',
			'Client has encountered a connection error and is not queryable',
			'Client was closed and is not queryable',
		])('a driver error without a code: %s', (message) => {
			expect(isDatabaseConnectionError(new Error(message))).toBe(true);
			expect(isDatabaseConnectionError(queryFailed(new Error(message)))).toBe(true);
		});
	});

	describe('returns false when the statement itself failed', () => {
		it.each([
			['duplicate key value violates unique constraint', '23505'],
			['value too long for type character varying(255)', '22001'],
			['password authentication failed for user "n8n"', '28P01'],
			['canceling statement due to statement timeout', '57014'],
			['could not serialize access due to concurrent update', '40001'],
			['invalid frontend message type 0', '08P01'],
			['SQLITE_BUSY: database is locked', 'SQLITE_BUSY'],
		])('%s', (message, code) => {
			expect(isDatabaseConnectionError(queryFailed(withCode(message, code)))).toBe(false);
		});

		it('a query error without a code', () => {
			expect(isDatabaseConnectionError(queryFailed(new Error('syntax error')))).toBe(false);
		});

		it('an error that only mentions a connection', () => {
			expect(isDatabaseConnectionError(new Error('Lost Connection terminated by user'))).toBe(
				false,
			);
			expect(isDatabaseConnectionError(new RangeError('Invalid string length'))).toBe(false);
		});

		it('values that are not errors', () => {
			expect(isDatabaseConnectionError(undefined)).toBe(false);
			expect(isDatabaseConnectionError(null)).toBe(false);
			expect(isDatabaseConnectionError('Connection terminated unexpectedly')).toBe(false);
			expect(isDatabaseConnectionError({ code: 'ECONNREFUSED' })).toBe(false);
		});
	});
});
