import { CalendlyOAuth2Api } from '../CalendlyOAuth2Api.credentials';

describe('CalendlyOAuth2Api Credential', () => {
	it('should use PKCE for OAuth2 connections', () => {
		const credential = new CalendlyOAuth2Api();
		const grantType = credential.properties.find((property) => property.name === 'grantType');

		expect(grantType?.default).toBe('pkce');
	});
});
