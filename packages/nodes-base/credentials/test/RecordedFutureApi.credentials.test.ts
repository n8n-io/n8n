import { RecordedFutureApi } from '../RecordedFutureApi.credentials';

describe('RecordedFutureApi Credential', () => {
	const credential = new RecordedFutureApi();

	it('should send the Access Token field in the X-RFToken header', () => {
		expect(credential.properties).toEqual([
			expect.objectContaining({ name: 'apiKey', typeOptions: { password: true } }),
		]);
		expect(credential.authenticate).toEqual({
			type: 'generic',
			properties: { headers: { 'X-RFToken': '={{$credentials.apiKey}}' } },
		});
	});
});
