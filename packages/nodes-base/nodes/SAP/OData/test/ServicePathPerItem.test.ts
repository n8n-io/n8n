import type { IExecuteFunctions } from 'n8n-workflow';
import { SapGatewaySessionManager } from '../helpers/SapGatewaySession';
import { resolveServicePath } from '../helpers/ServicePathResolver';

// Two services on one host: A is OData V2 (SAP Gateway), B is OData V4 (CAP).
const HOST = 'https://sap.example.test';
const A = '/sap/opu/odata/sap/ZA_SRV';
const B = '/odata/v4/zb';

describe('service path edge cases', () => {
	const node = {
		getNodeParameter: () => `${A}/`,
		getNode: () => ({}),
	} as unknown as IExecuteFunctions;

	it('honours an explicit path, including the service root', () => {
		expect(resolveServicePath(node, '/')).toBe('');
		expect(resolveServicePath(node, '')).toBe('');
		expect(resolveServicePath(node, `${B}/`)).toBe(B);
		expect(resolveServicePath(node)).toBe(A);
	});

	it('keeps sessions of differently cased service paths apart', async () => {
		const data: Record<string, any> = {};
		const ctx = {
			getCredentials: vi
				.fn()
				.mockResolvedValue({ host: HOST, username: 'u', authentication: 'basicAuth' }),
			getNodeParameter: () => 'sapODataApi',
			getWorkflowStaticData: (scope: string) => (data[scope] ??= {}),
		} as unknown as IExecuteFunctions;
		SapGatewaySessionManager.updateCookies(ctx, HOST, '/sap/opu/odata/sap/ZA_SRV', [
			'SAP_SESSIONID=upper; path=/',
		]);
		expect(
			SapGatewaySessionManager.getCookieHeader(ctx, HOST, '/sap/opu/odata/sap/ZA_SRV'),
		).toContain('upper');
		expect(
			SapGatewaySessionManager.getCookieHeader(ctx, HOST, '/sap/opu/odata/sap/za_srv'),
		).toBeNull();
	});
});
