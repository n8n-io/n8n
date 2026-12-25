import type { INodeProperties } from 'n8n-workflow';
import { NodeHelpers } from 'n8n-workflow';

import { OAuth2Api } from '../OAuth2Api.credentials';
import { ShopifyOAuth2Api } from '../ShopifyOAuth2Api.credentials';

describe('ShopifyOAuth2Api Credential', () => {
	const shopifyOAuth2Api = new ShopifyOAuth2Api();

	it('should have correct credential metadata', () => {
		expect(shopifyOAuth2Api.name).toBe('shopifyOAuth2Api');
		expect(shopifyOAuth2Api.extends).toEqual(['oAuth2Api']);

		const authUrlProperty = shopifyOAuth2Api.properties.find((p) => p.name === 'authUrl');
		expect(authUrlProperty?.default).toBe(
			'=https://{{$self["shopSubdomain"]}}.myshopify.com/admin/oauth/authorize',
		);

		const accessTokenUrlProperty = shopifyOAuth2Api.properties.find(
			(p) => p.name === 'accessTokenUrl',
		);
		expect(accessTokenUrlProperty?.default).toBe(
			'=https://{{$self["shopSubdomain"]}}.myshopify.com/admin/oauth/access_token',
		);

		const authenticationProperty = shopifyOAuth2Api.properties.find(
			(p) => p.name === 'authentication',
		);
		expect(authenticationProperty?.type).toBe('hidden');
		expect(authenticationProperty?.default).toBe('body');

		const grantTypeProperty = shopifyOAuth2Api.properties.find((p) => p.name === 'grantType');
		expect(grantTypeProperty?.type).toBe('hidden');
		expect(grantTypeProperty?.default).toBe('authorizationCode');
	});

	it('should request expiring offline tokens via additionalBodyProperties', () => {
		const additionalBodyProperty = shopifyOAuth2Api.properties.find(
			(p) => p.name === 'additionalBodyProperties',
		);

		expect(additionalBodyProperty).toEqual(
			expect.objectContaining({
				name: 'additionalBodyProperties',
				type: 'hidden',
				default: '{"expiring":"1"}',
			}),
		);
		expect(typeof additionalBodyProperty?.default).toBe('string');
		expect(JSON.parse(String(additionalBodyProperty?.default))).toEqual({ expiring: '1' });
	});

	it('should override OAuth2Api displayOptions on additionalBodyProperties when merged', () => {
		const resolved: INodeProperties[] = [];
		NodeHelpers.mergeNodeProperties(resolved, new OAuth2Api().properties);
		NodeHelpers.mergeNodeProperties(resolved, shopifyOAuth2Api.properties);

		const additionalBodyProperty = resolved.find((p) => p.name === 'additionalBodyProperties');
		expect(additionalBodyProperty?.type).toBe('hidden');
		expect(additionalBodyProperty?.default).toBe('{"expiring":"1"}');
		expect(additionalBodyProperty?.displayOptions).toBeUndefined();
	});
});
