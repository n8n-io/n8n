import type { OperationContext } from '@n8n/db';
import type { ClaimRef, Principal, SecurityContext } from '@n8n/permissions';
import { mock } from 'vitest-mock-extended';

import { loginOf } from '../login-id';

const subjectClaim: ClaimRef = {
	sourceId: 'source-1',
	issuer: 'https://idp.example',
	subject: 'deploy-bot',
};

const securityOf = (fields: Partial<SecurityContext>): SecurityContext => ({
	subject: mock<Principal>(),
	authMethod: 'oauth-access-token',
	...fields,
});

describe('loginOf', () => {
	it('returns the login id with the trusted source that issued it', () => {
		const security = securityOf({ subIdentityId: 'login-1', subjectClaim });

		expect(loginOf({ security })).toStrictEqual({ loginId: 'login-1', loginSourceId: 'source-1' });
	});

	it('returns the login id alone when the context names no source', () => {
		const security = securityOf({ subIdentityId: 'login-1' });

		expect(loginOf({ security })).toStrictEqual({ loginId: 'login-1' });
	});

	// Many tests build the context this way, with only the login set.
	it('reads the login id from a mocked security context', () => {
		const security = mock<SecurityContext>({ subIdentityId: 'login-1' });

		expect(loginOf({ security })).toStrictEqual({ loginId: 'login-1' });
	});

	// The `loginId` key stays, as the events had it before. A source never comes without a login.
	it.each<[string, OperationContext | undefined]>([
		['a caller with a source but without a login', { security: securityOf({ subjectClaim }) }],
		['a security context without a login', { security: securityOf({}) }],
		['an operation context without security', {}],
		['no operation context', undefined],
	])('returns no login and no source for %s', (_, ctx) => {
		expect(loginOf(ctx)).toStrictEqual({ loginId: undefined });
	});
});
