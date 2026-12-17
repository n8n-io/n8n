import { ZohoOAuth2Api } from '../ZohoOAuth2Api.credentials';

describe('ZohoOAuth2Api Credential', () => {
	const credential = new ZohoOAuth2Api();

	const getOptionValues = (name: string) => {
		const property = credential.properties.find((p) => p.name === name);
		return (property?.options ?? []).map((option) =>
			'value' in option ? option.value : undefined,
		);
	};

	it('should offer the Canada authorization URL', () => {
		expect(getOptionValues('authUrl')).toContain('https://accounts.zohocloud.ca/oauth/v2/auth');
	});

	it('should offer the Canada access token URL', () => {
		expect(getOptionValues('accessTokenUrl')).toContain(
			'https://accounts.zohocloud.ca/oauth/v2/token',
		);
	});

	it('should keep the China access token URL', () => {
		expect(getOptionValues('accessTokenUrl')).toContain(
			'https://accounts.zoho.com.cn/oauth/v2/token',
		);
	});
});
