import type { ICredentialDataDecryptedObject, IHttpRequestOptions } from 'n8n-workflow';
import { SapODataApi } from '@credentials/SapODataApi.credentials';
import { SapODataOAuth2Api } from '@credentials/SapODataOAuth2Api.credentials';

import { SapOData } from '../SapOData.node';

const credential = new SapODataApi();

// Stored credentials and workflows refer to these ids; a rename breaks them
describe('SAP OData credential ids', () => {
	it('keeps the ids and display names of both credentials', () => {
		const oauth2 = new SapODataOAuth2Api();

		expect(credential.name).toBe('sapODataApi');
		expect(credential.displayName).toBe('SAP OData API');
		expect(oauth2.name).toBe('sapODataOAuth2Api');
		expect(oauth2.displayName).toBe('SAP OData OAuth2 API');
		expect(oauth2.extends).toEqual(['oAuth2Api']);
	});

	it('pins the OAuth2 grant type to client credentials', () => {
		const field = new SapODataOAuth2Api().properties.find((p) => p.name === 'grantType');
		expect(field?.type).toBe('hidden');
		expect(field?.default).toBe('clientCredentials');
	});

	it('registers the node as sapOData, hidden until it is switched on', () => {
		const { description } = new SapOData();

		expect(description.name).toBe('sapOData');
		expect(description.displayName).toBe('SAP OData (Beta)');
		expect(description.hidden).toBe(true);
	});

	it('is what the node asks for', () => {
		const names = (new SapOData().description.credentials ?? []).map((c) => c.name);

		expect(names).toEqual(['sapODataApi', 'sapODataOAuth2Api']);
	});

	it('offers Basic Auth and API key only, Basic Auth first', () => {
		const field = credential.properties.find((p) => p.name === 'authentication');
		const values = (field?.options ?? []).map((o) => ('value' in o ? o.value : undefined));

		expect(values).toEqual(['basicAuth', 'apiKey']);
		expect(field?.default).toBe('basicAuth');
	});
});

function baseOptions(): IHttpRequestOptions {
	return {
		method: 'GET',
		url: 'https://sap.example.com/sap/opu/odata/SAP/TEST_SRV/ProductSet',
		headers: { Accept: 'application/json' },
	};
}

async function authenticate(
	credentials: ICredentialDataDecryptedObject,
): Promise<IHttpRequestOptions> {
	const fn = credential.authenticate as (
		c: ICredentialDataDecryptedObject,
		o: IHttpRequestOptions,
	) => Promise<IHttpRequestOptions>;
	return await fn(credentials, baseOptions());
}

describe('SapODataApi.authenticate', () => {
	it('sets Basic Auth for basicAuth credentials', async () => {
		const options = await authenticate({
			authentication: 'basicAuth',
			username: 'user',
			password: 'pass',
		});

		expect(options.auth).toEqual({ username: 'user', password: 'pass' });
		expect(options.headers?.APIKey).toBeUndefined();
	});

	it('sends nothing when no authentication method is set', async () => {
		const options = await authenticate({});

		expect(options.auth).toBeUndefined();
		expect(options.headers).toEqual({ Accept: 'application/json' });
	});

	it('sends no empty Basic Auth when username or password is missing', async () => {
		const options = await authenticate({ authentication: 'basicAuth', username: 'user' });

		expect(options.auth).toBeUndefined();
	});

	it('sets the API key under the default header name', async () => {
		const options = await authenticate({ authentication: 'apiKey', apiKey: 'hub-key-1' });

		expect(options.headers?.APIKey).toBe('hub-key-1');
		expect(options.auth).toBeUndefined();
	});

	it('honours a configured API key header name and preserves its casing', async () => {
		const options = await authenticate({
			authentication: 'apiKey',
			apiKey: 'hub-key-1',
			headerName: 'X-API-Key',
		});

		expect(options.headers?.['X-API-Key']).toBe('hub-key-1');
		expect(options.headers?.APIKey).toBeUndefined();
	});

	it('strips CRLF from the API key to prevent header injection', async () => {
		const options = await authenticate({
			authentication: 'apiKey',
			apiKey: 'key\r\nX-Injected: evil',
		});

		expect(options.headers?.APIKey).toBe('keyX-Injected: evil');
	});

	it('keeps existing headers intact', async () => {
		const options = await authenticate({ authentication: 'apiKey', apiKey: 'hub-key-1' });

		expect(options.headers?.Accept).toBe('application/json');
	});
});
