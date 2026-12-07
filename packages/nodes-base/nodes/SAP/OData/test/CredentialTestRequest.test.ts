import { SapODataApi } from '@credentials/SapODataApi.credentials';
import { SapODataOAuth2Api } from '@credentials/SapODataOAuth2Api.credentials';

import { SAP_METADATA_CREDENTIAL_TEST } from '../helpers/CredentialTest';

describe('credential test request', () => {
	it.each([new SapODataApi(), new SapODataOAuth2Api()])(
		'$name reads $metadata of the test service path with the SAP client as query parameter',
		(credential) => {
			expect(credential.test).toBe(SAP_METADATA_CREDENTIAL_TEST);
			const names = credential.properties.map((p) => p.name);
			expect(names).toContain('testServicePath');
			expect(names).toContain('ignoreSSLIssues');
			expect(names).not.toContain('allowUnauthorizedCerts');
			expect(names).not.toContain('allowPrivateIps');
			expect(names).not.toContain('sapLanguage');
			expect(names).not.toContain('version');
			expect(names).not.toContain('customHeaders');
			const { request } = SAP_METADATA_CREDENTIAL_TEST;
			expect(request.method).toBe('GET');
			expect(request.baseURL).toContain('$credentials.host');
			expect(request.url).toContain('$credentials.testServicePath');
			expect(request.url).toContain('/$metadata');
			expect(request.url).toContain('sap-client=');
			expect(request.skipSslCertificateValidation).toContain('$credentials.ignoreSSLIssues');
			expect(request.headers).toEqual({ Accept: 'application/xml' });
		},
	);

	it.each([new SapODataApi(), new SapODataOAuth2Api()])(
		'$name stays hidden while the node is hidden',
		(credential) => {
			expect(credential.hidden).toBe(true);
		},
	);

	it('marks the test service path as required', () => {
		const field = new SapODataApi().properties.find((p) => p.name === 'testServicePath');
		expect(field?.required).toBe(true);
		expect(field?.type).toBe('string');
	});

	it('does not follow redirects and names the status of a failure', () => {
		const { request, rules } = SAP_METADATA_CREDENTIAL_TEST;
		expect(request.disableFollowRedirect).toBe(true);
		const byStatus = new Map(
			(rules ?? []).map((r) => [
				(r.properties as { value: number }).value,
				(r.properties as { message: string }).message,
			]),
		);
		for (const status of [400, 401, 403, 404, 429, 500, 502, 503, 504, 301, 302, 307]) {
			expect(byStatus.get(status)).toMatch(new RegExp(`^HTTP ${status}: `));
		}
		expect(byStatus.get(401)).toMatch(/wrong user, password or API key/);
		expect(byStatus.get(403)).toMatch(/communication arrangement/);
		expect(byStatus.get(403)).toMatch(/does not exist or is not active.*No service found/);
		expect(byStatus.get(404)).toMatch(/not found or not activated/);
		expect(byStatus.get(302)).toMatch(/not followed/);
	});
});
