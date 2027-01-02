import type { PIIConfig } from '../pii';
import { PIIEntity, createPiiCheckFn } from '../pii';

describe('pii guardrail', () => {
	it('masks detected PII and triggers tripwire', async () => {
		const config: PIIConfig = {
			entities: [PIIEntity.EMAIL_ADDRESS, PIIEntity.US_SSN],
		};
		const text = 'Contact john@example.com SSN: 111-22-3333';

		const result = await createPiiCheckFn(config)(text);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.EMAIL_ADDRESS).toEqual(['john@example.com']);
		expect(result.info?.maskEntities?.US_SSN).toEqual(['111-22-3333']);
	});

	it.each([
		{ label: 'Amex', card: '378282246310005' },
		{ label: 'Amex with 4-6-5 spacing', card: '3782 822463 10005' },
		{ label: 'Diners Club with 4-6-4 spacing', card: '3056 930902 5904' },
		{ label: '13-digit Visa', card: '4222222222222' },
		{ label: 'Visa with 4-4-4-4 spacing', card: '4242 4242 4242 4242' },
		{ label: 'Visa with hyphens', card: '4242-4242-4242-4242' },
		{ label: '19-digit card', card: '6222021234567890128' },
	])('detects a valid card number: $label', async ({ card }) => {
		const result = await createPiiCheckFn({ entities: [PIIEntity.CREDIT_CARD] })(
			`Please charge ${card} for order #7781`,
		);

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.CREDIT_CARD).toEqual([card]);
	});

	it.each([
		{ label: 'a 16-digit number that fails Luhn', value: '1234 5678 9012 3456' },
		{ label: 'a 12-digit number', value: '424242424242' },
		{ label: 'a 20-digit number', value: '62220212345678901234' },
	])('does not flag $label', async ({ value }) => {
		const result = await createPiiCheckFn({ entities: [PIIEntity.CREDIT_CARD] })(
			`Reference ${value}`,
		);

		expect(result.tripwireTriggered).toBe(false);
		expect(result.info?.maskEntities).toEqual({});
	});

	it('keeps scanning after a candidate that fails Luhn', async () => {
		const result = await createPiiCheckFn({ entities: [PIIEntity.CREDIT_CARD] })(
			'Reference 1234 5678 9012 3456, card 4242 4242 4242 4242',
		);

		expect(result.info?.maskEntities?.CREDIT_CARD).toEqual(['4242 4242 4242 4242']);
	});

	it('does not apply the Luhn check to a custom regex named CREDIT_CARD', async () => {
		const result = await createPiiCheckFn({
			entities: [],
			customRegex: [{ name: PIIEntity.CREDIT_CARD, value: '/ORDER-\\d{4}/g' }],
		})('Process ORDER-1234');

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.CREDIT_CARD).toEqual(['ORDER-1234']);
	});

	it('returns no findings on empty input', async () => {
		const config: PIIConfig = {
			entities: [PIIEntity.EMAIL_ADDRESS],
		};

		const result = await createPiiCheckFn(config)('');
		expect(result.tripwireTriggered).toBe(false);
		expect(result.info?.maskEntities).toEqual({});
		expect(result.info?.analyzerResults).toEqual([]);
	});

	it('uses custom regex patterns to detect configured entities', async () => {
		const result = await createPiiCheckFn({
			entities: [],
			customRegex: [{ name: 'ORDER_ID', value: '/ORD-\\d{4}/g' }],
		})('Process ORD-1234 and ORD-5678');

		expect(result.tripwireTriggered).toBe(true);
		expect(result.info?.maskEntities?.ORDER_ID).toEqual(['ORD-1234', 'ORD-5678']);
	});

	it('does not throw on a null or undefined custom regex value', async () => {
		for (const value of [null, undefined]) {
			const result = await createPiiCheckFn({
				entities: [],
				customRegex: [{ name: 'BROKEN', value: value as unknown as string }],
			})('some text');

			expect(result.tripwireTriggered).toBe(true);
			expect(Object.keys(result.info?.maskEntities ?? {})).toContain('BROKEN');
		}
	});
});
