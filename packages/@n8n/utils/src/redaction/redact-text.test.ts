import { SUPPORTED_PII_CATEGORIES } from './pii-patterns';
import { categorizedPlaceholder, redactDeep, redactText, redactUrlPath } from './redact-text';

describe('redactText', () => {
	it('keeps a long text without an email address unchanged', () => {
		const long = 'a1'.repeat(50_000);

		expect(redactText(long, { secrets: false, detect: ['email'] }).text).toBe(long);
	});

	it('redacts secrets and PII while keeping URL structure', () => {
		const { text } = redactText(
			'mail jane@example.com from https://api.example.com/v1/orders?token=abc123xyz',
			{ secrets: true, detect: SUPPORTED_PII_CATEGORIES, preserveUrlStructure: true },
		);

		expect(text).not.toContain('jane@example.com');
		expect(text).not.toContain('abc123xyz');
		expect(text).toContain('https://api.example.com/v1/orders');
	});

	it('leaves text with nothing sensitive untouched', () => {
		const input = 'I added an HTTP Request node and connected it to the Schedule Trigger.';

		expect(redactText(input, { detect: SUPPORTED_PII_CATEGORIES }).text).toBe(input);
	});

	describe('crypto-wallet detection without a synchronous SHA-256', () => {
		it('redacts a valid legacy address', () => {
			expect(
				redactText('to 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', { detect: ['crypto-wallet'] }).text,
			).toBe('to [REDACTED]');
		});

		it('also redacts one whose checksum is broken', () => {
			// The browser table can only length-check Base58 payloads, so it redacts a
			// superset of what `@n8n/agents` does (which verifies the checksum and
			// leaves this string alone). Over-redacting an opaque blob is the safe
			// direction for an egress boundary.
			expect(
				redactText('addr 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb', { detect: ['crypto-wallet'] }).text,
			).toBe('addr [REDACTED]');
		});
	});

	describe('date detection', () => {
		const redactDates = (input: string) =>
			redactText(input, { secrets: false, detect: ['date'], placeholder: categorizedPlaceholder })
				.text;

		it.each([
			['born 1990-04-12', 'born [REDACTED:date]'],
			['at 2026-12-03T12:18:43.199Z.', 'at [REDACTED:date].'],
			['at 2026-12-03 12:18:43+02:00', 'at [REDACTED:date]'],
			['syntymäaika 12.04.1990', 'syntymäaika [REDACTED:date]'],
			['Geburtsdatum: 12. 4. 1990', 'Geburtsdatum: [REDACTED:date]'],
			['DOB 4/12/1990', 'DOB [REDACTED:date]'],
			['DOB 12-31-1990', 'DOB [REDACTED:date]'],
			['born on 12th of April 1990', 'born on [REDACTED:date]'],
			['born on April 12, 1990', 'born on [REDACTED:date]'],
			['born Apr. 12th', 'born [REDACTED:date]'],
			['born 1 May', 'born [REDACTED:date]'],
			['since March 1990', 'since [REDACTED:date]'],
			['born 12 may 1990', 'born [REDACTED:date]'],
			['born may 12, 1990', 'born [REDACTED:date]'],
			['born in may 1990', 'born in [REDACTED:date]'],
			['{"dob":"1990/04/12"}', '{"dob":"[REDACTED:date]"}'],
		])('redacts %j', (input, expected) => {
			expect(redactDates(input)).toBe(expected);
		});

		it.each([
			'model claude-sonnet-4-5-20250929',
			'model gpt-4o-mini-2024-07-18',
			'n8n 2.10.15',
			'DOB 12.04.90',
			'version 1.12.3 and 10.4.123',
			'12.04.199 is too short a year',
			'id 3f2b1990-12a4-4c1d-9e2f-0a1b2c3d4e5f',
			'2024-13-45 is not a date',
			'32/13/1990 is not a date',
			'chain 1.2.12.2024 of numbers',
			'cron 0 9 * * 1-5',
			'12 Marketing leads',
			'it may 2x the cost',
			'step 1 may fail',
			'ip 192.168.1.10',
		])('keeps %j', (input) => {
			expect(redactDates(input)).toBe(input);
		});

		it('is not part of the default category set', () => {
			expect(SUPPORTED_PII_CATEGORIES).not.toContain('date');
		});
	});

	describe('categorized placeholder', () => {
		const options = {
			secrets: true,
			detect: [...SUPPORTED_PII_CATEGORIES, 'date' as const],
			preserveUrlStructure: true,
			placeholder: categorizedPlaceholder,
		};

		it('names the category of each match', () => {
			expect(
				redactText(
					'mail jane@example.com, key sk-ant-abcdefghijklmnopqrst, born 1990-04-12',
					options,
				).text,
			).toBe('mail [REDACTED:email], key [REDACTED:secret], born [REDACTED:date]');
		});

		it('keeps a bare, URL-safe placeholder inside a kept URL', () => {
			const once = redactText(
				'see https://api.example.com/hooks/T0A1B2C3D4E5F6G7H8/v1?token=abc123xyz&user=jane',
				options,
			).text;

			expect(once).toBe(
				'see https://api.example.com/hooks/REDACTED/v1?token=REDACTED&user=REDACTED',
			);
			expect(redactText(once, options).text).toBe(once);
		});

		it('reads a hyphenated category placeholder as part of the URL', () => {
			expect(
				redactText('see https://x.com/cards/[REDACTED:credit-card]/pay?ref=abc123', options).text,
			).toBe('see https://x.com/cards/[REDACTED:credit-card]/pay?ref=REDACTED');
		});

		it('is idempotent', () => {
			const input =
				'"password": "hunter2", token=abc, mail jane@example.com, ' +
				'born 1990-04-12, https://example.com/patients/1990-04-12?token=abc';
			const once = redactText(input, options).text;

			expect(redactText(once, options).text).toBe(once);
			expect(once).not.toContain('1990');
		});

		it('names the secret category for sensitive keys', () => {
			expect(
				redactDeep(
					{ password: 'hunter2' },
					{ redactSensitiveKeys: true, placeholder: categorizedPlaceholder },
				).value,
			).toEqual({ password: '[REDACTED:secret]' });
		});
	});
});

