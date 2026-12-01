import { type SecretKeysConfig, secretKeysCheck } from '../secret-keys';

describe('secretKeys guardrail', () => {
	it('detects secrets', async () => {
		const config: SecretKeysConfig = {
			threshold: 'balanced',
			customRegex: [],
		};
		const text =
			'My API key is ADBCS-r-cEY7csbSwF123S8Nsdf3p2fknkSw12o\nMy ID is 7b9fcd0a-9188-4e36-8c65-bc915192b2375\n My email is john.doe@example.com';

		const result = secretKeysCheck(text, config);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.SECRET).toEqual([
			'ADBCS-r-cEY7csbSwF123S8Nsdf3p2fknkSw12o',
			'7b9fcd0a-9188-4e36-8c65-bc915192b2375',
		]);
	});

	it('detects Shopify access tokens at all thresholds', () => {
		const hex = 'abcdef0123456789abcdef0123456789';
		for (const prefix of ['shpat_', 'shpca_', 'shppa_', 'shpss_']) {
			const token = prefix + hex;
			for (const threshold of ['strict', 'balanced', 'permissive'] as const) {
				const result = secretKeysCheck(`token ${token}`, {
					threshold,
					customRegex: [],
				});
				expect(result.tripwireTriggered).toBe(true);
				expect(result.info?.maskEntities?.SECRET).toContain(token);
			}
		}
	});

	it('detects custom regex secret patterns', () => {
		const config: SecretKeysConfig = {
			threshold: 'balanced',
			customRegex: ['custom-secret-[0-9]+'],
		};

		const result = secretKeysCheck('Token: custom-secret-1234', config);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.SECRET).toContain('custom-secret-1234');
	});

	it('detects vendor-prefixed keys that end with a file suffix in balanced mode', () => {
		const config: SecretKeysConfig = {
			threshold: 'balanced',
			customRegex: [],
		};
		const secrets = [
			'sk-proj-AbCdEfGh1234567890xyzQRSTUVWXYZ.txt',
			'AKIAABCDEFGHIJKLMNOP.json',
			'ghp_1234567890AbCdEfGhIjKlMnOpQrStUvWx.log',
		];

		for (const secret of secrets) {
			const result = secretKeysCheck(secret, config);

			expect(result.tripwireTriggered).toBe(true);
			expect(result.info?.maskEntities?.SECRET).toContain(secret);
		}
	});

	it('does not treat generic filenames as secrets in balanced mode', () => {
		const config: SecretKeysConfig = {
			threshold: 'balanced',
			customRegex: [],
		};

		for (const filename of ['api-client.ts', 'config.json', 'key-value.json']) {
			const result = secretKeysCheck(filename, config);

			expect(result.tripwireTriggered).toBe(false);
		}
	});

	it('detects vendor-prefixed keys without a file suffix in balanced mode', () => {
		const config: SecretKeysConfig = {
			threshold: 'balanced',
			customRegex: [],
		};
		const secret = 'sk-proj-AbCdEfGh1234567890xyzQRSTUVWXYZ';

		const result = secretKeysCheck(secret, config);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.SECRET).toContain(secret);
	});

	it('detects vendor-prefixed keys that end with a file suffix in strict mode', () => {
		const config: SecretKeysConfig = {
			threshold: 'strict',
			customRegex: [],
		};
		const secret = 'sk-proj-AbCdEfGh1234567890xyzQRSTUVWXYZ.txt';

		const result = secretKeysCheck(secret, config);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.SECRET).toContain(secret);
	});
});
