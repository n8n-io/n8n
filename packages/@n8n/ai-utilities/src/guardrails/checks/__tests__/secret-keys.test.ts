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

	describe('Shopify tokens', () => {
		// Fixed prefix + 32 lowercase hex chars. Hex alone stays below the
		// entropy threshold, so these must be caught by their vendor prefix.
		// Tokens are built at runtime so secret scanners do not flag the fixtures.
		const hex = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
		const shopifyTokens = ['shpat', 'shpca', 'shppa', 'shpss'].map((type) => `${type}_${hex}`);

		it.each(['strict', 'balanced', 'permissive'] as const)(
			'detects Shopify tokens in %s mode',
			(threshold) => {
				const config: SecretKeysConfig = { threshold, customRegex: [] };

				for (const token of shopifyTokens) {
					const result = secretKeysCheck(`store token ${token}`, config);

					expect(result.tripwireTriggered).toBe(true);
					expect(result.info?.maskEntities?.SECRET).toContain(token);
				}
			},
		);

		it('detects Shopify tokens that end with a file suffix in balanced mode', () => {
			const config: SecretKeysConfig = { threshold: 'balanced', customRegex: [] };
			const secret = `${shopifyTokens[0]}.log`;

			const result = secretKeysCheck(secret, config);

			expect(result.tripwireTriggered).toBe(true);
		});

		it('does not flag ordinary words that start with "shp"', () => {
			const config: SecretKeysConfig = { threshold: 'balanced', customRegex: [] };

			const result = secretKeysCheck('shpping shpx', config);

			expect(result.tripwireTriggered).toBe(false);
		});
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