describe('redactUrlPath', () => {
	it.each([
		['/webhook/2tUt1wbLX592XDdX', '/webhook/REDACTED'],
		['/workflow/2tUt1wbLX592XDdX/abcd1234abcd1234', '/workflow/2tUt1wbLX592XDdX/REDACTED'],
		[
			'/rest/workflows/2tUt1wbLX592XDdX/abcd1234abcd1234',
			'/rest/workflows/2tUt1wbLX592XDdX/REDACTED',
		],
		['/rest/workflows/2tUt1wbLX592XDdX1', '/rest/workflows/REDACTED'],
		['/hooks/workflows/2tUt1wbLX592XDdX', '/hooks/workflows/REDACTED'],
		['/rest/hooks/2tUt1wbLX592XDdX', '/rest/hooks/REDACTED'],
		['/orders/1234567890123456', '/orders/1234567890123456'],
	])('keeps IDs but masks opaque tokens in %s', (path, expected) => {
		expect(redactUrlPath(path, 'REDACTED')).toBe(expected);
	});
});

describe('redactDeep', () => {
	/** Nest `leaf` under `depth` levels of objects. */
	const nest = (depth: number, leaf: unknown): unknown =>
		depth === 0 ? leaf : { nested: nest(depth - 1, leaf) };

	it('redacts strings inside the depth bound', () => {
		const { value } = redactDeep(nest(7, { note: 'mail jane@example.com' }), {
			detect: SUPPORTED_PII_CATEGORIES,
		});

		expect(JSON.stringify(value)).not.toContain('jane@example.com');
	});

	it('redacts values under shared sensitive key variants', () => {
		const namespacedKey = 'auth:token';
		expect(
			redactDeep(
				{
					passwd: 'secret one',
					bot_token: 'secret two',
					[namespacedKey]: 'secret three',
					token_type: 'Bearer',
				},
				{ redactSensitiveKeys: true },
			).value,
		).toEqual({
			passwd: '[REDACTED]',
			bot_token: '[REDACTED]',
			[namespacedKey]: '[REDACTED]',
			token_type: 'Bearer',
		});
	});

	it.each([true, false])(
		'withholds a subtree at the depth bound (redactSensitiveKeys: %s)',
		(redactSensitiveKeys) => {
			const { value, matches } = redactDeep(nest(8, { note: 'mail jane@example.com' }), {
				detect: SUPPORTED_PII_CATEGORIES,
				redactSensitiveKeys,
			});

			expect(JSON.stringify(value)).not.toContain('jane@example.com');
			expect(matches).toEqual([{ category: 'secret' }]);
		},
	);

	it('leaves primitives at the depth bound alone', () => {
		expect(redactDeep(nest(8, 42)).value).toEqual(nest(8, 42));
	});

	it('keeps a __proto__ key as an own property and redacts inside it', () => {
		const input: unknown = JSON.parse('{"__proto__":{"api_key":"secret one","note":"hi"}}');

		const { value } = redactDeep(input, { redactSensitiveKeys: true });

		expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
		expect(JSON.stringify(value)).toBe('{"__proto__":{"api_key":"[REDACTED]","note":"hi"}}');
	});
});
