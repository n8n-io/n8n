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
