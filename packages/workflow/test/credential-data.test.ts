import { CREDENTIAL_BLANKING_VALUE, CREDENTIAL_EMPTY_VALUE } from '../src/constants';
import { isCredentialDataEmpty } from '../src/credential-data';
import type { ICredentialDataDecryptedObject } from '../src/interfaces';

describe('isCredentialDataEmpty', () => {
	test.each<[string, ICredentialDataDecryptedObject]>([
		['no fields', {}],
		['only falsy values', { apiKey: '', port: 0, secure: false }],
		[
			'only the empty marker',
			{ apiKey: CREDENTIAL_EMPTY_VALUE, oauthTokenData: CREDENTIAL_EMPTY_VALUE },
		],
	])('is empty with %s', (_, data) => {
		expect(isCredentialDataEmpty(data)).toBe(true);
	});

	test.each<[string, ICredentialDataDecryptedObject]>([
		['one filled field among empty ones', { apiKey: '', host: 'example.com' }],
		['a nested object', { headers: {} }],
		['the blanking marker of a filled secret', { apiKey: CREDENTIAL_BLANKING_VALUE }],
	])('is not empty with %s', (_, data) => {
		expect(isCredentialDataEmpty(data)).toBe(false);
	});

	test('gives the same answer for raw data and for its copy redacted for the browser', () => {
		const pairs: Array<[ICredentialDataDecryptedObject, ICredentialDataDecryptedObject]> = [
			[{ apiKey: '' }, { apiKey: CREDENTIAL_EMPTY_VALUE }],
			[{ apiKey: 'secret' }, { apiKey: CREDENTIAL_BLANKING_VALUE }],
			[
				{ apiKey: '', oauthTokenData: { access_token: 'token' } },
				{ apiKey: CREDENTIAL_EMPTY_VALUE, oauthTokenData: CREDENTIAL_BLANKING_VALUE },
			],
		];

		for (const [raw, redacted] of pairs) {
			expect(isCredentialDataEmpty(raw)).toBe(isCredentialDataEmpty(redacted));
		}
	});
});
