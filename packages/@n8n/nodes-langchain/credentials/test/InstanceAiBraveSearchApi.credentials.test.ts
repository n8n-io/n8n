import { InstanceAiBraveSearchApi } from '../InstanceAiBraveSearchApi.credentials';

describe('InstanceAiBraveSearchApi Credential', () => {
	const credential = new InstanceAiBraveSearchApi();

	it('does not use the credential type name of the Brave Search community package', () => {
		// n8n refuses to install a package that declares an existing credential type.
		expect(credential.name).toBe('instanceAiBraveSearchApi');
		expect(credential.name).not.toBe('braveSearchApi');
	});

	it('sends the api key in the Brave subscription header', () => {
		expect(credential.authenticate).toEqual({
			type: 'generic',
			properties: { headers: { 'X-Subscription-Token': '={{$credentials.apiKey}}' } },
		});
	});
});
