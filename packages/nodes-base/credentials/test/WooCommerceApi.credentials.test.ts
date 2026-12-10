import { WooCommerceApi } from '../WooCommerceApi.credentials';

describe('WooCommerceApi Credential', () => {
	it('should use the consumer key as the Basic auth username when query authentication is off', async () => {
		const request = await new WooCommerceApi().authenticate(
			{
				consumerKey: 'ck_example',
				consumerSecret: 'cs_example',
				includeCredentialsInQuery: false,
			},
			{ url: 'https://example.com/wp-json/wc/v3/products/categories', qs: {} },
		);

		expect(request.auth).toEqual({ username: 'ck_example', password: 'cs_example' });
		expect(request.qs).toEqual({});
	});
});
