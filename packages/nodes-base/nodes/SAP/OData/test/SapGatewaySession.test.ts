import type { IExecuteFunctions } from 'n8n-workflow';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';

const HOST = 'https://sap.example.com';
const SERVICE = '/sap/opu/odata/sap/API_PRODUCT_SRV';

describe('SapGatewaySessionManager', () => {
	it('should keep a session per host and service path without reading the credential', async () => {
		const getCredentials = vi.fn();
		const execution = { getCredentials } as unknown as IExecuteFunctions;

		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, ['SAP_SESSIONID=abc; path=/']);
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-1');

		expect(SapGatewaySessionManager.getCookieHeader(execution, HOST, SERVICE)).toBe(
			'SAP_SESSIONID=abc',
		);
		expect(SapGatewaySessionManager.getCsrfToken(execution, HOST, SERVICE)).toBe('token-1');
		expect(
			SapGatewaySessionManager.getCookieHeader(execution, HOST, '/sap/opu/odata/sap/API_OTHER_SRV'),
		).toBeNull();
		expect(getCredentials).not.toHaveBeenCalled();
	});

	it('should treat host case and a trailing slash as the same host', async () => {
		const execution = {} as IExecuteFunctions;

		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, ['SAP_SESSIONID=abc; path=/']);

		expect(
			SapGatewaySessionManager.getCookieHeader(execution, 'https://SAP.example.com/', SERVICE),
		).toBe('SAP_SESSIONID=abc');
	});

	it('should not share sessions between executions', async () => {
		const first = {} as IExecuteFunctions;
		const second = {} as IExecuteFunctions;

		SapGatewaySessionManager.updateCookies(first, HOST, SERVICE, ['SAP_SESSIONID=first; path=/']);

		expect(SapGatewaySessionManager.getCookieHeader(second, HOST, SERVICE)).toBeNull();
	});
});

// SAP binds the CSRF token to the session: a new session cookie must not
// travel with the token of the old session
describe('CSRF token after the session cookie changes', () => {
	const COOKIE = 'SAP_SESSIONID_ABC_100';

	it('drops the token when a response replaces the session cookie', () => {
		const execution = {} as IExecuteFunctions;
		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s1; path=/`]);
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-1');

		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s2; path=/`]);

		expect(SapGatewaySessionManager.getCsrfToken(execution, HOST, SERVICE)).toBeNull();
		expect(SapGatewaySessionManager.getCookieHeader(execution, HOST, SERVICE)).toBe(
			`${COOKIE}=s2`,
		);
	});

	it.each([
		['the same session cookie again', [`${COOKIE}=s1; path=/`]],
		['another cookie', ['sap-usercontext=sap-client=100; path=/']],
	])('keeps the token on %s', (_, cookies) => {
		const execution = {} as IExecuteFunctions;
		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s1; path=/`]);
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-1');

		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, cookies);

		expect(SapGatewaySessionManager.getCsrfToken(execution, HOST, SERVICE)).toBe('token-1');
	});

	it('keeps the token when the first session cookie arrives', () => {
		const execution = {} as IExecuteFunctions;
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-1');

		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s1; path=/`]);

		expect(SapGatewaySessionManager.getCsrfToken(execution, HOST, SERVICE)).toBe('token-1');
	});

	it('keeps the fresh token of a fetch that also replaced the session cookie', () => {
		const execution = {} as IExecuteFunctions;
		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s1; path=/`]);
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-1');

		// A token fetch stores its cookies first, then its token
		SapGatewaySessionManager.updateCookies(execution, HOST, SERVICE, [`${COOKIE}=s2; path=/`]);
		SapGatewaySessionManager.updateCsrfToken(execution, HOST, SERVICE, 'token-2');

		expect(SapGatewaySessionManager.getCsrfToken(execution, HOST, SERVICE)).toBe('token-2');
	});
});
