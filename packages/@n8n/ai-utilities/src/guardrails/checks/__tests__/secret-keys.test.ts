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
		// low entropy on purpose so only the prefix can catch it. Built at runtime,
		// otherwise GitHub push protection flags these as real tokens
		const hex = '0'.repeat(32);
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

	describe('other hex tokens with a vendor prefix', () => {
		// same idea as the Shopify fixtures: zeros keep the entropy low, and the
		// tokens are built at runtime so push protection does not flag them
		const tokens = [
			`dop_v1_${'0'.repeat(64)}`,
			`doo_v1_${'0'.repeat(64)}`,
			`dor_v1_${'0'.repeat(64)}`,
			`sbp_${'0'.repeat(40)}`,
			`shippo_live_${'0'.repeat(40)}`,
			`shippo_test_${'0'.repeat(40)}`,
		];

		it.each(['strict', 'balanced', 'permissive'] as const)(
			'detects DigitalOcean, Supabase and Shippo tokens in %s mode',
			(threshold) => {
				const config: SecretKeysConfig = { threshold, customRegex: [] };

				for (const token of tokens) {
					const result = secretKeysCheck(`token ${token}`, config);

					expect(result.tripwireTriggered).toBe(true);
					expect(result.info?.maskEntities?.SECRET).toContain(token);
				}
			},
		);
	});

	describe('short or partly hex tokens with a vendor prefix', () => {
		// GitLab tokens are shorter than the permissive minimum length, the others
		// are mostly hex. Zeros keep the entropy low, so only the prefix can match.
		const tokens = [
			`glpat-${'0'.repeat(20)}`,
			`gldt-${'0'.repeat(20)}`,
			`glrt-${'0'.repeat(20)}`,
			`sntryu_${'0'.repeat(64)}`,
			`HRKU-${'0'.repeat(60)}`,
			`pul-${'0'.repeat(40)}`,
			`pat-na1-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`,
			`pat-eu1-${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`,
		];

		it.each(['strict', 'balanced', 'permissive'] as const)(
			'detects GitLab, Sentry, Heroku, Pulumi and HubSpot tokens in %s mode',
			(threshold) => {
				const config: SecretKeysConfig = { threshold, customRegex: [] };

				for (const token of tokens) {
					const result = secretKeysCheck(`token ${token}`, config);

					expect(result.tripwireTriggered).toBe(true);
					expect(result.info?.maskEntities?.SECRET).toContain(token);
				}
			},
		);

		it('does not flag model names that look like a prefix, such as Perplexity models', () => {
			const config: SecretKeysConfig = { threshold: 'balanced', customRegex: [] };

			const result = secretKeysCheck('model pplx-embed-v1-4b', config);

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
