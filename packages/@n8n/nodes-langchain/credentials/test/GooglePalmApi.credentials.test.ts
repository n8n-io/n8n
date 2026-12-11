import { GooglePalmApi } from '../GooglePalmApi.credentials';

describe('GooglePalmApi Credential', () => {
	const googlePalmApi = new GooglePalmApi();

	it('should send the API key in the x-goog-api-key header and not in the query', () => {
		expect(googlePalmApi.authenticate.type).toBe('generic');
		expect(googlePalmApi.authenticate.properties.headers).toEqual({
			'x-goog-api-key': '={{$credentials.apiKey}}',
		});
		expect(googlePalmApi.authenticate.properties.qs).toBeUndefined();
	});

	it('should test the credential against the model list of the configured host', () => {
		expect(googlePalmApi.test.request.baseURL).toBe('={{$credentials.host}}/v1beta/models');
	});
});
